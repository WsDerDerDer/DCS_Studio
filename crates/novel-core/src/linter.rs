use std::collections::{BTreeMap, HashSet};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::canonical::sha256_hex;
use crate::db::{DbError, NovelDb};

/// Rule codes for v1.2 §1.5 Layer A deterministic 0-token rules.
pub const RULE_DEAD_CHAR_ACT: &str = "DEAD_CHAR_ACT";
pub const RULE_DESTROYED_ITEM_USE: &str = "DESTROYED_ITEM_USE";
pub const RULE_TIME_REGRESSION: &str = "TIME_REGRESSION";
pub const RULE_OVERDUE_FORESHADOW: &str = "OVERDUE_FORESHADOW";
pub const RULE_ORPHAN_DEPENDENCY: &str = "ORPHAN_DEPENDENCY";

#[derive(Debug, Error)]
pub enum LinterError {
    #[error("database error: {0}")]
    Db(#[from] DbError),
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("lint issue not found: {0}")]
    NotFound(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LintIssueRecord {
    pub id: String,
    pub project_id: String,
    pub chapter_id: Option<String>,
    pub beat_id: Option<String>,
    pub rule_code: String,
    pub severity: String,
    pub message: String,
    pub evidence_beat_id: Option<String>,
    pub evidence_hash: Option<String>,
    pub evidence_json: String,
    pub status: String,
    pub suppress_reason: Option<String>,
    pub detector_kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LintRunReport {
    pub total_detected: usize,
    pub newly_inserted: usize,
    pub skipped_existing: usize,
    pub issues: Vec<LintIssueRecord>,
}

/// Apply a single atomic state_events operation to the running materialized map.
/// Mirrors `NovelDb::materialize_chapter_prefix_state` semantics exactly.
pub(crate) fn apply_state_op(
    state: &mut BTreeMap<String, BTreeMap<String, serde_json::Value>>,
    entity_id: &str,
    field_path: &str,
    op_kind: &str,
    new_value_json: &str,
) {
    let val: serde_json::Value =
        serde_json::from_str(new_value_json).unwrap_or(serde_json::Value::Null);
    let fields = state.entry(entity_id.to_string()).or_default();
    match op_kind {
        "SET" => {
            fields.insert(field_path.to_string(), val);
        }
        "INC" => {
            let cur = fields.get(field_path).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let delta = val.as_f64().unwrap_or(0.0);
            let next = cur + delta;
            if next.is_finite() {
                fields.insert(field_path.to_string(), serde_json::json!(next));
            }
        }
        "DEC" => {
            let cur = fields.get(field_path).and_then(|v| v.as_f64()).unwrap_or(0.0);
            let delta = val.as_f64().unwrap_or(0.0);
            let next = cur - delta;
            if next.is_finite() {
                fields.insert(field_path.to_string(), serde_json::json!(next));
            }
        }
        "ADD_SET" => {
            let arr = fields
                .entry(field_path.to_string())
                .or_insert_with(|| serde_json::json!([]));
            if let Some(vec) = arr.as_array_mut() {
                if !vec.contains(&val) {
                    vec.push(val);
                }
            }
        }
        "REMOVE_SET" => {
            if let Some(vec) = fields.get_mut(field_path).and_then(|v| v.as_array_mut()) {
                vec.retain(|x| x != &val);
            }
        }
        "DELETE" => {
            fields.remove(field_path);
        }
        _ => {}
    }
}

/// Run all 3 classes of v1.2 §1.5 Layer A deterministic 0-token rules and persist findings
/// to `lint_issues` with `detector_kind = 'RULE_ENGINE'`.
pub fn run_layer_a_lint(
    db: &NovelDb,
    project_id: &str,
    current_chapter_id: Option<&str>,
    hlc_ts: &str,
    now_ms: i64,
) -> Result<LintRunReport, LinterError> {
    let mut candidates = Vec::new();
    candidates.extend(check_dead_or_destroyed_acts(db, project_id)?);
    candidates.extend(check_time_regressions(db, project_id)?);
    candidates.extend(check_overdue_foreshadowings(db, project_id, current_chapter_id)?);
    candidates.extend(check_orphan_dependencies(db, project_id)?);

    let mut report = LintRunReport {
        total_detected: candidates.len(),
        ..Default::default()
    };

    for issue in candidates {
        let existing: Option<String> = db
            .conn()
            .query_row(
                "SELECT id FROM lint_issues
                 WHERE project_id = ?1
                   AND rule_code = ?2
                   AND evidence_json = ?3
                   AND deleted_at IS NULL
                   AND status IN ('OPEN', 'IGNORED', 'ACCEPTED')
                 LIMIT 1",
                params![issue.project_id, issue.rule_code, issue.evidence_json],
                |r| r.get(0),
            )
            .optional()?;

        if existing.is_some() {
            report.skipped_existing += 1;
            continue;
        }

        db.conn().execute(
            "INSERT INTO lint_issues (
                id, project_id, chapter_id, beat_id, rule_code, severity, message,
                evidence_beat_id, evidence_hash, evidence_json, status,
                detector_kind, updated_hlc, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'OPEN', 'RULE_ENGINE', ?11, ?12, ?12)",
            params![
                issue.id,
                issue.project_id,
                issue.chapter_id,
                issue.beat_id,
                issue.rule_code,
                issue.severity,
                issue.message,
                issue.evidence_beat_id,
                issue.evidence_hash,
                issue.evidence_json,
                hlc_ts,
                now_ms,
            ],
        )?;
        report.newly_inserted += 1;
        report.issues.push(issue);
    }

    Ok(report)
}

/// Rule 1: `DEAD_CHAR_ACT` / `DESTROYED_ITEM_USE`.
/// Fires when an entity already materialized as `vital_status = 'DEAD'` or
/// `durability_status = 'DESTROYED'` prior to Beat N has an active `modality = 'FACT'`
/// state event in Beat N with `beats.is_flashback = 0`.
fn check_dead_or_destroyed_acts(
    db: &NovelDb,
    project_id: &str,
) -> Result<Vec<LintIssueRecord>, LinterError> {
    let conn = db.conn();
    let mut world_state: BTreeMap<String, BTreeMap<String, serde_json::Value>> = BTreeMap::new();

    // Seed base attributes from active entities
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
                let fields = world_state.entry(eid).or_default();
                for (k, v) in map {
                    fields.insert(k, v);
                }
            }
        }
    }

    // Iterate active beats strictly in narrative total order
    let mut beat_stmt = conn.prepare(
        "SELECT b.id, b.chapter_id, b.is_flashback, b.content
         FROM v_active_beats b
         JOIN chapters c ON c.id = b.chapter_id
         WHERE b.project_id = ?1
           AND c.deleted_at IS NULL
           AND c.node_type = 'CHAPTER'
         ORDER BY c.sort_key ASC, b.sort_key ASC, b.id ASC",
    )?;
    let beats: Vec<(String, String, i64, String)> = beat_stmt
        .query_map(params![project_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut ev_stmt = conn.prepare(
        "SELECT id, entity_id, field_path, op_kind, new_value_json
         FROM state_events
         WHERE project_id = ?1
           AND beat_id = ?2
           AND commit_status IN ('COMMITTED', 'STAGING')
           AND modality = 'FACT'
         ORDER BY event_seq ASC, id ASC",
    )?;

    let mut issues = Vec::new();
    for (beat_id, chapter_id, is_flashback, content) in beats {
        let events: Vec<(String, String, String, String, String)> = ev_stmt
            .query_map(params![project_id, beat_id], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;

        if is_flashback == 0 {
            let ev_hash = if content.is_empty() {
                None
            } else {
                Some(sha256_hex(&content))
            };
            for (ev_id, entity_id, field_path, op_kind, _val_json) in &events {
                if let Some(fields) = world_state.get(entity_id) {
                    let is_dead = fields
                        .get("vital_status")
                        .and_then(|v| v.as_str())
                        .is_some_and(|s| s.eq_ignore_ascii_case("DEAD"));
                    if is_dead && !(field_path == "vital_status" && op_kind == "SET") {
                        let evidence = serde_json::json!({
                            "rule": RULE_DEAD_CHAR_ACT,
                            "entity_id": entity_id,
                            "prior_vital_status": "DEAD",
                            "event_id": ev_id,
                            "field_path": field_path,
                            "op_kind": op_kind,
                        })
                        .to_string();
                        issues.push(LintIssueRecord {
                            id: Uuid::now_v7().to_string(),
                            project_id: project_id.to_string(),
                            chapter_id: Some(chapter_id.clone()),
                            beat_id: Some(beat_id.clone()),
                            rule_code: RULE_DEAD_CHAR_ACT.to_string(),
                            severity: "ERROR".to_string(),
                            message: format!(
                                "实体 {} 在前序状态中已死亡(DEAD)，但在非回忆 Beat {} 中存在 FACT 动作({})",
                                entity_id, beat_id, field_path
                            ),
                            evidence_beat_id: Some(beat_id.clone()),
                            evidence_hash: ev_hash.clone(),
                            evidence_json: evidence,
                            status: "OPEN".to_string(),
                            suppress_reason: None,
                            detector_kind: "RULE_ENGINE".to_string(),
                        });
                    }

                    let is_destroyed = fields
                        .get("durability_status")
                        .and_then(|v| v.as_str())
                        .is_some_and(|s| s.eq_ignore_ascii_case("DESTROYED"));
                    if is_destroyed && !(field_path == "durability_status" && op_kind == "SET") {
                        let evidence = serde_json::json!({
                            "rule": RULE_DESTROYED_ITEM_USE,
                            "entity_id": entity_id,
                            "prior_durability_status": "DESTROYED",
                            "event_id": ev_id,
                            "field_path": field_path,
                            "op_kind": op_kind,
                        })
                        .to_string();
                        issues.push(LintIssueRecord {
                            id: Uuid::now_v7().to_string(),
                            project_id: project_id.to_string(),
                            chapter_id: Some(chapter_id.clone()),
                            beat_id: Some(beat_id.clone()),
                            rule_code: RULE_DESTROYED_ITEM_USE.to_string(),
                            severity: "ERROR".to_string(),
                            message: format!(
                                "物品 {} 在前序状态中已损毁(DESTROYED)，但在非回忆 Beat {} 中仍被 FACT 使用({})",
                                entity_id, beat_id, field_path
                            ),
                            evidence_beat_id: Some(beat_id.clone()),
                            evidence_hash: ev_hash.clone(),
                            evidence_json: evidence,
                            status: "OPEN".to_string(),
                            suppress_reason: None,
                            detector_kind: "RULE_ENGINE".to_string(),
                        });
                    }
                }
            }
        }

        // Advance world_state using all FACT events of this beat
        for (_ev_id, entity_id, field_path, op_kind, val_json) in events {
            apply_state_op(&mut world_state, &entity_id, &field_path, &op_kind, &val_json);
        }
    }

    Ok(issues)
}

/// Rule 2: `TIME_REGRESSION`.
/// Scans non-flashback `timeline_events` with explicit `world_seq` or `day_index`
/// in narrative total order and flags numeric regressions.
fn check_time_regressions(
    db: &NovelDb,
    project_id: &str,
) -> Result<Vec<LintIssueRecord>, LinterError> {
    let mut stmt = db.conn().prepare(
        "SELECT te.id, te.chapter_id, te.beat_id, te.world_seq, te.day_index, te.title
         FROM timeline_events te
         LEFT JOIN chapters c ON c.id = te.chapter_id AND c.deleted_at IS NULL
         LEFT JOIN v_active_beats b ON b.id = te.beat_id
         WHERE te.project_id = ?1
           AND te.deleted_at IS NULL
           AND te.is_flashback = 0
           AND COALESCE(b.is_flashback, 0) = 0
           AND (te.world_seq IS NOT NULL OR te.day_index IS NOT NULL)
         ORDER BY COALESCE(c.sort_key, '') ASC,
                  COALESCE(b.sort_key, '') ASC,
                  te.created_at ASC,
                  te.id ASC",
    )?;

    let rows = stmt.query_map(params![project_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, Option<String>>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, Option<i64>>(3)?,
            r.get::<_, Option<i64>>(4)?,
            r.get::<_, String>(5)?,
        ))
    })?;

    let mut max_world_seq: Option<(i64, String)> = None;
    let mut max_day_index: Option<(i64, String)> = None;
    let mut issues = Vec::new();

    for row in rows {
        let (tl_id, chapter_id, beat_id, world_seq, day_index, title) = row?;

        if let Some(ws) = world_seq {
            if let Some((prev_ws, ref prev_id)) = max_world_seq {
                if ws < prev_ws {
                    let evidence = serde_json::json!({
                        "rule": RULE_TIME_REGRESSION,
                        "coordinate": "world_seq",
                        "timeline_event_id": tl_id,
                        "previous_event_id": prev_id,
                        "previous_value": prev_ws,
                        "current_value": ws,
                    })
                    .to_string();
                    issues.push(LintIssueRecord {
                        id: Uuid::now_v7().to_string(),
                        project_id: project_id.to_string(),
                        chapter_id: chapter_id.clone(),
                        beat_id: beat_id.clone(),
                        rule_code: RULE_TIME_REGRESSION.to_string(),
                        severity: "ERROR".to_string(),
                        message: format!(
                            "时间线事件「{}」的 world_seq ({}) 低于前序值 ({})",
                            title, ws, prev_ws
                        ),
                        evidence_beat_id: beat_id.clone(),
                        evidence_hash: None,
                        evidence_json: evidence,
                        status: "OPEN".to_string(),
                        suppress_reason: None,
                        detector_kind: "RULE_ENGINE".to_string(),
                    });
                } else {
                    max_world_seq = Some((ws, tl_id.clone()));
                }
            } else {
                max_world_seq = Some((ws, tl_id.clone()));
            }
        }

        if let Some(di) = day_index {
            if let Some((prev_di, ref prev_id)) = max_day_index {
                if di < prev_di {
                    let evidence = serde_json::json!({
                        "rule": RULE_TIME_REGRESSION,
                        "coordinate": "day_index",
                        "timeline_event_id": tl_id,
                        "previous_event_id": prev_id,
                        "previous_value": prev_di,
                        "current_value": di,
                    })
                    .to_string();
                    issues.push(LintIssueRecord {
                        id: Uuid::now_v7().to_string(),
                        project_id: project_id.to_string(),
                        chapter_id: chapter_id.clone(),
                        beat_id: beat_id.clone(),
                        rule_code: RULE_TIME_REGRESSION.to_string(),
                        severity: "ERROR".to_string(),
                        message: format!(
                            "时间线事件「{}」的 day_index ({}) 低于前序值 ({})",
                            title, di, prev_di
                        ),
                        evidence_beat_id: beat_id.clone(),
                        evidence_hash: None,
                        evidence_json: evidence,
                        status: "OPEN".to_string(),
                        suppress_reason: None,
                        detector_kind: "RULE_ENGINE".to_string(),
                    });
                } else {
                    max_day_index = Some((di, tl_id.clone()));
                }
            } else {
                max_day_index = Some((di, tl_id.clone()));
            }
        }
    }

    Ok(issues)
}

/// Rule 3a: `OVERDUE_FORESHADOW`.
/// Detects `OPEN` / `HINTED` foreshadowings whose `target_chapter_id` sort_key is strictly
/// earlier than the current chapter's sort_key.
fn check_overdue_foreshadowings(
    db: &NovelDb,
    project_id: &str,
    current_chapter_id: Option<&str>,
) -> Result<Vec<LintIssueRecord>, LinterError> {
    let conn = db.conn();
    let current_sort_key: Option<String> = match current_chapter_id {
        Some(cid) => conn
            .query_row(
                "SELECT sort_key FROM chapters
                 WHERE id = ?1 AND project_id = ?2 AND deleted_at IS NULL",
                params![cid, project_id],
                |r| r.get(0),
            )
            .optional()?,
        None => conn
            .query_row(
                "SELECT MAX(sort_key) FROM chapters
                 WHERE project_id = ?1 AND node_type = 'CHAPTER' AND deleted_at IS NULL",
                params![project_id],
                |r| r.get(0),
            )
            .optional()?
            .flatten(),
    };

    let Some(cur_key) = current_sort_key else {
        return Ok(Vec::new());
    };

    let mut stmt = conn.prepare(
        "SELECT f.id, f.title, f.status, f.target_chapter_id, c.sort_key, f.evidence_beat_id
         FROM foreshadowings f
         JOIN chapters c ON c.id = f.target_chapter_id
         WHERE f.project_id = ?1
           AND f.deleted_at IS NULL
           AND c.deleted_at IS NULL
           AND f.status IN ('OPEN', 'HINTED')
           AND c.sort_key < ?2",
    )?;

    let rows = stmt.query_map(params![project_id, cur_key], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, Option<String>>(5)?,
        ))
    })?;

    let mut issues = Vec::new();
    for row in rows {
        let (fs_id, title, status, target_chap_id, target_sort_key, ev_beat_id) = row?;
        let evidence = serde_json::json!({
            "rule": RULE_OVERDUE_FORESHADOW,
            "foreshadowing_id": fs_id,
            "status": status,
            "target_chapter_id": target_chap_id,
            "target_sort_key": target_sort_key,
            "current_sort_key": cur_key,
        })
        .to_string();
        issues.push(LintIssueRecord {
            id: Uuid::now_v7().to_string(),
            project_id: project_id.to_string(),
            chapter_id: current_chapter_id
                .map(ToOwned::to_owned)
                .or_else(|| Some(target_chap_id.clone())),
            beat_id: None,
            rule_code: RULE_OVERDUE_FORESHADOW.to_string(),
            severity: "WARN".to_string(),
            message: format!(
                "伏笔「{}」状态仍为 {}，但已超过目标回收章({})",
                title, status, target_chap_id
            ),
            evidence_beat_id: ev_beat_id,
            evidence_hash: None,
            evidence_json: evidence,
            status: "OPEN".to_string(),
            suppress_reason: None,
            detector_kind: "RULE_ENGINE".to_string(),
        });
    }

    Ok(issues)
}

/// Rule 3b: `ORPHAN_DEPENDENCY`.
/// Detects active `dependency_edges` whose target points to a soft-deleted or missing record.
fn check_orphan_dependencies(
    db: &NovelDb,
    project_id: &str,
) -> Result<Vec<LintIssueRecord>, LinterError> {
    let conn = db.conn();

    // Load active target ID sets once to avoid N+1 SQL queries
    let load_ids = |sql: &str| -> Result<HashSet<String>, rusqlite::Error> {
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt.query_map(params![project_id], |r| r.get::<_, String>(0))?;
        rows.collect()
    };

    let active_chapters = load_ids(
        "SELECT id FROM chapters WHERE project_id = ?1 AND deleted_at IS NULL",
    )?;
    let active_beats = load_ids(
        "SELECT id FROM v_active_beats WHERE project_id = ?1",
    )?;
    let active_foreshadowings = load_ids(
        "SELECT id FROM foreshadowings WHERE project_id = ?1 AND deleted_at IS NULL",
    )?;
    let active_timelines = load_ids(
        "SELECT id FROM timeline_events WHERE project_id = ?1 AND deleted_at IS NULL",
    )?;
    let active_lints = load_ids(
        "SELECT id FROM lint_issues WHERE project_id = ?1 AND deleted_at IS NULL",
    )?;

    let mut stmt = conn.prepare(
        "SELECT id, source_kind, source_id, target_kind, target_id, edge_kind
         FROM dependency_edges
         WHERE project_id = ?1 AND deleted_at IS NULL",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
            r.get::<_, String>(4)?,
            r.get::<_, String>(5)?,
        ))
    })?;

    let mut issues = Vec::new();
    for row in rows {
        let (edge_id, src_kind, src_id, tgt_kind, tgt_id, edge_kind) = row?;
        let exists = match tgt_kind.as_str() {
            "CHAPTER" => active_chapters.contains(&tgt_id),
            "BEAT" => active_beats.contains(&tgt_id),
            "FORESHADOW" => active_foreshadowings.contains(&tgt_id),
            "TIMELINE" => active_timelines.contains(&tgt_id),
            "LINT" => active_lints.contains(&tgt_id),
            _ => false,
        };
        if !exists {
            let evidence = serde_json::json!({
                "rule": RULE_ORPHAN_DEPENDENCY,
                "edge_id": edge_id,
                "source_kind": src_kind,
                "source_id": src_id,
                "target_kind": tgt_kind,
                "target_id": tgt_id,
                "edge_kind": edge_kind,
            })
            .to_string();
            issues.push(LintIssueRecord {
                id: Uuid::now_v7().to_string(),
                project_id: project_id.to_string(),
                chapter_id: if src_kind == "CHAPTER" {
                    Some(src_id.clone())
                } else {
                    None
                },
                beat_id: if src_kind == "BEAT" {
                    Some(src_id.clone())
                } else {
                    None
                },
                rule_code: RULE_ORPHAN_DEPENDENCY.to_string(),
                severity: "WARN".to_string(),
                message: format!(
                    "依赖边 {} 指向已软删或不存在的目标 {}:{}",
                    edge_id, tgt_kind, tgt_id
                ),
                evidence_beat_id: None,
                evidence_hash: None,
                evidence_json: evidence,
                status: "OPEN".to_string(),
                suppress_reason: None,
                detector_kind: "RULE_ENGINE".to_string(),
            });
        }
    }

    Ok(issues)
}

/// Suppress (ignore) a lint issue and persist the author's reason.
pub fn suppress_lint_issue(
    db: &NovelDb,
    issue_id: &str,
    reason: &str,
    hlc_ts: &str,
    now_ms: i64,
) -> Result<(), LinterError> {
    let updated = db.conn().execute(
        "UPDATE lint_issues
         SET status = 'IGNORED', suppress_reason = ?1, updated_hlc = ?2, updated_at = ?3
         WHERE id = ?4 AND deleted_at IS NULL",
        params![reason, hlc_ts, now_ms, issue_id],
    )?;
    if updated == 0 {
        return Err(LinterError::NotFound(issue_id.to_string()));
    }
    Ok(())
}

/// Query all open (non-deleted) lint issues for a project.
pub fn list_open_lint_issues(
    db: &NovelDb,
    project_id: &str,
) -> Result<Vec<LintIssueRecord>, LinterError> {
    let mut stmt = db.conn().prepare(
        "SELECT id, project_id, chapter_id, beat_id, rule_code, severity, message,
                evidence_beat_id, evidence_hash, evidence_json, status, suppress_reason,
                detector_kind
         FROM lint_issues
         WHERE project_id = ?1 AND deleted_at IS NULL AND status = 'OPEN'
         ORDER BY CASE severity WHEN 'ERROR' THEN 1 WHEN 'WARN' THEN 2 ELSE 3 END,
                  created_at ASC",
    )?;
    let rows = stmt.query_map(params![project_id], |r| {
        Ok(LintIssueRecord {
            id: r.get(0)?,
            project_id: r.get(1)?,
            chapter_id: r.get(2)?,
            beat_id: r.get(3)?,
            rule_code: r.get(4)?,
            severity: r.get(5)?,
            message: r.get(6)?,
            evidence_beat_id: r.get(7)?,
            evidence_hash: r.get(8)?,
            evidence_json: r.get(9)?,
            status: r.get(10)?,
            suppress_reason: r.get(11)?,
            detector_kind: r.get(12)?,
        })
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed_project_and_chapter(db: &NovelDb, proj_id: &str, chap_id: &str, sort_key: &str) {
        db.conn()
            .execute(
                "INSERT INTO projects (id, title, created_at, updated_at) VALUES (?1, 'Test', 1, 1)",
                params![proj_id],
            )
            .unwrap();
        insert_chapter(db, proj_id, chap_id, sort_key);
    }

    fn insert_chapter(db: &NovelDb, proj_id: &str, chap_id: &str, sort_key: &str) {
        db.conn()
            .execute(
                "INSERT INTO chapters (id, project_id, node_type, sort_key, title, updated_hlc, created_at, updated_at)
                 VALUES (?1, ?2, 'CHAPTER', ?3, ?1, 'hlc1', 1, 1)",
                params![chap_id, proj_id, sort_key],
            )
            .unwrap();
    }

    fn insert_beat(
        db: &NovelDb,
        proj_id: &str,
        chap_id: &str,
        beat_id: &str,
        sort_key: &str,
        is_flashback: i64,
    ) {
        db.conn()
            .execute(
                "INSERT INTO beats (id, project_id, chapter_id, sort_key, is_flashback, updated_hlc, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 'hlc1', 1, 1)",
                params![beat_id, proj_id, chap_id, sort_key, is_flashback],
            )
            .unwrap();
    }

    fn insert_entity(db: &NovelDb, proj_id: &str, ent_id: &str, ent_type: &str) {
        db.conn()
            .execute(
                "INSERT INTO entities (id, project_id, entity_type, name, updated_hlc, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?1, 'hlc1', 1, 1)",
                params![ent_id, proj_id, ent_type],
            )
            .unwrap();
    }

    fn insert_state_event(
        db: &NovelDb,
        proj_id: &str,
        chap_id: &str,
        beat_id: &str,
        ev_id: &str,
        entity_id: &str,
        field_path: &str,
        modality: &str,
        new_value_json: &str,
    ) {
        db.conn()
            .execute(
                "INSERT INTO state_events (
                    id, project_id, tx_id, chapter_id, beat_id, event_seq, idempotency_key,
                    entity_id, event_type, field_path, op_kind, modality, new_value_json,
                    commit_status, hlc_ts, created_at
                 ) VALUES (?1, ?2, ?1, ?3, ?4, 1, ?1, ?5, 'EXPLICIT_DELTA', ?6, 'SET', ?7, ?8, 'COMMITTED', 'hlc1', 1)",
                params![ev_id, proj_id, chap_id, beat_id, entity_id, field_path, modality, new_value_json],
            )
            .unwrap();
    }

    #[test]
    fn test_dead_char_and_destroyed_item_respect_modality_and_flashback() {
        let db = NovelDb::open_in_memory().unwrap();
        seed_project_and_chapter(&db, "p1", "c1", "0001");
        insert_entity(&db, "p1", "hero", "CHARACTER");
        insert_entity(&db, "p1", "sword", "ITEM");
        insert_beat(&db, "p1", "c1", "b1", "0001", 0);
        insert_beat(&db, "p1", "c1", "b2", "0002", 1); // flashback -> exempt
        insert_beat(&db, "p1", "c1", "b3", "0003", 0); // DIALOGUE_CLAIM -> exempt
        insert_beat(&db, "p1", "c1", "b4", "0004", 0); // FACT -> triggers ERROR

        insert_state_event(&db, "p1", "c1", "b1", "e1", "hero", "vital_status", "FACT", "\"DEAD\"");
        insert_state_event(&db, "p1", "c1", "b1", "e2", "sword", "durability_status", "FACT", "\"DESTROYED\"");
        // Flashback beat
        insert_state_event(&db, "p1", "c1", "b2", "e3", "hero", "location", "FACT", "\"Academy\"");
        // Non-FACT beat
        insert_state_event(&db, "p1", "c1", "b3", "e4", "hero", "location", "DIALOGUE_CLAIM", "\"Palace\"");
        // Violating FACT beats
        insert_state_event(&db, "p1", "c1", "b4", "e5", "hero", "location", "FACT", "\"Market\"");
        insert_state_event(&db, "p1", "c1", "b4", "e6", "sword", "owner", "FACT", "\"villain\"");

        let report = run_layer_a_lint(&db, "p1", Some("c1"), "hlc2", 10).unwrap();
        assert_eq!(report.newly_inserted, 2);
        let codes: HashSet<_> = report.issues.iter().map(|i| i.rule_code.as_str()).collect();
        assert!(codes.contains(RULE_DEAD_CHAR_ACT));
        assert!(codes.contains(RULE_DESTROYED_ITEM_USE));

        // Re-running is idempotent
        let report2 = run_layer_a_lint(&db, "p1", Some("c1"), "hlc3", 20).unwrap();
        assert_eq!(report2.newly_inserted, 0);
        assert_eq!(report2.skipped_existing, 2);
    }

    #[test]
    fn test_time_regression_overdue_foreshadow_and_orphan_dep_and_suppress() {
        let db = NovelDb::open_in_memory().unwrap();
        seed_project_and_chapter(&db, "p1", "c1", "0001");
        insert_chapter(&db, "p1", "c2", "0002");
        insert_beat(&db, "p1", "c1", "b1", "0001", 0);
        insert_beat(&db, "p1", "c2", "b2", "0001", 0);
        insert_beat(&db, "p1", "c2", "b_del", "0002", 0);
        db.conn()
            .execute("UPDATE beats SET deleted_at = 5 WHERE id = 'b_del'", [])
            .unwrap();

        // Timeline regression
        db.conn()
            .execute(
                "INSERT INTO timeline_events (id, project_id, world_seq, day_index, chapter_id, beat_id, title, is_flashback, updated_hlc, created_at, updated_at)
                 VALUES ('t1', 'p1', 10, 5, 'c1', 'b1', 'Day 5', 0, 'hlc1', 1, 1),
                        ('t2', 'p1', 8, 3, 'c2', 'b2', 'Day 3 Regression', 0, 'hlc1', 2, 2)",
                [],
            )
            .unwrap();

        // Overdue foreshadow
        db.conn()
            .execute(
                "INSERT INTO foreshadowings (id, project_id, title, target_chapter_id, status, updated_hlc, created_at, updated_at)
                 VALUES ('f1', 'p1', 'Lost Key', 'c1', 'OPEN', 'hlc1', 1, 1)",
                [],
            )
            .unwrap();

        // Orphan dependency edge pointing to soft-deleted beat
        db.conn()
            .execute(
                "INSERT INTO dependency_edges (id, project_id, source_kind, source_id, target_kind, target_id, edge_kind, updated_hlc, created_at)
                 VALUES ('d1', 'p1', 'BEAT', 'b1', 'BEAT', 'b_del', 'REQUIRES', 'hlc1', 1)",
                [],
            )
            .unwrap();

        let report = run_layer_a_lint(&db, "p1", Some("c2"), "hlc2", 10).unwrap();
        let codes: HashSet<_> = report.issues.iter().map(|i| i.rule_code.as_str()).collect();
        assert!(codes.contains(RULE_TIME_REGRESSION));
        assert!(codes.contains(RULE_OVERDUE_FORESHADOW));
        assert!(codes.contains(RULE_ORPHAN_DEPENDENCY));

        // Suppress one issue
        let fs_issue_id = report
            .issues
            .iter()
            .find(|i| i.rule_code == RULE_OVERDUE_FORESHADOW)
            .unwrap()
            .id
            .clone();
        suppress_lint_issue(&db, &fs_issue_id, "Delayed to Volume 2", "hlc3", 30).unwrap();
        let open = list_open_lint_issues(&db, "p1").unwrap();
        assert!(!open.iter().any(|i| i.id == fs_issue_id));
    }
}
