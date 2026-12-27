use std::collections::HashSet;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::crud::EntityRecord;
use crate::db::{DbError, NovelDb};
use crate::fts::tokenize_chinese_bigram;

pub const ALLOWED_SCOPES: [&str; 2] = ["GLOBAL", "BOOK"];
pub const ALLOWED_CATEGORIES: [&str; 9] = [
    "HISTORY",
    "SCIENCE",
    "MEDICINE",
    "MILITARY",
    "GEOGRAPHY",
    "CULTURE",
    "LAW",
    "SLANG",
    "OTHER",
];
pub const ALLOWED_SOURCE_KINDS: [&str; 4] = ["MANUAL", "PASTED", "WEB_FETCH", "AI_DRAFT"];
pub const ALLOWED_CREDIBILITY: [&str; 4] = ["VERIFIED", "UNVERIFIED", "AI_DRAFT", "NOTE"];
pub const ALLOWED_TARGET_KINDS: [&str; 3] = ["CHAPTER", "BEAT", "ENTITY"];
pub const ALLOWED_ENTITY_TYPES: [&str; 7] = [
    "CHARACTER",
    "ITEM",
    "LOCATION",
    "FACTION",
    "SYSTEM",
    "RULE",
    "OTHER",
];

fn make_hlc(now_ms: i64) -> String {
    format!("{:016x}-0000-local", now_ms.max(0))
}

fn category_zh_alias(category: &str) -> &'static str {
    match category {
        "HISTORY" => "历史 考据 朝代 制度",
        "SCIENCE" => "科学 物理 化学 技术",
        "MEDICINE" => "医学 药理 症状 治疗",
        "MILITARY" => "军事 武器 战术 编制",
        "GEOGRAPHY" => "地理 地形 气候 城市",
        "CULTURE" => "文化 礼仪 风俗 服饰",
        "LAW" => "法律 刑罚 制度 律例",
        "SLANG" => "黑话 行话 术语 方言",
        _ => "其他 资料",
    }
}

fn normalize_tags_json(raw: Option<&str>) -> String {
    let Some(s) = raw else {
        return "[]".to_string();
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return "[]".to_string();
    }
    match serde_json::from_str::<Vec<String>>(trimmed) {
        Ok(arr) => {
            let cleaned: Vec<String> = arr
                .into_iter()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
                .collect();
            serde_json::to_string(&cleaned).unwrap_or_else(|_| "[]".to_string())
        }
        Err(_) => "[]".to_string(),
    }
}

fn normalize_json_array_or_default(raw: Option<&str>) -> String {
    let Some(s) = raw else {
        return "[]".to_string();
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return "[]".to_string();
    }
    match serde_json::from_str::<serde_json::Value>(trimmed) {
        Ok(v) if v.is_array() => serde_json::to_string(&v).unwrap_or_else(|_| "[]".to_string()),
        _ => "[]".to_string(),
    }
}

fn parse_tags_text(tags_json: &str) -> String {
    serde_json::from_str::<Vec<String>>(tags_json)
        .map(|v| v.join(" "))
        .unwrap_or_default()
}

fn parse_key_points_text(key_points_json: &str) -> String {
    serde_json::from_str::<Vec<String>>(key_points_json)
        .map(|v| v.join("\n"))
        .unwrap_or_default()
}

fn parse_excerpts_text(excerpts_json: &str) -> String {
    serde_json::from_str::<Vec<ResearchExcerpt>>(excerpts_json)
        .map(|v| {
            v.into_iter()
                .map(|e| format!("{} {}", e.quote, e.note))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

fn validate_scope_and_project(scope: &str, project_id: Option<&str>) -> Result<(), DbError> {
    if !ALLOWED_SCOPES.contains(&scope) {
        return Err(DbError::InvalidArgument(format!(
            "invalid scope '{scope}', expected GLOBAL or BOOK"
        )));
    }
    match (scope, project_id) {
        ("GLOBAL", None) => Ok(()),
        ("BOOK", Some(pid)) if !pid.trim().is_empty() => Ok(()),
        ("GLOBAL", Some(_)) => Err(DbError::InvalidArgument(
            "GLOBAL research note must have project_id = NULL".to_string(),
        )),
        ("BOOK", _) => Err(DbError::InvalidArgument(
            "BOOK research note requires a non-empty project_id".to_string(),
        )),
        _ => Err(DbError::InvalidArgument("invalid scope".to_string())),
    }
}

// =============================================================================
// DTOs
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResearchExcerpt {
    pub quote: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResearchNoteRecord {
    pub id: String,
    pub project_id: Option<String>,
    pub scope: String,
    pub title: String,
    pub category: String,
    pub tags_json: String,
    pub summary: String,
    pub key_points_json: String,
    pub excerpts_json: String,
    pub body_md: String,
    pub source_kind: String,
    pub source_url: Option<String>,
    pub source_title: Option<String>,
    pub credibility: String,
    pub fetched_at: Option<i64>,
    pub is_starred: bool,
    pub deleted_at: Option<i64>,
    pub updated_hlc: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub link_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertResearchNoteInput {
    pub id: Option<String>,
    pub project_id: Option<String>,
    #[serde(default = "default_scope")]
    pub scope: String,
    pub title: String,
    #[serde(default = "default_category")]
    pub category: String,
    pub tags_json: Option<String>,
    #[serde(default)]
    pub summary: String,
    pub key_points_json: Option<String>,
    pub excerpts_json: Option<String>,
    #[serde(default)]
    pub body_md: String,
    #[serde(default = "default_source_kind")]
    pub source_kind: String,
    pub source_url: Option<String>,
    pub source_title: Option<String>,
    #[serde(default = "default_credibility")]
    pub credibility: String,
    pub fetched_at: Option<i64>,
    #[serde(default)]
    pub is_starred: bool,
}

fn default_scope() -> String {
    "BOOK".to_string()
}
fn default_category() -> String {
    "OTHER".to_string()
}
fn default_source_kind() -> String {
    "MANUAL".to_string()
}
fn default_credibility() -> String {
    "NOTE".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResearchSearchHit {
    pub note: ResearchNoteRecord,
    pub rank: f64,
    pub match_mode: String, // "EXACT" | "BROAD" | "RECENT"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResearchLinkRecord {
    pub id: String,
    pub note_id: String,
    pub project_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub is_pinned: bool,
    pub sort_order: i64,
    pub note: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkResearchNoteInput {
    pub note_id: String,
    pub project_id: String,
    pub target_kind: String,
    pub target_id: String,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResearchLinkDetailRecord {
    pub id: String,
    pub note_id: String,
    pub project_id: String,
    pub target_kind: String,
    pub target_id: String,
    pub target_title: String,
    pub is_pinned: bool,
    pub sort_order: i64,
    pub note: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkedResearchNoteRecord {
    pub link: ResearchLinkRecord,
    pub note: ResearchNoteRecord,
    pub pin_source: String, // "BEAT" | "CHAPTER" | "ENTITY"
}

// =============================================================================
// Row mappers
// =============================================================================

fn map_research_note(r: &Row<'_>) -> rusqlite::Result<ResearchNoteRecord> {
    Ok(ResearchNoteRecord {
        id: r.get(0)?,
        project_id: r.get(1)?,
        scope: r.get(2)?,
        title: r.get(3)?,
        category: r.get(4)?,
        tags_json: r.get(5)?,
        summary: r.get(6)?,
        key_points_json: r.get(7)?,
        excerpts_json: r.get(8)?,
        body_md: r.get(9)?,
        source_kind: r.get(10)?,
        source_url: r.get(11)?,
        source_title: r.get(12)?,
        credibility: r.get(13)?,
        fetched_at: r.get(14)?,
        is_starred: r.get::<_, i64>(15)? != 0,
        deleted_at: r.get(16)?,
        updated_hlc: r.get(17)?,
        created_at: r.get(18)?,
        updated_at: r.get(19)?,
        link_count: r.get(20)?,
    })
}

const NOTE_SELECT_COLS: &str = "rn.id, rn.project_id, rn.scope, rn.title, rn.category, rn.tags_json,
    rn.summary, rn.key_points_json, rn.excerpts_json, rn.body_md,
    rn.source_kind, rn.source_url, rn.source_title, rn.credibility,
    rn.fetched_at, rn.is_starred, rn.deleted_at, rn.updated_hlc, rn.created_at, rn.updated_at,
    (SELECT COUNT(*) FROM research_links rl
     LEFT JOIN chapters ch ON rl.target_kind = 'CHAPTER' AND ch.id = rl.target_id
     LEFT JOIN beats bt ON rl.target_kind = 'BEAT' AND bt.id = rl.target_id
     LEFT JOIN entities en ON rl.target_kind = 'ENTITY' AND en.id = rl.target_id
     WHERE rl.note_id = rn.id
       AND (
           (rl.target_kind = 'CHAPTER' AND ch.id IS NOT NULL AND ch.deleted_at IS NULL)
           OR (rl.target_kind = 'BEAT' AND bt.id IS NOT NULL AND bt.deleted_at IS NULL)
           OR (rl.target_kind = 'ENTITY' AND en.id IS NOT NULL AND en.deleted_at IS NULL)
       )
    ) AS link_count";

// =============================================================================
// FTS5 helpers (reusing crate::fts::tokenize_chinese_bigram)
// =============================================================================

pub fn delete_research_note_fts_conn(conn: &Connection, note_id: &str) -> Result<(), DbError> {
    conn.execute(
        "DELETE FROM research_notes_fts WHERE note_id = ?1",
        params![note_id],
    )?;
    Ok(())
}

pub fn sync_research_note_fts_conn(conn: &Connection, note_id: &str) -> Result<bool, DbError> {
    let row: Option<(String, Option<String>, String, String, String, String, String, String, String, Option<i64>)> = conn
        .query_row(
            "SELECT scope, project_id, title, category, tags_json, summary, key_points_json, excerpts_json, body_md, deleted_at
             FROM research_notes WHERE id = ?1",
            params![note_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                ))
            },
        )
        .optional()?;

    delete_research_note_fts_conn(conn, note_id)?;

    let Some((scope, project_id, title, category, tags_json, summary, key_points_json, excerpts_json, body_md, deleted_at)) = row else {
        return Ok(false);
    };
    if deleted_at.is_some() {
        return Ok(false);
    }

    let title_tokens = tokenize_chinese_bigram(&title, &[]);
    let meta_raw = format!(
        "{} {} {}",
        summary,
        parse_tags_text(&tags_json),
        category_zh_alias(&category)
    );
    let meta_tokens = tokenize_chinese_bigram(&meta_raw, &[]);
    let body_raw = format!(
        "{}\n{}\n{}",
        parse_key_points_text(&key_points_json),
        parse_excerpts_text(&excerpts_json),
        body_md
    );
    let body_tokens = tokenize_chinese_bigram(&body_raw, &[]);

    conn.execute(
        "INSERT INTO research_notes_fts (note_id, scope, project_id, title_tokens, meta_tokens, body_tokens)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            note_id,
            scope,
            project_id.unwrap_or_default(),
            title_tokens,
            meta_tokens,
            body_tokens
        ],
    )?;
    Ok(true)
}

pub fn rebuild_research_fts(db: &mut NovelDb) -> Result<usize, DbError> {
    let ids: Vec<String> = {
        let mut stmt = db
            .conn()
            .prepare("SELECT id FROM research_notes WHERE deleted_at IS NULL")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let tx = db.conn_mut().transaction()?;
    tx.execute("DELETE FROM research_notes_fts", [])?;
    let mut indexed = 0usize;
    for id in &ids {
        if sync_research_note_fts_conn(&tx, id)? {
            indexed += 1;
        }
    }
    tx.commit()?;
    Ok(indexed)
}

fn build_research_fts_query(raw_query: &str, use_or: bool) -> Option<(String, usize)> {
    let tokens_str = tokenize_chinese_bigram(raw_query, &[]);
    let mut parts: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for tok in tokens_str.split_whitespace() {
        let escaped = tok.replace('"', "\"\"");
        if seen.insert(escaped.clone()) {
            parts.push(format!("\"{escaped}\""));
        }
    }
    if parts.is_empty() {
        return None;
    }
    let count = parts.len();
    let sep = if use_or { " OR " } else { " AND " };
    Some((parts.join(sep), count))
}

// =============================================================================
// CRUD & Trash
// =============================================================================

pub fn get_research_note(
    db: &NovelDb,
    note_id: &str,
) -> Result<Option<ResearchNoteRecord>, DbError> {
    let sql = format!(
        "SELECT {NOTE_SELECT_COLS} FROM research_notes rn WHERE rn.id = ?1"
    );
    Ok(db
        .conn()
        .query_row(&sql, params![note_id], map_research_note)
        .optional()?)
}

pub fn list_research_notes(
    db: &NovelDb,
    project_id: Option<&str>,
    include_global: bool,
    category: Option<&str>,
    tag: Option<&str>,
    limit: Option<usize>,
) -> Result<Vec<ResearchNoteRecord>, DbError> {
    let lim = limit.unwrap_or(100).clamp(1, 500) as i64;
    let cat_filter = category
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "ALL");
    let tag_filter = tag.map(str::trim).filter(|s| !s.is_empty());

    let sql = format!(
        "SELECT {NOTE_SELECT_COLS}
         FROM research_notes rn
         LEFT JOIN projects p ON p.id = rn.project_id
         WHERE rn.deleted_at IS NULL
           AND (
               (?1 = 1 AND rn.scope = 'GLOBAL')
               OR (?2 IS NOT NULL AND rn.scope = 'BOOK' AND rn.project_id = ?2
                   AND json_extract(p.settings_json, '$.deleted_at') IS NULL)
           )
           AND (?3 IS NULL OR rn.category = ?3)
         ORDER BY rn.is_starred DESC, rn.updated_at DESC
         LIMIT ?4"
    );

    let mut stmt = db.conn().prepare(&sql)?;
    let rows = stmt.query_map(
        params![
            if include_global { 1_i64 } else { 0_i64 },
            project_id,
            cat_filter,
            lim
        ],
        map_research_note,
    )?;

    let mut out = Vec::new();
    for r in rows {
        let rec = r?;
        if let Some(t) = tag_filter {
            let has_tag = serde_json::from_str::<Vec<String>>(&rec.tags_json)
                .map(|arr| arr.iter().any(|x| x.eq_ignore_ascii_case(t) || x == t))
                .unwrap_or(false);
            if !has_tag {
                continue;
            }
        }
        out.push(rec);
    }
    Ok(out)
}

pub fn upsert_research_note(
    db: &mut NovelDb,
    input: &UpsertResearchNoteInput,
    now_ms: i64,
) -> Result<ResearchNoteRecord, DbError> {
    let title = input.title.trim();
    if title.is_empty() {
        return Err(DbError::InvalidArgument(
            "research note title cannot be empty".to_string(),
        ));
    }

    let scope = input.scope.trim().to_ascii_uppercase();
    let project_id = input
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    validate_scope_and_project(&scope, project_id)?;

    let category = input.category.trim().to_ascii_uppercase();
    if !ALLOWED_CATEGORIES.contains(&category.as_str()) {
        return Err(DbError::InvalidArgument(format!(
            "invalid research category '{category}'"
        )));
    }

    let source_kind = input.source_kind.trim().to_ascii_uppercase();
    if !ALLOWED_SOURCE_KINDS.contains(&source_kind.as_str()) {
        return Err(DbError::InvalidArgument(format!(
            "invalid source_kind '{source_kind}'"
        )));
    }

    let credibility = if source_kind == "AI_DRAFT" {
        "AI_DRAFT".to_string()
    } else {
        let c = input.credibility.trim().to_ascii_uppercase();
        if !ALLOWED_CREDIBILITY.contains(&c.as_str()) {
            return Err(DbError::InvalidArgument(format!(
                "invalid credibility '{c}'"
            )));
        }
        c
    };

    // Hard anti-hallucination invariant: AI_DRAFT MUST NOT carry source_url
    let source_url: Option<String> = if source_kind == "AI_DRAFT" {
        None
    } else {
        input
            .source_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
    };
    let source_title: Option<String> = input
        .source_title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let tags_json = normalize_tags_json(input.tags_json.as_deref());
    let key_points_json = normalize_json_array_or_default(input.key_points_json.as_deref());
    let excerpts_json = if source_kind == "AI_DRAFT" {
        "[]".to_string()
    } else {
        normalize_json_array_or_default(input.excerpts_json.as_deref())
    };
    let summary: String = input.summary.trim().chars().take(350).collect();
    let body_md = input.body_md.clone();
    let is_starred = if input.is_starred { 1_i64 } else { 0_i64 };
    let hlc = make_hlc(now_ms);

    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| Uuid::now_v7().to_string());

    let tx = db.conn_mut().transaction()?;
    let exists: Option<i64> = tx
        .query_row(
            "SELECT created_at FROM research_notes WHERE id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()?;

    if exists.is_some() {
        tx.execute(
            "UPDATE research_notes
             SET project_id = ?1,
                 scope = ?2,
                 title = ?3,
                 category = ?4,
                 tags_json = ?5,
                 summary = ?6,
                 key_points_json = ?7,
                 excerpts_json = ?8,
                 body_md = ?9,
                 source_kind = ?10,
                 source_url = ?11,
                 source_title = ?12,
                 credibility = ?13,
                 fetched_at = ?14,
                 is_starred = ?15,
                 updated_hlc = ?16,
                 updated_at = ?17
             WHERE id = ?18",
            params![
                project_id,
                scope,
                title,
                category,
                tags_json,
                summary,
                key_points_json,
                excerpts_json,
                body_md,
                source_kind,
                source_url,
                source_title,
                credibility,
                input.fetched_at,
                is_starred,
                hlc,
                now_ms,
                id
            ],
        )?;
    } else {
        tx.execute(
            "INSERT INTO research_notes (
                id, project_id, scope, title, category, tags_json, summary,
                key_points_json, excerpts_json, body_md, source_kind, source_url,
                source_title, credibility, fetched_at, is_starred, deleted_at,
                updated_hlc, created_at, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7,
                ?8, ?9, ?10, ?11, ?12,
                ?13, ?14, ?15, ?16, NULL,
                ?17, ?18, ?18
             )",
            params![
                id,
                project_id,
                scope,
                title,
                category,
                tags_json,
                summary,
                key_points_json,
                excerpts_json,
                body_md,
                source_kind,
                source_url,
                source_title,
                credibility,
                input.fetched_at,
                is_starred,
                hlc,
                now_ms
            ],
        )?;
    }
    sync_research_note_fts_conn(&tx, &id)?;
    tx.commit()?;

    get_research_note(db, &id)?.ok_or_else(|| DbError::NotFound(id))
}

pub fn soft_delete_research_note(
    db: &mut NovelDb,
    note_id: &str,
    now_ms: i64,
) -> Result<(), DbError> {
    let hlc = make_hlc(now_ms);
    let tx = db.conn_mut().transaction()?;
    let updated = tx.execute(
        "UPDATE research_notes SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
        params![now_ms, hlc, note_id],
    )?;
    if updated == 0 {
        return Err(DbError::NotFound(note_id.to_string()));
    }
    delete_research_note_fts_conn(&tx, note_id)?;
    tx.commit()?;
    Ok(())
}

pub fn restore_research_note(
    db: &mut NovelDb,
    note_id: &str,
    now_ms: i64,
) -> Result<ResearchNoteRecord, DbError> {
    let hlc = make_hlc(now_ms);
    let tx = db.conn_mut().transaction()?;
    let updated = tx.execute(
        "UPDATE research_notes SET deleted_at = NULL, updated_hlc = ?1, updated_at = ?2 WHERE id = ?3",
        params![hlc, now_ms, note_id],
    )?;
    if updated == 0 {
        return Err(DbError::NotFound(note_id.to_string()));
    }
    sync_research_note_fts_conn(&tx, note_id)?;
    tx.commit()?;
    get_research_note(db, note_id)?.ok_or_else(|| DbError::NotFound(note_id.to_string()))
}

pub fn hard_delete_research_note(db: &mut NovelDb, note_id: &str) -> Result<(), DbError> {
    let tx = db.conn_mut().transaction()?;
    delete_research_note_fts_conn(&tx, note_id)?;
    let deleted = tx.execute("DELETE FROM research_notes WHERE id = ?1", params![note_id])?;
    if deleted == 0 {
        return Err(DbError::NotFound(note_id.to_string()));
    }
    tx.commit()?;
    Ok(())
}

pub fn list_trashed_research_notes(
    db: &NovelDb,
    project_id: Option<&str>,
) -> Result<Vec<ResearchNoteRecord>, DbError> {
    let sql = format!(
        "SELECT {NOTE_SELECT_COLS}
         FROM research_notes rn
         LEFT JOIN projects p ON p.id = rn.project_id
         WHERE rn.deleted_at IS NOT NULL
           AND (
               rn.scope = 'GLOBAL'
               OR (?1 IS NOT NULL AND rn.project_id = ?1
                   AND json_extract(p.settings_json, '$.deleted_at') IS NULL)
           )
         ORDER BY rn.deleted_at DESC"
    );
    let mut stmt = db.conn().prepare(&sql)?;
    let rows = stmt.query_map(params![project_id], map_research_note)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

// =============================================================================
// Search (CJK Bigram FTS5 + BM25 + fallback)
// =============================================================================

pub fn search_research_notes(
    db: &NovelDb,
    project_id: Option<&str>,
    query: &str,
    category: Option<&str>,
    limit: Option<usize>,
) -> Result<Vec<ResearchSearchHit>, DbError> {
    let lim = limit.unwrap_or(20).clamp(1, 100);
    let trimmed = query.trim();
    if trimmed.is_empty() {
        let notes = list_research_notes(db, project_id, true, category, None, Some(lim))?;
        return Ok(notes
            .into_iter()
            .map(|note| ResearchSearchHit {
                note,
                rank: 0.0,
                match_mode: "RECENT".to_string(),
            })
            .collect());
    }

    let Some((and_expr, token_count)) = build_research_fts_query(trimmed, false) else {
        return Ok(Vec::new());
    };

    let cat_filter = category
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "ALL");

    let sql = format!(
        "SELECT {NOTE_SELECT_COLS},
                bm25(research_notes_fts, 0.0, 0.0, 0.0, 10.0, 5.0, 1.0) AS rank
         FROM research_notes_fts
         JOIN research_notes rn ON rn.id = research_notes_fts.note_id
         LEFT JOIN projects p ON p.id = rn.project_id
         WHERE rn.deleted_at IS NULL
           AND (
               rn.scope = 'GLOBAL'
               OR (?1 IS NOT NULL AND rn.scope = 'BOOK' AND rn.project_id = ?1
                   AND json_extract(p.settings_json, '$.deleted_at') IS NULL)
           )
           AND (?2 IS NULL OR rn.category = ?2)
           AND research_notes_fts MATCH ?3
         ORDER BY rank ASC, rn.is_starred DESC, rn.updated_at DESC
         LIMIT ?4"
    );

    let run_query = |match_expr: &str, mode: &str| -> Result<Vec<ResearchSearchHit>, DbError> {
        let mut stmt = db.conn().prepare(&sql)?;
        let rows = stmt.query_map(
            params![project_id, cat_filter, match_expr, lim as i64],
            |r| {
                let note = map_research_note(r)?;
                let rank: f64 = r.get(21)?;
                Ok(ResearchSearchHit {
                    note,
                    rank,
                    match_mode: mode.to_string(),
                })
            },
        )?;
        rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
    };

    let hits = run_query(&and_expr, "EXACT")?;
    if !hits.is_empty() || token_count < 2 {
        return Ok(hits);
    }

    let Some((or_expr, _)) = build_research_fts_query(trimmed, true) else {
        return Ok(Vec::new());
    };
    run_query(&or_expr, "BROAD")
}

// =============================================================================
// Links & Pinning
// =============================================================================

pub fn link_research_note(
    db: &NovelDb,
    input: &LinkResearchNoteInput,
    now_ms: i64,
) -> Result<ResearchLinkRecord, DbError> {
    let target_kind = input.target_kind.trim().to_ascii_uppercase();
    if !ALLOWED_TARGET_KINDS.contains(&target_kind.as_str()) {
        return Err(DbError::InvalidArgument(format!(
            "invalid target_kind '{target_kind}', expected CHAPTER, BEAT, or ENTITY"
        )));
    }
    let note_exists: bool = db
        .conn()
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM research_notes WHERE id = ?1 AND deleted_at IS NULL)",
            params![input.note_id],
            |r| r.get(0),
        )?;
    if !note_exists {
        return Err(DbError::NotFound(format!(
            "research note '{}'",
            input.note_id
        )));
    }

    let id = Uuid::now_v7().to_string();
    let is_pinned = if input.is_pinned { 1_i64 } else { 0_i64 };
    db.conn().execute(
        "INSERT INTO research_links (
            id, note_id, project_id, target_kind, target_id, is_pinned, sort_order, note, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
         ON CONFLICT(note_id, target_kind, target_id) DO UPDATE SET
            is_pinned = excluded.is_pinned,
            sort_order = excluded.sort_order,
            note = excluded.note,
            updated_at = excluded.updated_at",
        params![
            id,
            input.note_id,
            input.project_id,
            target_kind,
            input.target_id,
            is_pinned,
            input.sort_order,
            input.note.trim(),
            now_ms
        ],
    )?;

    db.conn()
        .query_row(
            "SELECT id, note_id, project_id, target_kind, target_id, is_pinned, sort_order, note, created_at, updated_at
             FROM research_links
             WHERE note_id = ?1 AND target_kind = ?2 AND target_id = ?3",
            params![input.note_id, target_kind, input.target_id],
            |r| {
                Ok(ResearchLinkRecord {
                    id: r.get(0)?,
                    note_id: r.get(1)?,
                    project_id: r.get(2)?,
                    target_kind: r.get(3)?,
                    target_id: r.get(4)?,
                    is_pinned: r.get::<_, i64>(5)? != 0,
                    sort_order: r.get(6)?,
                    note: r.get(7)?,
                    created_at: r.get(8)?,
                    updated_at: r.get(9)?,
                })
            },
        )
        .map_err(DbError::from)
}

pub fn unlink_research_note(
    db: &NovelDb,
    note_id: &str,
    target_kind: &str,
    target_id: &str,
) -> Result<(), DbError> {
    let kind = target_kind.trim().to_ascii_uppercase();
    db.conn().execute(
        "DELETE FROM research_links WHERE note_id = ?1 AND target_kind = ?2 AND target_id = ?3",
        params![note_id, kind, target_id],
    )?;
    Ok(())
}

pub fn list_links_for_note(
    db: &NovelDb,
    note_id: &str,
) -> Result<Vec<ResearchLinkDetailRecord>, DbError> {
    let mut stmt = db.conn().prepare(
        "SELECT rl.id, rl.note_id, rl.project_id, rl.target_kind, rl.target_id,
                CASE rl.target_kind
                    WHEN 'CHAPTER' THEN ch.title
                    WHEN 'BEAT' THEN bt.title
                    WHEN 'ENTITY' THEN en.name
                    ELSE ''
                END AS target_title,
                rl.is_pinned, rl.sort_order, rl.note, rl.created_at, rl.updated_at
         FROM research_links rl
         LEFT JOIN chapters ch ON rl.target_kind = 'CHAPTER' AND ch.id = rl.target_id
         LEFT JOIN beats bt ON rl.target_kind = 'BEAT' AND bt.id = rl.target_id
         LEFT JOIN entities en ON rl.target_kind = 'ENTITY' AND en.id = rl.target_id
         WHERE rl.note_id = ?1
           AND (
               (rl.target_kind = 'CHAPTER' AND ch.id IS NOT NULL AND ch.deleted_at IS NULL)
               OR (rl.target_kind = 'BEAT' AND bt.id IS NOT NULL AND bt.deleted_at IS NULL)
               OR (rl.target_kind = 'ENTITY' AND en.id IS NOT NULL AND en.deleted_at IS NULL)
           )
         ORDER BY rl.is_pinned DESC, rl.sort_order ASC, rl.updated_at DESC",
    )?;
    let rows = stmt.query_map(params![note_id], |r| {
        Ok(ResearchLinkDetailRecord {
            id: r.get(0)?,
            note_id: r.get(1)?,
            project_id: r.get(2)?,
            target_kind: r.get(3)?,
            target_id: r.get(4)?,
            target_title: r.get(5)?,
            is_pinned: r.get::<_, i64>(6)? != 0,
            sort_order: r.get(7)?,
            note: r.get(8)?,
            created_at: r.get(9)?,
            updated_at: r.get(10)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

pub fn list_notes_for_target(
    db: &NovelDb,
    project_id: &str,
    target_kind: &str,
    target_id: &str,
) -> Result<Vec<LinkedResearchNoteRecord>, DbError> {
    let kind = target_kind.trim().to_ascii_uppercase();
    let sql = format!(
        "SELECT {NOTE_SELECT_COLS},
                rl.id, rl.note_id, rl.project_id, rl.target_kind, rl.target_id,
                rl.is_pinned, rl.sort_order, rl.note, rl.created_at, rl.updated_at
         FROM research_links rl
         JOIN research_notes rn ON rn.id = rl.note_id
         LEFT JOIN projects p ON p.id = rn.project_id
         LEFT JOIN chapters ch ON rl.target_kind = 'CHAPTER' AND ch.id = rl.target_id
         LEFT JOIN beats bt ON rl.target_kind = 'BEAT' AND bt.id = rl.target_id
         LEFT JOIN entities en ON rl.target_kind = 'ENTITY' AND en.id = rl.target_id
         WHERE rl.project_id = ?1
           AND rl.target_kind = ?2
           AND rl.target_id = ?3
           AND rn.deleted_at IS NULL
           AND (rn.scope = 'GLOBAL' OR json_extract(p.settings_json, '$.deleted_at') IS NULL)
           AND (
               (rl.target_kind = 'CHAPTER' AND ch.id IS NOT NULL AND ch.deleted_at IS NULL)
               OR (rl.target_kind = 'BEAT' AND bt.id IS NOT NULL AND bt.deleted_at IS NULL)
               OR (rl.target_kind = 'ENTITY' AND en.id IS NOT NULL AND en.deleted_at IS NULL)
           )
         ORDER BY rl.is_pinned DESC, rl.sort_order ASC, rn.updated_at DESC"
    );
    let mut stmt = db.conn().prepare(&sql)?;
    let rows = stmt.query_map(params![project_id, kind, target_id], |r| {
        let note = map_research_note(r)?;
        let link = ResearchLinkRecord {
            id: r.get(21)?,
            note_id: r.get(22)?,
            project_id: r.get(23)?,
            target_kind: r.get(24)?,
            target_id: r.get(25)?,
            is_pinned: r.get::<_, i64>(26)? != 0,
            sort_order: r.get(27)?,
            note: r.get(28)?,
            created_at: r.get(29)?,
            updated_at: r.get(30)?,
        };
        Ok(LinkedResearchNoteRecord {
            pin_source: link.target_kind.clone(),
            link,
            note,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

/// Returns pinned research notes for a Beat, ordered Beat-pinned > Chapter-pinned,
/// deduplicating notes pinned at both levels (keeping Beat entry).
pub fn list_pinned_research_for_beat(
    db: &NovelDb,
    project_id: &str,
    chapter_id: Option<&str>,
    beat_id: &str,
) -> Result<Vec<LinkedResearchNoteRecord>, DbError> {
    let chapter_filter = chapter_id.map(str::trim).filter(|s| !s.is_empty());
    let sql = format!(
        "SELECT {NOTE_SELECT_COLS},
                rl.id, rl.note_id, rl.project_id, rl.target_kind, rl.target_id,
                rl.is_pinned, rl.sort_order, rl.note, rl.created_at, rl.updated_at
         FROM research_links rl
         JOIN research_notes rn ON rn.id = rl.note_id
         LEFT JOIN projects p ON p.id = rn.project_id
         LEFT JOIN chapters ch ON rl.target_kind = 'CHAPTER' AND ch.id = rl.target_id
         LEFT JOIN beats bt ON rl.target_kind = 'BEAT' AND bt.id = rl.target_id
         WHERE rl.project_id = ?1
           AND rl.is_pinned = 1
           AND rn.deleted_at IS NULL
           AND (rn.scope = 'GLOBAL' OR json_extract(p.settings_json, '$.deleted_at') IS NULL)
           AND (
               (rl.target_kind = 'BEAT' AND rl.target_id = ?3 AND bt.id IS NOT NULL AND bt.deleted_at IS NULL)
               OR (?2 IS NOT NULL AND rl.target_kind = 'CHAPTER' AND rl.target_id = ?2 AND ch.id IS NOT NULL AND ch.deleted_at IS NULL)
           )
         ORDER BY
           CASE WHEN rl.target_kind = 'BEAT' THEN 0 ELSE 1 END ASC,
           rl.sort_order ASC,
           rn.updated_at DESC"
    );
    let mut stmt = db.conn().prepare(&sql)?;
    let rows = stmt.query_map(params![project_id, chapter_filter, beat_id], |r| {
        let note = map_research_note(r)?;
        let link = ResearchLinkRecord {
            id: r.get(21)?,
            note_id: r.get(22)?,
            project_id: r.get(23)?,
            target_kind: r.get(24)?,
            target_id: r.get(25)?,
            is_pinned: r.get::<_, i64>(26)? != 0,
            sort_order: r.get(27)?,
            note: r.get(28)?,
            created_at: r.get(29)?,
            updated_at: r.get(30)?,
        };
        Ok(LinkedResearchNoteRecord {
            pin_source: link.target_kind.clone(),
            link,
            note,
        })
    })?;

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for r in rows {
        let item = r?;
        if seen.insert(item.note.id.clone()) {
            out.push(item);
        }
    }
    Ok(out)
}

// =============================================================================
// Promote research note -> Bible entity (one-way copy + auto ENTITY link)
// =============================================================================

pub fn promote_research_to_entity(
    db: &mut NovelDb,
    note_id: &str,
    project_id: &str,
    entity_type: &str,
    now_ms: i64,
) -> Result<EntityRecord, DbError> {
    let etype = entity_type.trim().to_ascii_uppercase();
    if !ALLOWED_ENTITY_TYPES.contains(&etype.as_str()) {
        return Err(DbError::InvalidArgument(format!(
            "invalid entity_type '{etype}'"
        )));
    }
    let note = get_research_note(db, note_id)?
        .ok_or_else(|| DbError::NotFound(format!("research note '{note_id}'")))?;
    if note.deleted_at.is_some() {
        return Err(DbError::InvalidArgument(
            "cannot promote a deleted research note".to_string(),
        ));
    }

    let entity_id = Uuid::now_v7().to_string();
    let link_id = Uuid::now_v7().to_string();
    let hlc = make_hlc(now_ms);
    let summary = if !note.summary.trim().is_empty() {
        note.summary.clone()
    } else {
        note.body_md.chars().take(300).collect()
    };
    let base_attrs = serde_json::json!({
        "promoted_from_research_note_id": note.id,
        "source_kind": note.source_kind,
        "source_url": note.source_url,
    })
    .to_string();

    let tx = db.conn_mut().transaction()?;
    tx.execute(
        "INSERT INTO entities (
            id, project_id, entity_type, name, aliases_json, summary,
            base_attrs_json, tags_json, deleted_at, updated_hlc, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, '[]', ?5, ?6, ?7, NULL, ?8, ?9, ?9)",
        params![
            entity_id,
            project_id,
            etype,
            note.title,
            summary,
            base_attrs,
            note.tags_json,
            hlc,
            now_ms
        ],
    )?;
    tx.execute(
        "INSERT INTO research_links (
            id, note_id, project_id, target_kind, target_id, is_pinned, sort_order, note, created_at, updated_at
         ) VALUES (?1, ?2, ?3, 'ENTITY', ?4, 0, 0, '由资料卡转为设定条目', ?5, ?5)
         ON CONFLICT(note_id, target_kind, target_id) DO NOTHING",
        params![link_id, note.id, project_id, entity_id, now_ms],
    )?;
    tx.commit()?;

    Ok(EntityRecord {
        id: entity_id,
        project_id: project_id.to_string(),
        entity_type: etype,
        name: note.title,
        aliases_json: "[]".to_string(),
        summary,
        base_attrs_json: base_attrs,
        tags_json: note.tags_json,
        deleted_at: None,
        updated_hlc: hlc,
        created_at: now_ms,
        updated_at: now_ms,
    })
}
