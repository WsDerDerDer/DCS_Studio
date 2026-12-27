use std::collections::BTreeMap;
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::canonical::{canonicalize, count_novel_words, sha256_hex};
use crate::compiler::CompiledStateEvent;

const INIT_MIGRATION_SQL: &str = include_str!("../migrations/0001_v1_2_init.sql");
const V2_WORKSPACE_ALTER_TARGET_WC_SQL: &str =
    "ALTER TABLE chapters ADD COLUMN target_word_count INTEGER;";
const V2_WORKSPACE_MIGRATION_SQL: &str = include_str!("../migrations/0002_v2_0_workspace.sql");
const V2_1_HARDENING_ALTER_POV_SQL: &str = "ALTER TABLE beats ADD COLUMN pov_entity_id TEXT;";
const V2_1_HARDENING_ALTER_LOC_SQL: &str =
    "ALTER TABLE beats ADD COLUMN location_entity_id TEXT;";
const V2_1_HARDENING_MIGRATION_SQL: &str = include_str!("../migrations/0003_v2_1_prod_hardening.sql");
const V2_2_RESEARCH_VAULT_MIGRATION_SQL: &str =
    include_str!("../migrations/0004_v2_2_research_vault.sql");

#[derive(Debug, Error)]
pub enum DbError {
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("content hash conflict: expected {expected}, actual {actual}")]
    HashConflict { expected: String, actual: String },
    #[error("record not found: {0}")]
    NotFound(String),
    #[error("invalid argument: {0}")]
    InvalidArgument(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChapterSummary {
    pub chapter_id: String,
    pub active_beat_count: i64,
    pub total_word_count: i64,
    pub dirty_beat_count: i64,
    pub blocked_by_pin_count: i64,
    pub truncated_pending_count: i64,
    pub committed_beat_count: i64,
    pub conflict_copy_count: i64,
}

pub struct NovelDb {
    conn: Connection,
}

impl NovelDb {
    /// Open SQLite database with all 5 mandatory v1.2 PRAGMAs and run migrations.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, DbError> {
        let conn = Connection::open(path)?;
        Self::configure_and_migrate(conn)
    }

    pub fn open_in_memory() -> Result<Self, DbError> {
        let conn = Connection::open_in_memory()?;
        Self::configure_and_migrate(conn)
    }

    fn configure_and_migrate(conn: Connection) -> Result<Self, DbError> {
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;
             PRAGMA temp_store = MEMORY;",
        )?;
        conn.execute_batch(INIT_MIGRATION_SQL)?;
        let has_target_word_count = Self::has_column(&conn, "chapters", "target_word_count")?;
        if has_target_word_count {
            let idempotent_sql =
                V2_WORKSPACE_MIGRATION_SQL.replace(V2_WORKSPACE_ALTER_TARGET_WC_SQL, "");
            conn.execute_batch(&idempotent_sql)?;
        } else {
            conn.execute_batch(V2_WORKSPACE_MIGRATION_SQL)?;
        }
        let has_pov = Self::has_column(&conn, "beats", "pov_entity_id")?;
        let has_loc = Self::has_column(&conn, "beats", "location_entity_id")?;
        let mut hardening_sql = V2_1_HARDENING_MIGRATION_SQL.to_string();
        if has_pov {
            hardening_sql = hardening_sql.replace(V2_1_HARDENING_ALTER_POV_SQL, "");
        }
        if has_loc {
            hardening_sql = hardening_sql.replace(V2_1_HARDENING_ALTER_LOC_SQL, "");
        }
        if !hardening_sql.trim().is_empty() {
            conn.execute_batch(&hardening_sql)?;
        }
        conn.execute_batch(V2_2_RESEARCH_VAULT_MIGRATION_SQL)?;
        Ok(Self { conn })
    }

    fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, DbError> {
        let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let name: String = row.get(1)?;
            if name == column {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    pub fn conn_mut(&mut self) -> &mut Connection {
        &mut self.conn
    }

    /// L1 crash-protection autosave (800ms pause): writes ONLY logless `beat_drafts` (zero sync_ops).
    pub fn save_beat_draft(
        &self,
        beat_id: &str,
        raw_content: &str,
        base_beat_hash: &str,
        now_ms: i64,
    ) -> Result<String, DbError> {
        let canon = canonicalize(raw_content);
        let draft_hash = sha256_hex(&canon);
        self.conn.execute(
            "INSERT INTO beat_drafts (beat_id, draft_content, draft_hash, base_beat_hash, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(beat_id) DO UPDATE SET
               draft_content = excluded.draft_content,
               draft_hash = excluded.draft_hash,
               base_beat_hash = excluded.base_beat_hash,
               updated_at = excluded.updated_at",
            params![beat_id, canon, draft_hash, base_beat_hash, now_ms],
        )?;
        Ok(draft_hash)
    }

    /// L2 formal commit of Beat content with optimistic base_hash check + clears beat_drafts.
    pub fn commit_beat_content(
        &mut self,
        beat_id: &str,
        raw_content: &str,
        expected_base_hash: Option<&str>,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<String, DbError> {
        let tx = self.conn.transaction()?;
        let (project_id, actual_hash, conflict_state, beat_pinned, chapter_pinned): (
            String,
            String,
            String,
            i64,
            i64,
        ) = tx
            .query_row(
                "SELECT b.project_id, b.content_hash, b.conflict_state, b.is_pinned, c.is_pinned
                 FROM beats b
                 JOIN chapters c ON c.id = b.chapter_id
                 WHERE b.id = ?1",
                params![beat_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?
            .ok_or_else(|| DbError::NotFound(beat_id.to_string()))?;

        if let Some(expected) = expected_base_hash {
            if actual_hash != expected {
                return Err(DbError::HashConflict {
                    expected: expected.to_string(),
                    actual: actual_hash,
                });
            }
        }
        let canon = canonicalize(raw_content);
        let new_hash = sha256_hex(&canon);
        let wc = if conflict_state == "CONFLICT_COPY" {
            0_i64
        } else {
            count_novel_words(&canon) as i64
        };
        let dirty_bits: i64 =
            (0x01 | 0x02 | 0x04 | 0x08) | if beat_pinned != 0 || chapter_pinned != 0 { 0x10 } else { 0 };
        let updated = tx.execute(
            "UPDATE beats
             SET content = ?1, content_hash = ?2, word_count = ?3,
                 content_status = 'MANUAL_EDITED',
                 dirty_flags = dirty_flags | ?4,
                 updated_hlc = ?5, updated_at = ?6
             WHERE id = ?7",
            params![canon, new_hash, wc, dirty_bits, hlc_ts, now_ms, beat_id],
        )?;
        if updated == 0 {
            return Err(DbError::NotFound(beat_id.to_string()));
        }
        tx.execute("DELETE FROM beat_drafts WHERE beat_id = ?1", params![beat_id])?;
        crate::fts::update_beat_fts_conn(&tx, &project_id, beat_id)?;
        tx.commit()?;
        Ok(new_hash)
    }

    /// [R2A-V12-P1-01] Atomic state_events insertion with tx_id superseding & idempotency.
    /// - Retry with SAME tx_id: hits `idempotency_key` ON CONFLICT DO NOTHING (zero double INC/DEC).
    /// - Re-extraction with NEW tx_id: marks prior STAGING/COMMITTED events for same beat SUPERSEDED.
    pub fn apply_compiled_state_events(
        &mut self,
        beat_id: &str,
        tx_id: &str,
        events: &[CompiledStateEvent],
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<usize, DbError> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE state_events
             SET commit_status = 'SUPERSEDED', superseded_by_tx_id = ?1
             WHERE beat_id = ?2
               AND tx_id != ?1
               AND commit_status IN ('STAGING', 'COMMITTED')",
            params![tx_id, beat_id],
        )?;
        let mut inserted = 0usize;
        for ev in events {
            let rows = tx.execute(
                "INSERT INTO state_events (
                    id, project_id, tx_id, chapter_id, beat_id, event_seq, idempotency_key,
                    entity_id, event_type, field_path, op_kind, modality, new_value_json,
                    commit_status, confidence, source_kind, reason, hlc_ts, created_at
                ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)
                ON CONFLICT(idempotency_key) DO NOTHING",
                params![
                    ev.id,
                    ev.project_id,
                    ev.tx_id,
                    ev.chapter_id,
                    ev.beat_id,
                    ev.event_seq,
                    ev.idempotency_key,
                    ev.entity_id,
                    ev.event_type,
                    ev.field_path,
                    ev.op_kind,
                    ev.modality,
                    ev.new_value_json,
                    ev.commit_status,
                    ev.confidence,
                    ev.source_kind,
                    ev.reason,
                    hlc_ts,
                    now_ms,
                ],
            )?;
            inserted += rows;
        }
        tx.commit()?;
        Ok(inserted)
    }

    /// [R2A-P1-02] Soft-delete Beat with atomic cascade invalidation of hunks, lints & state_events.
    pub fn soft_delete_beat(
        &mut self,
        beat_id: &str,
        hlc_ts: &str,
        now_ms: i64,
    ) -> Result<(), DbError> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "UPDATE beats SET deleted_at = ?1, updated_hlc = ?2, updated_at = ?1 WHERE id = ?3",
            params![now_ms, hlc_ts, beat_id],
        )?;
        tx.execute(
            "UPDATE review_hunks SET hunk_status = 'DISCARDED', updated_hlc = ?1 WHERE beat_id = ?2",
            params![hlc_ts, beat_id],
        )?;
        tx.execute(
            "UPDATE lint_issues SET status = 'RESOLVED_BY_DELETE', updated_hlc = ?1, updated_at = ?2 WHERE beat_id = ?3",
            params![hlc_ts, now_ms, beat_id],
        )?;
        tx.execute(
            "UPDATE state_events SET commit_status = 'SKIPPED' WHERE beat_id = ?1 AND commit_status IN ('PROPOSED','STAGING','COMMITTED')",
            params![beat_id],
        )?;
        tx.execute("DELETE FROM beat_drafts WHERE beat_id = ?1", params![beat_id])?;
        crate::fts::delete_beat_fts_conn(&tx, beat_id)?;
        tx.commit()?;
        Ok(())
    }

    /// [R2A-P0-01] Materialize world state before Beat N in narrative total order
    /// (strictly chapters.sort_key, beats.sort_key, state_events.event_seq, state_events.id; NEVER hlc_ts).
    pub fn materialize_chapter_prefix_state(
        &self,
        project_id: &str,
        chapter_id: &str,
        target_beat_sort_key: &str,
        mut base_state: BTreeMap<String, BTreeMap<String, serde_json::Value>>,
    ) -> Result<BTreeMap<String, BTreeMap<String, serde_json::Value>>, DbError> {
        let mut stmt = self.conn.prepare(
            "SELECT se.entity_id, se.field_path, se.op_kind, se.new_value_json
             FROM state_events se
             JOIN v_active_beats b ON b.id = se.beat_id
             JOIN chapters c ON c.id = b.chapter_id
             WHERE se.project_id = ?1
               AND se.chapter_id = ?2
               AND c.deleted_at IS NULL
               AND b.sort_key < ?3
               AND se.commit_status IN ('COMMITTED', 'STAGING')
               AND se.modality = 'FACT'
             ORDER BY c.sort_key ASC, b.sort_key ASC, se.event_seq ASC, se.id ASC",
        )?;

        let rows = stmt.query_map(params![project_id, chapter_id, target_beat_sort_key], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;

        for row in rows {
            let (entity_id, field_path, op_kind, val_json) = row?;
            let val: serde_json::Value =
                serde_json::from_str(&val_json).unwrap_or(serde_json::Value::Null);
            let fields = base_state.entry(entity_id).or_default();
            match op_kind.as_str() {
                "SET" => {
                    fields.insert(field_path, val);
                }
                "INC" => {
                    let cur = fields.get(&field_path).and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let delta = val.as_f64().unwrap_or(0.0);
                    let next = cur + delta;
                    if next.is_finite() {
                        fields.insert(field_path, serde_json::json!(next));
                    }
                }
                "DEC" => {
                    let cur = fields.get(&field_path).and_then(|v| v.as_f64()).unwrap_or(0.0);
                    let delta = val.as_f64().unwrap_or(0.0);
                    let next = cur - delta;
                    if next.is_finite() {
                        fields.insert(field_path, serde_json::json!(next));
                    }
                }
                "ADD_SET" => {
                    let arr = fields
                        .entry(field_path)
                        .or_insert_with(|| serde_json::json!([]));
                    if let Some(vec) = arr.as_array_mut() {
                        if !vec.contains(&val) {
                            vec.push(val);
                        }
                    }
                }
                "REMOVE_SET" => {
                    if let Some(vec) = fields.get_mut(&field_path).and_then(|v| v.as_array_mut()) {
                        vec.retain(|x| x != &val);
                    }
                }
                "DELETE" => {
                    fields.remove(&field_path);
                }
                _ => {}
            }
        }
        Ok(base_state)
    }

    pub fn get_chapter_summary(&self, chapter_id: &str) -> Result<Option<ChapterSummary>, DbError> {
        let mut stmt = self.conn.prepare(
            "SELECT chapter_id, active_beat_count, total_word_count, dirty_beat_count,
                    blocked_by_pin_count, truncated_pending_count, committed_beat_count,
                    conflict_copy_count
             FROM v_chapter_status_summary WHERE chapter_id = ?1",
        )?;
        let mut rows = stmt.query(params![chapter_id])?;
        if let Some(r) = rows.next()? {
            Ok(Some(ChapterSummary {
                chapter_id: r.get(0)?,
                active_beat_count: r.get(1)?,
                total_word_count: r.get(2)?,
                dirty_beat_count: r.get(3)?,
                blocked_by_pin_count: r.get(4)?,
                truncated_pending_count: r.get(5)?,
                committed_beat_count: r.get(6)?,
                conflict_copy_count: r.get(7)?,
            }))
        } else {
            Ok(None)
        }
    }
}
