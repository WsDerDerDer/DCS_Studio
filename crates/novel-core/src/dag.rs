use std::collections::{HashMap, HashSet, VecDeque};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::canonical::sha256_hex;
use crate::db::{DbError, NovelDb};

/// `beats.dirty_flags` bitmask constants (v1.2 frozen contract).
pub const DIRTY_CLEAN: i64 = 0x00;
pub const DIRTY_STATE: i64 = 0x01;
pub const DIRTY_STALE_REVIEW: i64 = 0x02;
pub const DIRTY_SUMMARY: i64 = 0x04;
pub const DIRTY_FTS: i64 = 0x08;
pub const DIRTY_BLOCKED_BY_PIN: i64 = 0x10;
pub const DIRTY_TRUNCATED_PENDING: i64 = 0x20;

/// Default dirty mask applied to impacted unpinned downstream beats.
const DEFAULT_DOWNSTREAM_DIRTY_MASK: i64 = DIRTY_STATE | DIRTY_STALE_REVIEW | DIRTY_SUMMARY;

/// Hard cascade limits per v1.2 §1.5:
/// `min(remaining chapters in current volume, next 10 chapters) AND <= 15 beats`.
pub const MAX_CASCADE_FUTURE_CHAPTERS: usize = 10;
pub const MAX_CASCADE_BEATS: usize = 15;

#[derive(Debug, Error)]
pub enum DagError {
    #[error("database error: {0}")]
    Db(#[from] DbError),
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("record not found: {0}")]
    NotFound(String),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct CascadeReport {
    pub marked_dirty_count: usize,
    pub marked_dirty_beat_ids: Vec<String>,
    pub blocked_by_pin_ids: Vec<String>,
    pub truncated_pending_count: usize,
    pub truncated_pending_beat_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum PinConflictDecision {
    /// Remove `is_pinned` on the beat, clear `BLOCKED_BY_PIN`, and resume cascade downstream.
    UnpinAndContinue,
    /// Keep the beat pinned as a new baseline cutoff, writing a `HUMAN_PIN_CUTOFF` state event.
    PinAsNewBaselineCutoff {
        entity_id: String,
        field_path: String,
        baseline_value_json: String,
        reason: String,
    },
}

#[derive(Debug, Clone)]
struct BeatNode {
    id: String,
    chapter_id: String,
    beat_sort_key: String,
    chapter_sort_key: String,
    is_pinned: bool,
    chapter_is_pinned: bool,
}

/// Propagate dirty flags downstream along both `dependency_edges` and narrative order.
///
/// Enforces:
/// 1. Window hard cap: `min(remaining chapters in current volume, next 10 chapters)`.
/// 2. Beat hard cap: `<= 15` unpinned beats marked dirty; beat #16+ receive `0x20 TRUNCATED_PENDING`.
/// 3. Pin firewall: encounters with `beats.is_pinned = 1` or `chapters.is_pinned = 1` receive
///    `0x10 BLOCKED_BY_PIN` and halt propagation down that branch.
pub fn propagate_dirty_cascade(
    db: &mut NovelDb,
    project_id: &str,
    source_chapter_id: &str,
    source_beat_id: &str,
    hlc_ts: &str,
    now_ms: i64,
) -> Result<CascadeReport, DagError> {
    let tx = db.conn_mut().transaction()?;

    let (src_chap_sort, src_volume_id): (String, Option<String>) = tx
        .query_row(
            "SELECT sort_key, parent_id FROM chapters
             WHERE id = ?1 AND project_id = ?2 AND deleted_at IS NULL",
            params![source_chapter_id, project_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| DagError::NotFound(format!("chapter:{source_chapter_id}")))?;

    let src_beat_sort: String = tx
        .query_row(
            "SELECT sort_key FROM v_active_beats
             WHERE id = ?1 AND chapter_id = ?2 AND project_id = ?3",
            params![source_beat_id, source_chapter_id, project_id],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| DagError::NotFound(format!("beat:{source_beat_id}")))?;

    // Compute allowed chapter window: current volume remaining chapters, capped at +10 future chapters
    let mut chap_stmt = tx.prepare(
        "SELECT id, parent_id, sort_key
         FROM chapters
         WHERE project_id = ?1
           AND node_type = 'CHAPTER'
           AND deleted_at IS NULL
           AND sort_key >= ?2
         ORDER BY sort_key ASC, id ASC",
    )?;
    let all_future_chaps: Vec<(String, Option<String>, String)> = chap_stmt
        .query_map(params![project_id, src_chap_sort], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(chap_stmt);

    let mut allowed_chapter_ids = HashSet::new();
    let mut future_count = 0usize;
    for (cid, parent_id, _sk) in all_future_chaps {
        if parent_id != src_volume_id {
            continue;
        }
        if cid == source_chapter_id {
            allowed_chapter_ids.insert(cid);
        } else if future_count < MAX_CASCADE_FUTURE_CHAPTERS {
            allowed_chapter_ids.insert(cid);
            future_count += 1;
        }
    }

    // Load active beats within the allowed chapter window in deterministic narrative order
    let mut beat_stmt = tx.prepare(
        "SELECT b.id, b.chapter_id, b.sort_key, c.sort_key, b.is_pinned, c.is_pinned
         FROM v_active_beats b
         JOIN chapters c ON c.id = b.chapter_id
         WHERE b.project_id = ?1 AND c.deleted_at IS NULL AND c.node_type = 'CHAPTER'
         ORDER BY c.sort_key ASC, b.sort_key ASC, b.id ASC",
    )?;
    let all_beats: Vec<BeatNode> = beat_stmt
        .query_map(params![project_id], |r| {
            Ok(BeatNode {
                id: r.get(0)?,
                chapter_id: r.get(1)?,
                beat_sort_key: r.get(2)?,
                chapter_sort_key: r.get(3)?,
                is_pinned: r.get::<_, i64>(4)? != 0,
                chapter_is_pinned: r.get::<_, i64>(5)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(beat_stmt);

    let mut beats_by_id: HashMap<String, BeatNode> = HashMap::new();
    let mut beats_by_chapter: HashMap<String, Vec<String>> = HashMap::new();
    let mut narrative_next: HashMap<String, String> = HashMap::new();

    let mut window_beat_ids: Vec<String> = Vec::new();
    for node in all_beats {
        if !allowed_chapter_ids.contains(&node.chapter_id) {
            continue;
        }
        if node.chapter_sort_key > src_chap_sort
            || (node.chapter_sort_key == src_chap_sort && node.beat_sort_key >= src_beat_sort)
        {
            beats_by_chapter
                .entry(node.chapter_id.clone())
                .or_default()
                .push(node.id.clone());
            window_beat_ids.push(node.id.clone());
            beats_by_id.insert(node.id.clone(), node);
        }
    }

    for pair in window_beat_ids.windows(2) {
        narrative_next.insert(pair[0].clone(), pair[1].clone());
    }

    // Load active outgoing dependency_edges
    let mut edge_stmt = tx.prepare(
        "SELECT source_kind, source_id, target_kind, target_id
         FROM dependency_edges
         WHERE project_id = ?1 AND deleted_at IS NULL",
    )?;
    let mut outgoing_beat_edges: HashMap<String, Vec<(String, String)>> = HashMap::new();
    let mut outgoing_chap_edges: HashMap<String, Vec<(String, String)>> = HashMap::new();
    let edge_rows = edge_stmt.query_map(params![project_id], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    })?;
    for row in edge_rows {
        let (sk, sid, tk, tid) = row?;
        match sk.as_str() {
            "BEAT" => outgoing_beat_edges.entry(sid).or_default().push((tk, tid)),
            "CHAPTER" => outgoing_chap_edges.entry(sid).or_default().push((tk, tid)),
            _ => {}
        }
    }
    drop(edge_stmt);

    // Seed BFS queue with direct downstream neighbors of source beat & source chapter
    let mut visited: HashSet<String> = HashSet::new();
    visited.insert(source_beat_id.to_string());
    let mut queue: VecDeque<String> = VecDeque::new();

    if let Some(next_id) = narrative_next.get(source_beat_id) {
        if visited.insert(next_id.clone()) {
            queue.push_back(next_id.clone());
        }
    }
    let seed_edges = outgoing_beat_edges
        .get(source_beat_id)
        .into_iter()
        .flatten()
        .chain(outgoing_chap_edges.get(source_chapter_id).into_iter().flatten());
    for (tk, tid) in seed_edges {
        enqueue_target(
            tk,
            tid,
            &beats_by_id,
            &beats_by_chapter,
            &mut visited,
            &mut queue,
        );
    }

    let mut report = CascadeReport::default();
    let mut stale_chapters: HashSet<String> = HashSet::new();

    while let Some(bid) = queue.pop_front() {
        let Some(node) = beats_by_id.get(&bid) else {
            continue;
        };

        // Pin firewall: block and halt propagation down this branch
        if node.is_pinned || node.chapter_is_pinned {
            tx.execute(
                "UPDATE beats
                 SET dirty_flags = dirty_flags | ?1, updated_hlc = ?2, updated_at = ?3
                 WHERE id = ?4",
                params![DIRTY_BLOCKED_BY_PIN, hlc_ts, now_ms, bid],
            )?;
            report.blocked_by_pin_ids.push(bid);
            continue;
        }

        if report.marked_dirty_count < MAX_CASCADE_BEATS {
            tx.execute(
                "UPDATE beats
                 SET dirty_flags = dirty_flags | ?1, updated_hlc = ?2, updated_at = ?3
                 WHERE id = ?4",
                params![DEFAULT_DOWNSTREAM_DIRTY_MASK, hlc_ts, now_ms, bid],
            )?;
            report.marked_dirty_count += 1;
            report.marked_dirty_beat_ids.push(bid.clone());
            stale_chapters.insert(node.chapter_id.clone());

            // Propagate further along narrative order and dependency_edges
            if let Some(next_id) = narrative_next.get(&bid) {
                if visited.insert(next_id.clone()) {
                    queue.push_back(next_id.clone());
                }
            }
            if let Some(edges) = outgoing_beat_edges.get(&bid) {
                for (tk, tid) in edges {
                    enqueue_target(
                        tk,
                        tid,
                        &beats_by_id,
                        &beats_by_chapter,
                        &mut visited,
                        &mut queue,
                    );
                }
            }
        } else {
            // Beat #16+ truncated by cap: mark 0x20 TRUNCATED_PENDING
            tx.execute(
                "UPDATE beats
                 SET dirty_flags = dirty_flags | ?1, updated_hlc = ?2, updated_at = ?3
                 WHERE id = ?4",
                params![DIRTY_TRUNCATED_PENDING, hlc_ts, now_ms, bid],
            )?;
            report.truncated_pending_count += 1;
            report.truncated_pending_beat_ids.push(bid.clone());

            // Continue walking downstream so every impacted beat past cap gets 0x20
            if let Some(next_id) = narrative_next.get(&bid) {
                if visited.insert(next_id.clone()) {
                    queue.push_back(next_id.clone());
                }
            }
            if let Some(edges) = outgoing_beat_edges.get(&bid) {
                for (tk, tid) in edges {
                    enqueue_target(
                        tk,
                        tid,
                        &beats_by_id,
                        &beats_by_chapter,
                        &mut visited,
                        &mut queue,
                    );
                }
            }
        }
    }

    // Mark state snapshots STALE for chapters containing newly dirtied beats
    for chap_id in stale_chapters {
        tx.execute(
            "UPDATE state_snapshots SET valid_status = 'STALE' WHERE chapter_id = ?1",
            params![chap_id],
        )?;
    }

    tx.commit()?;
    Ok(report)
}

fn enqueue_target(
    target_kind: &str,
    target_id: &str,
    beats_by_id: &HashMap<String, BeatNode>,
    beats_by_chapter: &HashMap<String, Vec<String>>,
    visited: &mut HashSet<String>,
    queue: &mut VecDeque<String>,
) {
    match target_kind {
        "BEAT" => {
            if beats_by_id.contains_key(target_id) && visited.insert(target_id.to_string()) {
                queue.push_back(target_id.to_string());
            }
        }
        "CHAPTER" => {
            if let Some(bids) = beats_by_chapter.get(target_id) {
                for bid in bids {
                    if visited.insert(bid.clone()) {
                        queue.push_back(bid.clone());
                    }
                }
            }
        }
        _ => {}
    }
}

/// Resolve a `0x10 BLOCKED_BY_PIN` conflict on a beat.
///
/// - `UnpinAndContinue`: clears `is_pinned` and `BLOCKED_BY_PIN`, marks dirty, and resumes cascade.
/// - `PinAsNewBaselineCutoff`: keeps `is_pinned = 1`, clears `BLOCKED_BY_PIN`, and records a
///   `state_events` row with `source_kind = 'HUMAN_PIN_CUTOFF'`.
pub fn resolve_pin_conflict(
    db: &mut NovelDb,
    beat_id: &str,
    decision: PinConflictDecision,
    hlc_ts: &str,
    now_ms: i64,
) -> Result<Option<CascadeReport>, DagError> {
    let (project_id, chapter_id): (String, String) = db
        .conn()
        .query_row(
            "SELECT project_id, chapter_id FROM v_active_beats WHERE id = ?1",
            params![beat_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| DagError::NotFound(format!("beat:{beat_id}")))?;

    match decision {
        PinConflictDecision::UnpinAndContinue => {
            let tx = db.conn_mut().transaction()?;
            tx.execute(
                "UPDATE beats
                 SET is_pinned = 0,
                     dirty_flags = (dirty_flags & ~?1) | ?2,
                     updated_hlc = ?3,
                     updated_at = ?4
                 WHERE id = ?5",
                params![
                    DIRTY_BLOCKED_BY_PIN,
                    DEFAULT_DOWNSTREAM_DIRTY_MASK,
                    hlc_ts,
                    now_ms,
                    beat_id
                ],
            )?;
            tx.commit()?;

            let report = propagate_dirty_cascade(db, &project_id, &chapter_id, beat_id, hlc_ts, now_ms)?;
            Ok(Some(report))
        }
        PinConflictDecision::PinAsNewBaselineCutoff {
            entity_id,
            field_path,
            baseline_value_json,
            reason,
        } => {
            let tx = db.conn_mut().transaction()?;
            tx.execute(
                "UPDATE beats
                 SET is_pinned = 1,
                     dirty_flags = (dirty_flags & ~?1),
                     updated_hlc = ?2,
                     updated_at = ?3
                 WHERE id = ?4",
                params![DIRTY_BLOCKED_BY_PIN, hlc_ts, now_ms, beat_id],
            )?;

            let tx_id = Uuid::now_v7().to_string();
            let ev_id = Uuid::now_v7().to_string();
            let raw_key = format!("{}|{}|1|{}|{}|SET", tx_id, beat_id, entity_id, field_path);
            let idempotency_key = sha256_hex(&raw_key);

            tx.execute(
                "INSERT INTO state_events (
                    id, project_id, tx_id, chapter_id, beat_id, event_seq, idempotency_key,
                    entity_id, event_type, field_path, op_kind, modality, new_value_json,
                    commit_status, confidence, source_kind, reason, hlc_ts, created_at
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, 1, ?6,
                    ?7, 'MANUAL', ?8, 'SET', 'FACT', ?9,
                    'COMMITTED', 1.0, 'HUMAN_PIN_CUTOFF', ?10, ?11, ?12
                 )",
                params![
                    ev_id,
                    project_id,
                    tx_id,
                    chapter_id,
                    beat_id,
                    idempotency_key,
                    entity_id,
                    field_path,
                    baseline_value_json,
                    reason,
                    hlc_ts,
                    now_ms,
                ],
            )?;
            tx.commit()?;
            Ok(None)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_volume_with_beats(db: &NovelDb, num_beats: usize) {
        db.conn()
            .execute(
                "INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p1', 'Novel', 1, 1)",
                [],
            )
            .unwrap();
        db.conn()
            .execute(
                "INSERT INTO chapters (id, project_id, node_type, sort_key, title, updated_hlc, created_at, updated_at)
                 VALUES ('v1', 'p1', 'VOLUME', '0001', 'Vol 1', 'h0', 1, 1)",
                [],
            )
            .unwrap();
        db.conn()
            .execute(
                "INSERT INTO chapters (id, project_id, parent_id, node_type, sort_key, title, updated_hlc, created_at, updated_at)
                 VALUES ('c1', 'p1', 'v1', 'CHAPTER', '0001', 'Ch 1', 'h0', 1, 1)",
                [],
            )
            .unwrap();
        for i in 1..=num_beats {
            db.conn()
                .execute(
                    "INSERT INTO beats (id, project_id, chapter_id, sort_key, updated_hlc, created_at, updated_at)
                     VALUES (?1, 'p1', 'c1', ?2, 'h0', 1, 1)",
                    params![format!("b{:02}", i), format!("{:04}", i)],
                )
                .unwrap();
        }
    }

    #[test]
    fn test_cascade_truncates_at_15_beats_with_0x20_flag() {
        let mut db = NovelDb::open_in_memory().unwrap();
        setup_volume_with_beats(&db, 19); // b01 source + 18 downstream

        let report = propagate_dirty_cascade(&mut db, "p1", "c1", "b01", "h1", 10).unwrap();
        assert_eq!(report.marked_dirty_count, 15);
        assert_eq!(report.truncated_pending_count, 3);
        assert_eq!(
            report.truncated_pending_beat_ids,
            vec!["b17".to_string(), "b18".to_string(), "b19".to_string()]
        );

        let flag16: i64 = db
            .conn()
            .query_row("SELECT dirty_flags FROM beats WHERE id = 'b16'", [], |r| r.get(0))
            .unwrap();
        let flag17: i64 = db
            .conn()
            .query_row("SELECT dirty_flags FROM beats WHERE id = 'b17'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(flag16 & DIRTY_STATE, DIRTY_STATE);
        assert_eq!(flag16 & DIRTY_TRUNCATED_PENDING, 0);
        assert_eq!(flag17 & DIRTY_TRUNCATED_PENDING, DIRTY_TRUNCATED_PENDING);
    }

    #[test]
    fn test_pin_firewall_blocks_and_resolves() {
        let mut db = NovelDb::open_in_memory().unwrap();
        setup_volume_with_beats(&db, 5);
        db.conn()
            .execute(
                "INSERT INTO entities (id, project_id, entity_type, name, updated_hlc, created_at, updated_at)
                 VALUES ('hero', 'p1', 'CHARACTER', 'Lin', 'h0', 1, 1)",
                [],
            )
            .unwrap();
        db.conn()
            .execute("UPDATE beats SET is_pinned = 1 WHERE id = 'b03'", [])
            .unwrap();

        let report = propagate_dirty_cascade(&mut db, "p1", "c1", "b01", "h1", 10).unwrap();
        assert_eq!(report.marked_dirty_beat_ids, vec!["b02".to_string()]);
        assert_eq!(report.blocked_by_pin_ids, vec!["b03".to_string()]);

        // b04 should remain clean because b03 stopped propagation
        let flag4: i64 = db
            .conn()
            .query_row("SELECT dirty_flags FROM beats WHERE id = 'b04'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(flag4, DIRTY_CLEAN);

        // Resolve via PinAsNewBaselineCutoff
        let res = resolve_pin_conflict(
            &mut db,
            "b03",
            PinConflictDecision::PinAsNewBaselineCutoff {
                entity_id: "hero".to_string(),
                field_path: "hp".to_string(),
                baseline_value_json: "80".to_string(),
                reason: "Author kept chapter baseline".to_string(),
            },
            "h2",
            20,
        )
        .unwrap();
        assert!(res.is_none());

        let source_kind: String = db
            .conn()
            .query_row(
                "SELECT source_kind FROM state_events WHERE beat_id = 'b03' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(source_kind, "HUMAN_PIN_CUTOFF");
    }

    #[test]
    fn test_unpin_and_continue_resumes_cascade() {
        let mut db = NovelDb::open_in_memory().unwrap();
        setup_volume_with_beats(&db, 4);
        db.conn()
            .execute("UPDATE beats SET is_pinned = 1 WHERE id = 'b02'", [])
            .unwrap();

        let report1 = propagate_dirty_cascade(&mut db, "p1", "c1", "b01", "h1", 10).unwrap();
        assert_eq!(report1.blocked_by_pin_ids, vec!["b02".to_string()]);

        let report2 = resolve_pin_conflict(
            &mut db,
            "b02",
            PinConflictDecision::UnpinAndContinue,
            "h2",
            20,
        )
        .unwrap()
        .unwrap();
        assert_eq!(report2.marked_dirty_beat_ids, vec!["b03".to_string(), "b04".to_string()]);
    }
}
