use std::collections::BTreeMap;
use std::io::Cursor;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::canonical::sha256_hex;
use crate::db::{DbError, NovelDb};
use crate::linter::apply_state_op;

/// Default zstd compression level for chapter snapshots & external blobs.
pub const DEFAULT_ZSTD_LEVEL: i32 = 3;

/// External snapshot trigger thresholds per v1.2 §3.2.
pub const SNAPSHOT_TRIGGER_OPS: u64 = 50;
pub const SNAPSHOT_TRIGGER_SECS: u64 = 900; // 15 minutes

pub type WorldStateMap = BTreeMap<String, BTreeMap<String, serde_json::Value>>;

#[derive(Debug, Error)]
pub enum SnapshotError {
    #[error("database error: {0}")]
    Db(#[from] DbError),
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("zstd codec error: {0}")]
    Zstd(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("snapshot integrity mismatch: expected {expected}, actual {actual}")]
    HashMismatch { expected: String, actual: String },
    #[error("chapter not found: {0}")]
    ChapterNotFound(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChapterSnapshotMeta {
    pub id: String,
    pub chapter_id: String,
    pub snapshot_hash: String,
    pub event_count: i64,
    pub raw_bytes: usize,
    pub compressed_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadedChapterSnapshot {
    pub id: String,
    pub chapter_id: String,
    pub snapshot_hash: String,
    pub event_count: i64,
    pub valid_status: String,
    pub built_from_hlc: String,
    pub state: WorldStateMap,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SnapshotBlobMeta {
    pub blob_hash: String,
    pub raw_bytes: usize,
    pub compressed_bytes: usize,
    pub deduplicated: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum SnapshotTriggerReason {
    OpCountThreshold,
    CrossDeviceTakeover,
    TimeElapsed,
}

/// Evaluate v1.2 §3.2 external snapshot trigger condition:
/// `ops_since_last >= 50 || cross_device_takeover || elapsed_secs >= 900`.
pub fn should_trigger_external_snapshot(
    ops_since_last: u64,
    cross_device_takeover: bool,
    elapsed_secs: u64,
) -> bool {
    snapshot_trigger_reason(ops_since_last, cross_device_takeover, elapsed_secs).is_some()
}

/// Return the primary reason an external snapshot should be triggered, if any.
pub fn snapshot_trigger_reason(
    ops_since_last: u64,
    cross_device_takeover: bool,
    elapsed_secs: u64,
) -> Option<SnapshotTriggerReason> {
    if cross_device_takeover {
        Some(SnapshotTriggerReason::CrossDeviceTakeover)
    } else if ops_since_last >= SNAPSHOT_TRIGGER_OPS {
        Some(SnapshotTriggerReason::OpCountThreshold)
    } else if elapsed_secs >= SNAPSHOT_TRIGGER_SECS {
        Some(SnapshotTriggerReason::TimeElapsed)
    } else {
        None
    }
}

/// Build (or rebuild) an end-of-chapter materialized state snapshot compressed with zstd,
/// storing it in `state_snapshots` with its full 64-char SHA-256 `snapshot_hash`.
pub fn build_chapter_snapshot(
    db: &NovelDb,
    project_id: &str,
    chapter_id: &str,
    hlc_ts: &str,
    now_ms: i64,
) -> Result<ChapterSnapshotMeta, SnapshotError> {
    let conn = db.conn();

    let target_sort_key: String = conn
        .query_row(
            "SELECT sort_key FROM chapters
             WHERE id = ?1 AND project_id = ?2 AND deleted_at IS NULL",
            params![chapter_id, project_id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| SnapshotError::ChapterNotFound(chapter_id.to_string()))?;

    let mut state: WorldStateMap = BTreeMap::new();
    let mut event_count: i64 = 0;

    // Seed entity base attributes
    {
        let mut ent_stmt = conn.prepare(
            "SELECT id, base_attrs_json FROM entities
             WHERE project_id = ?1 AND deleted_at IS NULL",
        )?;
        let ent_rows = ent_stmt.query_map(params![project_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        for row in ent_rows {
            let (eid, attrs_json) = row?;
            if let Ok(serde_json::Value::Object(map)) =
                serde_json::from_str::<serde_json::Value>(&attrs_json)
            {
                let fields = state.entry(eid).or_default();
                for (k, v) in map {
                    fields.insert(k, v);
                }
            }
        }
    }

    // Replay all FACT events strictly in narrative total order up through `chapter_id`
    {
        let mut stmt = conn.prepare(
            "SELECT se.entity_id, se.field_path, se.op_kind, se.new_value_json
             FROM state_events se
             JOIN v_active_beats b ON b.id = se.beat_id
             JOIN chapters c ON c.id = b.chapter_id
             WHERE se.project_id = ?1
               AND c.deleted_at IS NULL
               AND c.node_type = 'CHAPTER'
               AND c.sort_key <= ?2
               AND se.commit_status IN ('COMMITTED', 'STAGING')
               AND se.modality = 'FACT'
             ORDER BY c.sort_key ASC, b.sort_key ASC, se.event_seq ASC, se.id ASC",
        )?;
        let rows = stmt.query_map(params![project_id, target_sort_key], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        for row in rows {
            let (eid, field_path, op_kind, val_json) = row?;
            apply_state_op(&mut state, &eid, &field_path, &op_kind, &val_json);
            event_count += 1;
        }
    }

    // Canonical deterministic JSON (BTreeMap keys sorted)
    let json_str = serde_json::to_string(&state)?;
    let snapshot_hash = sha256_hex(&json_str);
    let raw_bytes = json_str.len();
    let compressed = zstd::encode_all(Cursor::new(json_str.as_bytes()), DEFAULT_ZSTD_LEVEL)?;
    let compressed_bytes = compressed.len();
    let snap_id = Uuid::now_v7().to_string();

    conn.execute(
        "INSERT INTO state_snapshots (
            id, project_id, chapter_id, snapshot_hash, state_blob_zst,
            event_count, is_pinned, valid_status, built_from_hlc, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 'VALID', ?7, ?8)
         ON CONFLICT(chapter_id) DO UPDATE SET
            snapshot_hash = excluded.snapshot_hash,
            state_blob_zst = excluded.state_blob_zst,
            event_count = excluded.event_count,
            valid_status = 'VALID',
            built_from_hlc = excluded.built_from_hlc,
            created_at = excluded.created_at",
        params![
            snap_id,
            project_id,
            chapter_id,
            snapshot_hash,
            compressed,
            event_count,
            hlc_ts,
            now_ms,
        ],
    )?;

    conn.execute(
        "UPDATE chapters SET state_hash = ?1, updated_hlc = ?2, updated_at = ?3 WHERE id = ?4",
        params![snapshot_hash, hlc_ts, now_ms, chapter_id],
    )?;

    Ok(ChapterSnapshotMeta {
        id: snap_id,
        chapter_id: chapter_id.to_string(),
        snapshot_hash,
        event_count,
        raw_bytes,
        compressed_bytes,
    })
}

/// Load and verify a chapter snapshot from `state_snapshots`.
pub fn load_chapter_snapshot(
    db: &NovelDb,
    chapter_id: &str,
) -> Result<Option<LoadedChapterSnapshot>, SnapshotError> {
    let row: Option<(String, String, Vec<u8>, i64, String, String)> = db
        .conn()
        .query_row(
            "SELECT id, snapshot_hash, state_blob_zst, event_count, valid_status, built_from_hlc
             FROM state_snapshots WHERE chapter_id = ?1",
            params![chapter_id],
            |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()?;

    let Some((id, snapshot_hash, blob_zst, event_count, valid_status, built_from_hlc)) = row else {
        return Ok(None);
    };

    let raw_bytes = zstd::decode_all(Cursor::new(&blob_zst))?;
    let raw_str = String::from_utf8(raw_bytes)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    let actual_hash = sha256_hex(&raw_str);
    if actual_hash != snapshot_hash {
        return Err(SnapshotError::HashMismatch {
            expected: snapshot_hash,
            actual: actual_hash,
        });
    }

    let state: WorldStateMap = serde_json::from_str(&raw_str)?;
    Ok(Some(LoadedChapterSnapshot {
        id,
        chapter_id: chapter_id.to_string(),
        snapshot_hash,
        event_count,
        valid_status,
        built_from_hlc,
        state,
    }))
}

/// Store an external zstd-compressed blob in `snapshot_blobs` with content-addressed deduplication.
pub fn store_snapshot_blob(
    db: &NovelDb,
    raw_bytes: &[u8],
    now_ms: i64,
) -> Result<SnapshotBlobMeta, SnapshotError> {
    let blob_hash = sha256_hex_bytes(raw_bytes);
    let compressed = zstd::encode_all(Cursor::new(raw_bytes), DEFAULT_ZSTD_LEVEL)?;
    let inserted = db.conn().execute(
        "INSERT INTO snapshot_blobs (blob_hash, codec, raw_bytes, compressed_blob, created_at)
         VALUES (?1, 'zstd', ?2, ?3, ?4)
         ON CONFLICT(blob_hash) DO NOTHING",
        params![blob_hash, raw_bytes.len() as i64, compressed, now_ms],
    )?;

    Ok(SnapshotBlobMeta {
        blob_hash,
        raw_bytes: raw_bytes.len(),
        compressed_bytes: compressed.len(),
        deduplicated: inserted == 0,
    })
}

/// Load and verify an external zstd-compressed blob from `snapshot_blobs`.
pub fn load_snapshot_blob(db: &NovelDb, blob_hash: &str) -> Result<Option<Vec<u8>>, SnapshotError> {
    let compressed: Option<Vec<u8>> = db
        .conn()
        .query_row(
            "SELECT compressed_blob FROM snapshot_blobs WHERE blob_hash = ?1",
            params![blob_hash],
            |r| r.get(0),
        )
        .optional()?;

    let Some(blob) = compressed else {
        return Ok(None);
    };

    let raw = zstd::decode_all(Cursor::new(&blob))?;
    let actual_hash = sha256_hex_bytes(&raw);
    if actual_hash != blob_hash {
        return Err(SnapshotError::HashMismatch {
            expected: blob_hash.to_string(),
            actual: actual_hash,
        });
    }
    Ok(Some(raw))
}

fn sha256_hex_bytes(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_chapter_snapshot_build_and_load_roundtrip() {
        let db = NovelDb::open_in_memory().unwrap();
        db.conn()
            .execute(
                "INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p1', 'Test', 1, 1)",
                [],
            )
            .unwrap();
        db.conn()
            .execute(
                "INSERT INTO chapters (id, project_id, node_type, sort_key, title, updated_hlc, created_at, updated_at)
                 VALUES ('c1', 'p1', 'CHAPTER', '0001', 'Ch 1', 'h0', 1, 1)",
                [],
            )
            .unwrap();
        db.conn()
            .execute(
                "INSERT INTO beats (id, project_id, chapter_id, sort_key, updated_hlc, created_at, updated_at)
                 VALUES ('b1', 'p1', 'c1', '0001', 'h0', 1, 1)",
                [],
            )
            .unwrap();
        db.conn()
            .execute(
                "INSERT INTO entities (id, project_id, entity_type, name, base_attrs_json, updated_hlc, created_at, updated_at)
                 VALUES ('hero', 'p1', 'CHARACTER', 'Lin', '{\"hp\":100}', 'h0', 1, 1)",
                [],
            )
            .unwrap();
        db.conn()
            .execute(
                "INSERT INTO state_events (
                    id, project_id, tx_id, chapter_id, beat_id, event_seq, idempotency_key,
                    entity_id, event_type, field_path, op_kind, modality, new_value_json,
                    commit_status, hlc_ts, created_at
                 ) VALUES ('e1', 'p1', 'tx1', 'c1', 'b1', 1, 'k1', 'hero', 'EXPLICIT_DELTA', 'hp', 'DEC', 'FACT', '25', 'COMMITTED', 'h1', 1)",
                [],
            )
            .unwrap();

        let meta = build_chapter_snapshot(&db, "p1", "c1", "h1", 100).unwrap();
        assert_eq!(meta.snapshot_hash.len(), 64);
        assert_eq!(meta.event_count, 1);

        let loaded = load_chapter_snapshot(&db, "c1").unwrap().unwrap();
        assert_eq!(loaded.snapshot_hash, meta.snapshot_hash);
        assert_eq!(loaded.valid_status, "VALID");
        assert_eq!(
            loaded.state["hero"]["hp"].as_f64(),
            Some(75.0)
        );
    }

    #[test]
    fn test_snapshot_blob_dedup_and_trigger_logic() {
        let db = NovelDb::open_in_memory().unwrap();
        let payload = br#"{"chapter":"c1","state":{"hero":{"hp":75}}}"#;

        let first = store_snapshot_blob(&db, payload, 10).unwrap();
        assert!(!first.deduplicated);
        assert_eq!(first.blob_hash.len(), 64);

        let second = store_snapshot_blob(&db, payload, 20).unwrap();
        assert!(second.deduplicated);
        assert_eq!(second.blob_hash, first.blob_hash);

        let loaded = load_snapshot_blob(&db, &first.blob_hash).unwrap().unwrap();
        assert_eq!(loaded, payload);

        assert!(!should_trigger_external_snapshot(49, false, 899));
        assert!(should_trigger_external_snapshot(50, false, 0));
        assert!(should_trigger_external_snapshot(0, true, 0));
        assert!(should_trigger_external_snapshot(0, false, 900));
    }
}
