use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::canonical::sha256_hex;

/// Unified 5-value modality enum across PM/UX/Tech/AI (v1.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Modality {
    Fact,
    DialogueClaim,
    Hypothetical,
    DreamOrIllusion,
    Negated,
}

impl Modality {
    pub fn as_str(&self) -> &'static str {
        match self {
            Modality::Fact => "FACT",
            Modality::DialogueClaim => "DIALOGUE_CLAIM",
            Modality::Hypothetical => "HYPOTHETICAL",
            Modality::DreamOrIllusion => "DREAM_OR_ILLUSION",
            Modality::Negated => "NEGATED",
        }
    }
}

/// Unified 6-tier controlled injury enum (strictly ordered, independent of vital_status).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum InjuryLevel {
    None = 0,
    Light = 1,
    Moderate = 2,
    Severe = 3,
    Critical = 4,
    Dead = 5,
}

impl InjuryLevel {
    pub fn step_worsen(self) -> Self {
        match self {
            Self::None => Self::Light,
            Self::Light => Self::Moderate,
            Self::Moderate => Self::Severe,
            Self::Severe => Self::Critical,
            Self::Critical | Self::Dead => Self::Dead,
        }
    }

    pub fn step_recover(self) -> Self {
        match self {
            Self::Dead => Self::Dead, // Resurrection is never implicit via RECOVER
            Self::Critical => Self::Severe,
            Self::Severe => Self::Moderate,
            Self::Moderate => Self::Light,
            Self::Light | Self::None => Self::None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DeltaCategory {
    ExplicitDelta,
    TimeSkip,
    ResourceExhaustion,
    LocationChange,
    ItemTransfer,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "SCREAMING_SNAKE_CASE", deny_unknown_fields)]
pub enum PatchOperation {
    SetField {
        entity_id: String,
        field_path: String,
        value: serde_json::Value,
    },
    NumericDelta {
        entity_id: String,
        field_path: String,
        delta: f64,
    },
    Transferred {
        item_id: String,
        from_entity_id: String,
        to_entity_id: String,
    },
    InjuryChange {
        entity_id: String,
        direction: InjuryDirection,
        /// Optional explicit target level if stated; otherwise deterministic 1-step transition.
        target_level: Option<InjuryLevel>,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum InjuryDirection {
    Worsen,
    Recover,
}

/// AI-emitted DTO (strict additionalProperties: false via deny_unknown_fields).
#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct StateChangeItem {
    pub category: DeltaCategory,
    pub op: PatchOperation,
    pub modality: Modality,
    pub confidence: f64,
    pub evidence_quote: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct StateChangePatch {
    pub beat_id: String,
    pub items: Vec<StateChangeItem>,
}

/// Compiled atomic row ready for insertion into `state_events`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompiledStateEvent {
    pub id: String,
    pub project_id: String,
    pub tx_id: String,
    pub chapter_id: String,
    pub beat_id: String,
    pub event_seq: i64,
    pub idempotency_key: String,
    pub entity_id: String,
    pub event_type: String,
    pub field_path: String,
    pub op_kind: String,
    pub modality: String,
    pub new_value_json: String,
    pub commit_status: String,
    pub confidence: f64,
    pub source_kind: String,
    pub reason: String,
}

#[derive(Debug, Error)]
pub enum CompileError {
    #[error("empty entity_id in patch item {0}")]
    EmptyEntityId(usize),
    #[error("empty evidence_quote in patch item {0}")]
    EmptyEvidence(usize),
    #[error("zero numeric delta in patch item {0}")]
    ZeroDelta(usize),
    #[error("invalid non-finite numeric delta in patch item {0}")]
    InvalidDelta(usize),
    #[error("invalid confidence {value} in patch item {index} (must be finite in 0.0..=1.0)")]
    InvalidConfidence { index: usize, value: f64 },
}

/// Deterministic Rust compiler: expands `StateChangePatch` DTO into atomic `state_events`
/// under a single `tx_id` with monotonic `event_seq` and SHA-256 `idempotency_key`.
pub fn compile_patch(
    project_id: &str,
    chapter_id: &str,
    tx_id: &str,
    patch: &StateChangePatch,
    current_injury_lookup: impl Fn(&str) -> InjuryLevel,
) -> Result<Vec<CompiledStateEvent>, CompileError> {
    let mut events = Vec::new();
    let mut seq: i64 = 0;

    for (idx, item) in patch.items.iter().enumerate() {
        if item.evidence_quote.trim().is_empty() {
            return Err(CompileError::EmptyEvidence(idx));
        }
        if !item.confidence.is_finite() || !(0.0..=1.0).contains(&item.confidence) {
            return Err(CompileError::InvalidConfidence {
                index: idx,
                value: item.confidence,
            });
        }
        // Only FACT defaults to STAGING; non-FACT stays PROPOSED (unchecked in UI)
        let commit_status = if item.modality == Modality::Fact && item.confidence >= 0.75 {
            "STAGING"
        } else {
            "PROPOSED"
        };
        let event_type = serde_json::to_string(&item.category)
            .unwrap_or_else(|_| "\"EXPLICIT_DELTA\"".to_string())
            .trim_matches('"')
            .to_string();

        match &item.op {
            PatchOperation::SetField {
                entity_id,
                field_path,
                value,
            } => {
                if entity_id.trim().is_empty() {
                    return Err(CompileError::EmptyEntityId(idx));
                }
                seq += 1;
                events.push(build_event(
                    project_id,
                    tx_id,
                    chapter_id,
                    &patch.beat_id,
                    seq,
                    entity_id,
                    &event_type,
                    field_path,
                    "SET",
                    item.modality,
                    value.to_string(),
                    commit_status,
                    item.confidence,
                    &item.reason,
                ));
            }
            PatchOperation::NumericDelta {
                entity_id,
                field_path,
                delta,
            } => {
                if entity_id.trim().is_empty() {
                    return Err(CompileError::EmptyEntityId(idx));
                }
                if !delta.is_finite() {
                    return Err(CompileError::InvalidDelta(idx));
                }
                if delta.abs() < f64::EPSILON {
                    return Err(CompileError::ZeroDelta(idx));
                }
                let (op_kind, abs_val) = if *delta > 0.0 {
                    ("INC", *delta)
                } else {
                    ("DEC", delta.abs())
                };
                seq += 1;
                events.push(build_event(
                    project_id,
                    tx_id,
                    chapter_id,
                    &patch.beat_id,
                    seq,
                    entity_id,
                    &event_type,
                    field_path,
                    op_kind,
                    item.modality,
                    serde_json::json!(abs_val).to_string(),
                    commit_status,
                    item.confidence,
                    &item.reason,
                ));
            }
            PatchOperation::Transferred {
                item_id,
                from_entity_id,
                to_entity_id,
            } => {
                if from_entity_id.trim().is_empty() || to_entity_id.trim().is_empty() {
                    return Err(CompileError::EmptyEntityId(idx));
                }
                // Atomically expand into REMOVE_SET + ADD_SET under the same tx_id
                seq += 1;
                events.push(build_event(
                    project_id,
                    tx_id,
                    chapter_id,
                    &patch.beat_id,
                    seq,
                    from_entity_id,
                    "ITEM_TRANSFER",
                    "inventory",
                    "REMOVE_SET",
                    item.modality,
                    serde_json::json!(item_id).to_string(),
                    commit_status,
                    item.confidence,
                    &item.reason,
                ));
                seq += 1;
                events.push(build_event(
                    project_id,
                    tx_id,
                    chapter_id,
                    &patch.beat_id,
                    seq,
                    to_entity_id,
                    "ITEM_TRANSFER",
                    "inventory",
                    "ADD_SET",
                    item.modality,
                    serde_json::json!(item_id).to_string(),
                    commit_status,
                    item.confidence,
                    &item.reason,
                ));
            }
            PatchOperation::InjuryChange {
                entity_id,
                direction,
                target_level,
            } => {
                if entity_id.trim().is_empty() {
                    return Err(CompileError::EmptyEntityId(idx));
                }
                let cur = current_injury_lookup(entity_id);
                let next_level =
                    if cur == InjuryLevel::Dead && matches!(direction, InjuryDirection::Recover) {
                        // Resurrection is never implicit via RECOVER, even when target_level is set
                        InjuryLevel::Dead
                    } else {
                        target_level.unwrap_or_else(|| match direction {
                            InjuryDirection::Worsen => cur.step_worsen(),
                            InjuryDirection::Recover => cur.step_recover(),
                        })
                    };
                seq += 1;
                events.push(build_event(
                    project_id,
                    tx_id,
                    chapter_id,
                    &patch.beat_id,
                    seq,
                    entity_id,
                    "EXPLICIT_DELTA",
                    "injury_level",
                    "SET",
                    item.modality,
                    serde_json::to_string(&next_level).unwrap_or_else(|_| "\"NONE\"".to_string()),
                    commit_status,
                    item.confidence,
                    &item.reason,
                ));
            }
        }
    }

    Ok(events)
}

#[allow(clippy::too_many_arguments)]
fn build_event(
    project_id: &str,
    tx_id: &str,
    chapter_id: &str,
    beat_id: &str,
    event_seq: i64,
    entity_id: &str,
    event_type: &str,
    field_path: &str,
    op_kind: &str,
    modality: Modality,
    new_value_json: String,
    commit_status: &str,
    confidence: f64,
    reason: &str,
) -> CompiledStateEvent {
    let raw_key = format!(
        "{}|{}|{}|{}|{}|{}",
        tx_id, beat_id, event_seq, entity_id, field_path, op_kind
    );
    CompiledStateEvent {
        id: Uuid::now_v7().to_string(),
        project_id: project_id.to_string(),
        tx_id: tx_id.to_string(),
        chapter_id: chapter_id.to_string(),
        beat_id: beat_id.to_string(),
        event_seq,
        idempotency_key: sha256_hex(&raw_key),
        entity_id: entity_id.to_string(),
        event_type: event_type.to_string(),
        field_path: field_path.to_string(),
        op_kind: op_kind.to_string(),
        modality: modality.as_str().to_string(),
        new_value_json,
        commit_status: commit_status.to_string(),
        confidence,
        source_kind: "AI_EXTRACTED".to_string(),
        reason: reason.to_string(),
    }
}
