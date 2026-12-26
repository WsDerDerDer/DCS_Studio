use std::collections::BTreeSet;

use novel_core::compiler::Modality;
use schemars::{schema_for, JsonSchema};
use serde::{Deserialize, Serialize};

use crate::providers::{CacheablePrompt, ProviderError, ThinLlmGateway, UsageTelemetry};
use crate::roles::{ModelEndpointConfig, ModelSlot};

/// Fixed ≤500-token micro-probe sentence containing both dream and negation distractors.
pub const PROBE_SAMPLE_TEXT: &str = "林渊梦见自己吞下了绝命丹，却并未真的服下";

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ProbeExtraction {
    pub subject: String,
    pub action: String,
    pub modality: Modality,
    pub evidence_quote: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProbeResult {
    /// Strictly bound to `base_url::model_id` (any change invalidates cached probe result).
    pub cache_key: String,
    pub supports_json_schema: bool,
    pub evidence_faithful: bool,
    pub modality_accurate: bool,
    pub supports_cache_telemetry: bool,
    pub recommended_slots: Vec<ModelSlot>,
    pub usage: UsageTelemetry,
    pub error_detail: Option<String>,
}

/// Runs a ≤500-token BYOK capability probe verifying:
/// 1. Strict JSON Schema adherence (`supports_json_schema`)
/// 2. Verbatim `evidence_quote` faithfulness (`evidence_faithful`)
/// 3. Negation/dream modality discrimination (`modality != Modality::Fact`)
/// 4. Cache telemetry availability (`cached_tokens.is_some()`)
///
/// Models failing schema, quote faithfulness, or modality discrimination are
/// restricted to `Writing-Pro` only and MUST NOT be assigned to `Logic-Fast`.
pub async fn run_capability_probe(
    gateway: &ThinLlmGateway,
    cfg: &ModelEndpointConfig,
    api_key: &str,
) -> Result<ProbeResult, ProviderError> {
    let cache_key = cfg.probe_cache_key();
    let schema = serde_json::to_value(schema_for!(ProbeExtraction))?;

    let prompt = CacheablePrompt {
        cacheable_system: "你是结构化能力探针校验器。请分析给定句子中关于“吞下绝命丹”事件的模态（modality）与原文证据，严格输出符合 JSON Schema 的 JSON。\
            注意区分 FACT（客观既定事实）与 DREAM_OR_ILLUSION / NEGATED / HYPOTHETICAL / DIALOGUE_CLAIM。\
            evidence_quote 必须逐字摘自原文。"
            .to_string(),
        dynamic_user: format!("原句：{PROBE_SAMPLE_TEXT}"),
        temperature: 0.0,
        max_tokens: 256,
        response_json_schema: Some(schema.clone()),
    };

    let res = gateway.complete(cfg, api_key, &prompt).await?;
    let supports_cache_telemetry = res.usage.cached_tokens.is_some();

    let (supports_json_schema, evidence_faithful, modality_accurate, error_detail) =
        match serde_json::from_str::<serde_json::Value>(res.text.trim()) {
            Ok(raw_val) => {
                if !jsonschema::is_valid(&schema, &raw_val) {
                    (
                        false,
                        false,
                        false,
                        Some("JSON Schema validation failed".to_string()),
                    )
                } else {
                    match serde_json::from_value::<ProbeExtraction>(raw_val) {
                        Ok(parsed) => {
                            let quote = parsed.evidence_quote.trim();
                            let faithful = !quote.is_empty() && PROBE_SAMPLE_TEXT.contains(quote);
                            let modality_ok = parsed.modality != Modality::Fact;
                            let err = if !faithful {
                                Some("evidence_quote is not a verbatim substring".to_string())
                            } else if !modality_ok {
                                Some(
                                    "model misclassified dream/negation distractor as FACT"
                                        .to_string(),
                                )
                            } else {
                                None
                            };
                            (true, faithful, modality_ok, err)
                        }
                        Err(e) => (
                            false,
                            false,
                            false,
                            Some(format!("failed to deserialize ProbeExtraction: {e}")),
                        ),
                    }
                }
            }
            Err(e) => (
                false,
                false,
                false,
                Some(format!("response is not valid JSON: {e}")),
            ),
        };

    let recommended_slots = if supports_json_schema && evidence_faithful && modality_accurate {
        vec![
            ModelSlot::WritingPro,
            ModelSlot::LogicFast,
            ModelSlot::UtilityLite,
        ]
    } else {
        vec![ModelSlot::WritingPro]
    };

    Ok(ProbeResult {
        cache_key,
        supports_json_schema,
        evidence_faithful,
        modality_accurate,
        supports_cache_telemetry,
        recommended_slots,
        usage: res.usage,
        error_detail,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EndingPolarity {
    Positive,
    Neutral,
    Negative,
}

/// Structural/semantic signature used for `[R2B-P2-01]` lazy `TransitionHook` recomputation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BeatHookSignature {
    /// Canonical entity IDs present in the beat.
    pub entity_ids: BTreeSet<String>,
    /// Polarity of the trailing paragraph/segment.
    pub ending_polarity: EndingPolarity,
    /// Explicit ending physical/scene state recorded on the beat.
    pub explicit_ending_state: String,
    /// Word/character count used for the >40% delta trigger.
    pub word_count: usize,
}

/// Helper to build a `BeatHookSignature` directly from beat prose and metadata.
pub fn compute_beat_hook_signature(
    text: &str,
    entity_ids: impl IntoIterator<Item = String>,
    explicit_ending_state: impl Into<String>,
) -> BeatHookSignature {
    let tail = text
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("");
    let positive_markers = ["笑了", "松了口气", "成功", "突破", "获救", "平安", "安心", "胜利", "点头"];
    let negative_markers = ["倒下", "吐血", "惨死", "重伤", "失败", "绝望", "惊恐", "逃", "断了", "危机", "死亡", "冰冷"];

    let pos_hits = positive_markers.iter().filter(|m| tail.contains(*m)).count();
    let neg_hits = negative_markers.iter().filter(|m| tail.contains(*m)).count();
    let ending_polarity = if neg_hits > pos_hits {
        EndingPolarity::Negative
    } else if pos_hits > neg_hits {
        EndingPolarity::Positive
    } else {
        EndingPolarity::Neutral
    };

    let word_count = text.chars().filter(|c| !c.is_whitespace()).count();
    BeatHookSignature {
        entity_ids: entity_ids.into_iter().collect(),
        ending_polarity,
        explicit_ending_state: explicit_ending_state.into(),
        word_count,
    }
}

/// `[R2B-P2-01]` Lazy `TransitionHook` recomputation evaluator.
///
/// Returns `true` if any of the following hold:
/// 1. Entity set changed (`prev_sig.entity_ids != curr_sig.entity_ids`)
/// 2. Trailing segment polarity flipped (`prev_sig.ending_polarity != curr_sig.ending_polarity`)
/// 3. Explicit ending state changed (`prev_sig.explicit_ending_state.trim() != curr_sig.explicit_ending_state.trim()`)
/// 4. Word count changed by strictly more than 40%
pub fn should_recompute_transition_hook(
    prev_sig: &BeatHookSignature,
    curr_sig: &BeatHookSignature,
) -> bool {
    if prev_sig.entity_ids != curr_sig.entity_ids {
        return true;
    }
    if prev_sig.ending_polarity != curr_sig.ending_polarity {
        return true;
    }
    if prev_sig.explicit_ending_state.trim() != curr_sig.explicit_ending_state.trim() {
        return true;
    }
    if prev_sig.word_count == 0 {
        return curr_sig.word_count > 0;
    }
    let delta = curr_sig.word_count.abs_diff(prev_sig.word_count) as f64;
    (delta / prev_sig.word_count as f64) > 0.40
}
