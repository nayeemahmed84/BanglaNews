use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tauri_plugin_http::reqwest;

const MAX_LOCAL_RESPONSE_BYTES: usize = 4 * 1024 * 1024; // 4 MiB safety cap
const MAX_LOCAL_IMAGES: usize = 4;
const MAX_IMAGE_BASE64_LEN: usize = 6 * 1024 * 1024; // 6 MiB per image cap

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiProbeResult {
    pub reachable: bool,
    pub provider: String, // "ollama" | "openai-compatible" | "none"
    pub endpoint: String,
    pub chat_models: Vec<String>,
    pub embed_models: Vec<String>,
    pub recommended_chat_model: Option<String>,
    pub recommended_embed_model: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiChatRequest {
    pub endpoint: String,
    pub provider: String, // "ollama" | "openai-compatible"
    pub model: String,
    pub system_prompt: Option<String>,
    pub prompt: String,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f32>,
    pub timeout_ms: Option<u64>,
    /// Optional structured output format: `"json"` or a JSON schema object.
    pub format: Option<Value>,
    /// Optional base64-encoded images (raw base64 or data URI) for multimodal models like gemma3/gemma4.
    pub images: Option<Vec<String>>,
    /// Optional request identifier used to correlate streaming Tauri events.
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiStreamEvent {
    pub request_id: String,
    pub delta: String,
    pub full_text: String,
    pub done: bool,
    pub model: String,
    pub provider: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiChatResponse {
    pub text: String,
    pub model: String,
    pub provider: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiEmbedRequest {
    pub endpoint: String,
    pub provider: String, // "ollama" | "openai-compatible"
    pub model: String,
    pub inputs: Vec<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiEmbedResponse {
    pub embeddings: Vec<Vec<f32>>,
    pub model: String,
    pub provider: String,
}

/// Strictly validates that an endpoint points ONLY to loopback (localhost / 127.0.0.1 / ::1)
/// over HTTP so the local AI bridge can never be abused as a remote SSRF proxy.
fn validate_loopback_endpoint(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Empty local AI endpoint".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("Invalid local AI endpoint URL: {e}"))?;

    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err("Only http/https schemes are permitted for local AI endpoints".to_string());
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| "Missing host in local AI endpoint".to_string())?
        .to_ascii_lowercase();

    let is_loopback = host == "localhost"
        || host == "127.0.0.1"
        || host == "::1"
        || host == "[::1]";

    if !is_loopback {
        return Err(format!(
            "Local AI bridge only allows loopback addresses (localhost / 127.0.0.1 / ::1), got '{host}'"
        ));
    }

    Ok(trimmed.to_string())
}

fn build_client(timeout_ms: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms.clamp(1000, 120_000)))
        .user_agent("BanglaNews-LocalAI/1.0")
        .build()
        .map_err(|e| format!("Failed to build HTTP client: {e}"))
}

fn is_embedding_model_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("embed")
        || lower.contains("bge-")
        || lower.contains("e5-")
        || lower.contains("minilm")
        || lower.contains("nomic-embed")
        || lower.contains("mxbai-embed")
        || lower.contains("arctic-embed")
}

fn score_bangla_chat_model(name: &str) -> i32 {
    let lower = name.to_ascii_lowercase();
    if lower.contains("gemma4") || lower.contains("gemma-4") {
        100
    } else if lower.contains("gemma3") || lower.contains("gemma-3") {
        95
    } else if lower.contains("qwen3") || lower.contains("qwen-3") {
        92
    } else if lower.contains("qwen2.5") || lower.contains("qwen2") {
        88
    } else if lower.contains("gemma2") || lower.contains("gemma") {
        84
    } else if lower.contains("aya") {
        82
    } else if lower.contains("llama3") || lower.contains("llama-3") {
        72
    } else if lower.contains("mistral") || lower.contains("phi") {
        65
    } else {
        50
    }
}

fn score_multilingual_embed_model(name: &str) -> i32 {
    let lower = name.to_ascii_lowercase();
    if lower.contains("bge-m3") {
        100
    } else if lower.contains("embeddinggemma") || lower.contains("gemma") {
        96
    } else if lower.contains("multilingual-e5") || lower.contains("e5") {
        92
    } else if lower.contains("arctic-embed2") {
        88
    } else if lower.contains("nomic-embed") {
        75
    } else if lower.contains("mxbai-embed") {
        70
    } else {
        50
    }
}

fn pick_best(models: &[String], scorer: fn(&str) -> i32) -> Option<String> {
    models
        .iter()
        .max_by_key(|m| scorer(m))
        .cloned()
}

fn partition_models(all: Vec<String>) -> (Vec<String>, Vec<String>) {
    let mut chat = Vec::new();
    let mut embed = Vec::new();
    for m in all {
        if is_embedding_model_name(&m) {
            embed.push(m);
        } else {
            chat.push(m);
        }
    }
    (chat, embed)
}

#[tauri::command]
pub async fn local_ai_probe(endpoint: Option<String>) -> Result<LocalAiProbeResult, String> {
    let candidates: Vec<String> = match endpoint {
        Some(ep) if !ep.trim().is_empty() => vec![validate_loopback_endpoint(&ep)?],
        _ => vec![
            "http://127.0.0.1:11434".to_string(),
            "http://127.0.0.1:1234".to_string(),
            "http://127.0.0.1:8080".to_string(),
        ],
    };

    let client = build_client(2500)?;

    for ep in &candidates {
        // 1. Try Ollama /api/tags
        let ollama_url = format!("{ep}/api/tags");
        if let Ok(resp) = client.get(&ollama_url).send().await {
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    if bytes.len() <= MAX_LOCAL_RESPONSE_BYTES {
                        if let Ok(val) = serde_json::from_slice::<Value>(&bytes) {
                            if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
                                let names: Vec<String> = arr
                                    .iter()
                                    .filter_map(|item| {
                                        item.get("name")
                                            .or_else(|| item.get("model"))
                                            .and_then(|v| v.as_str())
                                            .map(|s| s.to_string())
                                    })
                                    .collect();
                                let (chat_models, embed_models) = partition_models(names);
                                let recommended_chat_model =
                                    pick_best(&chat_models, score_bangla_chat_model);
                                let recommended_embed_model =
                                    pick_best(&embed_models, score_multilingual_embed_model);
                                return Ok(LocalAiProbeResult {
                                    reachable: true,
                                    provider: "ollama".to_string(),
                                    endpoint: ep.clone(),
                                    chat_models,
                                    embed_models,
                                    recommended_chat_model,
                                    recommended_embed_model,
                                    error: None,
                                });
                            }
                        }
                    }
                }
            }
        }

        // 2. Try OpenAI-compatible /v1/models (LM Studio, llama-server, vLLM, etc.)
        let openai_url = format!("{ep}/v1/models");
        if let Ok(resp) = client.get(&openai_url).send().await {
            if resp.status().is_success() {
                if let Ok(bytes) = resp.bytes().await {
                    if bytes.len() <= MAX_LOCAL_RESPONSE_BYTES {
                        if let Ok(val) = serde_json::from_slice::<Value>(&bytes) {
                            if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
                                let names: Vec<String> = arr
                                    .iter()
                                    .filter_map(|item| {
                                        item.get("id")
                                            .and_then(|v| v.as_str())
                                            .map(|s| s.to_string())
                                    })
                                    .collect();
                                let (chat_models, embed_models) = partition_models(names);
                                let recommended_chat_model =
                                    pick_best(&chat_models, score_bangla_chat_model);
                                let recommended_embed_model =
                                    pick_best(&embed_models, score_multilingual_embed_model);
                                return Ok(LocalAiProbeResult {
                                    reachable: true,
                                    provider: "openai-compatible".to_string(),
                                    endpoint: ep.clone(),
                                    chat_models,
                                    embed_models,
                                    recommended_chat_model,
                                    recommended_embed_model,
                                    error: None,
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(LocalAiProbeResult {
        reachable: false,
        provider: "none".to_string(),
        endpoint: candidates
            .into_iter()
            .next()
            .unwrap_or_else(|| "http://127.0.0.1:11434".to_string()),
        chat_models: vec![],
        embed_models: vec![],
        recommended_chat_model: None,
        recommended_embed_model: None,
        error: Some("No local AI server detected on loopback endpoints".to_string()),
    })
}

fn strip_data_uri_prefix(raw: &str) -> (String, String) {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("data:") {
        if let Some((meta, data)) = rest.split_once(";base64,") {
            let mime = if meta.is_empty() { "image/jpeg" } else { meta };
            return (mime.to_string(), data.trim().to_string());
        }
    }
    ("image/jpeg".to_string(), trimmed.to_string())
}

fn sanitize_images(raw: &Option<Vec<String>>) -> Result<Vec<(String, String)>, String> {
    let Some(list) = raw else {
        return Ok(vec![]);
    };
    if list.len() > MAX_LOCAL_IMAGES {
        return Err(format!("Too many images (max {MAX_LOCAL_IMAGES})"));
    }
    let mut out = Vec::with_capacity(list.len());
    for item in list {
        let (mime, b64) = strip_data_uri_prefix(item);
        if b64.is_empty() {
            continue;
        }
        if b64.len() > MAX_IMAGE_BASE64_LEN {
            return Err("Image payload exceeds 6 MiB base64 limit".to_string());
        }
        if !mime.starts_with("image/") {
            return Err(format!("Unsupported image MIME type: {mime}"));
        }
        out.push((mime, b64));
    }
    Ok(out)
}

fn build_ollama_chat_body(
    request: &LocalAiChatRequest,
    temperature: f32,
    max_tokens: u32,
    stream: bool,
    images: &[(String, String)],
) -> Value {
    let mut messages = Vec::new();
    if let Some(sys) = &request.system_prompt {
        if !sys.trim().is_empty() {
            messages.push(json!({ "role": "system", "content": sys }));
        }
    }
    let mut user_msg = json!({ "role": "user", "content": request.prompt });
    if !images.is_empty() {
        let raw_b64: Vec<&str> = images.iter().map(|(_, b)| b.as_str()).collect();
        user_msg["images"] = json!(raw_b64);
    }
    messages.push(user_msg);

    let mut body = json!({
        "model": request.model,
        "messages": messages,
        "stream": stream,
        "options": {
            "temperature": temperature,
            "num_predict": max_tokens
        }
    });
    if let Some(fmt) = &request.format {
        body["format"] = fmt.clone();
    }
    body
}

fn build_openai_chat_body(
    request: &LocalAiChatRequest,
    temperature: f32,
    max_tokens: u32,
    stream: bool,
    images: &[(String, String)],
) -> Value {
    let mut messages = Vec::new();
    if let Some(sys) = &request.system_prompt {
        if !sys.trim().is_empty() {
            messages.push(json!({ "role": "system", "content": sys }));
        }
    }
    if images.is_empty() {
        messages.push(json!({ "role": "user", "content": request.prompt }));
    } else {
        let mut parts = vec![json!({ "type": "text", "text": request.prompt })];
        for (mime, b64) in images {
            parts.push(json!({
                "type": "image_url",
                "image_url": { "url": format!("data:{mime};base64,{b64}") }
            }));
        }
        messages.push(json!({ "role": "user", "content": parts }));
    }

    let mut body = json!({
        "model": request.model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": stream
    });
    if let Some(fmt) = &request.format {
        if fmt.as_str() == Some("json") {
            body["response_format"] = json!({ "type": "json_object" });
        } else if fmt.is_object() {
            body["response_format"] = json!({
                "type": "json_schema",
                "json_schema": { "name": "structured_output", "schema": fmt }
            });
        }
    }
    body
}

#[tauri::command]
pub async fn local_ai_chat(request: LocalAiChatRequest) -> Result<LocalAiChatResponse, String> {
    let endpoint = validate_loopback_endpoint(&request.endpoint)?;
    let images = sanitize_images(&request.images)?;
    let client = build_client(request.timeout_ms.unwrap_or(45_000))?;
    let temperature = request.temperature.unwrap_or(0.25).clamp(0.0, 1.5);
    let max_tokens = request.max_tokens.unwrap_or(600).clamp(32, 4096);

    if request.provider == "ollama" {
        let url = format!("{endpoint}/api/chat");
        let body = build_ollama_chat_body(&request, temperature, max_tokens, false, &images);
        let resp = client
            .post(&url)
            .header("Content-Type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(|e| format!("Ollama chat request failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Ollama chat HTTP {}", resp.status()));
        }

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Failed reading Ollama chat bytes: {e}"))?;
        let val: Value = serde_json::from_slice(&bytes)
            .map_err(|e| format!("Invalid Ollama chat JSON: {e}"))?;

        let text = val
            .pointer("/message/content")
            .or_else(|| val.get("response"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        if text.is_empty() {
            return Err("Ollama returned an empty response".to_string());
        }

        return Ok(LocalAiChatResponse {
            text,
            model: request.model,
            provider: "ollama".to_string(),
        });
    }

    // OpenAI-compatible (/v1/chat/completions)
    let url = format!("{endpoint}/v1/chat/completions");
    let body = build_openai_chat_body(&request, temperature, max_tokens, false, &images);
    let resp = client
        .post(&url)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| format!("Local OpenAI-compatible chat request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Local chat HTTP {}", resp.status()));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading local chat bytes: {e}"))?;
    let val: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid local chat JSON: {e}"))?;

    let text = val
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if text.is_empty() {
        return Err("Local server returned an empty response".to_string());
    }

    Ok(LocalAiChatResponse {
        text,
        model: request.model,
        provider: "openai-compatible".to_string(),
    })
}

/// Streams tokens from a local Ollama (NDJSON) or OpenAI-compatible (SSE) server and emits
/// `local-ai-stream` events to the frontend so Ask/Translate/RAG feel instantaneous.
#[tauri::command]
pub async fn local_ai_chat_stream(
    app: AppHandle,
    request: LocalAiChatRequest,
) -> Result<LocalAiChatResponse, String> {
    let endpoint = validate_loopback_endpoint(&request.endpoint)?;
    let images = sanitize_images(&request.images)?;
    let request_id = request
        .request_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "default".to_string());
    let client = build_client(request.timeout_ms.unwrap_or(60_000))?;
    let temperature = request.temperature.unwrap_or(0.25).clamp(0.0, 1.5);
    let max_tokens = request.max_tokens.unwrap_or(600).clamp(32, 4096);
    let is_ollama = request.provider == "ollama";
    let provider_label = if is_ollama { "ollama" } else { "openai-compatible" };

    let (url, body) = if is_ollama {
        (
            format!("{endpoint}/api/chat"),
            build_ollama_chat_body(&request, temperature, max_tokens, true, &images),
        )
    } else {
        (
            format!("{endpoint}/v1/chat/completions"),
            build_openai_chat_body(&request, temperature, max_tokens, true, &images),
        )
    };

    let mut resp = client
        .post(&url)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| format!("Local stream request failed: {e}"))?;

    if !resp.status().is_success() {
        let err_msg = format!("Local stream HTTP {}", resp.status());
        let _ = app.emit(
            "local-ai-stream",
            LocalAiStreamEvent {
                request_id,
                delta: String::new(),
                full_text: String::new(),
                done: true,
                model: request.model,
                provider: provider_label.to_string(),
                error: Some(err_msg.clone()),
            },
        );
        return Err(err_msg);
    }

    let mut buffer = String::new();
    let mut full_text = String::new();

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Stream read error: {e}"))?
    {
        if full_text.len() > MAX_LOCAL_RESPONSE_BYTES {
            break;
        }
        buffer.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(nl_idx) = buffer.find('\n') {
            let line = buffer[..nl_idx].trim().to_string();
            buffer.drain(..=nl_idx);
            if line.is_empty() {
                continue;
            }

            let json_str = if is_ollama {
                line.as_str()
            } else if let Some(data) = line.strip_prefix("data:") {
                let trimmed = data.trim();
                if trimmed == "[DONE]" {
                    continue;
                }
                trimmed
            } else {
                continue;
            };

            if let Ok(val) = serde_json::from_str::<Value>(json_str) {
                let delta = if is_ollama {
                    val.pointer("/message/content")
                        .or_else(|| val.get("response"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                } else {
                    val.pointer("/choices/0/delta/content")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                };
                if !delta.is_empty() {
                    full_text.push_str(delta);
                    let _ = app.emit(
                        "local-ai-stream",
                        LocalAiStreamEvent {
                            request_id: request_id.clone(),
                            delta: delta.to_string(),
                            full_text: full_text.clone(),
                            done: false,
                            model: request.model.clone(),
                            provider: provider_label.to_string(),
                            error: None,
                        },
                    );
                }
            }
        }
    }

    let final_text = full_text.trim().to_string();
    let _ = app.emit(
        "local-ai-stream",
        LocalAiStreamEvent {
            request_id,
            delta: String::new(),
            full_text: final_text.clone(),
            done: true,
            model: request.model.clone(),
            provider: provider_label.to_string(),
            error: if final_text.is_empty() {
                Some("Local server returned an empty stream".to_string())
            } else {
                None
            },
        },
    );

    if final_text.is_empty() {
        return Err("Local server returned an empty stream".to_string());
    }

    Ok(LocalAiChatResponse {
        text: final_text,
        model: request.model,
        provider: provider_label.to_string(),
    })
}

#[tauri::command]
pub async fn local_ai_embed(request: LocalAiEmbedRequest) -> Result<LocalAiEmbedResponse, String> {
    let endpoint = validate_loopback_endpoint(&request.endpoint)?;
    if request.inputs.is_empty() {
        return Ok(LocalAiEmbedResponse {
            embeddings: vec![],
            model: request.model,
            provider: request.provider,
        });
    }

    let client = build_client(request.timeout_ms.unwrap_or(20_000))?;

    if request.provider == "ollama" {
        let url = format!("{endpoint}/api/embed");
        let body = json!({
            "model": request.model,
            "input": request.inputs
        });
        let resp = client
            .post(&url)
            .header("Content-Type", "application/json")
            .body(body.to_string())
            .send()
            .await
            .map_err(|e| format!("Ollama embed request failed: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Ollama embed HTTP {}", resp.status()));
        }

        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Failed reading Ollama embed bytes: {e}"))?;
        let val: Value = serde_json::from_slice(&bytes)
            .map_err(|e| format!("Invalid Ollama embed JSON: {e}"))?;

        let raw_list = val
            .get("embeddings")
            .and_then(|v| v.as_array())
            .ok_or_else(|| "Missing 'embeddings' array in Ollama response".to_string())?;

        let mut embeddings = Vec::with_capacity(raw_list.len());
        for row in raw_list {
            let vec: Vec<f32> = row
                .as_array()
                .ok_or_else(|| "Invalid embedding vector row".to_string())?
                .iter()
                .filter_map(|n| n.as_f64().map(|x| x as f32))
                .collect();
            embeddings.push(vec);
        }

        return Ok(LocalAiEmbedResponse {
            embeddings,
            model: request.model,
            provider: "ollama".to_string(),
        });
    }

    // OpenAI-compatible (/v1/embeddings)
    let url = format!("{endpoint}/v1/embeddings");
    let body = json!({
        "model": request.model,
        "input": request.inputs
    });
    let resp = client
        .post(&url)
        .header("Content-Type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| format!("Local OpenAI-compatible embed request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Local embed HTTP {}", resp.status()));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Failed reading local embed bytes: {e}"))?;
    let val: Value = serde_json::from_slice(&bytes)
        .map_err(|e| format!("Invalid local embed JSON: {e}"))?;

    let raw_list = val
        .get("data")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "Missing 'data' array in local embed response".to_string())?;

    let mut embeddings = Vec::with_capacity(raw_list.len());
    for item in raw_list {
        let vec: Vec<f32> = item
            .get("embedding")
            .and_then(|v| v.as_array())
            .ok_or_else(|| "Invalid embedding item".to_string())?
            .iter()
            .filter_map(|n| n.as_f64().map(|x| x as f32))
            .collect();
        embeddings.push(vec);
    }

    Ok(LocalAiEmbedResponse {
        embeddings,
        model: request.model,
        provider: "openai-compatible".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_loopback_endpoints() {
        assert!(validate_loopback_endpoint("http://example.com:11434").is_err());
        assert!(validate_loopback_endpoint("http://192.168.1.5:11434").is_err());
        assert!(validate_loopback_endpoint("file:///etc/passwd").is_err());
        assert!(validate_loopback_endpoint("http://127.0.0.1:11434").is_ok());
        assert!(validate_loopback_endpoint("http://localhost:1234/").is_ok());
    }

    #[test]
    fn prefers_bangla_strong_models() {
        let chat = vec![
            "llama3.2:3b".to_string(),
            "gemma3:4b".to_string(),
            "mistral:7b".to_string(),
        ];
        assert_eq!(
            pick_best(&chat, score_bangla_chat_model).as_deref(),
            Some("gemma3:4b")
        );

        let embeds = vec![
            "nomic-embed-text:latest".to_string(),
            "bge-m3:latest".to_string(),
        ];
        assert_eq!(
            pick_best(&embeds, score_multilingual_embed_model).as_deref(),
            Some("bge-m3:latest")
        );
    }

    #[test]
    fn builds_structured_json_and_multimodal_payloads() {
        let req = LocalAiChatRequest {
            endpoint: "http://127.0.0.1:11434".to_string(),
            provider: "ollama".to_string(),
            model: "gemma3:4b".to_string(),
            system_prompt: Some("Return JSON".to_string()),
            prompt: "Describe".to_string(),
            max_tokens: Some(200),
            temperature: Some(0.1),
            timeout_ms: None,
            format: Some(json!("json")),
            images: Some(vec!["data:image/png;base64,iVBORw0KGgo=".to_string()]),
            request_id: Some("req-1".to_string()),
        };
        let imgs = sanitize_images(&req.images).unwrap();
        assert_eq!(imgs.len(), 1);
        assert_eq!(imgs[0].0, "image/png");
        assert_eq!(imgs[0].1, "iVBORw0KGgo=");

        let ollama_body = build_ollama_chat_body(&req, 0.1, 200, true, &imgs);
        assert_eq!(ollama_body["format"], "json");
        assert_eq!(ollama_body["stream"], true);
        assert_eq!(ollama_body["messages"][1]["images"][0], "iVBORw0KGgo=");

        let openai_body = build_openai_chat_body(&req, 0.1, 200, false, &imgs);
        assert_eq!(openai_body["response_format"]["type"], "json_object");
        assert_eq!(
            openai_body["messages"][1]["content"][1]["image_url"]["url"],
            "data:image/png;base64,iVBORw0KGgo="
        );
    }

    #[test]
    fn rejects_excessive_or_non_image_payloads() {
        let too_many = Some(vec!["abc".to_string(); MAX_LOCAL_IMAGES + 1]);
        assert!(sanitize_images(&too_many).is_err());

        let bad_mime = Some(vec!["data:text/html;base64,PHNjcmlwdD4=".to_string()]);
        assert!(sanitize_images(&bad_mime).is_err());
    }
}
