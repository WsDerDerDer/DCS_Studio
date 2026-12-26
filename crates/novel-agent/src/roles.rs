use serde::{Deserialize, Serialize};

/// Strict v1.2 `task_role` whitelist (OUTLINER is permanently forbidden).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TaskRole {
    Writer,
    Extractor,
    Linter,
    Polisher,
    Researcher,
    HookUtility,
}

impl TaskRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            TaskRole::Writer => "WRITER",
            TaskRole::Extractor => "EXTRACTOR",
            TaskRole::Linter => "LINTER",
            TaskRole::Polisher => "POLISHER",
            TaskRole::Researcher => "RESEARCHER",
            TaskRole::HookUtility => "HOOK_UTILITY",
        }
    }

    /// Map each role to its strict model slot (NEVER silent-fallback to WritingPro).
    pub fn default_slot(&self) -> ModelSlot {
        match self {
            TaskRole::Writer | TaskRole::Polisher => ModelSlot::WritingPro,
            TaskRole::Extractor | TaskRole::Linter => ModelSlot::LogicFast,
            TaskRole::Researcher | TaskRole::HookUtility => ModelSlot::UtilityLite,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ModelSlot {
    WritingPro,
    LogicFast,
    UtilityLite,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ContinuityMode {
    ContinueScene,
    SoftTimeSkip,
    HardCut,
    PovSwitch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ProtocolFamily {
    OpenAiCompat,
    AnthropicMessages,
    GoogleGemini,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelEndpointConfig {
    pub protocol: ProtocolFamily,
    pub base_url: String,
    pub model_id: String,
    pub input_usd_per_1m: f64,
    pub output_usd_per_1m: f64,
    pub max_output_tokens: u32,
}

impl ModelEndpointConfig {
    /// [R2B-P1-04] Capability Probe cache key strictly binds `base_url + model_id`.
    pub fn probe_cache_key(&self) -> String {
        format!("{}::{}", self.base_url.trim_end_matches('/'), self.model_id)
    }
}
