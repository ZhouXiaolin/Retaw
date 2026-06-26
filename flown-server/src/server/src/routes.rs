//! HTTP route handlers. Axum router is assembled in `backend::mod`.
use crate::bridge::SseEvent;
use crate::dto;
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::sse::{Event as SseAxumEvent, KeepAlive, Sse};
use axum::response::{IntoResponse, Json, Response};
use futures::stream::StreamExt;
use serde::Deserialize;
use std::collections::HashSet;
use std::sync::Arc;

type SharedState = Arc<AppState>;

// ── Health ──────────────────────────────────────────────────────────────

pub async fn health() -> Json<dto::HealthResponse> {
    Json(dto::HealthResponse {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
    })
}

// ── Runtime config / Models ─────────────────────────────────────────────

pub async fn runtime_config(State(state): State<SharedState>) -> Response {
    let config_path = state.config.data_dir.join("config.json");
    let raw = match std::fs::read_to_string(&config_path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "{}".to_string(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let config: serde_json::Value =
        serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}));

    let providers_value = config
        .get("providers")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();

    let mut providers: Vec<dto::ConfiguredProvider> = providers_value
        .iter()
        .map(|(id, v)| {
            let first_model = flown_ai::get_models(id).into_iter().next();
            let api_key_raw = v.get("key").and_then(|k| k.as_str()).unwrap_or_default();
            let api_key_masked = if api_key_raw.is_empty() {
                None
            } else {
                let visible = api_key_raw.chars().take(4).collect::<String>();
                let tail = api_key_raw
                    .chars()
                    .rev()
                    .take(2)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect::<String>();
                Some(format!("{visible}…{tail}"))
            };
            // `providers.<id>.models` in config.json is an optional list of
            // model ids to expose for this provider. Aggregators like openrouter
            // register hundreds of models; this lets the user pin the handful
            // they actually want surfaced in the picker / settings panel.
            let selected_models = v
                .get("models")
                .and_then(|m| m.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|entry| entry.as_str().map(str::to_string))
                        .collect::<Vec<String>>()
                })
                .filter(|arr| !arr.is_empty());
            dto::ConfiguredProvider {
                id: id.clone(),
                provider_type: v
                    .get("type")
                    .and_then(|t| t.as_str())
                    .map(|s| s.to_string()),
                base_url: first_model.as_ref().map(|m| m.base_url.clone()),
                api_format: first_model.as_ref().map(|m| m.api.to_string()),
                api_key_masked,
                models: selected_models,
            }
        })
        .collect();
    providers.sort_by(|left, right| left.id.cmp(&right.id));

    let default_model = config
        .get("agent")
        .and_then(|a| a.get("default"))
        .and_then(|d| d.get("model"))
        .and_then(|m| m.as_str())
        .and_then(parse_config_model_ref);

    let configured_provider_ids: HashSet<String> = providers.iter().map(|p| p.id.clone()).collect();
    let mut model_keys = HashSet::new();
    let mut models = Vec::new();

    for provider in &providers {
        // Honour `providers.<id>.models`: when the user pins a subset of model
        // ids, surface only those (resolved against the registry for full
        // metadata). Without a `models` list, fall back to exposing every model
        // registered for the provider — the historical behaviour.
        let pinned_ids = provider.models.as_deref();
        let provider_models: Vec<flown_ai::Model> = match pinned_ids {
            Some(ids) => ids
                .iter()
                .filter_map(|id| flown_ai::get_model(&provider.id, id))
                .collect(),
            None => flown_ai::get_models(&provider.id),
        };
        for model in provider_models {
            model_keys.insert((provider.id.clone(), model.id.clone()));
            models.push(model_to_summary(model));
        }
    }

    if let Some(default) = &default_model {
        if !model_keys.contains(&(default.provider.clone(), default.model_id.clone())) {
            if let Some(model) = flown_ai::get_model(&default.provider, &default.model_id) {
                model_keys.insert((default.provider.clone(), default.model_id.clone()));
                models.push(model_to_summary(model));
            }
        }
    }

    // Some ~/.flown configs use aliases in `agent.*.model` (e.g. provider-plan/id)
    // rather than registry provider ids. Surface the resolved/available models for
    // configured providers first, and keep the raw agent config so the UI can still
    // display the chosen default faithfully.
    let agent = config
        .get("agent")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));

    models.sort_by(|left, right| {
        left.provider
            .cmp(&right.provider)
            .then_with(|| left.name.cmp(&right.name))
            .then_with(|| left.id.cmp(&right.id))
    });

    let response = dto::RuntimeConfigResponse {
        agent,
        providers: providers
            .into_iter()
            .filter(|p| configured_provider_ids.contains(&p.id))
            .collect(),
        models,
        default_model,
        home_dir: dirs::home_dir().map(|path| path.to_string_lossy().into_owned()),
    };

    (StatusCode::OK, Json(response)).into_response()
}

pub async fn providers() -> Json<dto::ProviderListResponse> {
    Json(dto::ProviderListResponse {
        providers: flown_ai::get_providers(),
    })
}

#[derive(Deserialize)]
pub struct ModelsQuery {
    pub provider: String,
}

pub async fn models(Query(q): Query<ModelsQuery>) -> Response {
    let models = flown_ai::get_models(&q.provider);
    let summaries: Vec<dto::ModelSummary> = models.into_iter().map(model_to_summary).collect();
    (
        StatusCode::OK,
        Json(dto::ModelListResponse {
            provider: q.provider,
            models: summaries,
        }),
    )
        .into_response()
}

// ── Skills ──────────────────────────────────────────────────────────────

/// Optional `cwd` narrows the scan to also include `<cwd>/.claude/skills` in
/// addition to the global `~/.flown/skills`.
#[derive(Deserialize, Default)]
pub struct SkillsQuery {
    #[serde(default)]
    pub cwd: Option<String>,
}

pub async fn list_skills(
    State(state): State<SharedState>,
    Query(q): Query<SkillsQuery>,
) -> Response {
    let skills = state.list_skills(q.cwd.as_deref()).await;
    (StatusCode::OK, Json(dto::SkillListResponse { skills })).into_response()
}

fn model_to_summary(m: flown_ai::Model) -> dto::ModelSummary {
    dto::ModelSummary {
        thinking_levels: flown_ai::get_supported_thinking_levels(&m)
            .into_iter()
            .map(|t| thinking_to_string(&t))
            .collect(),
        id: m.id.clone(),
        name: m.name.clone(),
        provider: m.provider.to_string(),
        api: m.api.to_string(),
        reasoning: m.reasoning,
        context_window: m.context_window,
        max_tokens: m.max_tokens,
    }
}

fn parse_config_model_ref(raw: &str) -> Option<dto::ModelRef> {
    let (provider, model_id) = raw.split_once('/')?;
    if provider.is_empty() || model_id.is_empty() {
        return None;
    }

    let mut candidates = vec![provider.to_string()];
    candidates.push(provider.trim_end_matches("-plan").to_string());
    candidates.push(provider.trim_end_matches("-cn").to_string());
    candidates.push(
        provider
            .trim_end_matches("-plan")
            .trim_end_matches("-cn")
            .to_string(),
    );
    if provider.ends_with("-coding-plan") {
        candidates.push(provider.replace("-coding-plan", "-coding-cn"));
    }

    candidates.dedup();
    for candidate in candidates {
        if flown_ai::get_model(&candidate, model_id).is_some() {
            return Some(dto::ModelRef {
                provider: candidate,
                model_id: model_id.to_string(),
            });
        }
    }

    Some(dto::ModelRef {
        provider: provider.to_string(),
        model_id: model_id.to_string(),
    })
}

fn thinking_to_string(t: &flown_ai::ThinkingLevel) -> String {
    use flown_ai::ThinkingLevel as T;
    match t {
        T::Off => "off",
        T::Minimal => "minimal",
        T::Low => "low",
        T::Medium => "medium",
        T::High => "high",
        T::XHigh => "xhigh",
    }
    .to_string()
}

// ── Projects ────────────────────────────────────────────────────────────

pub async fn list_projects(State(state): State<SharedState>) -> Json<dto::ProjectListResponse> {
    let projects = state
        .project_store
        .list()
        .into_iter()
        .map(|r| dto::ProjectDto {
            id: r.id,
            name: r.name,
            cwd: r.cwd,
            created_at: r.created_at,
        })
        .collect();
    Json(dto::ProjectListResponse { projects })
}

pub async fn update_project(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Json(req): Json<dto::UpdateProjectRequest>,
) -> Response {
    match state
        .project_store
        .update(&id, req.name.as_deref(), req.cwd.as_deref())
    {
        Ok(Some(rec)) => (
            StatusCode::OK,
            Json(dto::ProjectDto {
                id: rec.id,
                name: rec.name,
                cwd: rec.cwd,
                created_at: rec.created_at,
            }),
        )
            .into_response(),
        Ok(None) => (StatusCode::NOT_FOUND, "project not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn delete_project(State(state): State<SharedState>, Path(id): Path<String>) -> Response {
    match state.project_store.delete(&id) {
        Ok(true) => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => (StatusCode::NOT_FOUND, "project not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn ensure_project(
    State(state): State<SharedState>,
    Json(req): Json<dto::EnsureProjectRequest>,
) -> Response {
    match state.project_store.get_or_create_by_cwd(&req.cwd) {
        Ok(rec) => {
            std::fs::create_dir_all(state.config.project_sessions_root(&rec.id)).ok();
            (
                StatusCode::OK,
                Json(dto::ProjectDto {
                    id: rec.id,
                    name: rec.name,
                    cwd: rec.cwd,
                    created_at: rec.created_at,
                }),
            )
                .into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn list_conversations(
    State(state): State<SharedState>,
    Path(project_id): Path<String>,
) -> Response {
    match state.list_conversations(&project_id).await {
        Ok(metas) => {
            let convos: Vec<dto::ConversationDto> = metas
                .into_iter()
                .map(|m| dto::ConversationDto {
                    id: m.base.id,
                    created_at: m.base.created_at,
                    cwd: m.cwd,
                    name: m.name,
                    parent_session_path: m.parent_session_path,
                })
                .collect();
            (
                StatusCode::OK,
                Json(dto::ConversationListResponse {
                    conversations: convos,
                }),
            )
                .into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn create_conversation(
    State(state): State<SharedState>,
    Path(project_id): Path<String>,
    Json(req): Json<dto::CreateConversationRequest>,
) -> Response {
    match state.create_conversation(&project_id, req.id).await {
        Ok(m) => (
            StatusCode::CREATED,
            Json(dto::ConversationDto {
                id: m.base.id,
                created_at: m.base.created_at,
                cwd: m.cwd,
                name: None,
                parent_session_path: m.parent_session_path,
            }),
        )
            .into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn get_conversation(
    State(state): State<SharedState>,
    Path((project_id, conv_id)): Path<(String, String)>,
) -> Response {
    // Rebuild the session and flatten its message branch into render rows,
    // ordered root → leaf (same order the UI streams them live).
    let harness = match state.get_or_build_harness(&project_id, &conv_id).await {
        Ok(h) => h,
        Err(e) => return (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    };

    let entries = harness.session().get_branch(None).await;
    let mut messages: Vec<dto::HistoryMessageDto> = Vec::new();
    for entry in entries {
        let flown_agent::SessionTreeEntry::Message { message, .. } = entry else {
            // Skip non-message entries (session_info, model_change, compaction
            // summaries are folded into context, not displayed as transcript
            // rows). Branch summaries/compaction are already inlined as user
            // text by build_context for the LLM, but for the transcript view we
            // mirror what the user saw: original messages only.
            continue;
        };
        match message.0 {
            flown_agent::AgentMessage::User(u) => {
                if let Some(text) = user_message_text(&u) {
                    messages.push(dto::HistoryMessageDto::User { text });
                }
            }
            flown_agent::AgentMessage::Assistant(a) => {
                let mut text = String::new();
                let mut thinking = String::new();
                for content in &a.content {
                    use flown_ai::AssistantContent;
                    match content {
                        AssistantContent::Text(t) => text.push_str(&t.text),
                        AssistantContent::Thinking(t) => {
                            if !thinking.is_empty() {
                                thinking.push('\n');
                            }
                            thinking.push_str(&t.thinking);
                        }
                        AssistantContent::ToolCall(tc) => {
                            // Flush any accumulated text/thinking before the
                            // tool call so the transcript order matches the
                            // streamed content block order.
                            push_assistant(&mut messages, &mut text, &mut thinking);
                            messages.push(dto::HistoryMessageDto::ToolCall {
                                tool_call_id: tc.id.clone(),
                                tool_name: tc.name.clone(),
                                input: tc.arguments.clone(),
                            });
                        }
                    }
                }
                push_assistant(&mut messages, &mut text, &mut thinking);
            }
            flown_agent::AgentMessage::ToolResult(tr) => {
                let content_json = serde_json::json!({ "content": tr.content, "details": tr.details });
                messages.push(dto::HistoryMessageDto::ToolResult {
                    tool_call_id: tr.tool_call_id.clone(),
                    tool_name: tr.tool_name.clone(),
                    is_error: tr.is_error,
                    output: crate::bridge::tool_result_text_from_content(&content_json),
                    details: crate::bridge::tool_result_details_from_content(&content_json),
                });
            }
            flown_agent::AgentMessage::Custom(_) => {}
        }
    }

    Json(dto::ConversationHistoryResponse {
        id: conv_id,
        project_id,
        messages,
    })
    .into_response()
}

/// Flush accumulated assistant text (and optional thinking) into a single
/// `Assistant` row, clearing the buffers. No-op when both are empty.
fn push_assistant(
    messages: &mut Vec<dto::HistoryMessageDto>,
    text: &mut String,
    thinking: &mut String,
) {
    if text.is_empty() && thinking.is_empty() {
        return;
    }
    messages.push(dto::HistoryMessageDto::Assistant {
        text: std::mem::take(text),
        thinking: if thinking.is_empty() {
            None
        } else {
            Some(std::mem::take(thinking))
        },
    });
}

/// Extract plain text from a user message (string content or joined text
/// blocks). Mirrors `bridge::message_text` for the user case.
fn user_message_text(u: &flown_ai::UserMessage) -> Option<String> {
    match &u.content {
        flown_ai::MessageContent::Text(t) => Some(t.clone()),
        flown_ai::MessageContent::Blocks(blocks) => {
            let mut s = String::new();
            for b in blocks {
                if let flown_ai::UserContentBlock::Text(t) = b {
                    s.push_str(&t.text);
                }
            }
            if s.is_empty() {
                None
            } else {
                Some(s)
            }
        }
    }
}

// ── Prompt (SSE) + abort ────────────────────────────────────────────────

pub async fn prompt(
    State(state): State<SharedState>,
    Path((project_id, conv_id)): Path<(String, String)>,
    Json(req): Json<dto::PromptRequest>,
) -> Response {
    let harness = match state.get_or_build_harness(&project_id, &conv_id).await {
        Ok(h) => h,
        Err(e) => return (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    };

    // Apply optional model / thinking overrides for this turn.
    if let Some(model_ref) = &req.model {
        if let Some(model) = flown_ai::get_model(&model_ref.provider, &model_ref.model_id) {
            let _ = harness.set_model(model).await;
        }
    }
    if let Some(level) = &req.thinking_level {
        if let Some(t) = parse_thinking(level) {
            let _ = harness.set_thinking_level(t).await;
        }
    }

    let (tx, rx) = flume::bounded::<String>(128);

    // Subscribe BEFORE prompting so no events are lost.
    let tx_for_sub = tx.clone();
    let _unsubscribe = harness.subscribe(move |event, _signal| {
        let tx = tx_for_sub.clone();
        Box::pin(async move {
            for sse in SseEvent::from_harness(&event) {
                let json = sse.to_json();
                // A closed receiver (client gone) just drops the event.
                let _ = tx.send(json);
            }
            // Emit a terminal marker on agent_end / error so the stream closes.
            if matches!(event, flown_agent::AgentHarnessEvent::AgentEnd { .. }) {
                let _ = tx.send("[DONE]".to_string());
            }
        })
    });

    let harness_clone = harness.clone();
    let text = req.text.clone();
    // Drive the prompt to completion on a background task. Events arrive via
    // the subscriber above and flow into the channel.
    let _run = tokio::spawn(async move {
        let _ = harness_clone.prompt(&text, None).await;
        // After the turn completes, name the session from the first user
        // prompt if it has no title yet (so the sidebar shows a real label
        // instead of a UUID prefix). `get_session_name` reads the jsonl; only
        // the first turn writes, subsequent turns no-op.
        if harness_clone.session().get_session_name().await.is_none() {
            let title = make_title(&text);
            if !title.is_empty() {
                harness_clone.session().append_session_name(&title).await;
            }
        }
    });

    // Convert the channel into an SSE stream. `[DONE]` ends the stream.
    let stream = async_stream::stream! {
        while let Ok(payload) = rx.recv_async().await {
            if payload == "[DONE]" {
                yield Ok::<_, std::io::Error>(SseAxumEvent::default().data("[DONE]"));
                break;
            }
            yield Ok::<_, std::io::Error>(SseAxumEvent::default().data(payload));
        }
    };

    Sse::new(stream.boxed())
        .keep_alive(KeepAlive::default())
        .into_response()
}

fn parse_thinking(s: &str) -> Option<flown_ai::ThinkingLevel> {
    use flown_ai::ThinkingLevel as T;
    Some(match s.to_ascii_lowercase().as_str() {
        "off" => T::Off,
        "minimal" => T::Minimal,
        "low" => T::Low,
        "medium" => T::Medium,
        "high" => T::High,
        "xhigh" => T::XHigh,
        _ => return None,
    })
}

/// Derive a short sidebar title from a user's first prompt: take the first
/// non-empty line, strip common markdown leader glyphs, and cap at 40
/// Unicode characters (appending `…` when truncated). Empty input yields an
/// empty string, which the caller treats as "leave untitled".
fn make_title(text: &str) -> String {
    const MAX_LEN: usize = 40;
    let first_line = text.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
    // Repeatedly strip leading markdown leader chars (#, *, -, >, `) and
    // whitespace until a stable point is reached (handles "### " etc.).
    let mut stripped = first_line.to_string();
    loop {
        let next = stripped
            .trim_start();
        let trimmed = next
            .trim_start_matches(|c: char| matches!(c, '#' | '*' | '-' | '>' | '`'));
        let trimmed = trimmed.trim_start();
        if trimmed.len() >= next.len() {
            break;
        }
        stripped = trimmed.to_string();
    }
    let stripped = stripped.trim();
    let chars: Vec<char> = stripped.chars().collect();
    if chars.len() <= MAX_LEN {
        stripped.to_string()
    } else {
        let truncated: String = chars[..MAX_LEN].iter().collect();
        format!("{truncated}…")
    }
}

#[cfg(test)]
mod title_tests {
    use super::make_title;

    #[test]
    fn plain_text_passes_through() {
        assert_eq!(make_title("hello world"), "hello world");
    }

    #[test]
    fn strips_markdown_header() {
        assert_eq!(make_title("### Refactor the parser"), "Refactor the parser");
    }

    #[test]
    fn strips_list_and_quote_leaders() {
        assert_eq!(make_title("- task one"), "task one");
        assert_eq!(make_title("> quoted line"), "quoted line");
        assert_eq!(make_title("`inline` code"), "inline` code");
    }

    #[test]
    fn uses_first_non_empty_line() {
        assert_eq!(
            make_title("\n\n   \nfirst real line\nsecond"),
            "first real line",
        );
    }

    #[test]
    fn truncates_long_input_with_ellipsis() {
        let long = "x".repeat(50);
        let title = make_title(&long);
        assert_eq!(title.chars().count(), 41); // 40 + ellipsis
        assert!(title.ends_with('…'));
    }

    #[test]
    fn keeps_full_width_chars() {
        // 40 CJK chars should be kept as-is (no truncation).
        let s = "重".repeat(40);
        assert_eq!(make_title(&s), s);
    }

    #[test]
    fn empty_input_yields_empty() {
        assert_eq!(make_title(""), "");
        assert_eq!(make_title("   \n\n  "), "");
    }
}

pub async fn abort(
    State(state): State<SharedState>,
    Path((project_id, conv_id)): Path<(String, String)>,
) -> Response {
    match state.get_or_build_harness(&project_id, &conv_id).await {
        Ok(harness) => match harness.abort().await {
            Ok(_) => StatusCode::OK.into_response(),
            Err(e) => (StatusCode::CONFLICT, e.to_string()).into_response(),
        },
        Err(e) => (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    }
}
