use std::collections::HashSet;

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::db::{DbError, NovelDb};
use crate::scanner::parse_entity_aliases;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FtsSearchHit {
    pub beat_id: String,
    pub chapter_id: String,
    pub rank: f64,
}

fn is_cjk(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x20000..=0x2A6DF
            | 0x2A700..=0x2B73F
            | 0x2B740..=0x2B81F
            | 0x2B820..=0x2CEAF
    )
}

/// Pre-tokenize Chinese text using sliding-window Bigrams plus exact entity dictionary injection.
/// ASCII alphanumeric runs are preserved lowercased; single-char CJK runs emit unigrams so
/// short queries remain searchable in FTS5 `unicode61`.
pub fn tokenize_chinese_bigram(text: &str, entity_terms: &[String]) -> String {
    let mut tokens: Vec<String> = Vec::new();
    let mut cjk_run: Vec<char> = Vec::new();
    let mut ascii_run = String::new();

    let flush_cjk = |run: &mut Vec<char>, out: &mut Vec<String>| {
        if run.len() == 1 {
            out.push(run[0].to_string());
        } else if run.len() >= 2 {
            for w in run.windows(2) {
                let mut s = String::with_capacity(w[0].len_utf8() + w[1].len_utf8());
                s.push(w[0]);
                s.push(w[1]);
                out.push(s);
            }
        }
        run.clear();
    };

    let flush_ascii = |run: &mut String, out: &mut Vec<String>| {
        if !run.is_empty() {
            out.push(run.to_lowercase());
            run.clear();
        }
    };

    for ch in text.chars() {
        if is_cjk(ch) {
            flush_ascii(&mut ascii_run, &mut tokens);
            cjk_run.push(ch);
        } else if ch.is_ascii_alphanumeric() || ch == '_' {
            flush_cjk(&mut cjk_run, &mut tokens);
            ascii_run.push(ch);
        } else {
            flush_cjk(&mut cjk_run, &mut tokens);
            flush_ascii(&mut ascii_run, &mut tokens);
        }
    }
    flush_cjk(&mut cjk_run, &mut tokens);
    flush_ascii(&mut ascii_run, &mut tokens);

    // Inject exact entity names & active aliases as atomic standalone tokens.
    let mut injected = HashSet::new();
    for term in entity_terms {
        let t = term.trim();
        if t.chars().count() >= 2 && text.contains(t) && injected.insert(t.to_string()) {
            tokens.push(t.to_string());
        }
    }

    tokens.join(" ")
}

fn load_entity_dictionary_conn(
    conn: &rusqlite::Connection,
    project_id: &str,
) -> Result<Vec<String>, DbError> {
    let mut stmt = conn.prepare(
        "SELECT name, aliases_json FROM entities WHERE project_id = ?1 AND deleted_at IS NULL",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;

    let mut seen = HashSet::new();
    let mut terms = Vec::new();
    for row in rows {
        let (name, aliases_json) = row?;
        let trimmed = name.trim();
        if trimmed.chars().count() >= 2 && seen.insert(trimmed.to_string()) {
            terms.push(trimmed.to_string());
        }
        for spec in parse_entity_aliases(&aliases_json) {
            let a = spec.alias.trim();
            if spec.match_mode != crate::scanner::AliasMatchMode::Disabled
                && a.chars().count() >= 2
                && seen.insert(a.to_string())
            {
                terms.push(a.to_string());
            }
        }
    }
    Ok(terms)
}

fn load_entity_dictionary(db: &NovelDb, project_id: &str) -> Result<Vec<String>, DbError> {
    load_entity_dictionary_conn(db.conn(), project_id)
}

/// Remove a single Beat from `beats_fts` using an existing connection or transaction.
pub fn delete_beat_fts_conn(conn: &rusqlite::Connection, beat_id: &str) -> Result<(), DbError> {
    conn.execute("DELETE FROM beats_fts WHERE beat_id = ?1", params![beat_id])?;
    Ok(())
}

/// Sync a single Beat into `beats_fts` (or remove it if soft-deleted / `CONFLICT_COPY`)
/// and clear the `DIRTY_FTS` bit (`& !0x08`) on active indexed beats.
/// Accepts either `&Connection` or `&Transaction` via Deref.
pub fn update_beat_fts_conn(
    conn: &rusqlite::Connection,
    project_id: &str,
    beat_id: &str,
) -> Result<bool, DbError> {
    let entity_terms = load_entity_dictionary_conn(conn, project_id)?;
    let active_row: Option<(String, String)> = {
        let mut stmt =
            conn.prepare("SELECT chapter_id, content FROM v_active_beats WHERE id = ?1")?;
        let mut rows = stmt.query(params![beat_id])?;
        if let Some(r) = rows.next()? {
            Some((r.get(0)?, r.get(1)?))
        } else {
            None
        }
    };

    conn.execute("DELETE FROM beats_fts WHERE beat_id = ?1", params![beat_id])?;
    if let Some((chapter_id, content)) = active_row {
        let tokens = tokenize_chinese_bigram(&content, &entity_terms);
        conn.execute(
            "INSERT INTO beats_fts (beat_id, chapter_id, tokens_text) VALUES (?1, ?2, ?3)",
            params![beat_id, chapter_id, tokens],
        )?;
        conn.execute(
            "UPDATE beats SET dirty_flags = dirty_flags & -9 WHERE id = ?1",
            params![beat_id],
        )?;
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Convenience wrapper for `update_beat_fts_conn`.
pub fn update_beat_fts(db: &NovelDb, project_id: &str, beat_id: &str) -> Result<bool, DbError> {
    update_beat_fts_conn(db.conn(), project_id, beat_id)
}

/// Convenience wrapper for `delete_beat_fts_conn`.
pub fn delete_beat_fts(db: &NovelDb, beat_id: &str) -> Result<(), DbError> {
    delete_beat_fts_conn(db.conn(), beat_id)
}

/// Rebuild the entire `beats_fts` index for a project strictly from `v_active_beats`
/// (physically isolating `CONFLICT_COPY` and soft-deleted beats).
pub fn rebuild_beat_fts(db: &mut NovelDb, project_id: &str) -> Result<usize, DbError> {
    let entity_terms = load_entity_dictionary(db, project_id)?;
    let beats: Vec<(String, String, String)> = {
        let mut stmt = db.conn().prepare(
            "SELECT id, chapter_id, content FROM v_active_beats WHERE project_id = ?1",
        )?;
        let rows = stmt.query_map(params![project_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let tx = db.conn_mut().transaction()?;
    tx.execute(
        "DELETE FROM beats_fts WHERE beat_id IN (SELECT id FROM beats WHERE project_id = ?1)",
        params![project_id],
    )?;

    let mut indexed = 0usize;
    {
        let mut ins = tx.prepare(
            "INSERT INTO beats_fts (beat_id, chapter_id, tokens_text) VALUES (?1, ?2, ?3)",
        )?;
        for (beat_id, chapter_id, content) in beats {
            let tokens = tokenize_chinese_bigram(&content, &entity_terms);
            ins.execute(params![beat_id, chapter_id, tokens])?;
            indexed += 1;
        }
    }
    tx.execute(
        "UPDATE beats SET dirty_flags = dirty_flags & -9 WHERE project_id = ?1 AND deleted_at IS NULL AND conflict_state != 'CONFLICT_COPY'",
        params![project_id],
    )?;
    tx.commit()?;
    Ok(indexed)
}

/// Incrementally update `beats_fts` for a single Beat.
/// If the Beat is soft-deleted or `CONFLICT_COPY`, it is purged from `beats_fts`.
pub fn sync_single_beat_fts(
    db: &mut NovelDb,
    project_id: &str,
    beat_id: &str,
) -> Result<bool, DbError> {
    let tx = db.conn_mut().transaction()?;
    let inserted = update_beat_fts_conn(&tx, project_id, beat_id)?;
    tx.commit()?;
    Ok(inserted)
}

fn build_fts_match_query(raw_query: &str, entity_terms: &[String]) -> Option<String> {
    let tokens_str = tokenize_chinese_bigram(raw_query, entity_terms);
    let mut parts: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for tok in tokens_str.split_whitespace() {
        let escaped = tok.replace('"', "\"\"");
        if seen.insert(escaped.clone()) {
            parts.push(format!("\"{}\"", escaped));
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" AND "))
    }
}

/// Full-text search over `beats_fts`, double-guarded by `JOIN v_active_beats` so
/// `CONFLICT_COPY` and soft-deleted beats can never appear in results.
pub fn search_beats_fts(
    db: &NovelDb,
    project_id: &str,
    query: &str,
    limit: usize,
) -> Result<Vec<FtsSearchHit>, DbError> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let entity_terms = load_entity_dictionary(db, project_id)?;
    let Some(match_expr) = build_fts_match_query(query, &entity_terms) else {
        return Ok(Vec::new());
    };

    let mut stmt = db.conn().prepare(
        "SELECT f.beat_id, f.chapter_id, bm25(beats_fts) AS rank
         FROM beats_fts f
         JOIN v_active_beats b ON b.id = f.beat_id
         WHERE b.project_id = ?1
           AND beats_fts MATCH ?2
         ORDER BY rank ASC
         LIMIT ?3",
    )?;
    let rows = stmt.query_map(params![project_id, match_expr, limit as i64], |r| {
        Ok(FtsSearchHit {
            beat_id: r.get(0)?,
            chapter_id: r.get(1)?,
            rank: r.get(2)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crud::{
        CreateBeatInput, CreateChapterInput, CreateEntityInput, CreateProjectInput,
    };

    #[test]
    fn test_chinese_bigram_and_entity_injection() {
        let terms = vec!["玄铁重剑".to_string(), "林渊".to_string()];
        let out = tokenize_chinese_bigram("林渊手持玄铁重剑!", &terms);
        let parts: Vec<&str> = out.split_whitespace().collect();
        assert!(parts.contains(&"林渊"));
        assert!(parts.contains(&"渊手"));
        assert!(parts.contains(&"手持"));
        assert!(parts.contains(&"玄铁"));
        assert!(parts.contains(&"铁重"));
        assert!(parts.contains(&"重剑"));
        assert!(parts.contains(&"玄铁重剑"));
    }

    #[test]
    fn test_fts_isolates_conflict_copy_and_soft_deleted() {
        let mut db = NovelDb::open_in_memory().unwrap();
        let proj = db
            .create_project(
                &CreateProjectInput {
                    title: "FTS项目".to_string(),
                    description: "".to_string(),
                    genre: "".to_string(),
                    settings_json: None,
                },
                1000,
            )
            .unwrap();
        let chap = db
            .create_chapter(
                &CreateChapterInput {
                    project_id: proj.id.clone(),
                    parent_id: None,
                    node_type: "CHAPTER".to_string(),
                    sort_key: None,
                    title: "C1".to_string(),
                    summary: "".to_string(),
                    import_origin: None,
                    is_pinned: false,
                },
                "hlc-1",
                1000,
            )
            .unwrap();
        db.create_entity(
            &CreateEntityInput {
                project_id: proj.id.clone(),
                entity_type: "ITEM".to_string(),
                name: "青霜剑".to_string(),
                aliases_json: Some(r#"[{"alias":"霜剑","match_mode":"EXACT_ONLY"}]"#.to_string()),
                summary: "".to_string(),
                base_attrs_json: None,
                tags_json: None,
            },
            "hlc-2",
            1000,
        )
        .unwrap();

        let b_active = db
            .create_beat(
                &CreateBeatInput {
                    project_id: proj.id.clone(),
                    chapter_id: chap.id.clone(),
                    sort_key: None,
                    title: "活跃".to_string(),
                    outline: "".to_string(),
                    content: "林渊挥舞青霜剑斩破夜空".to_string(),
                    continuity_mode: None,
                    is_flashback: false,
                    is_pinned: false,
                },
                "hlc-3",
                1000,
            )
            .unwrap();
        let b_deleted = db
            .create_beat(
                &CreateBeatInput {
                    project_id: proj.id.clone(),
                    chapter_id: chap.id.clone(),
                    sort_key: None,
                    title: "软删".to_string(),
                    outline: "".to_string(),
                    content: "旧稿里也挥舞青霜剑".to_string(),
                    continuity_mode: None,
                    is_flashback: false,
                    is_pinned: false,
                },
                "hlc-4",
                1000,
            )
            .unwrap();
        let b_conflict = db
            .create_beat(
                &CreateBeatInput {
                    project_id: proj.id.clone(),
                    chapter_id: chap.id.clone(),
                    sort_key: None,
                    title: "冲突副本".to_string(),
                    outline: "".to_string(),
                    content: "冲突副本里挥舞青霜剑".to_string(),
                    continuity_mode: None,
                    is_flashback: false,
                    is_pinned: false,
                },
                "hlc-5",
                1000,
            )
            .unwrap();

        db.soft_delete_beat(&b_deleted.id, "hlc-6", 2000).unwrap();
        db.conn()
            .execute(
                "UPDATE beats SET conflict_state = 'CONFLICT_COPY', word_count = 0 WHERE id = ?1",
                params![b_conflict.id],
            )
            .unwrap();

        let indexed = rebuild_beat_fts(&mut db, &proj.id).unwrap();
        assert_eq!(indexed, 1);

        let hits = search_beats_fts(&db, &proj.id, "青霜剑", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].beat_id, b_active.id);
    }
}
