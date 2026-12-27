use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use thiserror::Error;
use tokio::sync::mpsc;

use crate::roles::{ModelEndpointConfig, ProtocolFamily};

#[derive(Debug, Error)]
pub enum ProviderError {
    #[error("http error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("provider returned status {status}: {body}")]
    ApiStatus { status: u16, body: String },
    #[error("invalid json response: {0}")]
    Json(#[from] serde_json::Error),
    #[error("empty completion content")]
    EmptyContent,
    #[error("invalid model_id: {0}")]
    InvalidModelId(String),
    #[error("invalid base_url: {0}")]
    InvalidBaseUrl(String),
    #[error("stream interrupted: {0}")]
    StreamInterrupted(String),
}

/// Validates BYOK `base_url`: allows `https://` or explicit loopback `http://localhost`,
/// `http://127.0.0.1`, or `http://[::1]`. Rejects external plaintext HTTP.
pub fn validate_base_url(url: &str) -> Result<&str, ProviderError> {
    let trimmed = url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err(ProviderError::InvalidBaseUrl(
            "base_url must not be empty".to_string(),
        ));
    }
    if trimmed.starts_with("https://") {
        return Ok(trimmed);
    }
    if let Some(rest) = trimmed.strip_prefix("http://") {
        let host_ok = |prefix: &str| {
            rest.strip_prefix(prefix).is_some_and(|after| {
                after.is_empty() || after.starts_with(':') || after.starts_with('/')
            })
        };
        if host_ok("localhost") || host_ok("127.0.0.1") || host_ok("[::1]") {
            return Ok(trimmed);
        }
        return Err(ProviderError::InvalidBaseUrl(format!(
            "insecure plaintext http base_url rejected (only localhost/127.0.0.1/[::1] allowed): {trimmed}"
        )));
    }
    Err(ProviderError::InvalidBaseUrl(format!(
        "unsupported base_url scheme (expected https:// or loopback http://): {trimmed}"
    )))
}

/// Normalizes Anthropic Messages endpoint URL by stripping trailing `/` and `/v1`
/// before appending `/v1/messages`, preventing `/v1/v1/messages`.
pub fn normalize_anthropic_messages_url(base_url: &str) -> Result<String, ProviderError> {
    let validated = validate_base_url(base_url)?;
    let root = validated
        .trim_end_matches('/')
        .strip_suffix("/v1")
        .unwrap_or(validated)
        .trim_end_matches('/');
    Ok(format!("{root}/v1/messages"))
}

/// Redacts any occurrence of `api_key` from provider error bodies and truncates to <= 512 bytes
/// on a valid UTF-8 character boundary.
pub fn sanitize_error_body(raw: &str, api_key: &str) -> String {
    let redacted = if !api_key.is_empty() {
        raw.replace(api_key, "[REDACTED]")
    } else {
        raw.to_string()
    };
    const MAX_BYTES: usize = 512;
    if redacted.len() <= MAX_BYTES {
        return redacted;
    }
    let mut end = MAX_BYTES;
    while end > 0 && !redacted.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...[TRUNCATED]", &redacted[..end])
}

/// Validates a Google Gemini `model_id` before interpolating it into the URL path
/// to prevent path traversal (`..`, `/`, `\`, query/fragment injection).
pub fn validate_gemini_model_id(model_id: &str) -> Result<&str, ProviderError> {
    let trimmed = model_id.trim();
    if trimmed.is_empty() {
        return Err(ProviderError::InvalidModelId(
            "model_id must not be empty".to_string(),
        ));
    }
    if trimmed.contains("..")
        || trimmed.starts_with('.')
        || trimmed.starts_with('-')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(ProviderError::InvalidModelId(format!(
            "unsafe gemini model_id: {trimmed}"
        )));
    }
    Ok(trimmed)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheablePrompt {
    /// Block 1+2: pure static system + world/style rules (zero dynamic date/beat_id).
    pub cacheable_system: String,
    /// Dynamic per-beat user payload (wrapped with req_nonce).
    pub dynamic_user: String,
    pub temperature: f32,
    pub max_tokens: u32,
    /// Optional strict JSON Schema (used for Level 0 structured output).
    pub response_json_schema: Option<Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UsageTelemetry {
    pub input_tokens: u64,
    pub output_tokens: u64,
    /// `None` when BYOK proxy omits cache telemetry — NEVER triggers false circuit-breaker kill.
    pub cached_tokens: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct CompletionResult {
    pub text: String,
    pub usage: UsageTelemetry,
}

/// Option A Thin Multi-Provider Gateway: covers 99% of BYOK models via 3 protocol families.
pub struct ThinLlmGateway {
    client: Client,
}

impl ThinLlmGateway {
    pub fn try_new() -> Result<Self, ProviderError> {
        let client = Client::builder()
            .connect_timeout(std::time::Duration::from_secs(20))
            .read_timeout(std::time::Duration::from_secs(90))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 5 {
                    return attempt.error("too many redirects");
                }
                if attempt.previous().iter().any(|u| u.scheme() == "https")
                    && attempt.url().scheme() == "http"
                {
                    return attempt.error("cross-protocol downgrade redirect rejected");
                }
                attempt.follow()
            }))
            .build()?;
        Ok(Self { client })
    }

    /// Non-streaming call (used for EXTRACTOR / LINTER / HOOK_UTILITY / Capability Probe).
    pub async fn complete(
        &self,
        cfg: &ModelEndpointConfig,
        api_key: &str,
        prompt: &CacheablePrompt,
    ) -> Result<CompletionResult, ProviderError> {
        match cfg.protocol {
            ProtocolFamily::OpenAiCompat => self.complete_openai(cfg, api_key, prompt).await,
            ProtocolFamily::AnthropicMessages => self.complete_anthropic(cfg, api_key, prompt).await,
            ProtocolFamily::GoogleGemini => self.complete_gemini(cfg, api_key, prompt).await,
        }
    }

    /// Pure prose streaming call across all 3 protocol families (zero JSON tail overhead).
    pub async fn stream_prose(
        &self,
        cfg: &ModelEndpointConfig,
        api_key: &str,
        prompt: &CacheablePrompt,
        chunk_tx: mpsc::Sender<String>,
    ) -> Result<CompletionResult, ProviderError> {
        match cfg.protocol {
            ProtocolFamily::OpenAiCompat => {
                self.stream_openai(cfg, api_key, prompt, chunk_tx).await
            }
            ProtocolFamily::AnthropicMessages => {
                self.stream_anthropic(cfg, api_key, prompt, chunk_tx).await
            }
            ProtocolFamily::GoogleGemini => {
                self.stream_gemini(cfg, api_key, prompt, chunk_tx).await
            }
        }
    }

    async fn complete_openai(
        &self,
        cfg: &ModelEndpointConfig,
        api_key: &str,
        prompt: &CacheablePrompt,
    ) -> Result<CompletionResult, ProviderError> {
        let base_url = validate_base_url(&cfg.base_url)?;
        let url = format!("{base_url}/chat/completions");
        let mut body = json!({
            "model": cfg.model_id,
            "temperature": prompt.temperature,
            "max_tokens": prompt.max_tokens,
            "messages": [
                {"role": "system", "content": prompt.cacheable_system},
                {"role": "user", "content": prompt.dynamic_user}
            ]
        });
        if let Some(schema) = &prompt.response_json_schema {
            body["response_format"] = json!({
                "type": "json_schema",
                "json_schema": {
                    "name": "dcs_structured_output",
                    "strict": true,
                    "schema": schema
                }
            });
        }
        let resp = self
            .client
            .post(&url)
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await?;
        let status = resp.status().as_u16();
        let raw = resp.text().await?;
        if status >= 400 {
            return Err(ProviderError::ApiStatus {
                status,
                body: sanitize_error_body(&raw, api_key),
            });
        }
        let v: Value = serde_json::from_str(&raw)?;
        let text = v["choices"][0]["message"]["content"]
            .as_str()
            .ok_or(ProviderError::EmptyContent)?
            .to_string();
        let usage = UsageTelemetry {
            input_tokens: v["usage"]["prompt_tokens"].as_u64().unwrap_or(0),
            output_tokens: v["usage"]["completion_tokens"].as_u64().unwrap_or(0),
            cached_tokens: v["usage"]["prompt_tokens_details"]["cached_tokens"].as_u64(),
        };
        Ok(CompletionResult { text, usage })
    }

    async fn stream_openai(
        &self,
        cfg: &ModelEndpointConfig,
        api_key: &str,
        prompt: &CacheablePrompt,
        chunk_tx: mpsc::Sender<String>,
    ) -> Result<CompletionResult, ProviderError> {
        let base_url = validate_base_url(&cfg.base_url)?;
        let url = format!("{base_url}/chat/completions");
        let body = json!({
            "model": cfg.model_id,
            "temperature": prompt.temperature,
            "max_tokens": prompt.max_tokens,
            "stream": true,
            "stream_options": {"include_usage": true},
            "messages": [
                {"role": "system", "content": prompt.cacheable_system},
                {"role": "user", "content": prompt.dynamic_user}
            ]
        });
        let mut resp = self
            .client
            .post(&url)
            .bearer_auth(api_key)
            .json(&body)
            .send()
            .await?;
        let mut status = resp.status().as_u16();
        if status >= 400 {
            let err_body = resp.text().await.unwrap_or_default();
            if status == 400 && err_body.contains("stream_options") {
                let fallback_body = json!({
                    "model": cfg.model_id,
                    "temperature": prompt.temperature,
                    "max_tokens": prompt.max_tokens,
                    "stream": true,
                    "messages": [
                        {"role": "system", "content": prompt.cacheable_system},
                        {"role": "user", "content": prompt.dynamic_user}
                    ]
                });
                resp = self
                    .client
                    .post(&url)
                    .bearer_auth(api_key)
                    .json(&fallback_body)
                    .send()
                    .await?;
                status = resp.status().as_u16();
                if status >= 400 {
                    let retry_err = resp.text().await.unwrap_or_default();
                    return Err(ProviderError::ApiStatus {
                        status,
                        body: sanitize_error_body(&retry_err, api_key),
                    });
                }
            } else {
                return Err(ProviderError::ApiStatus {
                    status,
                    body: sanitize_error_body(&err_body, api_key),
                });
            }
        }
        let mut full = String::new();
        let mut usage = UsageTelemetry::default();
        let mut stream = eventsource_stream::Eventsource::eventsource(resp.bytes_stream());
        while let Some(ev) = stream.next().await {
            match ev {
                Ok(event) => {
                    let data = event.data.trim();
                    if data.is_empty() {
                        continue;
                    }
                    if data == "[DONE]" {
                        break;
                    }
                    let v: Value = serde_json::from_str(data).map_err(|e| {
                        ProviderError::StreamInterrupted(format!(
                            "openai SSE invalid json: {e}"
                        ))
                    })?;
                    if !v["error"].is_null() {
                        return Err(ProviderError::StreamInterrupted(format!(
                            "openai SSE error event: {}",
                            v["error"]
                        )));
                    }
                    if let Some(delta) = v["choices"][0]["delta"]["content"].as_str() {
                        full.push_str(delta);
                        chunk_tx.send(delta.to_string()).await.map_err(|_| {
                            ProviderError::StreamInterrupted(
                                "downstream chunk receiver dropped".to_string(),
                            )
                        })?;
                    }
                    if !v["usage"].is_null() {
                        usage.input_tokens = v["usage"]["prompt_tokens"].as_u64().unwrap_or(0);
                        usage.output_tokens =
                            v["usage"]["completion_tokens"].as_u64().unwrap_or(0);
                        usage.cached_tokens =
                            v["usage"]["prompt_tokens_details"]["cached_tokens"].as_u64();
                    }
                }
                Err(e) => return Err(ProviderError::StreamInterrupted(e.to_string())),
            }
        }
        Ok(CompletionResult { text: full, usage })
    }

    async fn complete_anthropic(
        &self,
        cfg: &ModelEndpointConfig,
        api_key: &str,
        prompt: &CacheablePrompt,
    ) -> Result<CompletionResult, ProviderError> {
        let url = normalize_anthropic_messages_url(&cfg.base_url)?;
        // Explicit ephemeral cache_control breakpoint on static system block
        let mut body = json!({
            "model": cfg.model_id,
            "max_tokens": prompt.max_tokens,
            "temperature": prompt.temperature,
            "system": [{
                "type": "text",
                "text": prompt.cacheable_system,
                "cache_control": {"type": "ephemeral"}
            }],
            "messages": [{"role": "user", "content": prompt.dynamic_user}]
        });
        if let Some(schema) = &prompt.response_json_schema {
            body["tools"] = json!([{
                "name": "dcs_structured_output",
                "description": "Emit structured JSON output matching the required schema.",
                "input_schema": schema
            }]);
            body["tool_choice"] = json!({
                "type": "tool",
                "name": "dcs_structured_output"
            });
        }
        let resp = self
            .client
            .post(&url)
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await?;
        let status = resp.status().as_u16();
        let raw = resp.text().await?;
        if status >= 400 {
            return Err(ProviderError::ApiStatus {
                status,
                body: sanitize_error_body(&raw, api_key),
            });
        }
        let v: Value = serde_json::from_str(&raw)?;
        let text = if prompt.response_json_schema.is_some() {
            let tool_input = v["content"]
                .as_array()
                .and_then(|blocks| {
                    blocks.iter().find(|b| {
                        b["type"] == "tool_use" && b["name"] == "dcs_structured_output"
                    })
                })
                .map(|b| &b["input"])
                .ok_or(ProviderError::EmptyContent)?;
            serde_json::to_string(tool_input)?
        } else {
            v["content"][0]["text"]
                .as_str()
                .ok_or(ProviderError::EmptyContent)?
                .to_string()
        };
        let usage = UsageTelemetry {
            input_tokens: v["usage"]["input_tokens"].as_u64().unwrap_or(0),
            output_tokens: v["usage"]["output_tokens"].as_u64().unwrap_or(0),
            cached_tokens: v["usage"]["cache_read_input_tokens"].as_u64(),
        };
        Ok(CompletionResult { text, usage })
    }

    /// True SSE streaming for Anthropic Messages API.
    /// Parses `content_block_delta` text deltas and `message_start`/`message_delta` usage telemetry.
    async fn stream_anthropic(
        &self,
        cfg: &ModelEndpointConfig,
        api_key: &str,
        prompt: &CacheablePrompt,
        chunk_tx: mpsc::Sender<String>,
    ) -> Result<CompletionResult, ProviderError> {
        let url = normalize_anthropic_messages_url(&cfg.base_url)?;
        let body = json!({
            "model": cfg.model_id,
            "max_tokens": prompt.max_tokens,
            "temperature": prompt.temperature,
            "stream": true,
            "system": [{
                "type": "text",
                "text": prompt.cacheable_system,
                "cache_control": {"type": "ephemeral"}
            }],
            "messages": [{"role": "user", "content": prompt.dynamic_user}]
        });
        let resp = self
            .client
            .post(&url)
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await?;
        let status = resp.status().as_u16();
        if status >= 400 {
            let body = resp.text().await.unwrap_or_default();
            return Err(ProviderError::ApiStatus {
                status,
                body: sanitize_error_body(&body, api_key),
            });
        }

        let mut full = String::new();
        let mut usage = UsageTelemetry::default();
        let mut stream = eventsource_stream::Eventsource::eventsource(resp.bytes_stream());

        while let Some(ev) = stream.next().await {
            match ev {
                Ok(event) => {
                    let data = event.data.trim();
                    if data.is_empty() {
                        continue;
                    }
                    let v: Value = serde_json::from_str(data).map_err(|e| {
                        ProviderError::StreamInterrupted(format!(
                            "anthropic SSE invalid json: {e}"
                        ))
                    })?;
                    let event_type = v["type"].as_str().unwrap_or(event.event.as_str());
                    match event_type {
                        "error" => {
                            return Err(ProviderError::StreamInterrupted(format!(
                                "anthropic SSE error event: {}",
                                v["error"]
                            )));
                        }
                        "message_start" => {
                            let u = &v["message"]["usage"];
                            if !u.is_null() {
                                if let Some(it) = u["input_tokens"].as_u64() {
                                    usage.input_tokens = it;
                                }
                                if let Some(ot) = u["output_tokens"].as_u64() {
                                    usage.output_tokens = ot;
                                }
                                if let Some(ct) = u["cache_read_input_tokens"].as_u64() {
                                    usage.cached_tokens = Some(ct);
                                }
                            }
                        }
                        "content_block_delta" => {
                            if v["delta"]["type"] == "text_delta" {
                                if let Some(delta) = v["delta"]["text"].as_str() {
                                    if !delta.is_empty() {
                                        full.push_str(delta);
                                        chunk_tx.send(delta.to_string()).await.map_err(|_| {
                                            ProviderError::StreamInterrupted(
                                                "downstream chunk receiver dropped".to_string(),
                                            )
                                        })?;
                                    }
                                }
                            }
                        }
                        "message_delta" => {
                            let u = &v["usage"];
                            if !u.is_null() {
                                if let Some(it) = u["input_tokens"].as_u64() {
                                    usage.input_tokens = it;
                                }
                                if let Some(ot) = u["output_tokens"].as_u64() {
                                    usage.output_tokens = ot;
                                }
                                if let Some(ct) = u["cache_read_input_tokens"].as_u64() {
                                    usage.cached_tokens = Some(ct);
                                }
                            }
                        }
                        "message_stop" => break,
                        _ => {}
                    }
                }
                Err(e) => return Err(ProviderError::StreamInterrupted(e.to_string())),
            }
        }

        Ok(CompletionResult { text: full, usage })
    }

    async fn complete_gemini(
        &self,
        cfg: &ModelEndpointConfig,
        api_key: &str,
        prompt: &CacheablePrompt,
    ) -> Result<CompletionResult, ProviderError> {
        let base_url = validate_base_url(&cfg.base_url)?;
        let model_id = validate_gemini_model_id(&cfg.model_id)?;
        let url = format!("{base_url}/v1beta/models/{model_id}:generateContent");
        let mut gen_cfg = json!({
            "temperature": prompt.temperature,
            "maxOutputTokens": prompt.max_tokens
        });
        if let Some(schema) = &prompt.response_json_schema {
            gen_cfg["responseMimeType"] = json!("application/json");
            gen_cfg["responseSchema"] = schema.clone();
        }
        let body = json!({
            "systemInstruction": {"parts": [{"text": prompt.cacheable_system}]},
            "contents": [{"role": "user", "parts": [{"text": prompt.dynamic_user}]}],
            "generationConfig": gen_cfg
        });
        let resp = self
            .client
            .post(&url)
            .header("x-goog-api-key", api_key)
            .json(&body)
            .send()
            .await?;
        let status = resp.status().as_u16();
        let raw = resp.text().await?;
        if status >= 400 {
            return Err(ProviderError::ApiStatus {
                status,
                body: sanitize_error_body(&raw, api_key),
            });
        }
        let v: Value = serde_json::from_str(&raw)?;
        let text = v["candidates"][0]["content"]["parts"][0]["text"]
            .as_str()
            .ok_or(ProviderError::EmptyContent)?
            .to_string();
        let usage = UsageTelemetry {
            input_tokens: v["usageMetadata"]["promptTokenCount"].as_u64().unwrap_or(0),
            output_tokens: v["usageMetadata"]["candidatesTokenCount"].as_u64().unwrap_or(0),
            cached_tokens: v["usageMetadata"]["cachedContentTokenCount"].as_u64(),
        };
        Ok(CompletionResult { text, usage })
    }

    /// True SSE streaming for Google Gemini (`:streamGenerateContent?alt=sse`).
    async fn stream_gemini(
        &self,
        cfg: &ModelEndpointConfig,
        api_key: &str,
        prompt: &CacheablePrompt,
        chunk_tx: mpsc::Sender<String>,
    ) -> Result<CompletionResult, ProviderError> {
        let base_url = validate_base_url(&cfg.base_url)?;
        let model_id = validate_gemini_model_id(&cfg.model_id)?;
        let url = format!("{base_url}/v1beta/models/{model_id}:streamGenerateContent?alt=sse");
        let body = json!({
            "systemInstruction": {"parts": [{"text": prompt.cacheable_system}]},
            "contents": [{"role": "user", "parts": [{"text": prompt.dynamic_user}]}],
            "generationConfig": {
                "temperature": prompt.temperature,
                "maxOutputTokens": prompt.max_tokens
            }
        });
        let resp = self
            .client
            .post(&url)
            .header("x-goog-api-key", api_key)
            .json(&body)
            .send()
            .await?;
        let status = resp.status().as_u16();
        if status >= 400 {
            let body = resp.text().await.unwrap_or_default();
            return Err(ProviderError::ApiStatus {
                status,
                body: sanitize_error_body(&body, api_key),
            });
        }

        let mut full = String::new();
        let mut usage = UsageTelemetry::default();
        let mut stream = eventsource_stream::Eventsource::eventsource(resp.bytes_stream());

        while let Some(ev) = stream.next().await {
            match ev {
                Ok(event) => {
                    let data = event.data.trim();
                    if data.is_empty() {
                        continue;
                    }
                    let v: Value = serde_json::from_str(data).map_err(|e| {
                        ProviderError::StreamInterrupted(format!(
                            "gemini SSE invalid json: {e}"
                        ))
                    })?;
                    if !v["error"].is_null() {
                        return Err(ProviderError::StreamInterrupted(format!(
                            "gemini SSE error event: {}",
                            v["error"]
                        )));
                    }
                    if let Some(parts) = v["candidates"][0]["content"]["parts"].as_array() {
                        for part in parts {
                            if let Some(delta) = part["text"].as_str() {
                                if !delta.is_empty() {
                                    full.push_str(delta);
                                    chunk_tx.send(delta.to_string()).await.map_err(|_| {
                                        ProviderError::StreamInterrupted(
                                            "downstream chunk receiver dropped".to_string(),
                                        )
                                    })?;
                                }
                            }
                        }
                    }
                    let u = &v["usageMetadata"];
                    if !u.is_null() {
                        if let Some(it) = u["promptTokenCount"].as_u64() {
                            usage.input_tokens = it;
                        }
                        if let Some(ot) = u["candidatesTokenCount"].as_u64() {
                            usage.output_tokens = ot;
                        }
                        if let Some(ct) = u["cachedContentTokenCount"].as_u64() {
                            usage.cached_tokens = Some(ct);
                        }
                    }
                }
                Err(e) => return Err(ProviderError::StreamInterrupted(e.to_string())),
            }
        }

        Ok(CompletionResult { text: full, usage })
    }
}
