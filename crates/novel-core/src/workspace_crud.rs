use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::canonical::{canonicalize, count_novel_words, sha256_hex};
use crate::crud::{fractional_key_between, EntityRecord, ForeshadowingRecord};
use crate::db::{DbError, NovelDb};

const ALLOWED_REVISION_SOURCES: [&str; 3] = ["AUTO_SNAPSHOT", "BEFORE_AI", "MANUAL"];

fn make_hlc(now_ms: i64) -> String {
    format!("{:016x}-0000-local", now_ms.max(0))
}

fn parse_settings_obj(raw: &str) -> Map<String, Value> {
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn extract_project_meta(settings_json: &str) -> (String, Option<i64>) {
    let map = parse_settings_obj(settings_json);
    let status = map
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("ACTIVE")
        .to_string();
    let deleted_at = map.get("deleted_at").and_then(|v| v.as_i64());
    (status, deleted_at)
}

fn merge_settings_json(
    existing: &str,
    incoming: Option<&str>,
    status: Option<&str>,
    deleted_at: Option<Option<i64>>,
) -> String {
    let mut map = parse_settings_obj(existing);
    if let Some(inc) = incoming {
        let incoming_map = parse_settings_obj(inc);
        for (k, v) in incoming_map {
            // Preserve existing status and deleted_at unless explicitly overridden by caller.
            if (k == "status" && map.contains_key("status") && status.is_none())
                || (k == "deleted_at" && map.contains_key("deleted_at") && deleted_at.is_none())
            {
                continue;
            }
            map.insert(k, v);
        }
    }
    if let Some(st) = status {
        map.insert("status".to_string(), Value::String(st.to_string()));
    }
    if let Some(del) = deleted_at {
        match del {
            Some(ts) => {
                map.insert("deleted_at".to_string(), Value::Number(ts.into()));
            }
            None => {
                map.remove("deleted_at");
            }
        }
    }
    Value::Object(map).to_string()
}

// =============================================================================
// DTOs
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceProjectRecord {
    pub id: String,
    pub title: String,
    pub description: String,
    pub genre: String,
    pub status: String,
    pub deleted_at: Option<i64>,
    pub schema_version: i64,
    pub compaction_epoch: i64,
    pub min_supported_hlc: Option<String>,
    pub last_applied_hlc: Option<String>,
    pub settings_json: String,
    pub total_word_count: i64,
    pub chapter_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceChapterRecord {
    pub id: String,
    pub project_id: String,
    pub parent_id: Option<String>,
    pub node_type: String,
    pub sort_key: String,
    pub title: String,
    pub summary: String,
    pub import_origin: String,
    pub is_pinned: bool,
    pub target_word_count: Option<i64>,
    pub word_count: i64,
    pub state_hash: Option<String>,
    pub deleted_at: Option<i64>,
    pub updated_hlc: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceBeatRecord {
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub sort_key: String,
    pub title: String,
    pub outline: String,
    pub content: String,
    pub content_hash: String,
    pub word_count: i64,
    pub continuity_mode: String,
    pub is_flashback: bool,
    pub pov_entity_id: Option<String>,
    pub location_entity_id: Option<String>,
    pub meta_status: String,
    pub content_status: String,
    pub review_status: String,
    pub settlement_status: String,
    pub dirty_flags: i64,
    pub is_pinned: bool,
    pub conflict_state: String,
    pub source_beat_id: Option<String>,
    pub deleted_at: Option<i64>,
    pub updated_hlc: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeatDraftRecord {
    pub beat_id: String,
    pub draft_content: String,
    pub draft_hash: String,
    pub base_beat_hash: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertEntityInput {
    pub id: Option<String>,
    pub project_id: String,
    pub entity_type: String,
    pub name: String,
    pub aliases_json: Option<String>,
    pub summary: String,
    pub base_attrs_json: Option<String>,
    pub tags_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertForeshadowingInput {
    pub id: Option<String>,
    pub project_id: String,
    pub title: String,
    pub description: String,
    pub planted_chapter_id: Option<String>,
    pub planted_beat_id: Option<String>,
    pub target_chapter_id: Option<String>,
    pub resolved_chapter_id: Option<String>,
    pub resolved_beat_id: Option<String>,
    pub entity_ids_json: Option<String>,
    pub status: Option<String>,
    pub suppress_reason: Option<String>,
    pub priority: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeatRevisionRecord {
    pub id: String,
    pub beat_id: String,
    pub source_kind: String,
    pub label: Option<String>,
    pub content: String,
    pub word_count: i64,
    pub content_hash: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DailyWordStatRecord {
    pub project_id: String,
    pub stat_date: String,
    pub net_words_delta: i64,
    pub gross_words_added: i64,
    pub writing_seconds: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewHunkRecord {
    pub id: String,
    pub project_id: String,
    pub beat_id: String,
    pub base_hash: String,
    pub start_cp: i64,
    pub end_cp: i64,
    pub old_text_hash: String,
    pub prefix_ctx: String,
    pub suffix_ctx: String,
    pub old_text: String,
    pub new_text: String,
    pub guard_flags: String,
    pub hunk_status: String,
    pub deleted_at: Option<i64>,
    pub updated_hlc: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LintIssueRecord {
    pub id: String,
    pub project_id: String,
    pub chapter_id: Option<String>,
    pub beat_id: Option<String>,
    pub rule_code: String,
    pub severity: String,
    pub message: String,
    pub evidence_beat_id: Option<String>,
    pub evidence_start_cp: Option<i64>,
    pub evidence_end_cp: Option<i64>,
    pub evidence_hash: Option<String>,
    pub evidence_json: String,
    pub status: String,
    pub suppress_reason: Option<String>,
    pub detector_kind: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageRoleBucket {
    pub task_role: String,
    pub call_count: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cached_tokens: i64,
    pub cost_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageSummary {
    pub project_id: String,
    pub days: usize,
    pub total_calls: i64,
    pub total_input_tokens: i64,
    pub total_output_tokens: i64,
    pub total_cached_tokens: i64,
    pub total_cost_usd: f64,
    pub by_role: Vec<UsageRoleBucket>,
}

// =============================================================================
// Row mappers
// =============================================================================

fn map_ws_project(r: &Row<'_>) -> rusqlite::Result<WorkspaceProjectRecord> {
    let settings_json: String = r.get(6)?;
    let (status, deleted_at) = extract_project_meta(&settings_json);
    Ok(WorkspaceProjectRecord {
        id: r.get(0)?,
        title: r.get(1)?,
        description: r.get(2)?,
        genre: r.get(3)?,
        status,
        deleted_at,
        schema_version: r.get(4)?,
        compaction_epoch: r.get(5)?,
        min_supported_hlc: r.get(7)?,
        last_applied_hlc: r.get(8)?,
        settings_json,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
        total_word_count: r.get(11)?,
        chapter_count: r.get(12)?,
    })
}

fn map_ws_chapter(r: &Row<'_>) -> rusqlite::Result<WorkspaceChapterRecord> {
    Ok(WorkspaceChapterRecord {
        id: r.get(0)?,
        project_id: r.get(1)?,
        parent_id: r.get(2)?,
        node_type: r.get(3)?,
        sort_key: r.get(4)?,
        title: r.get(5)?,
        summary: r.get(6)?,
        import_origin: r.get(7)?,
        is_pinned: r.get::<_, i64>(8)? != 0,
        target_word_count: r.get(9)?,
        state_hash: r.get(10)?,
        deleted_at: r.get(11)?,
        updated_hlc: r.get(12)?,
        created_at: r.get(13)?,
        updated_at: r.get(14)?,
        word_count: r.get(15)?,
    })
}

fn map_ws_beat(r: &Row<'_>) -> rusqlite::Result<WorkspaceBeatRecord> {
    Ok(WorkspaceBeatRecord {
        id: r.get(0)?,
        project_id: r.get(1)?,
        chapter_id: r.get(2)?,
        sort_key: r.get(3)?,
        title: r.get(4)?,
        outline: r.get(5)?,
        content: r.get(6)?,
        content_hash: r.get(7)?,
        word_count: r.get(8)?,
        continuity_mode: r.get(9)?,
        is_flashback: r.get::<_, i64>(10)? != 0,
        pov_entity_id: r.get(11)?,
        location_entity_id: r.get(12)?,
        meta_status: r.get(13)?,
        content_status: r.get(14)?,
        review_status: r.get(15)?,
        settlement_status: r.get(16)?,
        dirty_flags: r.get(17)?,
        is_pinned: r.get::<_, i64>(18)? != 0,
        conflict_state: r.get(19)?,
        source_beat_id: r.get(20)?,
        deleted_at: r.get(21)?,
        updated_hlc: r.get(22)?,
        created_at: r.get(23)?,
        updated_at: r.get(24)?,
    })
}

fn map_entity_row(r: &Row<'_>) -> rusqlite::Result<EntityRecord> {
    Ok(EntityRecord {
        id: r.get(0)?,
        project_id: r.get(1)?,
        entity_type: r.get(2)?,
        name: r.get(3)?,
        aliases_json: r.get(4)?,
        summary: r.get(5)?,
        base_attrs_json: r.get(6)?,
        tags_json: r.get(7)?,
        deleted_at: r.get(8)?,
        updated_hlc: r.get(9)?,
        created_at: r.get(10)?,
        updated_at: r.get(11)?,
    })
}

fn map_foreshadowing_row(r: &Row<'_>) -> rusqlite::Result<ForeshadowingRecord> {
    Ok(ForeshadowingRecord {
        id: r.get(0)?,
        project_id: r.get(1)?,
        title: r.get(2)?,
        description: r.get(3)?,
        planted_chapter_id: r.get(4)?,
        planted_beat_id: r.get(5)?,
        target_chapter_id: r.get(6)?,
        resolved_chapter_id: r.get(7)?,
        resolved_beat_id: r.get(8)?,
        entity_ids_json: r.get(9)?,
        evidence_beat_id: r.get(10)?,
        evidence_start_cp: r.get(11)?,
        evidence_end_cp: r.get(12)?,
        evidence_hash: r.get(13)?,
        status: r.get(14)?,
        suppress_reason: r.get(15)?,
        priority: r.get(16)?,
        deleted_at: r.get(17)?,
        updated_hlc: r.get(18)?,
        created_at: r.get(19)?,
        updated_at: r.get(20)?,
    })
}

// =============================================================================
// 1. Projects (`projects`) — status / deleted_at persisted inside settings_json
// =============================================================================

fn get_ws_project(db: &NovelDb, project_id: &str) -> Result<Option<WorkspaceProjectRecord>, DbError> {
    Ok(db
        .conn()
        .query_row(
            "SELECT p.id, p.title, p.description, p.genre, p.schema_version, p.compaction_epoch,
                    p.settings_json, p.min_supported_hlc, p.last_applied_hlc, p.created_at, p.updated_at,
                    COALESCE((SELECT SUM(b.word_count) FROM v_active_beats b WHERE b.project_id = p.id), 0),
                    (SELECT COUNT(*) FROM chapters c WHERE c.project_id = p.id AND c.node_type = 'CHAPTER' AND c.deleted_at IS NULL)
             FROM projects p
             WHERE p.id = ?1",
            params![project_id],
            map_ws_project,
        )
        .optional()?)
}

pub fn list_projects(
    db: &NovelDb,
    include_deleted: bool,
) -> Result<Vec<WorkspaceProjectRecord>, DbError> {
    let mut stmt = db.conn().prepare(
        "SELECT p.id, p.title, p.description, p.genre, p.schema_version, p.compaction_epoch,
                p.settings_json, p.min_supported_hlc, p.last_applied_hlc, p.created_at, p.updated_at,
                COALESCE((SELECT SUM(b.word_count) FROM v_active_beats b WHERE b.project_id = p.id), 0),
                (SELECT COUNT(*) FROM chapters c WHERE c.project_id = p.id AND c.node_type = 'CHAPTER' AND c.deleted_at IS NULL)
         FROM projects p
         ORDER BY p.updated_at DESC",
    )?;
    let rows = stmt.query_map([], map_ws_project)?;
    let mut out = Vec::new();
    for r in rows {
        let rec = r?;
        if include_deleted || rec.deleted_at.is_none() {
            out.push(rec);
        }
    }
    Ok(out)
}

pub fn create_project(
    db: &mut NovelDb,
    title: &str,
    genre: &str,
    description: &str,
    settings_json: Option<&str>,
    init_first_chapter: bool,
    now_ms: i64,
) -> Result<WorkspaceProjectRecord, DbError> {
    let id = Uuid::now_v7().to_string();
    let merged = merge_settings_json("{}", settings_json, Some("ACTIVE"), Some(None));
    let hlc = make_hlc(now_ms);
    let tx = db.conn_mut().transaction()?;
    tx.execute(
        "INSERT INTO projects (id, title, description, genre, settings_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
        params![id, title, description, genre, merged, now_ms],
    )?;
    if init_first_chapter {
        let vol_id = Uuid::now_v7().to_string();
        let ch_id = Uuid::now_v7().to_string();
        let beat_id = Uuid::now_v7().to_string();
        let empty_canon = canonicalize("");
        let empty_hash = sha256_hex(&empty_canon);
        tx.execute(
            "INSERT INTO chapters (id, project_id, parent_id, node_type, sort_key, title, summary, import_origin, is_pinned, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, NULL, 'VOLUME', 'n', '第一卷', '', 'NATIVE', 0, ?3, ?4, ?4)",
            params![vol_id, id, hlc, now_ms],
        )?;
        tx.execute(
            "INSERT INTO chapters (id, project_id, parent_id, node_type, sort_key, title, summary, import_origin, is_pinned, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'CHAPTER', 'n', '第 1 章', '', 'NATIVE', 0, ?4, ?5, ?5)",
            params![ch_id, id, vol_id, hlc, now_ms],
        )?;
        tx.execute(
            "INSERT INTO beats (id, project_id, chapter_id, sort_key, title, outline, content, content_hash, word_count, continuity_mode, is_flashback, dirty_flags, updated_hlc, created_at, updated_at)
             VALUES (?1, ?2, ?3, 'n', '开篇', '', ?4, ?5, 0, 'CONTINUE_SCENE', 0, 8, ?6, ?7, ?7)",
            params![beat_id, id, ch_id, empty_canon, empty_hash, hlc, now_ms],
        )?;
    }
    tx.commit()?;
    get_ws_project(db, &id)?.ok_or_else(|| DbError::NotFound(id))
}

#[allow(clippy::too_many_arguments)]
pub fn update_project(
    db: &NovelDb,
    project_id: &str,
    title: Option<&str>,
    genre: Option<&str>,
    description: Option<&str>,
    status: Option<&str>,
    settings_json: Option<&str>,
    now_ms: i64,
) -> Result<WorkspaceProjectRecord, DbError> {
    let existing = get_ws_project(db, project_id)?
        .ok_or_else(|| DbError::NotFound(project_id.to_string()))?;
    let next_title = title.unwrap_or(&existing.title);
    let next_genre = genre.unwrap_or(&existing.genre);
    let next_desc = description.unwrap_or(&existing.description);
    let next_settings = merge_settings_json(&existing.settings_json, settings_json, status, None);
    db.conn().execute(
        "UPDATE projects
         SET title = ?1, genre = ?2, description = ?3, settings_json = ?4, updated_at = ?5
         WHERE id = ?6",
        params![next_title, next_genre, next_desc, next_settings, now_ms, project_id],
    )?;
    get_ws_project(db, project_id)?.ok_or_else(|| DbError::NotFound(project_id.to_string()))
}

pub fn soft_delete_project(db: &NovelDb, project_id: &str, now_ms: i64) -> Result<(), DbError> {
    let existing = get_ws_project(db, project_id)?
        .ok_or_else(|| DbError::NotFound(project_id.to_string()))?;
    let next_settings =
        merge_settings_json(&existing.settings_json, None, Some("TRASHED"), Some(Some(now_ms)));
    db.conn().execute(
        "UPDATE projects SET settings_json = ?1, updated_at = ?2 WHERE id = ?3",
        params![next_settings, now_ms, project_id],
    )?;
    Ok(())
}

pub fn restore_project(db: &NovelDb, project_id: &str, now_ms: i64) -> Result<(), DbError> {
    let existing = get_ws_project(db, project_id)?
        .ok_or_else(|| DbError::NotFound(project_id.to_string()))?;
    let next_settings =
        merge_settings_json(&existing.settings_json, None, Some("ACTIVE"), Some(None));
    db.conn().execute(
        "UPDATE projects SET settings_json = ?1, updated_at = ?2 WHERE id = ?3",
        params![next_settings, now_ms, project_id],
    )?;
    Ok(())
}

pub fn hard_delete_project(db: &mut NovelDb, project_id: &str) -> Result<(), DbError> {
    let tx = db.conn_mut().transaction()?;
    tx.execute(
        "DELETE FROM research_notes_fts WHERE project_id = ?1",
        params![project_id],
    )?;
    let deleted = tx.execute("DELETE FROM projects WHERE id = ?1", params![project_id])?;
    if deleted == 0 {
        return Err(DbError::NotFound(project_id.to_string()));
    }
    tx.commit()?;
    Ok(())
}

// =============================================================================
// 2. Volumes / Chapters (`chapters`)
// =============================================================================

fn get_ws_chapter(db: &NovelDb, chapter_id: &str) -> Result<Option<WorkspaceChapterRecord>, DbError> {
    Ok(db
        .conn()
        .query_row(
            "SELECT c.id, c.project_id, c.parent_id, c.node_type, c.sort_key, c.title, c.summary,
                    c.import_origin, c.is_pinned, c.target_word_count, c.state_hash, c.deleted_at,
                    c.updated_hlc, c.created_at, c.updated_at,
                    COALESCE((SELECT SUM(b.word_count) FROM v_active_beats b WHERE b.chapter_id = c.id), 0)
             FROM chapters c
             WHERE c.id = ?1",
            params![chapter_id],
            map_ws_chapter,
        )
        .optional()?)
}

pub fn list_chapters(
    db: &NovelDb,
    project_id: &str,
    include_deleted: bool,
) -> Result<Vec<WorkspaceChapterRecord>, DbError> {
    let sql = if include_deleted {
        "SELECT c.id, c.project_id, c.parent_id, c.node_type, c.sort_key, c.title, c.summary,
                c.import_origin, c.is_pinned, c.target_word_count, c.state_hash, c.deleted_at,
                c.updated_hlc, c.created_at, c.updated_at,
                COALESCE((SELECT SUM(b.word_count) FROM v_active_beats b WHERE b.chapter_id = c.id), 0)
         FROM chapters c
         WHERE c.project_id = ?1
         ORDER BY c.sort_key ASC"
    } else {
        "SELECT c.id, c.project_id, c.parent_id, c.node_type, c.sort_key, c.title, c.summary,
                c.import_origin, c.is_pinned, c.target_word_count, c.state_hash, c.deleted_at,
                c.updated_hlc, c.created_at, c.updated_at,
                COALESCE((SELECT SUM(b.word_count) FROM v_active_beats b WHERE b.chapter_id = c.id), 0)
         FROM chapters c
         WHERE c.project_id = ?1 AND c.deleted_at IS NULL
         ORDER BY c.sort_key ASC"
    };
    let mut stmt = db.conn().prepare(sql)?;
    let rows = stmt.query_map(params![project_id], map_ws_chapter)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

#[allow(clippy::too_many_arguments)]
pub fn create_chapter(
    db: &NovelDb,
    project_id: &str,
    parent_id: Option<&str>,
    node_type: &str,
    title: &str,
    sort_key: Option<&str>,
    target_word_count: Option<i64>,
    now_ms: i64,
) -> Result<WorkspaceChapterRecord, DbError> {
    if node_type != "VOLUME" && node_type != "CHAPTER" {
        return Err(DbError::InvalidArgument(format!(
            "invalid node_type '{node_type}', expected VOLUME or CHAPTER"
        )));
    }
    let next_key = match sort_key {
        Some(k) => k.to_string(),
        None => {
            let last: Option<String> = db
                .conn()
                .query_row(
                    "SELECT sort_key FROM chapters
                     WHERE project_id = ?1 AND deleted_at IS NULL
                     ORDER BY sort_key DESC LIMIT 1",
                    params![project_id],
                    |r| r.get(0),
                )
                .optional()?;
            fractional_key_between(last.as_deref(), None)?
        }
    };
    let id = Uuid::now_v7().to_string();
    let hlc = make_hlc(now_ms);
    db.conn().execute(
        "INSERT INTO chapters (
            id, project_id, parent_id, node_type, sort_key, title, summary,
            import_origin, is_pinned, target_word_count, updated_hlc, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', 'NATIVE', 0, ?7, ?8, ?9, ?9)",
        params![
            id,
            project_id,
            parent_id,
            node_type,
            next_key,
            title,
            target_word_count,
            hlc,
            now_ms
        ],
    )?;
    get_ws_chapter(db, &id)?.ok_or_else(|| DbError::NotFound(id))
}

pub fn update_chapter(
    db: &NovelDb,
    chapter_id: &str,
    title: Option<&str>,
    target_word_count: Option<i64>,
    now_ms: i64,
) -> Result<WorkspaceChapterRecord, DbError> {
    let existing = get_ws_chapter(db, chapter_id)?
        .ok_or_else(|| DbError::NotFound(chapter_id.to_string()))?;
    let next_title = title.unwrap_or(&existing.title);
    let next_target = match target_word_count {
        Some(0) => None,
        Some(v) => Some(v),
        None => existing.target_word_count,
    };
    let hlc = make_hlc(now_ms);
    db.conn().execute(
        "UPDATE chapters
         SET title = ?1, target_word_count = ?2, updated_hlc = ?3, updated_at = ?4
         WHERE id = ?5",
        params![next_title, next_target, hlc, now_ms, chapter_id],
    )?;
    get_ws_chapter(db, chapter_id)?.ok_or_else(|| DbError::NotFound(chapter_id.to_string()))
}

pub fn reorder_chapter(
    db: &NovelDb,
    chapter_id: &str,
    new_parent_id: Option<&str>,
    new_sort_key: &str,
    now_ms: i64,
) -> Result<(), DbError> {
    let hlc = make_hlc(now_ms);
    let updated = db.conn().execute(
        "UPDATE chapters
         SET parent_id = ?1, sort_key = ?2, updated_hlc = ?3, updated_at = ?4
         WHERE id = ?5 AND deleted_at IS NULL",
        params![new_parent_id, new_sort_key, hlc, now_ms, chapter_id],
    )?;
    if updated == 0 {
        return Err(DbError::NotFound(chapter_id.to_string()));
    }
    Ok(())
}

pub fn soft_delete_chapter(db: &mut NovelDb, chapter_id: &str, now_ms: i64) -> Result<(), DbError> {
    let hlc = make_hlc(now_ms);
    let tx = db.conn_mut().transaction()?;
    let updated = tx.execute(
        "UPDATE chapters SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
        params![now_ms, hlc, chapter_id],
    )?;
    if updated == 0 {
        return Err(DbError::NotFound(chapter_id.to_string()));
    }
    let beat_ids: Vec<String> = {
        let mut stmt = tx.prepare(
            "SELECT id FROM beats WHERE chapter_id = ?1 AND deleted_at IS NULL",
        )?;
        let rows = stmt.query_map(params![chapter_id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    tx.execute(
        "UPDATE beats SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1
         WHERE chapter_id = ?3 AND deleted_at IS NULL",
        params![now_ms, hlc, chapter_id],
    )?;
    for bid in &beat_ids {
        tx.execute("DELETE FROM beat_drafts WHERE beat_id = ?1", params![bid])?;
        tx.execute(
            "UPDATE review_hunks SET hunk_status = 'DISCARDED', updated_hlc = ?1 WHERE beat_id = ?2",
            params![hlc, bid],
        )?;
        tx.execute(
            "UPDATE lint_issues SET status = 'RESOLVED_BY_DELETE', updated_hlc = ?1, updated_at = ?2 WHERE beat_id = ?3",
            params![hlc, now_ms, bid],
        )?;
        tx.execute(
            "UPDATE state_events SET commit_status = 'SKIPPED' WHERE beat_id = ?1 AND commit_status IN ('PROPOSED','STAGING','COMMITTED')",
            params![bid],
        )?;
        crate::fts::delete_beat_fts_conn(&tx, bid)?;
    }
    tx.commit()?;
    Ok(())
}

pub fn restore_chapter(db: &mut NovelDb, chapter_id: &str, now_ms: i64) -> Result<(), DbError> {
    let hlc = make_hlc(now_ms);
    let tx = db.conn_mut().transaction()?;
    let (project_id, chapter_deleted_at): (String, Option<i64>) = tx
        .query_row(
            "SELECT project_id, deleted_at FROM chapters WHERE id = ?1",
            params![chapter_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| DbError::NotFound(chapter_id.to_string()))?;
    tx.execute(
        "UPDATE chapters SET deleted_at = NULL, updated_hlc = ?1, updated_at = ?2 WHERE id = ?3",
        params![hlc, now_ms, chapter_id],
    )?;
    if let Some(ch_del_ts) = chapter_deleted_at {
        let restored_ids: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT id FROM beats
                 WHERE chapter_id = ?1
                   AND deleted_at = ?2
                   AND conflict_state != 'CONFLICT_COPY'",
            )?;
            let rows = stmt.query_map(params![chapter_id, ch_del_ts], |r| r.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        tx.execute(
            "UPDATE beats SET deleted_at = NULL, updated_hlc = ?1, updated_at = ?2
             WHERE chapter_id = ?3
               AND deleted_at = ?4
               AND conflict_state != 'CONFLICT_COPY'",
            params![hlc, now_ms, chapter_id, ch_del_ts],
        )?;
        for bid in &restored_ids {
            crate::fts::update_beat_fts_conn(&tx, &project_id, bid)?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn toggle_chapter_pin(
    db: &NovelDb,
    chapter_id: &str,
    is_pinned: bool,
    now_ms: i64,
) -> Result<(), DbError> {
    let hlc = make_hlc(now_ms);
    let updated = db.conn().execute(
        "UPDATE chapters SET is_pinned = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
        params![if is_pinned { 1_i64 } else { 0_i64 }, hlc, now_ms, chapter_id],
    )?;
    if updated == 0 {
        return Err(DbError::NotFound(chapter_id.to_string()));
    }
    Ok(())
}

// =============================================================================
// 3. Beats & Drafts (`beats`, `beat_drafts`)
// =============================================================================

fn get_ws_beat(db: &NovelDb, beat_id: &str) -> Result<Option<WorkspaceBeatRecord>, DbError> {
    Ok(db
        .conn()
        .query_row(
            "SELECT id, project_id, chapter_id, sort_key, title, outline, content,
                    content_hash, word_count, continuity_mode, is_flashback,
                    pov_entity_id, location_entity_id,
                    meta_status, content_status, review_status, settlement_status,
                    dirty_flags, is_pinned, conflict_state, source_beat_id,
                    deleted_at, updated_hlc, created_at, updated_at
             FROM beats WHERE id = ?1",
            params![beat_id],
            map_ws_beat,
        )
        .optional()?)
}

pub fn list_beats_by_chapter(
    db: &NovelDb,
    chapter_id: &str,
) -> Result<Vec<WorkspaceBeatRecord>, DbError> {
    let mut stmt = db.conn().prepare(
        "SELECT id, project_id, chapter_id, sort_key, title, outline, content,
                content_hash, word_count, continuity_mode, is_flashback,
                pov_entity_id, location_entity_id,
                meta_status, content_status, review_status, settlement_status,
                dirty_flags, is_pinned, conflict_state, source_beat_id,
                deleted_at, updated_hlc, created_at, updated_at
         FROM v_active_beats
         WHERE chapter_id = ?1
         ORDER BY sort_key ASC",
    )?;
    let rows = stmt.query_map(params![chapter_id], map_ws_beat)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

/// Batch fetch all active beats across all non-deleted chapters in a project,
/// ordered by chapter `sort_key` then beat `sort_key` (eliminates N+1 IPC loading).
pub fn list_all_project_beats(
    db: &NovelDb,
    project_id: &str,
) -> Result<Vec<WorkspaceBeatRecord>, DbError> {
    let mut stmt = db.conn().prepare(
        "SELECT b.id, b.project_id, b.chapter_id, b.sort_key, b.title, b.outline, b.content,
                b.content_hash, b.word_count, b.continuity_mode, b.is_flashback,
                b.pov_entity_id, b.location_entity_id,
                b.meta_status, b.content_status, b.review_status, b.settlement_status,
                b.dirty_flags, b.is_pinned, b.conflict_state, b.source_beat_id,
                b.deleted_at, b.updated_hlc, b.created_at, b.updated_at
         FROM v_active_beats b
         JOIN chapters c ON c.id = b.chapter_id
         WHERE b.project_id = ?1
           AND c.deleted_at IS NULL
         ORDER BY c.sort_key ASC, b.sort_key ASC",
    )?;
    let rows = stmt.query_map(params![project_id], map_ws_beat)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

#[allow(clippy::too_many_arguments)]
pub fn create_beat(
    db: &NovelDb,
    chapter_id: &str,
    title: &str,
    outline: &str,
    sort_key: Option<&str>,
    continuity_mode: Option<&str>,
    is_flashback: bool,
    now_ms: i64,
) -> Result<WorkspaceBeatRecord, DbError> {
    let project_id: String = db
        .conn()
        .query_row(
            "SELECT project_id FROM chapters WHERE id = ?1",
            params![chapter_id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| DbError::NotFound(chapter_id.to_string()))?;

    let next_key = match sort_key {
        Some(k) => k.to_string(),
        None => {
            let last: Option<String> = db
                .conn()
                .query_row(
                    "SELECT sort_key FROM v_active_beats WHERE chapter_id = ?1 ORDER BY sort_key DESC LIMIT 1",
                    params![chapter_id],
                    |r| r.get(0),
                )
                .optional()?;
            fractional_key_between(last.as_deref(), None)?
        }
    };
    let id = Uuid::now_v7().to_string();
    let empty_canon = canonicalize("");
    let empty_hash = sha256_hex(&empty_canon);
    let mode = continuity_mode.unwrap_or("CONTINUE_SCENE");
    let hlc = make_hlc(now_ms);
    db.conn().execute(
        "INSERT INTO beats (
            id, project_id, chapter_id, sort_key, title, outline,
            content, content_hash, word_count, continuity_mode, is_flashback,
            is_pinned, dirty_flags, updated_hlc, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9, ?10, 0, 8, ?11, ?12, ?12)",
        params![
            id,
            project_id,
            chapter_id,
            next_key,
            title,
            outline,
            empty_canon,
            empty_hash,
            mode,
            if is_flashback { 1_i64 } else { 0_i64 },
            hlc,
            now_ms
        ],
    )?;
    crate::fts::update_beat_fts(db, &project_id, &id)?;
    get_ws_beat(db, &id)?.ok_or_else(|| DbError::NotFound(id))
}

/// Update Beat metadata, including physical `pov_entity_id` and `location_entity_id` columns.
/// Passing `Some("")` clears the corresponding entity link to `NULL`.
#[allow(clippy::too_many_arguments)]
pub fn update_beat_meta(
    db: &NovelDb,
    beat_id: &str,
    title: Option<&str>,
    outline: Option<&str>,
    pov_entity_id: Option<&str>,
    location_entity_id: Option<&str>,
    continuity_mode: Option<&str>,
    is_flashback: Option<bool>,
    now_ms: i64,
) -> Result<WorkspaceBeatRecord, DbError> {
    let existing =
        get_ws_beat(db, beat_id)?.ok_or_else(|| DbError::NotFound(beat_id.to_string()))?;
    let next_title = title.unwrap_or(&existing.title);
    let next_outline = outline.unwrap_or(&existing.outline);
    let next_pov: Option<String> = match pov_entity_id {
        Some("") => None,
        Some(v) => Some(v.to_string()),
        None => existing.pov_entity_id.clone(),
    };
    let next_location: Option<String> = match location_entity_id {
        Some("") => None,
        Some(v) => Some(v.to_string()),
        None => existing.location_entity_id.clone(),
    };
    let next_mode = continuity_mode.unwrap_or(&existing.continuity_mode);
    let next_flashback = is_flashback.unwrap_or(existing.is_flashback);
    let hlc = make_hlc(now_ms);
    db.conn().execute(
        "UPDATE beats
         SET title = ?1, outline = ?2, pov_entity_id = ?3, location_entity_id = ?4,
             continuity_mode = ?5, is_flashback = ?6,
             updated_hlc = ?7, updated_at = ?8
         WHERE id = ?9",
        params![
            next_title,
            next_outline,
            next_pov,
            next_location,
            next_mode,
            if next_flashback { 1_i64 } else { 0_i64 },
            hlc,
            now_ms,
            beat_id
        ],
    )?;
    get_ws_beat(db, beat_id)?.ok_or_else(|| DbError::NotFound(beat_id.to_string()))
}

pub fn reorder_beat(
    db: &NovelDb,
    beat_id: &str,
    new_chapter_id: Option<&str>,
    new_sort_key: &str,
    now_ms: i64,
) -> Result<(), DbError> {
    let existing =
        get_ws_beat(db, beat_id)?.ok_or_else(|| DbError::NotFound(beat_id.to_string()))?;
    let next_chapter = new_chapter_id.unwrap_or(&existing.chapter_id);
    let hlc = make_hlc(now_ms);
    db.conn().execute(
        "UPDATE beats
         SET chapter_id = ?1, sort_key = ?2, updated_hlc = ?3, updated_at = ?4
         WHERE id = ?5 AND deleted_at IS NULL",
        params![next_chapter, new_sort_key, hlc, now_ms, beat_id],
    )?;
    Ok(())
}

pub fn get_beat_draft(db: &NovelDb, beat_id: &str) -> Result<Option<BeatDraftRecord>, DbError> {
    Ok(db
        .conn()
        .query_row(
            "SELECT beat_id, draft_content, draft_hash, base_beat_hash, updated_at
             FROM beat_drafts WHERE beat_id = ?1",
            params![beat_id],
            |r| {
                Ok(BeatDraftRecord {
                    beat_id: r.get(0)?,
                    draft_content: r.get(1)?,
                    draft_hash: r.get(2)?,
                    base_beat_hash: r.get(3)?,
                    updated_at: r.get(4)?,
                })
            },
        )
        .optional()?)
}

pub fn discard_beat_draft(db: &NovelDb, beat_id: &str) -> Result<(), DbError> {
    db.conn()
        .execute("DELETE FROM beat_drafts WHERE beat_id = ?1", params![beat_id])?;
    Ok(())
}

// =============================================================================
// 4. Entities (`entities`) & Foreshadowings (`foreshadowings`)
// =============================================================================

pub fn list_entities(db: &NovelDb, project_id: &str) -> Result<Vec<EntityRecord>, DbError> {
    let mut stmt = db.conn().prepare(
        "SELECT id, project_id, entity_type, name, aliases_json, summary,
                base_attrs_json, tags_json, deleted_at, updated_hlc, created_at, updated_at
         FROM entities
         WHERE project_id = ?1 AND deleted_at IS NULL
         ORDER BY entity_type ASC, name ASC",
    )?;
    let rows = stmt.query_map(params![project_id], map_entity_row)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

pub fn upsert_entity(
    db: &NovelDb,
    input: &UpsertEntityInput,
    now_ms: i64,
) -> Result<EntityRecord, DbError> {
    let id = input
        .id
        .clone()
        .unwrap_or_else(|| Uuid::now_v7().to_string());
    let aliases = input.aliases_json.as_deref().unwrap_or("[]");
    let base_attrs = input.base_attrs_json.as_deref().unwrap_or("{}");
    let tags = input.tags_json.as_deref().unwrap_or("[]");
    let hlc = make_hlc(now_ms);
    db.conn().execute(
        "INSERT INTO entities (
            id, project_id, entity_type, name, aliases_json, summary,
            base_attrs_json, tags_json, deleted_at, updated_hlc, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, ?10)
        ON CONFLICT(id) DO UPDATE SET
            entity_type = excluded.entity_type,
            name = excluded.name,
            aliases_json = excluded.aliases_json,
            summary = excluded.summary,
            base_attrs_json = excluded.base_attrs_json,
            tags_json = excluded.tags_json,
            deleted_at = NULL,
            updated_hlc = excluded.updated_hlc,
            updated_at = excluded.updated_at",
        params![
            id,
            input.project_id,
            input.entity_type,
            input.name,
            aliases,
            input.summary,
            base_attrs,
            tags,
            hlc,
            now_ms
        ],
    )?;
    db.conn()
        .query_row(
            "SELECT id, project_id, entity_type, name, aliases_json, summary,
                    base_attrs_json, tags_json, deleted_at, updated_hlc, created_at, updated_at
             FROM entities WHERE id = ?1",
            params![id],
            map_entity_row,
        )
        .map_err(DbError::from)
}

pub fn delete_entity(db: &NovelDb, entity_id: &str, now_ms: i64) -> Result<(), DbError> {
    let hlc = make_hlc(now_ms);
    let updated = db.conn().execute(
        "UPDATE entities SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
        params![now_ms, hlc, entity_id],
    )?;
    if updated == 0 {
        return Err(DbError::NotFound(entity_id.to_string()));
    }
    Ok(())
}

pub fn list_foreshadowings(
    db: &NovelDb,
    project_id: &str,
) -> Result<Vec<ForeshadowingRecord>, DbError> {
    let mut stmt = db.conn().prepare(
        "SELECT id, project_id, title, description, planted_chapter_id, planted_beat_id,
                target_chapter_id, resolved_chapter_id, resolved_beat_id, entity_ids_json,
                evidence_beat_id, evidence_start_cp, evidence_end_cp, evidence_hash,
                status, suppress_reason, priority, deleted_at, updated_hlc, created_at, updated_at
         FROM foreshadowings
         WHERE project_id = ?1 AND deleted_at IS NULL
         ORDER BY priority ASC, updated_at DESC",
    )?;
    let rows = stmt.query_map(params![project_id], map_foreshadowing_row)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

pub fn upsert_foreshadowing(
    db: &NovelDb,
    input: &UpsertForeshadowingInput,
    now_ms: i64,
) -> Result<ForeshadowingRecord, DbError> {
    let id = input
        .id
        .clone()
        .unwrap_or_else(|| Uuid::now_v7().to_string());
    let entity_ids = input.entity_ids_json.as_deref().unwrap_or("[]");
    let status = input.status.as_deref().unwrap_or("OPEN");
    let priority = input.priority.unwrap_or(2).clamp(1, 5);
    let hlc = make_hlc(now_ms);
    db.conn().execute(
        "INSERT INTO foreshadowings (
            id, project_id, title, description, planted_chapter_id, planted_beat_id,
            target_chapter_id, resolved_chapter_id, resolved_beat_id, entity_ids_json,
            status, suppress_reason, priority, deleted_at, updated_hlc, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, NULL, ?14, ?15, ?15)
        ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            description = excluded.description,
            planted_chapter_id = excluded.planted_chapter_id,
            planted_beat_id = excluded.planted_beat_id,
            target_chapter_id = excluded.target_chapter_id,
            resolved_chapter_id = excluded.resolved_chapter_id,
            resolved_beat_id = excluded.resolved_beat_id,
            entity_ids_json = excluded.entity_ids_json,
            status = excluded.status,
            suppress_reason = excluded.suppress_reason,
            priority = excluded.priority,
            deleted_at = NULL,
            updated_hlc = excluded.updated_hlc,
            updated_at = excluded.updated_at",
        params![
            id,
            input.project_id,
            input.title,
            input.description,
            input.planted_chapter_id,
            input.planted_beat_id,
            input.target_chapter_id,
            input.resolved_chapter_id,
            input.resolved_beat_id,
            entity_ids,
            status,
            input.suppress_reason,
            priority,
            hlc,
            now_ms
        ],
    )?;
    db.conn()
        .query_row(
            "SELECT id, project_id, title, description, planted_chapter_id, planted_beat_id,
                    target_chapter_id, resolved_chapter_id, resolved_beat_id, entity_ids_json,
                    evidence_beat_id, evidence_start_cp, evidence_end_cp, evidence_hash,
                    status, suppress_reason, priority, deleted_at, updated_hlc, created_at, updated_at
             FROM foreshadowings WHERE id = ?1",
            params![id],
            map_foreshadowing_row,
        )
        .map_err(DbError::from)
}

pub fn delete_foreshadowing(
    db: &NovelDb,
    foreshadowing_id: &str,
    now_ms: i64,
) -> Result<(), DbError> {
    let hlc = make_hlc(now_ms);
    let updated = db.conn().execute(
        "UPDATE foreshadowings SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
        params![now_ms, hlc, foreshadowing_id],
    )?;
    if updated == 0 {
        return Err(DbError::NotFound(foreshadowing_id.to_string()));
    }
    Ok(())
}

// =============================================================================
// 5. Revisions, Daily Word Stats, Review Hunks, Lint Issues, Usage, Export
// =============================================================================

pub fn list_beat_revisions(
    db: &NovelDb,
    beat_id: &str,
    limit: usize,
) -> Result<Vec<BeatRevisionRecord>, DbError> {
    let mut stmt = db.conn().prepare(
        "SELECT id, beat_id, source_kind, label, content, word_count, content_hash, created_at
         FROM beat_revisions
         WHERE beat_id = ?1
         ORDER BY created_at DESC
         LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![beat_id, limit.max(1) as i64], |r| {
        Ok(BeatRevisionRecord {
            id: r.get(0)?,
            beat_id: r.get(1)?,
            source_kind: r.get(2)?,
            label: r.get(3)?,
            content: r.get(4)?,
            word_count: r.get(5)?,
            content_hash: r.get(6)?,
            created_at: r.get(7)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

pub fn create_beat_revision(
    db: &NovelDb,
    beat_id: &str,
    source_kind: &str,
    label: Option<&str>,
    content: &str,
    now_ms: i64,
) -> Result<BeatRevisionRecord, DbError> {
    if !ALLOWED_REVISION_SOURCES.contains(&source_kind) {
        return Err(DbError::InvalidArgument(format!(
            "invalid source_kind '{source_kind}'"
        )));
    }
    let id = Uuid::now_v7().to_string();
    let canon = canonicalize(content);
    let hash = sha256_hex(&canon);
    let wc = count_novel_words(&canon) as i64;
    db.conn().execute(
        "INSERT INTO beat_revisions (id, beat_id, source_kind, label, content, word_count, content_hash, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![id, beat_id, source_kind, label, canon, wc, hash, now_ms],
    )?;
    Ok(BeatRevisionRecord {
        id,
        beat_id: beat_id.to_string(),
        source_kind: source_kind.to_string(),
        label: label.map(str::to_string),
        content: canon,
        word_count: wc,
        content_hash: hash,
        created_at: now_ms,
    })
}

pub fn restore_beat_revision(
    db: &mut NovelDb,
    revision_id: &str,
    now_ms: i64,
) -> Result<WorkspaceBeatRecord, DbError> {
    let hlc = make_hlc(now_ms);
    let tx = db.conn_mut().transaction()?;
    let (beat_id, content, word_count, content_hash): (String, String, i64, String) = tx
        .query_row(
            "SELECT beat_id, content, word_count, content_hash
             FROM beat_revisions WHERE id = ?1",
            params![revision_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?
        .ok_or_else(|| DbError::NotFound(revision_id.to_string()))?;

    let (project_id, cur_content, cur_word_count, cur_content_hash, conflict_state, beat_pinned, chapter_pinned): (
        String,
        String,
        i64,
        String,
        String,
        i64,
        i64,
    ) = tx
        .query_row(
            "SELECT b.project_id, b.content, b.word_count, b.content_hash,
                    b.conflict_state, b.is_pinned, c.is_pinned
             FROM beats b
             JOIN chapters c ON c.id = b.chapter_id
             WHERE b.id = ?1",
            params![beat_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| DbError::NotFound(beat_id.clone()))?;

    if conflict_state == "CONFLICT_COPY" {
        return Err(DbError::InvalidArgument(
            "cannot restore revision directly onto a CONFLICT_COPY beat".to_string(),
        ));
    }

    let backup_id = Uuid::now_v7().to_string();
    tx.execute(
        "INSERT INTO beat_revisions (id, beat_id, source_kind, label, content, word_count, content_hash, created_at)
         VALUES (?1, ?2, 'AUTO_SNAPSHOT', '恢复版本前自动备份', ?3, ?4, ?5, ?6)",
        params![
            backup_id,
            beat_id,
            cur_content,
            cur_word_count,
            cur_content_hash,
            now_ms
        ],
    )?;
    let dirty_bits: i64 =
        (0x01 | 0x02 | 0x04 | 0x08) | if beat_pinned != 0 || chapter_pinned != 0 { 0x10 } else { 0 };
    tx.execute(
        "UPDATE beats
         SET content = ?1, content_hash = ?2, word_count = ?3,
             content_status = 'MANUAL_EDITED',
             dirty_flags = dirty_flags | ?4,
             updated_hlc = ?5, updated_at = ?6
         WHERE id = ?7",
        params![
            content,
            content_hash,
            word_count,
            dirty_bits,
            hlc,
            now_ms,
            beat_id
        ],
    )?;
    tx.execute("DELETE FROM beat_drafts WHERE beat_id = ?1", params![beat_id])?;
    crate::fts::update_beat_fts_conn(&tx, &project_id, &beat_id)?;
    tx.commit()?;

    get_ws_beat(db, &beat_id)?.ok_or_else(|| DbError::NotFound(beat_id))
}

pub fn get_daily_word_stats(
    db: &NovelDb,
    project_id: &str,
    days: usize,
) -> Result<Vec<DailyWordStatRecord>, DbError> {
    let mut stmt = db.conn().prepare(
        "SELECT project_id, stat_date, net_words_delta, gross_words_added, writing_seconds, updated_at
         FROM daily_word_stats
         WHERE project_id = ?1
         ORDER BY stat_date DESC
         LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![project_id, days.max(1) as i64], |r| {
        Ok(DailyWordStatRecord {
            project_id: r.get(0)?,
            stat_date: r.get(1)?,
            net_words_delta: r.get(2)?,
            gross_words_added: r.get(3)?,
            writing_seconds: r.get(4)?,
            updated_at: r.get(5)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

#[allow(clippy::too_many_arguments)]
pub fn record_daily_word_delta(
    db: &NovelDb,
    project_id: &str,
    stat_date: &str,
    net_delta: i64,
    gross_added: i64,
    writing_seconds: i64,
    now_ms: i64,
) -> Result<DailyWordStatRecord, DbError> {
    db.conn().execute(
        "INSERT INTO daily_word_stats (
            project_id, stat_date, net_words_delta, gross_words_added, writing_seconds, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
        ON CONFLICT(project_id, stat_date) DO UPDATE SET
            net_words_delta = daily_word_stats.net_words_delta + excluded.net_words_delta,
            gross_words_added = daily_word_stats.gross_words_added + excluded.gross_words_added,
            writing_seconds = daily_word_stats.writing_seconds + excluded.writing_seconds,
            updated_at = excluded.updated_at",
        params![
            project_id,
            stat_date,
            net_delta,
            gross_added.max(0),
            writing_seconds.max(0),
            now_ms
        ],
    )?;
    db.conn()
        .query_row(
            "SELECT project_id, stat_date, net_words_delta, gross_words_added, writing_seconds, updated_at
             FROM daily_word_stats WHERE project_id = ?1 AND stat_date = ?2",
            params![project_id, stat_date],
            |r| {
                Ok(DailyWordStatRecord {
                    project_id: r.get(0)?,
                    stat_date: r.get(1)?,
                    net_words_delta: r.get(2)?,
                    gross_words_added: r.get(3)?,
                    writing_seconds: r.get(4)?,
                    updated_at: r.get(5)?,
                })
            },
        )
        .map_err(DbError::from)
}

pub fn list_review_hunks(
    db: &NovelDb,
    beat_id: &str,
) -> Result<Vec<ReviewHunkRecord>, DbError> {
    let mut stmt = db.conn().prepare(
        "SELECT id, project_id, beat_id, base_hash, start_cp, end_cp, old_text_hash,
                prefix_ctx, suffix_ctx, old_text, new_text, guard_flags, hunk_status,
                deleted_at, updated_hlc, created_at
         FROM review_hunks
         WHERE beat_id = ?1 AND deleted_at IS NULL
         ORDER BY start_cp ASC, created_at ASC",
    )?;
    let rows = stmt.query_map(params![beat_id], |r| {
        Ok(ReviewHunkRecord {
            id: r.get(0)?,
            project_id: r.get(1)?,
            beat_id: r.get(2)?,
            base_hash: r.get(3)?,
            start_cp: r.get(4)?,
            end_cp: r.get(5)?,
            old_text_hash: r.get(6)?,
            prefix_ctx: r.get(7)?,
            suffix_ctx: r.get(8)?,
            old_text: r.get(9)?,
            new_text: r.get(10)?,
            guard_flags: r.get(11)?,
            hunk_status: r.get(12)?,
            deleted_at: r.get(13)?,
            updated_hlc: r.get(14)?,
            created_at: r.get(15)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

pub fn accept_review_hunk(
    db: &mut NovelDb,
    hunk_id: &str,
    human_verified: bool,
    now_ms: i64,
) -> Result<(), DbError> {
    let hlc = make_hlc(now_ms);
    let tx = db.conn_mut().transaction()?;
    let (guard_flags, hunk_status): (String, String) = tx
        .query_row(
            "SELECT guard_flags, hunk_status FROM review_hunks WHERE id = ?1 AND deleted_at IS NULL",
            params![hunk_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| DbError::NotFound(hunk_id.to_string()))?;

    if hunk_status != "STAGED" {
        return Err(DbError::InvalidArgument(format!(
            "cannot accept hunk in status '{hunk_status}'"
        )));
    }
    if guard_flags.contains("FACT_DRIFT_BLOCKED") && !human_verified {
        return Err(DbError::InvalidArgument(
            "hunk has FACT_DRIFT_BLOCKED flag; explicit human_verified=true required".to_string(),
        ));
    }
    tx.execute(
        "UPDATE review_hunks SET hunk_status = 'ACCEPTED', updated_hlc = ?1 WHERE id = ?2",
        params![hlc, hunk_id],
    )?;
    tx.commit()?;
    Ok(())
}

pub fn reject_review_hunk(db: &NovelDb, hunk_id: &str, now_ms: i64) -> Result<(), DbError> {
    let hlc = make_hlc(now_ms);
    let updated = db.conn().execute(
        "UPDATE review_hunks SET hunk_status = 'REJECTED', updated_hlc = ?1 WHERE id = ?2 AND deleted_at IS NULL",
        params![hlc, hunk_id],
    )?;
    if updated == 0 {
        return Err(DbError::NotFound(hunk_id.to_string()));
    }
    Ok(())
}

pub fn list_lint_issues(
    db: &NovelDb,
    chapter_id: &str,
) -> Result<Vec<LintIssueRecord>, DbError> {
    let mut stmt = db.conn().prepare(
        "SELECT id, project_id, chapter_id, beat_id, rule_code, severity, message,
                evidence_beat_id, evidence_start_cp, evidence_end_cp, evidence_hash,
                evidence_json, status, suppress_reason, detector_kind, created_at, updated_at
         FROM lint_issues
         WHERE chapter_id = ?1 AND deleted_at IS NULL
         ORDER BY created_at DESC",
    )?;
    let rows = stmt.query_map(params![chapter_id], |r| {
        Ok(LintIssueRecord {
            id: r.get(0)?,
            project_id: r.get(1)?,
            chapter_id: r.get(2)?,
            beat_id: r.get(3)?,
            rule_code: r.get(4)?,
            severity: r.get(5)?,
            message: r.get(6)?,
            evidence_beat_id: r.get(7)?,
            evidence_start_cp: r.get(8)?,
            evidence_end_cp: r.get(9)?,
            evidence_hash: r.get(10)?,
            evidence_json: r.get(11)?,
            status: r.get(12)?,
            suppress_reason: r.get(13)?,
            detector_kind: r.get(14)?,
            created_at: r.get(15)?,
            updated_at: r.get(16)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
}

pub fn get_usage_summary(
    db: &NovelDb,
    project_id: &str,
    days: usize,
) -> Result<UsageSummary, DbError> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let since_ms = if days == 0 {
        0_i64
    } else {
        now_ms.saturating_sub((days as i64) * 86_400_000)
    };
    let mut stmt = db.conn().prepare(
        "SELECT task_role,
                COUNT(*),
                COALESCE(SUM(input_tokens), 0),
                COALESCE(SUM(output_tokens), 0),
                COALESCE(SUM(cached_tokens), 0),
                COALESCE(SUM(cost_usd), 0.0)
         FROM llm_usage_logs
         WHERE project_id = ?1 AND created_at >= ?2
         GROUP BY task_role
         ORDER BY task_role ASC",
    )?;
    let rows = stmt.query_map(params![project_id, since_ms], |r| {
        Ok(UsageRoleBucket {
            task_role: r.get(0)?,
            call_count: r.get(1)?,
            input_tokens: r.get(2)?,
            output_tokens: r.get(3)?,
            cached_tokens: r.get(4)?,
            cost_usd: r.get(5)?,
        })
    })?;
    let mut by_role = Vec::new();
    let mut total_calls = 0_i64;
    let mut total_in = 0_i64;
    let mut total_out = 0_i64;
    let mut total_cached = 0_i64;
    let mut total_cost = 0.0_f64;
    for r in rows {
        let bucket = r?;
        total_calls += bucket.call_count;
        total_in += bucket.input_tokens;
        total_out += bucket.output_tokens;
        total_cached += bucket.cached_tokens;
        total_cost += bucket.cost_usd;
        by_role.push(bucket);
    }
    Ok(UsageSummary {
        project_id: project_id.to_string(),
        days,
        total_calls,
        total_input_tokens: total_in,
        total_output_tokens: total_out,
        total_cached_tokens: total_cached,
        total_cost_usd: total_cost,
        by_role,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn export_project_text(
    db: &NovelDb,
    project_id: &str,
    scope_chapter_id: Option<&str>,
    scope_volume_id: Option<&str>,
    format: &str,
    include_titles: bool,
    indent_paragraphs: bool,
    scene_break: &str,
) -> Result<String, DbError> {
    let chapters = list_chapters(db, project_id, false)?;
    let mut out = Vec::new();
    for ch in chapters {
        if ch.node_type != "CHAPTER" {
            continue;
        }
        if let Some(cid) = scope_chapter_id {
            if ch.id != cid {
                continue;
            }
        }
        if let Some(vid) = scope_volume_id {
            if ch.parent_id.as_deref() != Some(vid) {
                continue;
            }
        }
        let beats = list_beats_by_chapter(db, &ch.id)?;
        let mut chapter_parts = Vec::new();
        if include_titles {
            if format.eq_ignore_ascii_case("md") || format.eq_ignore_ascii_case("markdown") {
                chapter_parts.push(format!("## {}", ch.title));
            } else {
                chapter_parts.push(ch.title.clone());
            }
        }
        let mut beat_texts = Vec::new();
        for b in beats {
            let trimmed = b.content.trim();
            if trimmed.is_empty() {
                continue;
            }
            if indent_paragraphs {
                let indented = trimmed
                    .split('\n')
                    .map(|line| {
                        let l = line.trim();
                        if l.is_empty() {
                            String::new()
                        } else {
                            format!("　　{l}")
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                beat_texts.push(indented);
            } else {
                beat_texts.push(trimmed.to_string());
            }
        }
        if !beat_texts.is_empty() {
            let sep = if scene_break.is_empty() {
                "\n\n".to_string()
            } else {
                format!("\n\n{scene_break}\n\n")
            };
            chapter_parts.push(beat_texts.join(&sep));
        }
        if !chapter_parts.is_empty() {
            out.push(chapter_parts.join("\n\n"));
        }
    }
    Ok(out.join("\n\n\n"))
}
