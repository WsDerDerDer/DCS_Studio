use std::sync::OnceLock;

use regex::Regex;
use rusqlite::params;
use uuid::Uuid;

use crate::canonical::{canonicalize, count_novel_words, sha256_hex};
use crate::db::{DbError, NovelDb};

fn chapter_heading_regex() -> &'static Regex {
    static CHAPTER_RE: OnceLock<Regex> = OnceLock::new();
    CHAPTER_RE.get_or_init(|| {
        Regex::new(r"(?m)^\s*(第[零一二三四五六七八九十百千万0-9]+[章回节].*|#+\s+.*)$")
            .expect("valid chapter heading regex")
    })
}

#[derive(Debug, Clone)]
pub struct ColdStartResult {
    pub imported_chapters: usize,
    pub total_words: usize,
}

/// [R2B-P0-04] Stage 1 Cold-Start Importer (0 Token, instant write-ready):
/// Splits legacy manuscript text into chapters marked `LEGACY_UNEXTRACTED` with
/// 1 coarse placeholder Beat per chapter so the author can start writing Ch.N+1 immediately.
pub fn import_legacy_manuscript_stage1(
    db: &mut NovelDb,
    project_id: &str,
    raw_text: &str,
    hlc_ts: &str,
    now_ms: i64,
) -> Result<ColdStartResult, DbError> {
    let chapter_re = chapter_heading_regex();

    let canonical_all = canonicalize(raw_text);
    let mut chapters: Vec<(String, String)> = Vec::new();
    let matches: Vec<_> = chapter_re.find_iter(&canonical_all).collect();

    if matches.is_empty() {
        chapters.push(("导入正文".to_string(), canonical_all));
    } else {
        if matches[0].start() > 0 {
            let leading = canonicalize(canonical_all[..matches[0].start()].trim());
            if !leading.is_empty() {
                chapters.push(("序章/前导内容".to_string(), leading));
            }
        }
        for (i, m) in matches.iter().enumerate() {
            let title = m.as_str().trim().trim_start_matches('#').trim().to_string();
            let body_start = m.end();
            let body_end = matches.get(i + 1).map(|n| n.start()).unwrap_or(canonical_all.len());
            let body = canonicalize(canonical_all[body_start..body_end].trim());
            chapters.push((title, body));
        }
    }

    let tx = db.conn_mut().transaction()?;
    let mut total_words = 0usize;
    for (idx, (title, body)) in chapters.iter().enumerate() {
        let ch_id = Uuid::now_v7().to_string();
        let beat_id = Uuid::now_v7().to_string();
        let sort_key = format!("a{:06}", idx + 1);
        let hash = sha256_hex(body);
        let wc = count_novel_words(body);
        total_words += wc;

        tx.execute(
            "INSERT INTO chapters (
                id, project_id, node_type, sort_key, title, import_origin,
                updated_hlc, created_at, updated_at
             ) VALUES (?1, ?2, 'CHAPTER', ?3, ?4, 'LEGACY_UNEXTRACTED', ?5, ?6, ?6)",
            params![ch_id, project_id, sort_key, title, hlc_ts, now_ms],
        )?;
        tx.execute(
            "INSERT INTO beats (
                id, project_id, chapter_id, sort_key, title, content, content_hash,
                word_count, content_status, settlement_status, updated_hlc, created_at, updated_at
             ) VALUES (?1, ?2, ?3, 'a000001', '第 1 场', ?4, ?5, ?6, 'FINALIZED', 'SKIPPED', ?7, ?8, ?8)",
            params![beat_id, project_id, ch_id, body, hash, wc as i64, hlc_ts, now_ms],
        )?;
        crate::fts::update_beat_fts_conn(&tx, project_id, &beat_id)?;
    }
    tx.commit()?;

    Ok(ColdStartResult {
        imported_chapters: chapters.len(),
        total_words,
    })
}
