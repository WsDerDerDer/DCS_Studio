use rusqlite::{params, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::canonical::{canonicalize, count_novel_words, cp_range_to_utf8_bytes, sha256_hex};
use crate::db::{DbError, NovelDb};

/// Strictly frozen 6-role whitelist for `llm_usage_logs.task_role` (OUTLINER is forbidden).
pub const ALLOWED_TASK_ROLES: [&str; 6] = [
    "WRITER",
    "EXTRACTOR",
    "LINTER",
    "POLISHER",
    "RESEARCHER",
    "HOOK_UTILITY",
];

/// Strictly frozen 4 local telemetry metrics for `local_telemetry_metrics`.
pub const ALLOWED_LOCAL_METRICS: [&str; 4] = [
    "meta_parse_fail_rate",
    "state_false_downgrade_rate",
    "cache_telemetry_missing_rate",
    "shadow_accept_all_rate",
];

const ALLOWED_LLM_STATUSES: [&str; 3] = ["OK", "ERROR", "CANCELLED"];

const BASE36: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";

fn base36_index(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'z' => Some(b - b'a' + 10),
        _ => None,
    }
}

/// Generate a lexicographically ordered Fractional Indexing key strictly between `prev` and `next`.
/// Keys use lowercase base-36 digits (`0-9a-z`).
pub fn fractional_key_between(prev: Option<&str>, next: Option<&str>) -> Result<String, DbError> {
    match (prev, next) {
        (None, None) => Ok("n".to_string()),
        (Some(a), None) => {
            if a.is_empty() {
                return Ok("n".to_string());
            }
            let bytes = a.as_bytes();
            let last = base36_index(*bytes.last().unwrap())
                .ok_or_else(|| DbError::InvalidArgument(format!("non-base36 sort_key: {}", a)))?;
            if last < 35 {
                let mut out = a[..a.len() - 1].to_string();
                let step = if last < 34 { (last + 35) / 2 + 1 } else { 35 };
                out.push(BASE36[step.min(35) as usize] as char);
                Ok(out)
            } else {
                Ok(format!("{}n", a))
            }
        }
        (None, Some(b)) => {
            if b.is_empty() {
                return Err(DbError::InvalidArgument(
                    "upper bound sort_key cannot be empty".to_string(),
                ));
            }
            fractional_midpoint("", b)
        }
        (Some(a), Some(b)) => {
            if a >= b {
                return Err(DbError::InvalidArgument(format!(
                    "fractional_key_between requires prev < next, got '{}' >= '{}'",
                    a, b
                )));
            }
            fractional_midpoint(a, b)
        }
    }
}

fn fractional_midpoint(a: &str, b: &str) -> Result<String, DbError> {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let mut prefix = Vec::new();
    let mut i = 0usize;

    loop {
        let da = if i < ab.len() {
            base36_index(ab[i])
                .ok_or_else(|| DbError::InvalidArgument(format!("non-base36 sort_key: {}", a)))?
        } else {
            0
        };
        let db = if i < bb.len() {
            base36_index(bb[i])
                .ok_or_else(|| DbError::InvalidArgument(format!("non-base36 sort_key: {}", b)))?
        } else {
            36
        };

        if db > da + 1 {
            let mid = (da + db) / 2;
            prefix.push(BASE36[mid as usize]);
            return Ok(String::from_utf8(prefix).unwrap());
        }
        prefix.push(BASE36[da as usize]);
        i += 1;
    }
}

// =============================================================================
// DTOs / Records
// =============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectRecord {
    pub id: String,
    pub title: String,
    pub description: String,
    pub genre: String,
    pub schema_version: i64,
    pub compaction_epoch: i64,
    pub min_supported_hlc: Option<String>,
    pub last_applied_hlc: Option<String>,
    pub settings_json: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateProjectInput {
    pub title: String,
    pub description: String,
    pub genre: String,
    pub settings_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChapterRecord {
    pub id: String,
    pub project_id: String,
    pub parent_id: Option<String>,
    pub node_type: String, // 'VOLUME' | 'CHAPTER'
    pub sort_key: String,
    pub title: String,
    pub summary: String,
    pub import_origin: String,
    pub is_pinned: bool,
    pub state_hash: Option<String>,
    pub deleted_at: Option<i64>,
    pub updated_hlc: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateChapterInput {
    pub project_id: String,
    pub parent_id: Option<String>,
    pub node_type: String, // 'VOLUME' | 'CHAPTER'
    pub sort_key: Option<String>,
    pub title: String,
    pub summary: String,
    pub import_origin: Option<String>,
    pub is_pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BeatRecord {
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
pub struct CreateBeatInput {
    pub project_id: String,
    pub chapter_id: String,
    pub sort_key: Option<String>,
    pub title: String,
    pub outline: String,
    pub content: String,
    pub continuity_mode: Option<String>,
    pub is_flashback: bool,
    pub is_pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityRecord {
    pub id: String,
    pub project_id: String,
    pub entity_type: String,
    pub name: String,
    pub aliases_json: String,
    pub summary: String,
    pub base_attrs_json: String,
    pub tags_json: String,
    pub deleted_at: Option<i64>,
    pub updated_hlc: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateEntityInput {
    pub project_id: String,
    pub entity_type: String,
    pub name: String,
    pub aliases_json: Option<String>,
    pub summary: String,
    pub base_attrs_json: Option<String>,
    pub tags_json: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ForeshadowingRecord {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub description: String,
    pub planted_chapter_id: Option<String>,
    pub planted_beat_id: Option<String>,
    pub target_chapter_id: Option<String>,
    pub resolved_chapter_id: Option<String>,
    pub resolved_beat_id: Option<String>,
    pub entity_ids_json: String,
    pub evidence_beat_id: Option<String>,
    pub evidence_start_cp: Option<i64>,
    pub evidence_end_cp: Option<i64>,
    pub evidence_hash: Option<String>,
    pub status: String,
    pub suppress_reason: Option<String>,
    pub priority: i64,
    pub deleted_at: Option<i64>,
    pub updated_hlc: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateForeshadowingInput {
    pub project_id: String,
    pub title: String,
    pub description: String,
    pub planted_chapter_id: Option<String>,
    pub planted_beat_id: Option<String>,
    pub target_chapter_id: Option<String>,
    pub entity_ids_json: Option<String>,
    pub evidence_beat_id: Option<String>,
    pub evidence_start_cp: Option<i64>,
    pub evidence_end_cp: Option<i64>,
    pub evidence_hash: Option<String>,
    pub status: Option<String>,
    pub priority: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelineEventRecord {
    pub id: String,
    pub project_id: String,
    pub world_seq: Option<i64>,
    pub day_index: Option<i64>,
    pub story_time_label: String,
    pub chapter_id: Option<String>,
    pub beat_id: Option<String>,
    pub location_id: Option<String>,
    pub participant_ids_json: String,
    pub title: String,
    pub detail: String,
    pub is_flashback: bool,
    pub deleted_at: Option<i64>,
    pub updated_hlc: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateTimelineEventInput {
    pub project_id: String,
    pub world_seq: Option<i64>,
    pub day_index: Option<i64>,
    pub story_time_label: String,
    pub chapter_id: Option<String>,
    pub beat_id: Option<String>,
    pub location_id: Option<String>,
    pub participant_ids_json: Option<String>,
    pub title: String,
    pub detail: String,
    pub is_flashback: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SplitBeatResult {
    pub original_beat_id: String,
    pub left_beat: BeatRecord,
    pub right_beat: BeatRecord,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergeBeatResult {
    pub merged_beat: BeatRecord,
    pub removed_beat_id: String,
    pub migrated_refs: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmUsageInput {
    pub project_id: String,
    pub chapter_id: Option<String>,
    pub beat_id: Option<String>,
    pub task_role: String,
    pub provider: String,
    pub model: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
    /// `None` means gateway did not return cache telemetry (stored as SQL NULL, never treated as error).
    pub cached_tokens: Option<i64>,
    pub cost_usd: f64,
    pub latency_ms: i64,
    pub status: String, // OK | ERROR | CANCELLED
    pub error_code: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalMetricRecord {
    pub id: String,
    pub project_id: String,
    pub metric_name: String,
    pub numerator: i64,
    pub denominator: i64,
    pub window_date: String,
    pub updated_at: i64,
}

// =============================================================================
// Row mappers
// =============================================================================

fn map_project(r: &Row<'_>) -> rusqlite::Result<ProjectRecord> {
    Ok(ProjectRecord {
        id: r.get(0)?,
        title: r.get(1)?,
        description: r.get(2)?,
        genre: r.get(3)?,
        schema_version: r.get(4)?,
        compaction_epoch: r.get(5)?,
        min_supported_hlc: r.get(6)?,
        last_applied_hlc: r.get(7)?,
        settings_json: r.get(8)?,
        created_at: r.get(9)?,
        updated_at: r.get(10)?,
    })
}

fn map_chapter(r: &Row<'_>) -> rusqlite::Result<ChapterRecord> {
    Ok(ChapterRecord {
        id: r.get(0)?,
        project_id: r.get(1)?,
        parent_id: r.get(2)?,
        node_type: r.get(3)?,
        sort_key: r.get(4)?,
        title: r.get(5)?,
        summary: r.get(6)?,
        import_origin: r.get(7)?,
        is_pinned: r.get::<_, i64>(8)? != 0,
        state_hash: r.get(9)?,
        deleted_at: r.get(10)?,
        updated_hlc: r.get(11)?,
        created_at: r.get(12)?,
        updated_at: r.get(13)?,
    })
}

fn map_beat(r: &Row<'_>) -> rusqlite::Result<BeatRecord> {
    Ok(BeatRecord {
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
        meta_status: r.get(11)?,
        content_status: r.get(12)?,
        review_status: r.get(13)?,
        settlement_status: r.get(14)?,
        dirty_flags: r.get(15)?,
        is_pinned: r.get::<_, i64>(16)? != 0,
        conflict_state: r.get(17)?,
        source_beat_id: r.get(18)?,
        deleted_at: r.get(19)?,
        updated_hlc: r.get(20)?,
        created_at: r.get(21)?,
        updated_at: r.get(22)?,
    })
}

fn map_entity(r: &Row<'_>) -> rusqlite::Result<EntityRecord> {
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

fn map_foreshadowing(r: &Row<'_>) -> rusqlite::Result<ForeshadowingRecord> {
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

fn map_timeline_event(r: &Row<'_>) -> rusqlite::Result<TimelineEventRecord> {
    Ok(TimelineEventRecord {
        id: r.get(0)?,
        project_id: r.get(1)?,
        world_seq: r.get(2)?,
        day_index: r.get(3)?,
        story_time_label: r.get(4)?,
        chapter_id: r.get(5)?,
        beat_id: r.get(6)?,
        location_id: r.get(7)?,
        participant_ids_json: r.get(8)?,
        title: r.get(9)?,
        detail: r.get(10)?,
        is_flashback: r.get::<_, i64>(11)? != 0,
        deleted_at: r.get(12)?,
        updated_hlc: r.get(13)?,
        created_at: r.get(14)?,
        updated_at: r.get(15)?,
    })
}

impl NovelDb {
    // =========================================================================
    // Project CRUD
    // =========================================================================

    pub fn create_project(
        &self,
        input: &CreateProjectInput,
        now_ms: i64,
    ) -> Result<ProjectRecord, DbError> {
        let id = Uuid::now_v7().to_string();
        let settings = input.settings_json.as_deref().unwrap_or("{}");
        self.conn().execute(
            "INSERT INTO projects (id, title, description, genre, settings_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
            params![id, input.title, input.description, input.genre, settings, now_ms],
        )?;
        self.get_project(&id)?
            .ok_or_else(|| DbError::NotFound(id))
    }

    pub fn get_project(&self, project_id: &str) -> Result<Option<ProjectRecord>, DbError> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, title, description, genre, schema_version, compaction_epoch,
                        min_supported_hlc, last_applied_hlc, settings_json, created_at, updated_at
                 FROM projects WHERE id = ?1",
                params![project_id],
                map_project,
            )
            .optional()?)
    }

    pub fn list_projects(&self) -> Result<Vec<ProjectRecord>, DbError> {
        let mut stmt = self.conn().prepare(
            "SELECT id, title, description, genre, schema_version, compaction_epoch,
                    min_supported_hlc, last_applied_hlc, settings_json, created_at, updated_at
             FROM projects ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], map_project)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
    }

    pub fn update_project(
        &self,
        project_id: &str,
        title: &str,
        description: &str,
        genre: &str,
        settings_json: &str,
        now_ms: i64,
    ) -> Result<ProjectRecord, DbError> {
        let updated = self.conn().execute(
            "UPDATE projects
             SET title = ?1, description = ?2, genre = ?3, settings_json = ?4, updated_at = ?5
             WHERE id = ?6",
            params![title, description, genre, settings_json, now_ms, project_id],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(project_id.to_string()));
        }
        self.get_project(project_id)?
            .ok_or_else(|| DbError::NotFound(project_id.to_string()))
    }

    // =========================================================================
    // Volume / Chapter CRUD
    // =========================================================================

    pub fn create_chapter(
        &self,
        input: &CreateChapterInput,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<ChapterRecord, DbError> {
        if input.node_type != "VOLUME" && input.node_type != "CHAPTER" {
            return Err(DbError::InvalidArgument(format!(
                "invalid node_type '{}', expected VOLUME or CHAPTER",
                input.node_type
            )));
        }
        let sort_key = match &input.sort_key {
            Some(k) => k.clone(),
            None => {
                let last: Option<String> = self
                    .conn()
                    .query_row(
                        "SELECT sort_key FROM chapters
                         WHERE project_id = ?1 AND deleted_at IS NULL
                         ORDER BY sort_key DESC LIMIT 1",
                        params![input.project_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                fractional_key_between(last.as_deref(), None)?
            }
        };
        let id = Uuid::now_v7().to_string();
        let origin = input.import_origin.as_deref().unwrap_or("NATIVE");
        self.conn().execute(
            "INSERT INTO chapters (
                id, project_id, parent_id, node_type, sort_key, title, summary,
                import_origin, is_pinned, updated_hlc, created_at, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?11)",
            params![
                id,
                input.project_id,
                input.parent_id,
                input.node_type,
                sort_key,
                input.title,
                input.summary,
                origin,
                if input.is_pinned { 1_i64 } else { 0_i64 },
                hlc_ts,
                now_ms,
            ],
        )?;
        self.get_chapter(&id)?
            .ok_or_else(|| DbError::NotFound(id))
    }

    pub fn get_chapter(&self, chapter_id: &str) -> Result<Option<ChapterRecord>, DbError> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, project_id, parent_id, node_type, sort_key, title, summary,
                        import_origin, is_pinned, state_hash, deleted_at, updated_hlc,
                        created_at, updated_at
                 FROM chapters WHERE id = ?1",
                params![chapter_id],
                map_chapter,
            )
            .optional()?)
    }

    pub fn list_chapters(&self, project_id: &str) -> Result<Vec<ChapterRecord>, DbError> {
        let mut stmt = self.conn().prepare(
            "SELECT id, project_id, parent_id, node_type, sort_key, title, summary,
                    import_origin, is_pinned, state_hash, deleted_at, updated_hlc,
                    created_at, updated_at
             FROM chapters
             WHERE project_id = ?1 AND deleted_at IS NULL
             ORDER BY sort_key ASC",
        )?;
        let rows = stmt.query_map(params![project_id], map_chapter)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
    }

    pub fn update_chapter(
        &self,
        chapter_id: &str,
        title: &str,
        summary: &str,
        parent_id: Option<&str>,
        is_pinned: bool,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<ChapterRecord, DbError> {
        let updated = self.conn().execute(
            "UPDATE chapters
             SET title = ?1, summary = ?2, parent_id = ?3, is_pinned = ?4,
                 updated_hlc = ?5, updated_at = ?6
             WHERE id = ?7 AND deleted_at IS NULL",
            params![
                title,
                summary,
                parent_id,
                if is_pinned { 1_i64 } else { 0_i64 },
                hlc_ts,
                now_ms,
                chapter_id
            ],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(chapter_id.to_string()));
        }
        self.get_chapter(chapter_id)?
            .ok_or_else(|| DbError::NotFound(chapter_id.to_string()))
    }

    pub fn reorder_chapter(
        &self,
        chapter_id: &str,
        prev_sort_key: Option<&str>,
        next_sort_key: Option<&str>,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<String, DbError> {
        let new_key = fractional_key_between(prev_sort_key, next_sort_key)?;
        let updated = self.conn().execute(
            "UPDATE chapters SET sort_key = ?1, updated_hlc = ?2, updated_at = ?3
             WHERE id = ?4 AND deleted_at IS NULL",
            params![new_key, hlc_ts, now_ms, chapter_id],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(chapter_id.to_string()));
        }
        Ok(new_key)
    }

    pub fn soft_delete_chapter(
        &mut self,
        chapter_id: &str,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<(), DbError> {
        let tx = self.conn_mut().transaction()?;
        tx.execute(
            "UPDATE chapters SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
            params![now_ms, hlc_ts, chapter_id],
        )?;
        tx.execute(
            "UPDATE beats SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1
             WHERE chapter_id = ?3 AND deleted_at IS NULL",
            params![now_ms, hlc_ts, chapter_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    // =========================================================================
    // Beat CRUD + Explicit Split / Merge
    // =========================================================================

    pub fn create_beat(
        &self,
        input: &CreateBeatInput,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<BeatRecord, DbError> {
        let sort_key = match &input.sort_key {
            Some(k) => k.clone(),
            None => {
                let last: Option<String> = self
                    .conn()
                    .query_row(
                        "SELECT sort_key FROM v_active_beats
                         WHERE chapter_id = ?1
                         ORDER BY sort_key DESC LIMIT 1",
                        params![input.chapter_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                fractional_key_between(last.as_deref(), None)?
            }
        };
        let canon = canonicalize(&input.content);
        let hash = sha256_hex(&canon);
        let wc = count_novel_words(&canon) as i64;
        let id = Uuid::now_v7().to_string();
        let mode = input.continuity_mode.as_deref().unwrap_or("CONTINUE_SCENE");
        self.conn().execute(
            "INSERT INTO beats (
                id, project_id, chapter_id, sort_key, title, outline,
                content, content_hash, word_count, continuity_mode, is_flashback,
                is_pinned, dirty_flags, updated_hlc, created_at, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,8,?13,?14,?14)",
            params![
                id,
                input.project_id,
                input.chapter_id,
                sort_key,
                input.title,
                input.outline,
                canon,
                hash,
                wc,
                mode,
                if input.is_flashback { 1_i64 } else { 0_i64 },
                if input.is_pinned { 1_i64 } else { 0_i64 },
                hlc_ts,
                now_ms,
            ],
        )?;
        crate::fts::update_beat_fts_conn(self.conn(), &input.project_id, &id)?;
        self.get_beat(&id)?.ok_or_else(|| DbError::NotFound(id))
    }

    pub fn get_beat(&self, beat_id: &str) -> Result<Option<BeatRecord>, DbError> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, project_id, chapter_id, sort_key, title, outline, content,
                        content_hash, word_count, continuity_mode, is_flashback,
                        meta_status, content_status, review_status, settlement_status,
                        dirty_flags, is_pinned, conflict_state, source_beat_id,
                        deleted_at, updated_hlc, created_at, updated_at
                 FROM beats WHERE id = ?1",
                params![beat_id],
                map_beat,
            )
            .optional()?)
    }

    /// Always reads strictly from `v_active_beats` (excludes soft-deleted and CONFLICT_COPY).
    pub fn list_active_beats_in_chapter(
        &self,
        chapter_id: &str,
    ) -> Result<Vec<BeatRecord>, DbError> {
        let mut stmt = self.conn().prepare(
            "SELECT id, project_id, chapter_id, sort_key, title, outline, content,
                    content_hash, word_count, continuity_mode, is_flashback,
                    meta_status, content_status, review_status, settlement_status,
                    dirty_flags, is_pinned, conflict_state, source_beat_id,
                    deleted_at, updated_hlc, created_at, updated_at
             FROM v_active_beats
             WHERE chapter_id = ?1
             ORDER BY sort_key ASC",
        )?;
        let rows = stmt.query_map(params![chapter_id], map_beat)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
    }

    pub fn update_beat_meta(
        &self,
        beat_id: &str,
        title: &str,
        outline: &str,
        continuity_mode: &str,
        is_flashback: bool,
        is_pinned: bool,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<BeatRecord, DbError> {
        let updated = self.conn().execute(
            "UPDATE beats
             SET title = ?1, outline = ?2, continuity_mode = ?3,
                 is_flashback = ?4, is_pinned = ?5, updated_hlc = ?6, updated_at = ?7
             WHERE id = ?8 AND deleted_at IS NULL",
            params![
                title,
                outline,
                continuity_mode,
                if is_flashback { 1_i64 } else { 0_i64 },
                if is_pinned { 1_i64 } else { 0_i64 },
                hlc_ts,
                now_ms,
                beat_id
            ],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(beat_id.to_string()));
        }
        self.get_beat(beat_id)?
            .ok_or_else(|| DbError::NotFound(beat_id.to_string()))
    }

    pub fn reorder_beat(
        &self,
        beat_id: &str,
        prev_sort_key: Option<&str>,
        next_sort_key: Option<&str>,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<String, DbError> {
        let new_key = fractional_key_between(prev_sort_key, next_sort_key)?;
        let updated = self.conn().execute(
            "UPDATE beats SET sort_key = ?1, updated_hlc = ?2, updated_at = ?3
             WHERE id = ?4 AND deleted_at IS NULL",
            params![new_key, hlc_ts, now_ms, beat_id],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(beat_id.to_string()));
        }
        Ok(new_key)
    }

    /// Explicitly split a single active Beat at Unicode code point `split_cp` into two new
    /// valid UUIDv7 beats, recomputing full 64-char SHA-256 and word count for both, and
    /// soft-deleting the original beat inside one atomic transaction.
    pub fn split_beat(
        &mut self,
        beat_id: &str,
        split_cp: usize,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<SplitBeatResult, DbError> {
        let tx = self.conn_mut().transaction()?;
        let orig: BeatRecord = tx
            .query_row(
                "SELECT id, project_id, chapter_id, sort_key, title, outline, content,
                        content_hash, word_count, continuity_mode, is_flashback,
                        meta_status, content_status, review_status, settlement_status,
                        dirty_flags, is_pinned, conflict_state, source_beat_id,
                        deleted_at, updated_hlc, created_at, updated_at
                 FROM v_active_beats WHERE id = ?1",
                params![beat_id],
                map_beat,
            )
            .optional()?
            .ok_or_else(|| DbError::NotFound(beat_id.to_string()))?;

        let total_cp = orig.content.chars().count();
        if split_cp == 0 || split_cp >= total_cp {
            return Err(DbError::InvalidArgument(format!(
                "split_cp ({}) must be strictly within (0, {})",
                split_cp, total_cp
            )));
        }

        let (b_start, b_mid) = cp_range_to_utf8_bytes(&orig.content, 0, split_cp)
            .ok_or_else(|| DbError::InvalidArgument("invalid split_cp offset".to_string()))?;
        let left_canon = canonicalize(&orig.content[b_start..b_mid]);
        let right_canon = canonicalize(&orig.content[b_mid..]);

        let left_hash = sha256_hex(&left_canon);
        let right_hash = sha256_hex(&right_canon);
        let left_wc = count_novel_words(&left_canon) as i64;
        let right_wc = count_novel_words(&right_canon) as i64;

        let next_sort_key: Option<String> = tx
            .query_row(
                "SELECT sort_key FROM v_active_beats
                 WHERE chapter_id = ?1 AND sort_key > ?2
                 ORDER BY sort_key ASC LIMIT 1",
                params![orig.chapter_id, orig.sort_key],
                |r| r.get(0),
            )
            .optional()?;

        let left_sort_key = fractional_key_between(Some(&orig.sort_key), next_sort_key.as_deref())?;
        let right_sort_key = fractional_key_between(Some(&left_sort_key), next_sort_key.as_deref())?;

        let left_id = Uuid::now_v7().to_string();
        let right_id = Uuid::now_v7().to_string();
        let dirty_bits: i64 = 0x01 | 0x02 | 0x04 | 0x08;

        tx.execute(
            "INSERT INTO beats (
                id, project_id, chapter_id, sort_key, title, outline,
                content, content_hash, word_count, continuity_mode, is_flashback,
                meta_status, content_status, review_status, settlement_status,
                dirty_flags, is_pinned, conflict_state, source_beat_id,
                updated_hlc, created_at, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,'MANUAL_EDITED','NONE','UNSETTLED',?13,?14,'NONE',?15,?16,?17,?17)",
            params![
                left_id,
                orig.project_id,
                orig.chapter_id,
                left_sort_key,
                orig.title,
                orig.outline,
                left_canon,
                left_hash,
                left_wc,
                orig.continuity_mode,
                if orig.is_flashback { 1_i64 } else { 0_i64 },
                orig.meta_status,
                dirty_bits,
                if orig.is_pinned { 1_i64 } else { 0_i64 },
                orig.id,
                hlc_ts,
                now_ms,
            ],
        )?;

        let right_title = if orig.title.is_empty() {
            String::new()
        } else {
            format!("{} (2)", orig.title)
        };
        tx.execute(
            "INSERT INTO beats (
                id, project_id, chapter_id, sort_key, title, outline,
                content, content_hash, word_count, continuity_mode, is_flashback,
                meta_status, content_status, review_status, settlement_status,
                dirty_flags, is_pinned, conflict_state, source_beat_id,
                updated_hlc, created_at, updated_at
            ) VALUES (?1,?2,?3,?4,?5,'',?6,?7,?8,'CONTINUE_SCENE',?9,'READY','MANUAL_EDITED','NONE','UNSETTLED',?10,?11,'NONE',?12,?13,?14,?14)",
            params![
                right_id,
                orig.project_id,
                orig.chapter_id,
                right_sort_key,
                right_title,
                right_canon,
                right_hash,
                right_wc,
                if orig.is_flashback { 1_i64 } else { 0_i64 },
                dirty_bits,
                if orig.is_pinned { 1_i64 } else { 0_i64 },
                orig.id,
                hlc_ts,
                now_ms,
            ],
        )?;

        // Re-anchor foreshadowing evidence references to left/right based on split_cp.
        let split_cp_i64 = split_cp as i64;
        tx.execute(
            "UPDATE foreshadowings
             SET evidence_beat_id = CASE
                   WHEN evidence_start_cp IS NOT NULL AND evidence_start_cp >= ?1 THEN ?3
                   ELSE ?2
                 END,
                 evidence_start_cp = CASE
                   WHEN evidence_start_cp IS NOT NULL AND evidence_start_cp >= ?1 THEN evidence_start_cp - ?1
                   ELSE evidence_start_cp
                 END,
                 evidence_end_cp = CASE
                   WHEN evidence_start_cp IS NOT NULL AND evidence_start_cp >= ?1 AND evidence_end_cp IS NOT NULL THEN evidence_end_cp - ?1
                   WHEN evidence_end_cp IS NOT NULL AND evidence_end_cp > ?1 THEN ?1
                   ELSE evidence_end_cp
                 END,
                 updated_hlc = ?4,
                 updated_at = ?5
             WHERE evidence_beat_id = ?6",
            params![split_cp_i64, left_id, right_id, hlc_ts, now_ms, orig.id],
        )?;
        tx.execute(
            "UPDATE foreshadowings SET planted_beat_id = ?1, updated_hlc = ?2, updated_at = ?3 WHERE planted_beat_id = ?4",
            params![left_id, hlc_ts, now_ms, orig.id],
        )?;
        tx.execute(
            "UPDATE foreshadowings SET resolved_beat_id = ?1, updated_hlc = ?2, updated_at = ?3 WHERE resolved_beat_id = ?4",
            params![right_id, hlc_ts, now_ms, orig.id],
        )?;
        tx.execute(
            "UPDATE timeline_events SET beat_id = ?1, updated_hlc = ?2, updated_at = ?3 WHERE beat_id = ?4",
            params![left_id, hlc_ts, now_ms, orig.id],
        )?;

        // Soft-delete original beat & invalidate obsolete hunks/lints/drafts.
        tx.execute(
            "UPDATE beats SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
            params![now_ms, hlc_ts, orig.id],
        )?;
        tx.execute(
            "UPDATE review_hunks SET hunk_status = 'DISCARDED', updated_hlc = ?1 WHERE beat_id = ?2",
            params![hlc_ts, orig.id],
        )?;
        tx.execute(
            "UPDATE lint_issues SET status = 'RESOLVED_BY_DELETE', updated_hlc = ?1, updated_at = ?2 WHERE beat_id = ?3",
            params![hlc_ts, now_ms, orig.id],
        )?;
        tx.execute(
            "UPDATE state_events SET commit_status = 'SKIPPED' WHERE beat_id = ?1 AND commit_status IN ('PROPOSED','STAGING','COMMITTED')",
            params![orig.id],
        )?;
        tx.execute("DELETE FROM beat_drafts WHERE beat_id = ?1", params![orig.id])?;

        let left_beat: BeatRecord = tx.query_row(
            "SELECT id, project_id, chapter_id, sort_key, title, outline, content,
                    content_hash, word_count, continuity_mode, is_flashback,
                    meta_status, content_status, review_status, settlement_status,
                    dirty_flags, is_pinned, conflict_state, source_beat_id,
                    deleted_at, updated_hlc, created_at, updated_at
             FROM beats WHERE id = ?1",
            params![left_id],
            map_beat,
        )?;
        let right_beat: BeatRecord = tx.query_row(
            "SELECT id, project_id, chapter_id, sort_key, title, outline, content,
                    content_hash, word_count, continuity_mode, is_flashback,
                    meta_status, content_status, review_status, settlement_status,
                    dirty_flags, is_pinned, conflict_state, source_beat_id,
                    deleted_at, updated_hlc, created_at, updated_at
             FROM beats WHERE id = ?1",
            params![right_id],
            map_beat,
        )?;

        tx.commit()?;
        Ok(SplitBeatResult {
            original_beat_id: orig.id,
            left_beat,
            right_beat,
        })
    }

    /// Explicitly merge two adjacent active Beats (`right_beat_id` into `left_beat_id`),
    /// recomputing 64-char SHA-256 and word count, and cascade-migrating all references
    /// (`state_events`, `foreshadowings`, `timeline_events`, `lint_issues`, `dependency_edges`).
    pub fn merge_beat(
        &mut self,
        left_beat_id: &str,
        right_beat_id: &str,
        separator: &str,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<MergeBeatResult, DbError> {
        if left_beat_id == right_beat_id {
            return Err(DbError::InvalidArgument(
                "cannot merge a beat with itself".to_string(),
            ));
        }
        let tx = self.conn_mut().transaction()?;
        let left: BeatRecord = tx
            .query_row(
                "SELECT id, project_id, chapter_id, sort_key, title, outline, content,
                        content_hash, word_count, continuity_mode, is_flashback,
                        meta_status, content_status, review_status, settlement_status,
                        dirty_flags, is_pinned, conflict_state, source_beat_id,
                        deleted_at, updated_hlc, created_at, updated_at
                 FROM v_active_beats WHERE id = ?1",
                params![left_beat_id],
                map_beat,
            )
            .optional()?
            .ok_or_else(|| DbError::NotFound(left_beat_id.to_string()))?;
        let right: BeatRecord = tx
            .query_row(
                "SELECT id, project_id, chapter_id, sort_key, title, outline, content,
                        content_hash, word_count, continuity_mode, is_flashback,
                        meta_status, content_status, review_status, settlement_status,
                        dirty_flags, is_pinned, conflict_state, source_beat_id,
                        deleted_at, updated_hlc, created_at, updated_at
                 FROM v_active_beats WHERE id = ?1",
                params![right_beat_id],
                map_beat,
            )
            .optional()?
            .ok_or_else(|| DbError::NotFound(right_beat_id.to_string()))?;

        if left.project_id != right.project_id || left.chapter_id != right.chapter_id {
            return Err(DbError::InvalidArgument(
                "cannot merge beats from different chapters or projects".to_string(),
            ));
        }
        if left.sort_key > right.sort_key {
            return Err(DbError::InvalidArgument(
                "left_beat must precede right_beat in chapter sort order".to_string(),
            ));
        }

        let intervening_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM v_active_beats
             WHERE chapter_id = ?1 AND sort_key > ?2 AND sort_key < ?3",
            params![left.chapter_id, left.sort_key, right.sort_key],
            |r| r.get(0),
        )?;
        if intervening_count > 0 {
            return Err(DbError::InvalidArgument(
                "cannot merge non-adjacent beats: another active beat exists between left and right".to_string(),
            ));
        }

        let left_cp_len = left.content.chars().count() as i64;
        let sep_cp_len = separator.chars().count() as i64;
        let cp_shift = left_cp_len + sep_cp_len;

        let merged_raw = format!("{}{}{}", left.content, separator, right.content);
        let merged_canon = canonicalize(&merged_raw);
        let merged_hash = sha256_hex(&merged_canon);
        let merged_wc = count_novel_words(&merged_canon) as i64;
        let dirty_bits: i64 = 0x01 | 0x02 | 0x04 | 0x08;

        tx.execute(
            "UPDATE beats
             SET content = ?1, content_hash = ?2, word_count = ?3,
                 content_status = 'MANUAL_EDITED',
                 dirty_flags = dirty_flags | ?4,
                 updated_hlc = ?5, updated_at = ?6
             WHERE id = ?7",
            params![
                merged_canon,
                merged_hash,
                merged_wc,
                dirty_bits,
                hlc_ts,
                now_ms,
                left.id
            ],
        )?;

        let mut migrated = 0usize;

        // 1. state_events (offset event_seq per tx_id to keep UNIQUE(beat_id, tx_id, event_seq) valid)
        migrated += tx.execute(
            "UPDATE state_events
             SET event_seq = event_seq + COALESCE(
                   (SELECT MAX(se2.event_seq) FROM state_events se2
                    WHERE se2.beat_id = ?1 AND se2.tx_id = state_events.tx_id),
                   0
                 ),
                 beat_id = ?1
             WHERE beat_id = ?2",
            params![left.id, right.id],
        )?;

        // 2. foreshadowings
        migrated += tx.execute(
            "UPDATE foreshadowings SET planted_beat_id = ?1, updated_hlc = ?2, updated_at = ?3 WHERE planted_beat_id = ?4",
            params![left.id, hlc_ts, now_ms, right.id],
        )?;
        migrated += tx.execute(
            "UPDATE foreshadowings SET resolved_beat_id = ?1, updated_hlc = ?2, updated_at = ?3 WHERE resolved_beat_id = ?4",
            params![left.id, hlc_ts, now_ms, right.id],
        )?;
        migrated += tx.execute(
            "UPDATE foreshadowings
             SET evidence_beat_id = ?1,
                 evidence_start_cp = CASE WHEN evidence_start_cp IS NOT NULL THEN evidence_start_cp + ?2 ELSE NULL END,
                 evidence_end_cp = CASE WHEN evidence_end_cp IS NOT NULL THEN evidence_end_cp + ?2 ELSE NULL END,
                 updated_hlc = ?3, updated_at = ?4
             WHERE evidence_beat_id = ?5",
            params![left.id, cp_shift, hlc_ts, now_ms, right.id],
        )?;

        // 3. timeline_events
        migrated += tx.execute(
            "UPDATE timeline_events SET beat_id = ?1, updated_hlc = ?2, updated_at = ?3 WHERE beat_id = ?4",
            params![left.id, hlc_ts, now_ms, right.id],
        )?;

        // 4. lint_issues
        migrated += tx.execute(
            "UPDATE lint_issues SET beat_id = ?1, updated_hlc = ?2, updated_at = ?3 WHERE beat_id = ?4",
            params![left.id, hlc_ts, now_ms, right.id],
        )?;
        migrated += tx.execute(
            "UPDATE lint_issues
             SET evidence_beat_id = ?1,
                 evidence_start_cp = CASE WHEN evidence_start_cp IS NOT NULL THEN evidence_start_cp + ?2 ELSE NULL END,
                 evidence_end_cp = CASE WHEN evidence_end_cp IS NOT NULL THEN evidence_end_cp + ?2 ELSE NULL END,
                 updated_hlc = ?3, updated_at = ?4
             WHERE evidence_beat_id = ?5",
            params![left.id, cp_shift, hlc_ts, now_ms, right.id],
        )?;

        // 5. dependency_edges (avoid UNIQUE collisions by ignoring duplicates)
        migrated += tx.execute(
            "UPDATE OR IGNORE dependency_edges SET source_id = ?1, updated_hlc = ?2
             WHERE source_kind = 'BEAT' AND source_id = ?3",
            params![left.id, hlc_ts, right.id],
        )?;
        migrated += tx.execute(
            "UPDATE OR IGNORE dependency_edges SET target_id = ?1, updated_hlc = ?2
             WHERE target_kind = 'BEAT' AND target_id = ?3",
            params![left.id, hlc_ts, right.id],
        )?;
        tx.execute(
            "DELETE FROM dependency_edges
             WHERE (source_kind = 'BEAT' AND source_id = ?1)
                OR (target_kind = 'BEAT' AND target_id = ?1)",
            params![right.id],
        )?;

        // 6. Discard stale review_hunks on both beats and soft-delete right beat
        tx.execute(
            "UPDATE review_hunks SET hunk_status = 'DISCARDED', updated_hlc = ?1
             WHERE beat_id IN (?2, ?3)",
            params![hlc_ts, left.id, right.id],
        )?;
        tx.execute(
            "UPDATE beats SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
            params![now_ms, hlc_ts, right.id],
        )?;
        tx.execute("DELETE FROM beat_drafts WHERE beat_id = ?1", params![right.id])?;

        let merged_beat: BeatRecord = tx.query_row(
            "SELECT id, project_id, chapter_id, sort_key, title, outline, content,
                    content_hash, word_count, continuity_mode, is_flashback,
                    meta_status, content_status, review_status, settlement_status,
                    dirty_flags, is_pinned, conflict_state, source_beat_id,
                    deleted_at, updated_hlc, created_at, updated_at
             FROM beats WHERE id = ?1",
            params![left.id],
            map_beat,
        )?;
        tx.commit()?;

        Ok(MergeBeatResult {
            merged_beat,
            removed_beat_id: right.id,
            migrated_refs: migrated,
        })
    }

    // =========================================================================
    // Entity CRUD
    // =========================================================================

    pub fn create_entity(
        &self,
        input: &CreateEntityInput,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<EntityRecord, DbError> {
        let id = Uuid::now_v7().to_string();
        let aliases = input.aliases_json.as_deref().unwrap_or("[]");
        let attrs = input.base_attrs_json.as_deref().unwrap_or("{}");
        let tags = input.tags_json.as_deref().unwrap_or("[]");
        self.conn().execute(
            "INSERT INTO entities (
                id, project_id, entity_type, name, aliases_json, summary,
                base_attrs_json, tags_json, updated_hlc, created_at, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?10)",
            params![
                id,
                input.project_id,
                input.entity_type,
                input.name,
                aliases,
                input.summary,
                attrs,
                tags,
                hlc_ts,
                now_ms,
            ],
        )?;
        self.get_entity(&id)?.ok_or_else(|| DbError::NotFound(id))
    }

    pub fn get_entity(&self, entity_id: &str) -> Result<Option<EntityRecord>, DbError> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, project_id, entity_type, name, aliases_json, summary,
                        base_attrs_json, tags_json, deleted_at, updated_hlc, created_at, updated_at
                 FROM entities WHERE id = ?1",
                params![entity_id],
                map_entity,
            )
            .optional()?)
    }

    pub fn list_entities(
        &self,
        project_id: &str,
        entity_type: Option<&str>,
    ) -> Result<Vec<EntityRecord>, DbError> {
        let mut results = Vec::new();
        if let Some(et) = entity_type {
            let mut stmt = self.conn().prepare(
                "SELECT id, project_id, entity_type, name, aliases_json, summary,
                        base_attrs_json, tags_json, deleted_at, updated_hlc, created_at, updated_at
                 FROM entities
                 WHERE project_id = ?1 AND entity_type = ?2 AND deleted_at IS NULL
                 ORDER BY name ASC",
            )?;
            let rows = stmt.query_map(params![project_id, et], map_entity)?;
            for row in rows {
                results.push(row?);
            }
        } else {
            let mut stmt = self.conn().prepare(
                "SELECT id, project_id, entity_type, name, aliases_json, summary,
                        base_attrs_json, tags_json, deleted_at, updated_hlc, created_at, updated_at
                 FROM entities
                 WHERE project_id = ?1 AND deleted_at IS NULL
                 ORDER BY entity_type ASC, name ASC",
            )?;
            let rows = stmt.query_map(params![project_id], map_entity)?;
            for row in rows {
                results.push(row?);
            }
        }
        Ok(results)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_entity(
        &self,
        entity_id: &str,
        name: &str,
        aliases_json: &str,
        summary: &str,
        base_attrs_json: &str,
        tags_json: &str,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<EntityRecord, DbError> {
        let updated = self.conn().execute(
            "UPDATE entities
             SET name = ?1, aliases_json = ?2, summary = ?3, base_attrs_json = ?4,
                 tags_json = ?5, updated_hlc = ?6, updated_at = ?7
             WHERE id = ?8 AND deleted_at IS NULL",
            params![
                name,
                aliases_json,
                summary,
                base_attrs_json,
                tags_json,
                hlc_ts,
                now_ms,
                entity_id
            ],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(entity_id.to_string()));
        }
        self.get_entity(entity_id)?
            .ok_or_else(|| DbError::NotFound(entity_id.to_string()))
    }

    pub fn soft_delete_entity(
        &self,
        entity_id: &str,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<(), DbError> {
        self.conn().execute(
            "UPDATE entities SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
            params![now_ms, hlc_ts, entity_id],
        )?;
        Ok(())
    }

    // =========================================================================
    // Foreshadowing CRUD
    // =========================================================================

    pub fn create_foreshadowing(
        &self,
        input: &CreateForeshadowingInput,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<ForeshadowingRecord, DbError> {
        let id = Uuid::now_v7().to_string();
        let entity_ids = input.entity_ids_json.as_deref().unwrap_or("[]");
        let status = input.status.as_deref().unwrap_or("OPEN");
        let priority = input.priority.unwrap_or(2);
        self.conn().execute(
            "INSERT INTO foreshadowings (
                id, project_id, title, description, planted_chapter_id, planted_beat_id,
                target_chapter_id, entity_ids_json, evidence_beat_id, evidence_start_cp,
                evidence_end_cp, evidence_hash, status, priority, updated_hlc, created_at, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?16)",
            params![
                id,
                input.project_id,
                input.title,
                input.description,
                input.planted_chapter_id,
                input.planted_beat_id,
                input.target_chapter_id,
                entity_ids,
                input.evidence_beat_id,
                input.evidence_start_cp,
                input.evidence_end_cp,
                input.evidence_hash,
                status,
                priority,
                hlc_ts,
                now_ms,
            ],
        )?;
        self.get_foreshadowing(&id)?
            .ok_or_else(|| DbError::NotFound(id))
    }

    pub fn get_foreshadowing(
        &self,
        foreshadowing_id: &str,
    ) -> Result<Option<ForeshadowingRecord>, DbError> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, project_id, title, description, planted_chapter_id, planted_beat_id,
                        target_chapter_id, resolved_chapter_id, resolved_beat_id, entity_ids_json,
                        evidence_beat_id, evidence_start_cp, evidence_end_cp, evidence_hash,
                        status, suppress_reason, priority, deleted_at, updated_hlc, created_at, updated_at
                 FROM foreshadowings WHERE id = ?1",
                params![foreshadowing_id],
                map_foreshadowing,
            )
            .optional()?)
    }

    pub fn list_foreshadowings(
        &self,
        project_id: &str,
        status: Option<&str>,
    ) -> Result<Vec<ForeshadowingRecord>, DbError> {
        let mut results = Vec::new();
        if let Some(st) = status {
            let mut stmt = self.conn().prepare(
                "SELECT id, project_id, title, description, planted_chapter_id, planted_beat_id,
                        target_chapter_id, resolved_chapter_id, resolved_beat_id, entity_ids_json,
                        evidence_beat_id, evidence_start_cp, evidence_end_cp, evidence_hash,
                        status, suppress_reason, priority, deleted_at, updated_hlc, created_at, updated_at
                 FROM foreshadowings
                 WHERE project_id = ?1 AND status = ?2 AND deleted_at IS NULL
                 ORDER BY priority ASC, created_at ASC",
            )?;
            let rows = stmt.query_map(params![project_id, st], map_foreshadowing)?;
            for row in rows {
                results.push(row?);
            }
        } else {
            let mut stmt = self.conn().prepare(
                "SELECT id, project_id, title, description, planted_chapter_id, planted_beat_id,
                        target_chapter_id, resolved_chapter_id, resolved_beat_id, entity_ids_json,
                        evidence_beat_id, evidence_start_cp, evidence_end_cp, evidence_hash,
                        status, suppress_reason, priority, deleted_at, updated_hlc, created_at, updated_at
                 FROM foreshadowings
                 WHERE project_id = ?1 AND deleted_at IS NULL
                 ORDER BY priority ASC, created_at ASC",
            )?;
            let rows = stmt.query_map(params![project_id], map_foreshadowing)?;
            for row in rows {
                results.push(row?);
            }
        }
        Ok(results)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_foreshadowing(
        &self,
        foreshadowing_id: &str,
        title: &str,
        description: &str,
        status: &str,
        priority: i64,
        resolved_chapter_id: Option<&str>,
        resolved_beat_id: Option<&str>,
        suppress_reason: Option<&str>,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<ForeshadowingRecord, DbError> {
        let updated = self.conn().execute(
            "UPDATE foreshadowings
             SET title = ?1, description = ?2, status = ?3, priority = ?4,
                 resolved_chapter_id = ?5, resolved_beat_id = ?6, suppress_reason = ?7,
                 updated_hlc = ?8, updated_at = ?9
             WHERE id = ?10 AND deleted_at IS NULL",
            params![
                title,
                description,
                status,
                priority,
                resolved_chapter_id,
                resolved_beat_id,
                suppress_reason,
                hlc_ts,
                now_ms,
                foreshadowing_id
            ],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(foreshadowing_id.to_string()));
        }
        self.get_foreshadowing(foreshadowing_id)?
            .ok_or_else(|| DbError::NotFound(foreshadowing_id.to_string()))
    }

    pub fn soft_delete_foreshadowing(
        &self,
        foreshadowing_id: &str,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<(), DbError> {
        self.conn().execute(
            "UPDATE foreshadowings SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
            params![now_ms, hlc_ts, foreshadowing_id],
        )?;
        Ok(())
    }

    // =========================================================================
    // TimelineEvent CRUD
    // =========================================================================

    pub fn create_timeline_event(
        &self,
        input: &CreateTimelineEventInput,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<TimelineEventRecord, DbError> {
        let id = Uuid::now_v7().to_string();
        let participants = input.participant_ids_json.as_deref().unwrap_or("[]");
        self.conn().execute(
            "INSERT INTO timeline_events (
                id, project_id, world_seq, day_index, story_time_label,
                chapter_id, beat_id, location_id, participant_ids_json,
                title, detail, is_flashback, updated_hlc, created_at, updated_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?14)",
            params![
                id,
                input.project_id,
                input.world_seq,
                input.day_index,
                input.story_time_label,
                input.chapter_id,
                input.beat_id,
                input.location_id,
                participants,
                input.title,
                input.detail,
                if input.is_flashback { 1_i64 } else { 0_i64 },
                hlc_ts,
                now_ms,
            ],
        )?;
        self.get_timeline_event(&id)?
            .ok_or_else(|| DbError::NotFound(id))
    }

    pub fn get_timeline_event(
        &self,
        event_id: &str,
    ) -> Result<Option<TimelineEventRecord>, DbError> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, project_id, world_seq, day_index, story_time_label,
                        chapter_id, beat_id, location_id, participant_ids_json,
                        title, detail, is_flashback, deleted_at, updated_hlc,
                        created_at, updated_at
                 FROM timeline_events WHERE id = ?1",
                params![event_id],
                map_timeline_event,
            )
            .optional()?)
    }

    pub fn list_timeline_events(
        &self,
        project_id: &str,
    ) -> Result<Vec<TimelineEventRecord>, DbError> {
        let mut stmt = self.conn().prepare(
            "SELECT id, project_id, world_seq, day_index, story_time_label,
                    chapter_id, beat_id, location_id, participant_ids_json,
                    title, detail, is_flashback, deleted_at, updated_hlc,
                    created_at, updated_at
             FROM timeline_events
             WHERE project_id = ?1 AND deleted_at IS NULL
             ORDER BY COALESCE(world_seq, 9223372036854775807) ASC,
                      COALESCE(day_index, 9223372036854775807) ASC,
                      created_at ASC",
        )?;
        let rows = stmt.query_map(params![project_id], map_timeline_event)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(DbError::from)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_timeline_event(
        &self,
        event_id: &str,
        world_seq: Option<i64>,
        day_index: Option<i64>,
        story_time_label: &str,
        title: &str,
        detail: &str,
        is_flashback: bool,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<TimelineEventRecord, DbError> {
        let updated = self.conn().execute(
            "UPDATE timeline_events
             SET world_seq = ?1, day_index = ?2, story_time_label = ?3,
                 title = ?4, detail = ?5, is_flashback = ?6, updated_hlc = ?7, updated_at = ?8
             WHERE id = ?9 AND deleted_at IS NULL",
            params![
                world_seq,
                day_index,
                story_time_label,
                title,
                detail,
                if is_flashback { 1_i64 } else { 0_i64 },
                hlc_ts,
                now_ms,
                event_id
            ],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(event_id.to_string()));
        }
        self.get_timeline_event(event_id)?
            .ok_or_else(|| DbError::NotFound(event_id.to_string()))
    }

    pub fn soft_delete_timeline_event(
        &self,
        event_id: &str,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<(), DbError> {
        self.conn().execute(
            "UPDATE timeline_events SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
            params![now_ms, hlc_ts, event_id],
        )?;
        Ok(())
    }

    // =========================================================================
    // LLM Usage Ledger & Local Telemetry Metrics
    // =========================================================================

    /// Write an LLM call record to `llm_usage_logs`.
    /// Strictly validates `task_role` against the 6-role whitelist (`OUTLINER` is rejected).
    pub fn record_llm_usage(&self, entry: &LlmUsageInput) -> Result<String, DbError> {
        if !ALLOWED_TASK_ROLES.contains(&entry.task_role.as_str()) {
            return Err(DbError::InvalidArgument(format!(
                "invalid task_role '{}'; allowed: {:?}",
                entry.task_role, ALLOWED_TASK_ROLES
            )));
        }
        if !ALLOWED_LLM_STATUSES.contains(&entry.status.as_str()) {
            return Err(DbError::InvalidArgument(format!(
                "invalid llm status '{}'; allowed: {:?}",
                entry.status, ALLOWED_LLM_STATUSES
            )));
        }
        let id = Uuid::now_v7().to_string();
        self.conn().execute(
            "INSERT INTO llm_usage_logs (
                id, project_id, chapter_id, beat_id, task_role, provider, model,
                input_tokens, output_tokens, cached_tokens, cost_usd, latency_ms,
                status, error_code, created_at
            ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
            params![
                id,
                entry.project_id,
                entry.chapter_id,
                entry.beat_id,
                entry.task_role,
                entry.provider,
                entry.model,
                entry.input_tokens,
                entry.output_tokens,
                entry.cached_tokens,
                entry.cost_usd,
                entry.latency_ms,
                entry.status,
                entry.error_code,
                entry.created_at,
            ],
        )?;
        Ok(id)
    }

    /// Increment one of the 4 allowed local telemetry metrics in `local_telemetry_metrics`.
    pub fn increment_local_metric(
        &self,
        project_id: &str,
        metric_name: &str,
        window_date: &str,
        delta_numerator: i64,
        delta_denominator: i64,
        now_ms: i64,
    ) -> Result<(), DbError> {
        if !ALLOWED_LOCAL_METRICS.contains(&metric_name) {
            return Err(DbError::InvalidArgument(format!(
                "invalid metric_name '{}'; allowed: {:?}",
                metric_name, ALLOWED_LOCAL_METRICS
            )));
        }
        let id = Uuid::now_v7().to_string();
        self.conn().execute(
            "INSERT INTO local_telemetry_metrics (
                id, project_id, metric_name, numerator, denominator, window_date, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
            ON CONFLICT(project_id, metric_name, window_date) DO UPDATE SET
                numerator = numerator + excluded.numerator,
                denominator = denominator + excluded.denominator,
                updated_at = excluded.updated_at",
            params![
                id,
                project_id,
                metric_name,
                delta_numerator,
                delta_denominator,
                window_date,
                now_ms
            ],
        )?;
        Ok(())
    }

    pub fn get_local_metric(
        &self,
        project_id: &str,
        metric_name: &str,
        window_date: &str,
    ) -> Result<Option<LocalMetricRecord>, DbError> {
        Ok(self
            .conn()
            .query_row(
                "SELECT id, project_id, metric_name, numerator, denominator, window_date, updated_at
                 FROM local_telemetry_metrics
                 WHERE project_id = ?1 AND metric_name = ?2 AND window_date = ?3",
                params![project_id, metric_name, window_date],
                |r| {
                    Ok(LocalMetricRecord {
                        id: r.get(0)?,
                        project_id: r.get(1)?,
                        metric_name: r.get(2)?,
                        numerator: r.get(3)?,
                        denominator: r.get(4)?,
                        window_date: r.get(5)?,
                        updated_at: r.get(6)?,
                    })
                },
            )
            .optional()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fractional_indexing_order() {
        let k1 = fractional_key_between(None, None).unwrap();
        let k2 = fractional_key_between(Some(&k1), None).unwrap();
        let k_mid = fractional_key_between(Some(&k1), Some(&k2)).unwrap();
        let k0 = fractional_key_between(None, Some(&k1)).unwrap();
        assert!(k0 < k1);
        assert!(k1 < k_mid);
        assert!(k_mid < k2);
    }

    #[test]
    fn test_split_beat_atomic_and_rehash() {
        let mut db = NovelDb::open_in_memory().unwrap();
        let proj = db
            .create_project(
                &CreateProjectInput {
                    title: "凡人录".to_string(),
                    description: "".to_string(),
                    genre: "仙侠".to_string(),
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
                    title: "第一章".to_string(),
                    summary: "".to_string(),
                    import_origin: None,
                    is_pinned: false,
                },
                "hlc-1",
                1000,
            )
            .unwrap();
        let beat = db
            .create_beat(
                &CreateBeatInput {
                    project_id: proj.id.clone(),
                    chapter_id: chap.id.clone(),
                    sort_key: None,
                    title: "起手".to_string(),
                    outline: "拔剑".to_string(),
                    content: "林渊拔出玄铁剑。剑气如虹斩落青岩。".to_string(),
                    continuity_mode: None,
                    is_flashback: false,
                    is_pinned: false,
                },
                "hlc-2",
                1000,
            )
            .unwrap();

        let split = db.split_beat(&beat.id, 8, "hlc-3", 2000).unwrap();
        assert_ne!(split.left_beat.id, beat.id);
        assert_ne!(split.right_beat.id, beat.id);
        assert_ne!(split.left_beat.id, split.right_beat.id);
        assert_eq!(split.left_beat.content, "林渊拔出玄铁剑。");
        assert_eq!(split.right_beat.content, "剑气如虹斩落青岩。");
        assert_eq!(split.left_beat.content_hash.len(), 64);
        assert_eq!(split.right_beat.content_hash.len(), 64);
        assert_eq!(
            split.left_beat.content_hash,
            sha256_hex(&split.left_beat.content)
        );
        assert_eq!(
            split.right_beat.content_hash,
            sha256_hex(&split.right_beat.content)
        );
        assert_eq!(split.left_beat.word_count, 8);
        assert_eq!(split.right_beat.word_count, 9);
        assert!(split.left_beat.sort_key < split.right_beat.sort_key);

        let active = db.list_active_beats_in_chapter(&chap.id).unwrap();
        assert_eq!(active.len(), 2);
        assert!(db.get_beat(&beat.id).unwrap().unwrap().deleted_at.is_some());
    }

    #[test]
    fn test_merge_beat_cascades_references() {
        let mut db = NovelDb::open_in_memory().unwrap();
        let proj = db
            .create_project(
                &CreateProjectInput {
                    title: "T".to_string(),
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
        let b1 = db
            .create_beat(
                &CreateBeatInput {
                    project_id: proj.id.clone(),
                    chapter_id: chap.id.clone(),
                    sort_key: None,
                    title: "B1".to_string(),
                    outline: "".to_string(),
                    content: "甲乙丙".to_string(),
                    continuity_mode: None,
                    is_flashback: false,
                    is_pinned: false,
                },
                "hlc-2",
                1000,
            )
            .unwrap();
        let b2 = db
            .create_beat(
                &CreateBeatInput {
                    project_id: proj.id.clone(),
                    chapter_id: chap.id.clone(),
                    sort_key: None,
                    title: "B2".to_string(),
                    outline: "".to_string(),
                    content: "丁戊己".to_string(),
                    continuity_mode: None,
                    is_flashback: false,
                    is_pinned: false,
                },
                "hlc-3",
                1000,
            )
            .unwrap();
        let fs = db
            .create_foreshadowing(
                &CreateForeshadowingInput {
                    project_id: proj.id.clone(),
                    title: "暗线".to_string(),
                    description: "".to_string(),
                    planted_chapter_id: Some(chap.id.clone()),
                    planted_beat_id: Some(b2.id.clone()),
                    target_chapter_id: None,
                    entity_ids_json: None,
                    evidence_beat_id: Some(b2.id.clone()),
                    evidence_start_cp: Some(1),
                    evidence_end_cp: Some(3),
                    evidence_hash: None,
                    status: None,
                    priority: Some(1),
                },
                "hlc-4",
                1000,
            )
            .unwrap();

        let merged = db.merge_beat(&b1.id, &b2.id, "\n", "hlc-5", 2000).unwrap();
        assert_eq!(merged.merged_beat.content, "甲乙丙\n丁戊己");
        assert_eq!(merged.merged_beat.content_hash.len(), 64);
        assert!(merged.migrated_refs >= 2);
        let fs_after = db.get_foreshadowing(&fs.id).unwrap().unwrap();
        assert_eq!(fs_after.planted_beat_id.as_deref(), Some(b1.id.as_str()));
        assert_eq!(fs_after.evidence_beat_id.as_deref(), Some(b1.id.as_str()));
        assert_eq!(fs_after.evidence_start_cp, Some(5)); // 3 + 1 + 1
        assert_eq!(fs_after.evidence_end_cp, Some(7));
    }

    #[test]
    fn test_llm_usage_whitelist_and_local_metrics() {
        let db = NovelDb::open_in_memory().unwrap();
        let proj = db
            .create_project(
                &CreateProjectInput {
                    title: "M".to_string(),
                    description: "".to_string(),
                    genre: "".to_string(),
                    settings_json: None,
                },
                1000,
            )
            .unwrap();

        let bad = db.record_llm_usage(&LlmUsageInput {
            project_id: proj.id.clone(),
            chapter_id: None,
            beat_id: None,
            task_role: "OUTLINER".to_string(),
            provider: "openai".to_string(),
            model: "gpt-4o".to_string(),
            input_tokens: 100,
            output_tokens: 50,
            cached_tokens: None,
            cost_usd: 0.01,
            latency_ms: 500,
            status: "OK".to_string(),
            error_code: None,
            created_at: 1000,
        });
        assert!(bad.is_err());

        let ok = db.record_llm_usage(&LlmUsageInput {
            project_id: proj.id.clone(),
            chapter_id: None,
            beat_id: None,
            task_role: "WRITER".to_string(),
            provider: "openai".to_string(),
            model: "gpt-4o".to_string(),
            input_tokens: 100,
            output_tokens: 200,
            cached_tokens: None,
            cost_usd: 0.02,
            latency_ms: 800,
            status: "OK".to_string(),
            error_code: None,
            created_at: 1000,
        });
        assert!(ok.is_ok());

        assert!(db
            .increment_local_metric(&proj.id, "invalid_metric", "2026-12-26", 1, 1, 1000)
            .is_err());
        db.increment_local_metric(&proj.id, "meta_parse_fail_rate", "2026-12-26", 1, 4, 1000)
            .unwrap();
        db.increment_local_metric(&proj.id, "meta_parse_fail_rate", "2026-12-26", 2, 6, 2000)
            .unwrap();
        let m = db
            .get_local_metric(&proj.id, "meta_parse_fail_rate", "2026-12-26")
            .unwrap()
            .unwrap();
        assert_eq!(m.numerator, 3);
        assert_eq!(m.denominator, 10);
    }
}
