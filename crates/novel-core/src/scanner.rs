use std::collections::{HashMap, HashSet};

use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};
use serde::{Deserialize, Serialize};

/// Strictly enforced Top-8 auto-recall cap per Beat (v1.2 §4.3).
pub const MAX_AUTO_RECALL: usize = 8;

/// Built-in Chinese web-novel generic stopword blacklist (v1.2 §4.3 Layer 2).
pub const DEFAULT_GENERIC_STOPWORDS: &[&str] = &[
    "少年", "少女", "老者", "老人", "黑衣人", "白衣人", "灰衣人", "青年", "男子", "女子",
    "师兄", "师姐", "师弟", "师妹", "长老", "掌柜", "众人", "他", "她", "它", "他们", "她们",
    "有人", "那人", "此人", "来人", "下人", "弟子", "护卫", "侍女", "小二", "修士", "强者",
    "大师", "前辈", "晚辈", "大人", "公子", "小姐", "夫人", "陛下", "城主", "宗主", "家主",
    "圣女", "圣子",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AliasMatchMode {
    ExactOnly,
    ContextRequired,
    Disabled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityAliasSpec {
    pub alias: String,
    pub match_mode: AliasMatchMode,
}

/// Entity input row for building the Aho-Corasick scanner.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScannerEntityInput {
    pub entity_id: String,
    pub name: String,
    pub aliases_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityMatchSpan {
    pub start_cp: usize,
    pub end_cp: usize,
    pub matched_term: String,
    pub is_canonical: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecalledEntity {
    pub entity_id: String,
    pub canonical_name: String,
    pub match_count: usize,
    pub has_canonical_match: bool,
    pub nearest_distance: usize,
    pub spans: Vec<EntityMatchSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanResult {
    /// Strictly capped at Top-8 (`MAX_AUTO_RECALL`).
    pub top_entities: Vec<RecalledEntity>,
    /// Remaining recalled entities folded in UI preview bar.
    pub overflow_entities: Vec<RecalledEntity>,
}

#[derive(Debug, Clone)]
struct PatternMeta {
    entity_id: String,
    canonical_name: String,
    term: String,
    is_canonical: bool,
    match_mode: AliasMatchMode,
}

/// Parse `entities.aliases_json` supporting both:
/// - v1.2 object form: `[{"alias": "老林", "match_mode": "CONTEXT_REQUIRED"}]`
/// - legacy string form: `["老林", "渊哥"]`
/// Applies v1.2 §4.3 defaults: single-char aliases are `DISABLED`, built-in 2-char generics
/// default to `CONTEXT_REQUIRED`.
pub fn parse_entity_aliases(aliases_json: &str) -> Vec<EntityAliasSpec> {
    let stopwords: HashSet<&str> = DEFAULT_GENERIC_STOPWORDS.iter().copied().collect();
    let Ok(val) = serde_json::from_str::<serde_json::Value>(aliases_json) else {
        return Vec::new();
    };
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in arr {
        if let Some(obj) = item.as_object() {
            let Some(alias) = obj.get("alias").and_then(|v| v.as_str()) else {
                continue;
            };
            let alias = alias.trim();
            if alias.is_empty() {
                continue;
            }
            let mode = match obj.get("match_mode").and_then(|v| v.as_str()) {
                Some("EXACT_ONLY") => AliasMatchMode::ExactOnly,
                Some("CONTEXT_REQUIRED") => AliasMatchMode::ContextRequired,
                Some("DISABLED") => AliasMatchMode::Disabled,
                _ => default_mode_for_term(alias, &stopwords),
            };
            let effective_mode = if alias.chars().count() < 2 {
                AliasMatchMode::Disabled
            } else {
                mode
            };
            out.push(EntityAliasSpec {
                alias: alias.to_string(),
                match_mode: effective_mode,
            });
        } else if let Some(s) = item.as_str() {
            let alias = s.trim();
            if alias.is_empty() {
                continue;
            }
            out.push(EntityAliasSpec {
                alias: alias.to_string(),
                match_mode: default_mode_for_term(alias, &stopwords),
            });
        }
    }
    out
}

fn default_mode_for_term(term: &str, stopwords: &HashSet<&str>) -> AliasMatchMode {
    let len = term.chars().count();
    if len < 2 {
        AliasMatchMode::Disabled
    } else if len == 2 && stopwords.contains(term) {
        AliasMatchMode::ContextRequired
    } else {
        AliasMatchMode::ExactOnly
    }
}

/// 4-layer deterministic Aho-Corasick entity scanner (v1.2 §4.3).
pub struct EntityScanner {
    automaton: Option<AhoCorasick>,
    patterns: Vec<PatternMeta>,
}

impl EntityScanner {
    /// Build scanner from active project entities and project-level permanent ignore terms.
    pub fn build(entities: &[ScannerEntityInput], project_ignore_terms: &HashSet<String>) -> Self {
        let stopwords: HashSet<&str> = DEFAULT_GENERIC_STOPWORDS.iter().copied().collect();
        let mut raw_patterns: Vec<String> = Vec::new();
        let mut metas: Vec<PatternMeta> = Vec::new();
        let mut seen_exact: HashSet<(String, String)> = HashSet::new();

        for ent in entities {
            let canon = ent.name.trim();
            // Layer 1 & 2 for canonical name: min length >= 2, not in generic stopword or project ignore list.
            if canon.chars().count() >= 2
                && !stopwords.contains(canon)
                && !project_ignore_terms.contains(canon)
                && seen_exact.insert((ent.entity_id.clone(), canon.to_string()))
            {
                raw_patterns.push(canon.to_string());
                metas.push(PatternMeta {
                    entity_id: ent.entity_id.clone(),
                    canonical_name: canon.to_string(),
                    term: canon.to_string(),
                    is_canonical: true,
                    match_mode: AliasMatchMode::ExactOnly,
                });
            }

            // Layer 1 & 2 for aliases.
            for spec in parse_entity_aliases(&ent.aliases_json) {
                let alias = spec.alias.trim();
                if spec.match_mode == AliasMatchMode::Disabled {
                    continue;
                }
                if alias.chars().count() < 2 {
                    continue;
                }
                if stopwords.contains(alias) || project_ignore_terms.contains(alias) {
                    continue;
                }
                if seen_exact.insert((ent.entity_id.clone(), alias.to_string())) {
                    raw_patterns.push(alias.to_string());
                    metas.push(PatternMeta {
                        entity_id: ent.entity_id.clone(),
                        canonical_name: canon.to_string(),
                        term: alias.to_string(),
                        is_canonical: false,
                        match_mode: spec.match_mode,
                    });
                }
            }
        }

        // Layer 3: LeftmostLongest non-overlapping greedy automaton.
        let automaton = if raw_patterns.is_empty() {
            None
        } else {
            AhoCorasickBuilder::new()
                .match_kind(MatchKind::LeftmostLongest)
                .build(&raw_patterns)
                .ok()
        };

        Self {
            automaton,
            patterns: metas,
        }
    }

    /// Scan canonical Beat text and return entities ranked by:
    /// `frequency DESC > canonical_name priority DESC > position proximity ASC`,
    /// strictly capped at Top-8 (`MAX_AUTO_RECALL`).
    ///
    /// `anchor_cp`: optional cursor/focus code point index for proximity ranking (defaults to Beat end).
    pub fn scan(&self, text: &str, anchor_cp: Option<usize>) -> ScanResult {
        let Some(ref ac) = self.automaton else {
            return ScanResult {
                top_entities: Vec::new(),
                overflow_entities: Vec::new(),
            };
        };

        // Precompute byte -> code point offset map for exact Unicode indexing.
        let mut byte_to_cp: HashMap<usize, usize> = HashMap::new();
        let mut total_cp = 0usize;
        for (byte_idx, _) in text.char_indices() {
            byte_to_cp.insert(byte_idx, total_cp);
            total_cp += 1;
        }
        byte_to_cp.insert(text.len(), total_cp);
        let focus_cp = anchor_cp.unwrap_or(total_cp);

        let mut exact_entities: HashSet<String> = HashSet::new();
        let mut raw_hits: Vec<(&PatternMeta, usize, usize)> = Vec::new();

        for mat in ac.find_iter(text) {
            let meta = &self.patterns[mat.pattern().as_usize()];
            let start_cp = *byte_to_cp.get(&mat.start()).unwrap_or(&0);
            let end_cp = *byte_to_cp.get(&mat.end()).unwrap_or(&start_cp);
            if meta.match_mode == AliasMatchMode::ExactOnly {
                exact_entities.insert(meta.entity_id.clone());
            }
            raw_hits.push((meta, start_cp, end_cp));
        }

        // Aggregate matches; CONTEXT_REQUIRED aliases require an EXACT_ONLY anchor in the same Beat.
        let mut grouped: HashMap<String, RecalledEntity> = HashMap::new();
        for (meta, start_cp, end_cp) in raw_hits {
            if meta.match_mode == AliasMatchMode::ContextRequired
                && !exact_entities.contains(&meta.entity_id)
            {
                continue;
            }
            let dist = start_cp.abs_diff(focus_cp).min(end_cp.abs_diff(focus_cp));
            let entry = grouped
                .entry(meta.entity_id.clone())
                .or_insert_with(|| RecalledEntity {
                    entity_id: meta.entity_id.clone(),
                    canonical_name: meta.canonical_name.clone(),
                    match_count: 0,
                    has_canonical_match: false,
                    nearest_distance: dist,
                    spans: Vec::new(),
                });
            entry.match_count += 1;
            if meta.is_canonical {
                entry.has_canonical_match = true;
            }
            if dist < entry.nearest_distance {
                entry.nearest_distance = dist;
            }
            entry.spans.push(EntityMatchSpan {
                start_cp,
                end_cp,
                matched_term: meta.term.clone(),
                is_canonical: meta.is_canonical,
            });
        }

        let mut ranked: Vec<RecalledEntity> = grouped.into_values().collect();
        // Layer 4: frequency DESC > canonical priority DESC > proximity ASC > entity_id ASC.
        ranked.sort_by(|a, b| {
            b.match_count
                .cmp(&a.match_count)
                .then_with(|| b.has_canonical_match.cmp(&a.has_canonical_match))
                .then_with(|| a.nearest_distance.cmp(&b.nearest_distance))
                .then_with(|| a.entity_id.cmp(&b.entity_id))
        });

        let overflow_entities = if ranked.len() > MAX_AUTO_RECALL {
            ranked.split_off(MAX_AUTO_RECALL)
        } else {
            Vec::new()
        };

        ScanResult {
            top_entities: ranked,
            overflow_entities,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_stopwords_single_char_and_project_ignore_filtered() {
        let entities = vec![
            ScannerEntityInput {
                entity_id: "e1".to_string(),
                name: "林渊".to_string(),
                aliases_json: r#"[
                    {"alias":"渊","match_mode":"EXACT_ONLY"},
                    {"alias":"少年","match_mode":"EXACT_ONLY"},
                    {"alias":"黑衣人","match_mode":"EXACT_ONLY"},
                    {"alias":"青云客","match_mode":"EXACT_ONLY"},
                    {"alias":"忽略词","match_mode":"EXACT_ONLY"}
                ]"#
                .to_string(),
            },
            ScannerEntityInput {
                entity_id: "e2".to_string(),
                name: "老者".to_string(),
                aliases_json: "[]".to_string(),
            },
        ];
        let mut ignore = HashSet::new();
        ignore.insert("忽略词".to_string());

        let scanner = EntityScanner::build(&entities, &ignore);
        let res = scanner.scan("那少年与老者、黑衣人擦肩而过，忽略词无人理会，唯有渊与青云客驻足。", None);
        // Only "青云客" should match (single-char "渊", stopwords "少年"/"老者"/"黑衣人", and project-ignored "忽略词" are all dropped).
        assert_eq!(res.top_entities.len(), 1);
        assert_eq!(res.top_entities[0].entity_id, "e1");
        assert_eq!(res.top_entities[0].spans[0].matched_term, "青云客");
    }

    #[test]
    fn test_leftmost_longest_and_context_required() {
        let entities = vec![
            ScannerEntityInput {
                entity_id: "e_sword".to_string(),
                name: "玄铁".to_string(),
                aliases_json: "[]".to_string(),
            },
            ScannerEntityInput {
                entity_id: "e_greatsword".to_string(),
                name: "玄铁重剑".to_string(),
                aliases_json: r#"[{"alias":"重剑","match_mode":"CONTEXT_REQUIRED"}]"#.to_string(),
            },
        ];
        let scanner = EntityScanner::build(&entities, &HashSet::new());

        // Without canonical "玄铁重剑", CONTEXT_REQUIRED "重剑" should NOT recall.
        let r1 = scanner.scan("他挥起一把重剑。", None);
        assert!(r1.top_entities.is_empty());

        // With "玄铁重剑", LeftmostLongest picks "玄铁重剑" over "玄铁", and also counts "重剑".
        let r2 = scanner.scan("他拔出玄铁重剑，再挥重剑。", None);
        assert_eq!(r2.top_entities.len(), 1);
        assert_eq!(r2.top_entities[0].entity_id, "e_greatsword");
        assert_eq!(r2.top_entities[0].match_count, 2);
        assert!(r2.top_entities[0].has_canonical_match);
    }

    #[test]
    fn test_top_8_cap_and_ranking() {
        let mut entities = Vec::new();
        for i in 0..12 {
            entities.push(ScannerEntityInput {
                entity_id: format!("e{:02}", i),
                name: format!("角色{:02}", i),
                aliases_json: "[]".to_string(),
            });
        }
        let scanner = EntityScanner::build(&entities, &HashSet::new());
        let text = "角色00 角色01 角色02 角色03 角色04 角色05 角色06 角色07 角色08 角色09 角色10 角色11 角色09 角色09";
        let res = scanner.scan(text, None);
        assert_eq!(res.top_entities.len(), MAX_AUTO_RECALL);
        assert_eq!(res.overflow_entities.len(), 4);
        // 角色09 has frequency 3 -> must rank first!
        assert_eq!(res.top_entities[0].entity_id, "e09");
        assert_eq!(res.top_entities[0].match_count, 3);
    }
}
