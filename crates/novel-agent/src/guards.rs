use std::collections::BTreeMap;
use std::sync::OnceLock;

use novel_core::compiler::{Modality, StateChangeItem};
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::roles::ModelEndpointConfig;

fn num_quantifier_regex() -> &'static Regex {
    static NUM_RE: OnceLock<Regex> = OnceLock::new();
    NUM_RE.get_or_init(|| {
        Regex::new(r"[0-9一二三四五六七八九十百千万两半]+[日天年岁枚粒颗把柄件座重层阶品两斤尺丈步招息个名位只条块张片次滴道股缕分秒时]")
            .expect("valid numeral regex")
    })
}

fn diff_freq_maps(
    orig: &BTreeMap<String, usize>,
    pol: &BTreeMap<String, usize>,
) -> (Vec<String>, Vec<String>) {
    let mut missing = Vec::new();
    let mut added = Vec::new();
    for (k, &oc) in orig {
        let pc = pol.get(k).copied().unwrap_or(0);
        if oc > pc {
            for _ in 0..(oc - pc) {
                missing.push(k.clone());
            }
        }
    }
    for (k, &pc) in pol {
        let oc = orig.get(k).copied().unwrap_or(0);
        if pc > oc {
            for _ in 0..(pc - oc) {
                added.push(k.clone());
            }
        }
    }
    (missing, added)
}

fn count_keyword_occurrences(text: &str, keywords: &[String]) -> BTreeMap<String, usize> {
    let mut counts = BTreeMap::new();
    for k in keywords {
        if k.is_empty() {
            continue;
        }
        let c = text.matches(k.as_str()).count();
        if c > 0 {
            counts.insert(k.clone(), c);
        }
    }
    counts
}

/// [R2B-P1-04] Worst-case 0% Cache Hit budget estimator.
/// NEVER blocks or trips a circuit breaker because a BYOK proxy omits cache telemetry.
pub fn estimate_worst_case_cost_usd(
    cfg: &ModelEndpointConfig,
    est_input_tokens: u64,
    include_one_retry: bool,
) -> f64 {
    let multiplier = if include_one_retry { 2.0 } else { 1.0 };
    let input_cost = (est_input_tokens as f64 / 1_000_000.0) * cfg.input_usd_per_1m;
    let output_cost = (cfg.max_output_tokens as f64 / 1_000_000.0) * cfg.output_usd_per_1m;
    (input_cost + output_cost) * multiplier
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PolishDriftViolation {
    pub kind: String,
    pub missing_from_polished: Vec<String>,
    pub added_in_polished: Vec<String>,
}

/// [R2B-P0-03] Rust Deterministic Post-Polish Guard (frequency-aware BTreeMap version).
/// Detects tampering/loss/addition of numbers/quantifiers, realm/rank keywords, and canonical entity names.
/// Any non-empty result attaches red `FACT_DRIFT_BLOCKED` badge and disables 1-click Accept All.
pub fn check_post_polish_guard(
    original: &str,
    polished: &str,
    canonical_entities: &[String],
    realm_keywords: &[String],
) -> Vec<PolishDriftViolation> {
    let mut violations = Vec::new();

    // 1. Numbers & Chinese numerals + mandatory quantifiers (frequency comparison)
    let num_re = num_quantifier_regex();
    let mut orig_nums: BTreeMap<String, usize> = BTreeMap::new();
    for m in num_re.find_iter(original) {
        *orig_nums.entry(m.as_str().to_string()).or_insert(0) += 1;
    }
    let mut pol_nums: BTreeMap<String, usize> = BTreeMap::new();
    for m in num_re.find_iter(polished) {
        *pol_nums.entry(m.as_str().to_string()).or_insert(0) += 1;
    }
    let (missing_nums, added_nums) = diff_freq_maps(&orig_nums, &pol_nums);
    if !missing_nums.is_empty() || !added_nums.is_empty() {
        violations.push(PolishDriftViolation {
            kind: "NUMBER_OR_QUANTIFIER_DRIFT".to_string(),
            missing_from_polished: missing_nums,
            added_in_polished: added_nums,
        });
    }

    // 2. Controlled realm / rank vocabulary (frequency comparison)
    let orig_realms = count_keyword_occurrences(original, realm_keywords);
    let pol_realms = count_keyword_occurrences(polished, realm_keywords);
    let (missing_realms, added_realms) = diff_freq_maps(&orig_realms, &pol_realms);
    if !missing_realms.is_empty() || !added_realms.is_empty() {
        violations.push(PolishDriftViolation {
            kind: "REALM_RANK_DRIFT".to_string(),
            missing_from_polished: missing_realms,
            added_in_polished: added_realms,
        });
    }

    // 3. Canonical entity names (detect both loss and ungrounded addition via frequency diff)
    let orig_entities = count_keyword_occurrences(original, canonical_entities);
    let pol_entities = count_keyword_occurrences(polished, canonical_entities);
    let (missing_entities, added_entities) = diff_freq_maps(&orig_entities, &pol_entities);
    if !missing_entities.is_empty() || !added_entities.is_empty() {
        violations.push(PolishDriftViolation {
            kind: "ENTITY_NAME_DRIFT".to_string(),
            missing_from_polished: missing_entities,
            added_in_polished: added_entities,
        });
    }

    violations
}

/// [R2B-P0-03] Same-Clause Modality Reviewer (replaces blind ±12 char window):
/// Splits text into clauses by `，。；！？——`, exempts adversative turns (`而是`/`却`/`反而`)
/// only when `modal_idx < adv_idx && adv_idx <= ev_idx`, and maps matched markers to their
/// exact target `Modality`.
pub fn review_same_clause_modality(full_beat_text: &str, item: &mut StateChangeItem) -> bool {
    if item.modality != Modality::Fact {
        return false;
    }
    if item.confidence < 0.75 {
        return true; // Flag for human yellow review
    }
    let modal_markers: [(&str, Modality); 12] = [
        ("并未", Modality::Negated),
        ("未曾", Modality::Negated),
        ("绝不", Modality::Negated),
        ("梦见", Modality::DreamOrIllusion),
        ("梦里", Modality::DreamOrIllusion),
        ("幻想", Modality::DreamOrIllusion),
        ("幻觉", Modality::DreamOrIllusion),
        ("传闻", Modality::DialogueClaim),
        ("谎称", Modality::DialogueClaim),
        ("如果", Modality::Hypothetical),
        ("若是", Modality::Hypothetical),
        ("假如", Modality::Hypothetical),
    ];
    let adversative_exempt = ["而是", "却", "反而"];

    for clause in full_beat_text.split(|c| matches!(c, '，' | '。' | '；' | '！' | '？' | '—' | '\n')) {
        let Some(ev_idx) = clause.find(&item.evidence_quote) else {
            continue;
        };
        let matched_modal = modal_markers
            .iter()
            .filter_map(|(marker, target)| clause.find(marker).map(|idx| (idx, *target)))
            .min_by_key(|(idx, _)| *idx);
        let Some((modal_idx, target_modality)) = matched_modal else {
            continue;
        };
        // Only exempt this clause when an adversative turn lies between the modal marker and evidence
        let exempted = adversative_exempt.iter().any(|adv| {
            clause
                .find(adv)
                .map(|adv_idx| modal_idx < adv_idx && adv_idx <= ev_idx)
                .unwrap_or(false)
        });
        if exempted {
            continue;
        }
        item.modality = target_modality;
        return true;
    }
    false
}
