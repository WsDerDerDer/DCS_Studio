use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use rusqlite::params;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::db::{DbError, NovelDb};

/// Current sync_ops & JSONL schema version (v1.2).
pub const CURRENT_SCHEMA_VER: i64 = 1;
pub const INSTANCE_FILE_NAME: &str = "dcs_instance.json";
pub const LAST_OPENED_FILE_NAME: &str = ".last_opened_instance";

#[derive(Debug, Error)]
pub enum SyncMetaError {
    #[error("database error: {0}")]
    Db(#[from] DbError),
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("invalid identifier: {0}")]
    InvalidId(String),
}

/// Validates that an identifier used in filesystem paths contains only non-empty ASCII
/// `[A-Za-z0-9_-]` characters, blocking `.`, `..`, `/`, `\`, and path traversal.
pub fn validate_safe_id(id: &str) -> Result<(), SyncMetaError> {
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(SyncMetaError::InvalidId(format!(
            "unsafe identifier '{id}': only non-empty ASCII [A-Za-z0-9_-] allowed"
        )));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct OsInstanceRecord {
    installation_instance_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DeviceMetaRecord {
    device_id: String,
    installation_instance_id: String,
    schema_ver: i64,
    branched_from: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ResolvedDeviceIdentity {
    pub installation_instance_id: String,
    pub device_id: String,
    pub clone_detected: bool,
    pub previous_instance_id: Option<String>,
}

/// Resolve the installation-scoped `device_id` stored OUTSIDE `.nproj`.
///
/// Per v1.2 §3.2:
/// - Reads or creates `installation_instance_id` (UUIDv4) inside `os_app_data_dir/dcs_instance.json`.
/// - Compares against `project_sync_dir/devices/.last_opened_instance`.
/// - On mismatch (project folder copied or restored from `.zip`), automatically derives a new
///   `device_id` branch and updates `devices/<device_id>/meta.json` + `.last_opened_instance`.
pub fn resolve_installation_device_id(
    os_app_data_dir: &Path,
    project_sync_dir: &Path,
) -> Result<ResolvedDeviceIdentity, SyncMetaError> {
    fs::create_dir_all(os_app_data_dir)?;
    let instance_path = os_app_data_dir.join(INSTANCE_FILE_NAME);
    let installation_instance_id = if instance_path.exists() {
        let raw = fs::read_to_string(&instance_path)?;
        let rec: OsInstanceRecord = serde_json::from_str(&raw)?;
        validate_safe_id(&rec.installation_instance_id)?;
        rec.installation_instance_id
    } else {
        let new_id = Uuid::new_v4().to_string();
        let rec = OsInstanceRecord {
            installation_instance_id: new_id.clone(),
        };
        fs::write(&instance_path, serde_json::to_string_pretty(&rec)?)?;
        new_id
    };

    let devices_dir = project_sync_dir.join("devices");
    fs::create_dir_all(&devices_dir)?;
    let last_opened_path = devices_dir.join(LAST_OPENED_FILE_NAME);

    let (device_id, clone_detected, previous_instance_id) = if last_opened_path.exists() {
        let prev = fs::read_to_string(&last_opened_path)?.trim().to_string();
        if prev.is_empty() || prev == installation_instance_id {
            (installation_instance_id.clone(), false, None)
        } else {
            let branched = format!("{}-{}", &installation_instance_id[..8.min(installation_instance_id.len())], Uuid::new_v4().simple());
            (branched, true, Some(prev))
        }
    } else {
        (installation_instance_id.clone(), false, None)
    };

    fs::write(&last_opened_path, &installation_instance_id)?;

    let dev_dir = devices_dir.join(&device_id);
    fs::create_dir_all(&dev_dir)?;
    let meta = DeviceMetaRecord {
        device_id: device_id.clone(),
        installation_instance_id: installation_instance_id.clone(),
        schema_ver: CURRENT_SCHEMA_VER,
        branched_from: previous_instance_id.clone(),
    };
    fs::write(dev_dir.join("meta.json"), serde_json::to_string_pretty(&meta)?)?;

    Ok(ResolvedDeviceIdentity {
        installation_instance_id,
        device_id,
        clone_detected,
        previous_instance_id,
    })
}

/// Controls whether runtime `sync_ops` writes are active.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum SyncMode {
    /// `v1.0-alpha`: schema exists, runtime OpLog writes are skipped.
    DisabledAlpha,
    /// `v1.0-GA` / `v1.5`: append local transactions to `sync_ops`.
    Enabled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewSyncOp {
    pub project_id: String,
    pub device_id: String,
    pub hlc_ts: String,
    pub entity_table: String,
    pub record_id: String,
    pub op_type: String,
    pub payload_json: String,
    pub base_hlc: Option<String>,
    pub now_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SyncOpRecord {
    pub op_id: String,
    pub project_id: String,
    pub schema_ver: i64,
    pub hlc_ts: String,
    pub device_id: String,
    pub device_seq: i64,
    pub entity_table: String,
    pub record_id: String,
    pub op_type: String,
    pub payload_json: String,
    pub base_hlc: Option<String>,
    pub created_at: i64,
}

/// Append a single transaction record to `sync_ops` with `schema_ver = 1` and strictly
/// increasing per-device `device_seq`. Returns `Ok(None)` under `SyncMode::DisabledAlpha`.
pub fn append_sync_op(
    db: &NovelDb,
    mode: SyncMode,
    input: &NewSyncOp,
) -> Result<Option<SyncOpRecord>, SyncMetaError> {
    if mode == SyncMode::DisabledAlpha {
        return Ok(None);
    }

    let next_seq: i64 = db.conn().query_row(
        "SELECT COALESCE(MAX(device_seq), 0) + 1 FROM sync_ops WHERE device_id = ?1",
        params![input.device_id],
        |r| r.get(0),
    )?;

    let op_id = Uuid::now_v7().to_string();
    db.conn().execute(
        "INSERT INTO sync_ops (
            op_id, project_id, schema_ver, hlc_ts, device_id, device_seq,
            entity_table, record_id, op_type, payload_json, base_hlc,
            applied_local, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 1, ?12)",
        params![
            op_id,
            input.project_id,
            CURRENT_SCHEMA_VER,
            input.hlc_ts,
            input.device_id,
            next_seq,
            input.entity_table,
            input.record_id,
            input.op_type,
            input.payload_json,
            input.base_hlc,
            input.now_ms,
        ],
    )?;

    Ok(Some(SyncOpRecord {
        op_id,
        project_id: input.project_id.clone(),
        schema_ver: CURRENT_SCHEMA_VER,
        hlc_ts: input.hlc_ts.clone(),
        device_id: input.device_id.clone(),
        device_seq: next_seq,
        entity_table: input.entity_table.clone(),
        record_id: input.record_id.clone(),
        op_type: input.op_type.clone(),
        payload_json: input.payload_json.clone(),
        base_hlc: input.base_hlc.clone(),
        created_at: input.now_ms,
    }))
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum SchemaCompatStatus {
    Compatible { local_ver: i64, remote_ver: i64 },
    ReadOnlyUpgradeRequired { local_ver: i64, remote_ver: i64 },
}

/// Check forward compatibility against a remote `sync_ops` / JSONL `schema_ver`.
/// Older clients MUST drop to read-only mode when encountering a higher `schema_ver`.
pub fn check_schema_ver_compat(remote_schema_ver: i64) -> SchemaCompatStatus {
    if remote_schema_ver > CURRENT_SCHEMA_VER {
        SchemaCompatStatus::ReadOnlyUpgradeRequired {
            local_ver: CURRENT_SCHEMA_VER,
            remote_ver: remote_schema_ver,
        }
    } else {
        SchemaCompatStatus::Compatible {
            local_ver: CURRENT_SCHEMA_VER,
            remote_ver: remote_schema_ver,
        }
    }
}

/// Determine whether an offline device requires the 3-step Rebase protocol.
pub fn needs_rebase(
    device_cursor_hlc: &str,
    min_supported_hlc: Option<&str>,
    device_epoch: i64,
    compaction_epoch: i64,
) -> bool {
    if device_epoch < compaction_epoch {
        return true;
    }
    if let Some(min_hlc) = min_supported_hlc {
        if device_cursor_hlc < min_hlc {
            return true;
        }
    }
    false
}

/// 3-step Rebase state machine skeleton per v1.2 §3.4:
/// 1. Backup pending unuploaded `sync_ops` to `sync/conflict_backup/<device_id>_<ts>.jsonl`
/// 2. Reset local baseline from latest Checkpoint
/// 3. Replay `UPDATE_TEXT` ops via 3-Way Merge or emit `CONFLICT_COPY`
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum RebasePhase {
    PendingBackup,
    BackupCompleted {
        backup_path: String,
        backed_up_count: usize,
    },
    CheckpointReset {
        checkpoint_hash: String,
        new_epoch: i64,
    },
    ReplayCompleted {
        auto_merged_count: usize,
        conflict_copy_ids: Vec<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum ReplayOutcome {
    AutoMergedThreeWay,
    ConflictCopy {
        conflict_copy_beat_id: String,
        reason: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebaseState {
    pub project_id: String,
    pub device_id: String,
    pub device_epoch: i64,
    pub compaction_epoch: i64,
    pub phase: RebasePhase,
    pub backup_path: Option<String>,
    pub checkpoint_hash: Option<String>,
    pub conflict_copy_ids: Vec<String>,
}

impl RebaseState {
    pub fn start(
        project_id: impl Into<String>,
        device_id: impl Into<String>,
        device_epoch: i64,
        compaction_epoch: i64,
    ) -> Self {
        Self {
            project_id: project_id.into(),
            device_id: device_id.into(),
            device_epoch,
            compaction_epoch,
            phase: RebasePhase::PendingBackup,
            backup_path: None,
            checkpoint_hash: None,
            conflict_copy_ids: Vec::new(),
        }
    }

    pub fn record_backup(&mut self, backup_path: String, backed_up_count: usize) {
        self.backup_path = Some(backup_path.clone());
        self.phase = RebasePhase::BackupCompleted {
            backup_path,
            backed_up_count,
        };
    }

    pub fn record_checkpoint_reset(&mut self, checkpoint_hash: String, new_epoch: i64) {
        self.checkpoint_hash = Some(checkpoint_hash.clone());
        self.device_epoch = new_epoch;
        self.phase = RebasePhase::CheckpointReset {
            checkpoint_hash,
            new_epoch,
        };
    }

    pub fn record_replay_results(&mut self, outcomes: &[ReplayOutcome]) {
        let mut auto_merged_count = 0usize;
        let mut conflict_copy_ids = Vec::new();
        for o in outcomes {
            match o {
                ReplayOutcome::AutoMergedThreeWay => auto_merged_count += 1,
                ReplayOutcome::ConflictCopy {
                    conflict_copy_beat_id,
                    ..
                } => conflict_copy_ids.push(conflict_copy_beat_id.clone()),
            }
        }
        self.conflict_copy_ids = conflict_copy_ids.clone();
        self.phase = RebasePhase::ReplayCompleted {
            auto_merged_count,
            conflict_copy_ids,
        };
    }
}

/// Step 1 helper: export all unuploaded (`exported_seg IS NULL`) local `sync_ops` for a device
/// into `conflict_backup_dir/<device_id>_<now_ms>.jsonl`.
pub fn backup_pending_ops_to_jsonl(
    db: &NovelDb,
    project_id: &str,
    device_id: &str,
    conflict_backup_dir: &Path,
    now_ms: i64,
) -> Result<(PathBuf, usize), SyncMetaError> {
    validate_safe_id(device_id)?;
    fs::create_dir_all(conflict_backup_dir)?;
    let out_path = conflict_backup_dir.join(format!("{}_{}.jsonl", device_id, now_ms));

    let mut stmt = db.conn().prepare(
        "SELECT op_id, project_id, schema_ver, hlc_ts, device_id, device_seq,
                entity_table, record_id, op_type, payload_json, base_hlc, created_at
         FROM sync_ops
         WHERE project_id = ?1 AND device_id = ?2 AND exported_seg IS NULL
         ORDER BY device_seq ASC",
    )?;
    let rows = stmt.query_map(params![project_id, device_id], |r| {
        Ok(SyncOpRecord {
            op_id: r.get(0)?,
            project_id: r.get(1)?,
            schema_ver: r.get(2)?,
            hlc_ts: r.get(3)?,
            device_id: r.get(4)?,
            device_seq: r.get(5)?,
            entity_table: r.get(6)?,
            record_id: r.get(7)?,
            op_type: r.get(8)?,
            payload_json: r.get(9)?,
            base_hlc: r.get(10)?,
            created_at: r.get(11)?,
        })
    })?;

    let file = File::create(&out_path)?;
    let mut writer = BufWriter::new(file);
    let mut count = 0usize;
    for row in rows {
        let rec = row?;
        let line = serde_json::to_string(&rec)?;
        writeln!(writer, "{line}")?;
        count += 1;
    }
    writer.flush()?;

    Ok((out_path, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dcs_sync_meta_{}_{}", name, Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_device_id_clone_detection() {
        let os_dir_a = temp_dir("os_a");
        let os_dir_b = temp_dir("os_b");
        let proj_sync = temp_dir("proj_sync");

        let first = resolve_installation_device_id(&os_dir_a, &proj_sync).unwrap();
        assert!(!first.clone_detected);
        assert_eq!(first.device_id, first.installation_instance_id);

        // Re-open on same OS installation -> no clone
        let second = resolve_installation_device_id(&os_dir_a, &proj_sync).unwrap();
        assert!(!second.clone_detected);
        assert_eq!(second.device_id, first.device_id);

        // Open same copied project on another OS installation -> clone detected & branched
        let cloned = resolve_installation_device_id(&os_dir_b, &proj_sync).unwrap();
        assert!(cloned.clone_detected);
        assert_ne!(cloned.device_id, first.device_id);
        assert_eq!(
            cloned.previous_instance_id.as_deref(),
            Some(first.installation_instance_id.as_str())
        );

        let _ = fs::remove_dir_all(&os_dir_a);
        let _ = fs::remove_dir_all(&os_dir_b);
        let _ = fs::remove_dir_all(&proj_sync);
    }

    #[test]
    fn test_append_sync_op_alpha_skip_and_seq_increment() {
        let db = NovelDb::open_in_memory().unwrap();
        db.conn()
            .execute(
                "INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p1', 'Test', 1, 1)",
                [],
            )
            .unwrap();

        let input = NewSyncOp {
            project_id: "p1".to_string(),
            device_id: "dev-1".to_string(),
            hlc_ts: "2026-12-26T00:00:01Z:0001".to_string(),
            entity_table: "beats".to_string(),
            record_id: "b1".to_string(),
            op_type: "UPDATE_TEXT".to_string(),
            payload_json: "{\"hash\":\"abc\"}".to_string(),
            base_hlc: None,
            now_ms: 100,
        };

        assert!(append_sync_op(&db, SyncMode::DisabledAlpha, &input).unwrap().is_none());

        let op1 = append_sync_op(&db, SyncMode::Enabled, &input).unwrap().unwrap();
        let op2 = append_sync_op(&db, SyncMode::Enabled, &input).unwrap().unwrap();
        assert_eq!(op1.schema_ver, 1);
        assert_eq!(op1.device_seq, 1);
        assert_eq!(op2.device_seq, 2);

        let backup_dir = temp_dir("conflict_backup");
        let (path, count) = backup_pending_ops_to_jsonl(&db, "p1", "dev-1", &backup_dir, 999).unwrap();
        assert_eq!(count, 2);
        assert!(path.exists());
        let _ = fs::remove_dir_all(&backup_dir);
    }

    #[test]
    fn test_schema_compat_and_rebase_state_machine() {
        assert_eq!(
            check_schema_ver_compat(1),
            SchemaCompatStatus::Compatible {
                local_ver: 1,
                remote_ver: 1
            }
        );
        assert_eq!(
            check_schema_ver_compat(2),
            SchemaCompatStatus::ReadOnlyUpgradeRequired {
                local_ver: 1,
                remote_ver: 2
            }
        );

        assert!(needs_rebase("hlc_001", Some("hlc_010"), 2, 2));
        assert!(needs_rebase("hlc_020", Some("hlc_010"), 1, 2));
        assert!(!needs_rebase("hlc_020", Some("hlc_010"), 2, 2));

        let mut rebase = RebaseState::start("p1", "dev-1", 1, 2);
        rebase.record_backup("sync/conflict_backup/dev-1_123.jsonl".to_string(), 3);
        rebase.record_checkpoint_reset("a".repeat(64), 2);
        rebase.record_replay_results(&[
            ReplayOutcome::AutoMergedThreeWay,
            ReplayOutcome::ConflictCopy {
                conflict_copy_beat_id: "b_conflict".to_string(),
                reason: "base hash unavailable".to_string(),
            },
        ]);
        assert_eq!(rebase.conflict_copy_ids, vec!["b_conflict".to_string()]);
        assert_eq!(rebase.device_epoch, 2);
    }
}
