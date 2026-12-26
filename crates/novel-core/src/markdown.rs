use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::canonical::{canonicalize, md_anchor_hash, sha256_hex};
use crate::db::{DbError, NovelDb};

pub const MD_SCHEMA_VER: &str = "1.2";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DiffStatus {
    Unchanged,
    FastForward,
    Conflict3Way,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ParsedBlockKind {
    Anchored,
    /// Duplicate `beat_id` blocks (after the first) or unanchored raw blocks.
    UnanchoredNewBlock,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ManualCandidateReason {
    MissingAnchorInMarkdown,
    UnknownAnchorId,
    UnanchoredContent,
}

/// Snapshot of an active Beat from the DB (`v_active_beats`) for pure 3-Way diffing.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanonicalBeatSnapshot {
    pub id: String,
    pub content: String,
    pub content_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedMarkdownBlock {
    pub kind: ParsedBlockKind,
    /// Present only when `kind == Anchored` (stripped for duplicate `beat_id` blocks).
    pub beat_id: Option<String>,
    /// Original `beat_id` when stripped because it was a duplicate anchor `[R2A-P1-03]`.
    pub duplicate_of_beat_id: Option<String>,
    /// 12-char hash prefix extracted from the anchor comment (if anchored).
    pub anchor_hash_prefix: Option<String>,
    /// Canonicalized imported text.
    pub content: String,
    /// Full 64-char SHA-256 of canonicalized imported text.
    pub content_hash: String,
    /// 3-Way diff status against the DB canonical beat (present when matched).
    pub diff_status: Option<DiffStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManualCandidate {
    pub reason: ManualCandidateReason,
    pub beat_id: Option<String>,
    pub content: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarkdownImportPlan {
    pub schema_ver: Option<String>,
    pub exported_at: Option<String>,
    pub blocks: Vec<ParsedMarkdownBlock>,
    pub manual_candidates: Vec<ManualCandidate>,
}

/// Export active beats (`v_active_beats`) of a chapter as one-way reversible Markdown.
/// Header injects `<!-- novel:schema_ver=1.2 exported_at="<ISO8601>" -->`.
/// Each beat injects `<!-- novel:beat id="<UUIDv7>" hash="<sha256前12位>" -->`.
pub fn export_chapter_markdown(
    db: &NovelDb,
    chapter_id: &str,
    exported_at_iso8601: &str,
) -> Result<String, DbError> {
    let beats = db.list_active_beats_in_chapter(chapter_id)?;
    let mut out = String::new();
    out.push_str(&format!(
        "<!-- novel:schema_ver={} exported_at=\"{}\" -->\n\n",
        MD_SCHEMA_VER, exported_at_iso8601
    ));
    for (idx, beat) in beats.iter().enumerate() {
        let hash12 = md_anchor_hash(&beat.content_hash);
        out.push_str(&format!(
            "<!-- novel:beat id=\"{}\" hash=\"{}\" -->\n",
            beat.id, hash12
        ));
        out.push_str(&beat.content);
        if !beat.content.ends_with('\n') {
            out.push('\n');
        }
        if idx + 1 < beats.len() {
            out.push('\n');
        }
    }
    Ok(out)
}

/// Parse an externally edited Markdown file and compute 3-Way diff against `current_beats`.
///
/// Strictly enforces `[R2A-P1-03]`:
/// - On duplicate `beat_id` anchors: **only the first block retains the anchor match**;
///   subsequent duplicate blocks strip `beat_id` and become `UnanchoredNewBlock`.
/// - Missing/lost anchor blocks (present in DB but missing in MD) and unknown anchors
///   generate `ManualCandidate` records for human confirmation.
/// - Matched blocks compute `UNCHANGED / FAST_FORWARD / CONFLICT_3WAY`.
pub fn parse_markdown_import(
    markdown: &str,
    current_beats: &[CanonicalBeatSnapshot],
) -> MarkdownImportPlan {
    let normalized = canonicalize(markdown);
    static HEADER_RE: OnceLock<Regex> = OnceLock::new();
    static BEAT_RE: OnceLock<Regex> = OnceLock::new();
    let header_re = HEADER_RE.get_or_init(|| {
        Regex::new(r#"<!--\s*novel:schema_ver=([^\s]+)\s+exported_at="([^"]*)"\s*-->"#)
            .expect("valid header regex")
    });
    let beat_re = BEAT_RE.get_or_init(|| {
        Regex::new(r#"<!--\s*novel:beat\s+id="([^"]+)"\s+hash="([^"]*)"\s*-->"#)
            .expect("valid beat regex")
    });

    let (schema_ver, exported_at) = header_re
        .captures(&normalized)
        .map(|cap| {
            (
                Some(cap[1].to_string()),
                Some(cap[2].to_string()),
            )
        })
        .unwrap_or((None, None));

    let db_map: HashMap<&str, &CanonicalBeatSnapshot> = current_beats
        .iter()
        .map(|b| (b.id.as_str(), b))
        .collect();

    let mut blocks = Vec::new();
    let mut manual_candidates = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();

    // Collect anchor matches with byte spans.
    let matches: Vec<(usize, usize, String, String)> = beat_re
        .captures_iter(&normalized)
        .map(|cap| {
            let m = cap.get(0).unwrap();
            (
                m.start(),
                m.end(),
                cap[1].to_string(),
                cap[2].to_string(),
            )
        })
        .collect();

    // Handle any non-empty content before the first anchor (excluding header comment).
    let first_anchor_start = matches.first().map(|m| m.0).unwrap_or(normalized.len());
    let preamble_raw = header_re.replace(&normalized[..first_anchor_start], "");
    let preamble = preamble_raw.trim();
    if !preamble.is_empty() {
        let content = canonicalize(preamble);
        let content_hash = sha256_hex(&content);
        blocks.push(ParsedMarkdownBlock {
            kind: ParsedBlockKind::UnanchoredNewBlock,
            beat_id: None,
            duplicate_of_beat_id: None,
            anchor_hash_prefix: None,
            content: content.clone(),
            content_hash,
            diff_status: None,
        });
        manual_candidates.push(ManualCandidate {
            reason: ManualCandidateReason::UnanchoredContent,
            beat_id: None,
            content,
            note: "导入文本包含未绑定锚点的前置内容，需人工确认归属或新建 Beat".to_string(),
        });
    }

    for i in 0..matches.len() {
        let (_start, end, id, anchor_hash) = &matches[i];
        let body_end = if i + 1 < matches.len() {
            matches[i + 1].0
        } else {
            normalized.len()
        };
        let raw_body = normalized[*end..body_end].trim_matches('\n');
        let content = canonicalize(raw_body);
        let content_hash = sha256_hex(&content);

        if seen_ids.contains(id) {
            // [R2A-P1-03]: Duplicate beat_id -> strip ID and emit as UnanchoredNewBlock.
            blocks.push(ParsedMarkdownBlock {
                kind: ParsedBlockKind::UnanchoredNewBlock,
                beat_id: None,
                duplicate_of_beat_id: Some(id.clone()),
                anchor_hash_prefix: None,
                content: content.clone(),
                content_hash,
                diff_status: None,
            });
            manual_candidates.push(ManualCandidate {
                reason: ManualCandidateReason::UnanchoredContent,
                beat_id: None,
                content,
                note: format!(
                    "检测到重复 beat_id '{}'，已按 [R2A-P1-03] 剥离 ID 转为新块等待人工确认",
                    id
                ),
            });
            continue;
        }

        seen_ids.insert(id.clone());

        if let Some(db_beat) = db_map.get(id.as_str()) {
            let db_prefix = md_anchor_hash(&db_beat.content_hash);
            let diff = if content_hash == db_beat.content_hash {
                DiffStatus::Unchanged
            } else if anchor_hash == db_prefix {
                DiffStatus::FastForward
            } else {
                DiffStatus::Conflict3Way
            };
            blocks.push(ParsedMarkdownBlock {
                kind: ParsedBlockKind::Anchored,
                beat_id: Some(id.clone()),
                duplicate_of_beat_id: None,
                anchor_hash_prefix: Some(anchor_hash.clone()),
                content,
                content_hash,
                diff_status: Some(diff),
            });
        } else {
            blocks.push(ParsedMarkdownBlock {
                kind: ParsedBlockKind::Anchored,
                beat_id: Some(id.clone()),
                duplicate_of_beat_id: None,
                anchor_hash_prefix: Some(anchor_hash.clone()),
                content: content.clone(),
                content_hash,
                diff_status: None,
            });
            manual_candidates.push(ManualCandidate {
                reason: ManualCandidateReason::UnknownAnchorId,
                beat_id: Some(id.clone()),
                content,
                note: format!(
                    "锚点 beat_id '{}' 在当前章节活跃 Beat 中不存在，需人工确认是否新建或忽略",
                    id
                ),
            });
        }
    }

    // Any active DB beat missing from imported anchors -> ManualCandidate.
    for db_beat in current_beats {
        if !seen_ids.contains(&db_beat.id) {
            manual_candidates.push(ManualCandidate {
                reason: ManualCandidateReason::MissingAnchorInMarkdown,
                beat_id: Some(db_beat.id.clone()),
                content: db_beat.content.clone(),
                note: format!(
                    "活跃 Beat '{}' 的锚点在导入 Markdown 中缺失，禁止自动删除，请人工确认",
                    db_beat.id
                ),
            });
        }
    }

    MarkdownImportPlan {
        schema_ver,
        exported_at,
        blocks,
        manual_candidates,
    }
}

/// Convenience wrapper loading `v_active_beats` for a chapter and planning the 3-Way diff import.
pub fn plan_chapter_markdown_import(
    db: &NovelDb,
    chapter_id: &str,
    markdown: &str,
) -> Result<MarkdownImportPlan, DbError> {
    let beats = db.list_active_beats_in_chapter(chapter_id)?;
    let snaps: Vec<CanonicalBeatSnapshot> = beats
        .into_iter()
        .map(|b| CanonicalBeatSnapshot {
            id: b.id,
            content: b.content,
            content_hash: b.content_hash,
        })
        .collect();
    Ok(parse_markdown_import(markdown, &snaps))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crud::{CreateBeatInput, CreateChapterInput, CreateProjectInput};

    #[test]
    fn test_export_excludes_conflict_copy_and_soft_deleted() {
        let mut db = NovelDb::open_in_memory().unwrap();
        let proj = db
            .create_project(
                &CreateProjectInput {
                    title: "导出测试".to_string(),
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
                    title: "第一章".to_string(),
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
                    content: "活跃正文".to_string(),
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
                    content: "已删除正文".to_string(),
                    continuity_mode: None,
                    is_flashback: false,
                    is_pinned: false,
                },
                "hlc-3",
                1000,
            )
            .unwrap();
        db.soft_delete_beat(&b2.id, "hlc-4", 2000).unwrap();

        let md = export_chapter_markdown(&db, &chap.id, "2026-12-26T12:00:00Z").unwrap();
        assert!(md.starts_with("<!-- novel:schema_ver=1.2 exported_at=\"2026-12-26T12:00:00Z\" -->"));
        assert!(md.contains(&b1.id));
        assert!(md.contains(md_anchor_hash(&b1.content_hash)));
        assert!(!md.contains(&b2.id));
        assert!(!md.contains("已删除正文"));
    }

    #[test]
    fn test_duplicate_beat_id_and_three_way_diff() {
        let h1 = sha256_hex("第一拍原文");
        let h2 = sha256_hex("第二拍DB最新");
        let h3 = sha256_hex("第三拍缺失");
        let beats = vec![
            CanonicalBeatSnapshot {
                id: "beat-1".to_string(),
                content: "第一拍原文".to_string(),
                content_hash: h1.clone(),
            },
            CanonicalBeatSnapshot {
                id: "beat-2".to_string(),
                content: "第二拍DB最新".to_string(),
                content_hash: h2.clone(),
            },
            CanonicalBeatSnapshot {
                id: "beat-3".to_string(),
                content: "第三拍缺失".to_string(),
                content_hash: h3,
            },
        ];

        let md = format!(
            "<!-- novel:schema_ver=1.2 exported_at=\"2026-12-26T00:00:00Z\" -->\n\
             <!-- novel:beat id=\"beat-1\" hash=\"{h1_12}\" -->\n\
             第一拍原文\n\n\
             <!-- novel:beat id=\"beat-1\" hash=\"{h1_12}\" -->\n\
             复制粘贴的重复块\n\n\
             <!-- novel:beat id=\"beat-2\" hash=\"deadbeef0000\" -->\n\
             外部修改的正文\n",
            h1_12 = md_anchor_hash(&h1),
        );

        let plan = parse_markdown_import(&md, &beats);
        assert_eq!(plan.schema_ver.as_deref(), Some("1.2"));
        assert_eq!(plan.blocks.len(), 3);

        // First beat-1 keeps anchor and is UNCHANGED.
        assert_eq!(plan.blocks[0].kind, ParsedBlockKind::Anchored);
        assert_eq!(plan.blocks[0].beat_id.as_deref(), Some("beat-1"));
        assert_eq!(plan.blocks[0].diff_status, Some(DiffStatus::Unchanged));

        // Second beat-1 strips ID and becomes UnanchoredNewBlock.
        assert_eq!(plan.blocks[1].kind, ParsedBlockKind::UnanchoredNewBlock);
        assert_eq!(plan.blocks[1].beat_id, None);
        assert_eq!(
            plan.blocks[1].duplicate_of_beat_id.as_deref(),
            Some("beat-1")
        );

        // beat-2 has stale anchor hash and modified text -> CONFLICT_3WAY.
        assert_eq!(plan.blocks[2].kind, ParsedBlockKind::Anchored);
        assert_eq!(plan.blocks[2].diff_status, Some(DiffStatus::Conflict3Way));

        // beat-3 is missing in markdown -> ManualCandidate.
        assert!(plan.manual_candidates.iter().any(|c| {
            c.reason == ManualCandidateReason::MissingAnchorInMarkdown
                && c.beat_id.as_deref() == Some("beat-3")
        }));
    }

    #[test]
    fn test_fast_forward_diff() {
        let h1 = sha256_hex("旧内容");
        let beats = vec![CanonicalBeatSnapshot {
            id: "beat-ff".to_string(),
            content: "旧内容".to_string(),
            content_hash: h1.clone(),
        }];
        let md = format!(
            "<!-- novel:beat id=\"beat-ff\" hash=\"{}\" -->\n新内容\n",
            md_anchor_hash(&h1)
        );
        let plan = parse_markdown_import(&md, &beats);
        assert_eq!(plan.blocks[0].diff_status, Some(DiffStatus::FastForward));
    }
}
