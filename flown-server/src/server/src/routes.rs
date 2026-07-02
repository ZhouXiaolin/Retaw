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
use flown_brain::{CreatePage, NewTimelineEntry, PageCategory, TimelineKind};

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

/// `PATCH /api/skills/{name}` — toggle a skill's enabled state. Rewrites the
/// `skillsDisabled` set in `~/.flown/config.json` and evicts cached harnesses
/// so the change applies on the next turn's system-prompt build. Returns 404
/// for an unknown skill name (the toggle would otherwise persist a dangling
/// entry).
pub async fn set_skill_enabled(
    State(state): State<SharedState>,
    Path(name): Path<String>,
    Json(req): Json<dto::SetSkillEnabledRequest>,
) -> Response {
    match state.set_skill_enabled(&name, req.enabled).await {
        Ok(Some(enabled)) => (
            StatusCode::OK,
            Json(serde_json::json!({ "name": name, "enabled": enabled })),
        )
            .into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            format!("skill not found: {name}"),
        )
            .into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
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
            let convos: Vec<dto::ConversationDto> =
                metas.into_iter().map(conversation_dto_from_metadata).collect();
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
            Json(conversation_dto_from_metadata(m)),
        )
            .into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// Build a `ConversationDto` from persisted session metadata. Branches now live
/// inside a single conversation (the session tree), so the conversation DTO no
/// longer carries cross-conversation fork links.
fn conversation_dto_from_metadata(m: flown_agent::JsonlSessionMetadata) -> dto::ConversationDto {
    dto::ConversationDto {
        id: m.base.id,
        created_at: m.base.created_at,
        cwd: m.cwd,
        name: m.name,
        parent_session_path: m.parent_session_path,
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

    // Latest compaction recorded on this branch (if any), so the UI can show a
    // marker. We scan the branch root→leaf and keep the last Compaction entry.
    let mut last_compaction: Option<dto::CompactionInfoDto> = None;

    let mut messages: Vec<dto::HistoryMessageDto> = Vec::new();
    for entry in &entries {
        // Capture compaction info off the matching variant before the message
        // filter below discards non-message entries.
        if let flown_agent::SessionTreeEntry::Compaction {
            summary,
            first_kept_entry_id,
            tokens_before,
            ..
        } = entry
        {
            last_compaction = Some(dto::CompactionInfoDto {
                tokens_before: (*tokens_before).min(u32::MAX as u64) as u32,
                summary: Some(summary.clone()),
                kept_entry_id: Some(first_kept_entry_id.clone()),
            });
            continue;
        }

        let flown_agent::SessionTreeEntry::Message { message, id, .. } = entry else {
            // Skip other non-message entries (session_info, model_change,
            // branch summaries are folded into context, not displayed as
            // transcript rows). Compaction is handled above.
            continue;
        };
        let entry_id = Some(id.clone());
        match &message.0 {
            flown_agent::AgentMessage::User(u) => {
                if let Some(text) = user_message_text(u) {
                    messages.push(dto::HistoryMessageDto::User { text, entry_id });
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
                            push_assistant(
                                &mut messages,
                                &mut text,
                                &mut thinking,
                                entry_id.clone(),
                            );
                            messages.push(dto::HistoryMessageDto::ToolCall {
                                tool_call_id: tc.id.clone(),
                                tool_name: tc.name.clone(),
                                input: tc.arguments.clone(),
                                entry_id: entry_id.clone(),
                            });
                        }
                    }
                }
                push_assistant(&mut messages, &mut text, &mut thinking, entry_id);
            }
            flown_agent::AgentMessage::ToolResult(tr) => {
                let content_json =
                    serde_json::json!({ "content": tr.content, "details": tr.details });
                messages.push(dto::HistoryMessageDto::ToolResult {
                    tool_call_id: tr.tool_call_id.clone(),
                    tool_name: tr.tool_name.clone(),
                    is_error: tr.is_error,
                    output: crate::bridge::tool_result_text_from_content(&content_json),
                    details: crate::bridge::tool_result_details_from_content(&content_json),
                    entry_id,
                });
            }
            flown_agent::AgentMessage::Custom(_) => {}
        }
    }

    // Rough context-token estimate: sum message text lengths / 4. The harness
    // uses the same order-of-magnitude heuristic for auto-compact decisions;
    // the UI only needs it for a context-pressure chip.
    let context_tokens = estimate_context_tokens(&messages);

    Json(dto::ConversationHistoryResponse {
        id: conv_id,
        project_id,
        messages,
        compaction: last_compaction,
        context_tokens: Some(context_tokens),
    })
    .into_response()
}

/// Rough token estimate for the context-pressure chip: ~4 chars per token
/// across all message text. Mirrors the heuristic the harness's auto-compact
/// gate uses (order-of-magnitude, no exact tokenizer shipped).
fn estimate_context_tokens(messages: &[dto::HistoryMessageDto]) -> u32 {
    let chars: usize = messages.iter().map(|m| message_text_len(m)).sum();
    (chars / 4).min(u32::MAX as usize) as u32
}

fn message_text_len(m: &dto::HistoryMessageDto) -> usize {
    use dto::HistoryMessageDto as H;
    match m {
        H::User { text, .. } => text.chars().count(),
        H::Assistant { text, thinking, .. } => {
            text.chars().count() + thinking.as_deref().map(str::len).unwrap_or(0)
        }
        H::ToolCall { input, .. } => input.to_string().len(),
        H::ToolResult { output, .. } => output.chars().count(),
    }
}

/// Flush accumulated assistant text (and optional thinking) into a single
/// `Assistant` row, clearing the buffers. No-op when both are empty.
fn push_assistant(
    messages: &mut Vec<dto::HistoryMessageDto>,
    text: &mut String,
    thinking: &mut String,
    entry_id: Option<String>,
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
        entry_id,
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

// ── MCP (HTTP bridge for virtual MCP skills) ────────────────────────────

/// `POST /api/mcp/{server}/call` — invoke a tool on an MCP server. Backs the
/// synthetic MCP skills: the agent reads the skill, then curls this endpoint.
/// Lazily connects the global MCP manager on first call.
pub async fn mcp_call(
    State(state): State<SharedState>,
    Path(server): Path<String>,
    Json(req): Json<dto::McpCallRequest>,
) -> Response {
    let mut mgr = state.mcp.lock().await;
    mgr.ensure_connected().await;
    match mgr.call_tool_named(&server, &req.tool, req.arguments).await {
        Ok(result) => Json(dto::McpCallResponse {
            ok: true,
            result,
            error: None,
        })
        .into_response(),
        Err(e) => Json(dto::McpCallResponse {
            ok: false,
            result: String::new(),
            error: Some(e.to_string()),
        })
        .into_response(),
    }
}

/// `PATCH /api/mcp/{name}` — toggle an MCP server's enabled state. This is the
/// management surface for the synthetic `mcp-*` skills (the wrapper skill
/// appears/disappears from the system prompt with the server). Returns 404 for
/// a server not present in `mcpServers` config.
pub async fn set_mcp_server_disabled(
    State(state): State<SharedState>,
    Path(name): Path<String>,
    Json(req): Json<dto::SetMcpServerDisabledRequest>,
) -> Response {
    match state.set_mcp_server_disabled(&name, !req.enabled).await {
        Ok(Some(enabled)) => (
            StatusCode::OK,
            Json(serde_json::json!({ "name": name, "enabled": enabled })),
        )
            .into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            format!("mcp server not configured: {name}"),
        )
            .into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// `GET /api/mcp` — list every configured MCP server with live connection
/// state (connected / disconnected / error), its command line, and the tools
/// each connected server exposes. Backs the Settings → MCP Servers panel.
///
/// Like `mcp_call`, this lazily connects the global manager on first access,
/// so opening the panel surfaces real state instead of "disconnected"
/// placeholders. The lock is held only for the (cached) `server_info()` +
/// `tools_grouped_by_server()` reads after `ensure_connected()` returns.
pub async fn list_mcp_servers(State(state): State<SharedState>) -> Response {
    let mut mgr = state.mcp.lock().await;
    mgr.ensure_connected().await;

    // tools_grouped_by_server is keyed by connected server name → tools, so we
    // can attach each server's tool list (name + description) in one lookup.
    let tools_by_server: std::collections::HashMap<String, Vec<dto::McpToolDto>> = mgr
        .tools_grouped_by_server()
        .into_iter()
        .map(|(server, tools)| {
            let dtos = tools
                .into_iter()
                .map(|t| dto::McpToolDto {
                    name: t.name,
                    description: t.description,
                })
                .collect();
            (server, dtos)
        })
        .collect();

    let servers = mgr
        .server_info()
        .into_iter()
        .map(|info| {
            use crate::coding_core::types::McpServerStatus;
            let connected = matches!(info.status, McpServerStatus::Connected);
            let status = match info.status {
                McpServerStatus::Connected => "connected",
                McpServerStatus::Disconnected => "disconnected",
                McpServerStatus::Error => "error",
            };
            let tools = if connected {
                tools_by_server.get(&info.name).cloned().unwrap_or_default()
            } else {
                Vec::new()
            };
            dto::McpServerDto {
                name: info.name,
                status: status.to_string(),
                command: info.command,
                args: info.args,
                tool_count: info.tool_count,
                error: info.error,
                tools,
                disabled: info.disabled,
            }
        })
        .collect();

    Json(dto::McpServerListResponse { servers }).into_response()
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
    // Drive the prompt (or slash command) to completion on a background task.
    // Events arrive via the subscriber above and flow into the channel.
    let _run = tokio::spawn(async move {
        // Slash-command dispatch. Only `/compact` is intercepted here; any
        // other `/foo` (or no slash) falls through to the normal prompt path
        // and is sent to the LLM verbatim.
        let parsed = parse_slash_command(&text);
        let is_compact = matches!(parsed, Some(SlashCommand { ref name, .. }) if name == "compact");
        if is_compact {
            let instructions_owned = parsed
                .and_then(|c| if c.args.trim().is_empty() { None } else { Some(c.args) });
            let instructions = instructions_owned.as_deref();
            // compact() emits SessionBeforeCompact/SessionCompact, which the
            // subscriber above already forwards as CompactionStart/Done SSE
            // events. We then emit the terminal marker to close the stream.
            if let Err(e) = harness_clone.compact(instructions).await {
                let _ = tx.send(
                    SseEvent::Error {
                        message: format!("Compaction failed: {e}"),
                    }
                    .to_json(),
                );
            }
            let _ = tx.send("[DONE]".to_string());
            return;
        }

        let _ = harness_clone.prompt(&text, None).await;
        // After the turn completes, name the session from the first user
        // prompt if it has no title yet (so the sidebar shows a real label
        // instead of a UUID prefix). `get_session_name` reads the jsonl; only
        // the first turn writes, subsequent turns no-op. Slash commands are
        // not used as titles.
        if !text.trim_start().starts_with('/') {
            if harness_clone.session().get_session_name().await.is_none() {
                let title = make_title(&text);
                if !title.is_empty() {
                    harness_clone.session().append_session_name(&title).await;
                }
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

// ── Subagents ───────────────────────────────────────────────────────────
//
// `GET /api/agents` lists available templates; `POST /api/agents/run` spawns
// a headless subagent and streams its activity back as the same SSE shape a
// conversation turn uses. The parent agent reaches this via curl from its bash
// tool, so the endpoint lives outside the `/projects/.../conversations` tree.

#[derive(Deserialize)]
pub struct AgentsQuery {
    #[serde(default)]
    pub cwd: Option<String>,
}

/// `GET /api/agents` — list subagent templates (built-in + user-defined).
pub async fn list_agents(
    State(state): State<SharedState>,
    Query(q): Query<AgentsQuery>,
) -> Response {
    let agents = state.list_agent_templates(q.cwd.as_deref()).await;
    (StatusCode::OK, Json(dto::AgentListResponse { agents })).into_response()
}

/// `POST /api/agents/run` — run a subagent to completion, streaming its
/// activity as SSE. Errors before the stream starts (unknown agent, build
/// failure) map to 4xx/5xx; once streaming, failures surface as `error` SSE
/// events followed by `[DONE]`.
pub async fn run_agent(
    State(state): State<SharedState>,
    Json(req): Json<dto::AgentRunRequest>,
) -> Response {
    // Resolve the template by name.
    let template = match state
        .load_agent_templates(req.cwd.as_deref())
        .await
        .into_iter()
        .find(|a| a.name == req.agent)
    {
        Some(t) => t,
        None => {
            return (
                StatusCode::NOT_FOUND,
                format!("unknown subagent: {}", req.agent),
            )
                .into_response();
        }
    };

    let agent_name = template.name.clone();
    let prompt_text = req.prompt.clone();
    let run_id = flown_agent::create_session_id();

    // Link the subagent back to its parent's conversation unless the caller
    // named one explicitly. The parent is whichever harness in the same project
    // is mid-turn right now (its bash `curl` is blocking on this very request).
    let project_id = state.resolve_project_for_cwd(req.cwd.as_deref());
    let mut req = req;
    if req.parent_session_path.is_none() {
        if let Some(pid) = &project_id {
            if let Some(parent) = state.resolve_parent_session_path(pid).await {
                req.parent_session_path = Some(parent);
            }
        }
    }

    let (harness, conv_id) = match state.build_subagent_harness(&template, &req).await {
        Ok(pair) => pair,
        Err(e) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
        }
    };

    let (tx, rx) = flume::bounded::<String>(128);

    // First event: announce the conversation id this run created, so the
    // frontend can open it as a tab (live tail + history replay). The parent
    // agent's curl consumes but ignores this.
    let _ = tx.send(
        SseEvent::RunStart {
            run_id: run_id.clone(),
            conv_id: conv_id.clone(),
            agent: agent_name.clone(),
            prompt: prompt_text.clone(),
        }
        .to_json(),
    );

    // Subscribe BEFORE prompting so no events are lost. Same bridging as the
    // conversation prompt handler — the frontend reuses one SSE renderer.
    let tx_for_sub = tx.clone();
    let _unsubscribe = harness.subscribe(move |event, _signal| {
        let tx = tx_for_sub.clone();
        Box::pin(async move {
            for sse in SseEvent::from_harness(&event) {
                let _ = tx.send(sse.to_json());
            }
            if matches!(event, flown_agent::AgentHarnessEvent::AgentEnd { .. }) {
                let _ = tx.send("[DONE]".to_string());
            }
        })
    });

    let harness_clone = harness.clone();
    let prompt = req.prompt.clone();
    let _run = tokio::spawn(async move {
        // On success the subscriber above already closes the stream on
        // `AgentEnd` → `[DONE]`. We only need to intervene on a turn error
        // (busy/aborted/provider): then no `AgentEnd` is emitted, so we
        // surface an `error` event and emit the terminal marker ourselves.
        if let Err(e) = harness_clone.prompt(&prompt, None).await {
            let _ = tx.send(
                SseEvent::Error {
                    message: format!("Subagent failed: {e}"),
                }
                .to_json(),
            );
            let _ = tx.send("[DONE]".to_string());
        }
    });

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

/// A parsed slash command: `/<name>` optionally followed by args. Used by the
/// `prompt` handler to route `/compact` (and, later, other built-ins) to a
/// dedicated path instead of sending the text to the LLM verbatim.
struct SlashCommand {
    name: String,
    args: String,
}

/// Parse a leading `/name [args]` from the prompt text. Returns `None` when
/// the text isn't a slash command (or the name is empty). The name is matched
/// up to the first whitespace; everything after is `args` (trimmed).
fn parse_slash_command(text: &str) -> Option<SlashCommand> {
    let trimmed = text.trim_start();
    let rest = trimmed.strip_prefix('/')?;
    // Empty after the slash, or a bare "/" → not a command.
    if rest.is_empty() {
        return None;
    }
    let mut split = rest.splitn(2, char::is_whitespace);
    let name = split.next()?.to_ascii_lowercase();
    if name.is_empty() {
        return None;
    }
    let args = split.next().unwrap_or("").trim_start().to_string();
    Some(SlashCommand { name, args })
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

// ── Fork ─────────────────────────────────────────────────────────────────

/// Read the conversation's full session tree as branch-panel nodes. Branches
/// live inside a single conversation: the tree is a parent/child graph of
/// `SessionTreeEntry` persisted in the JSONL, and a `leafId` pointer marks the
/// active branch. We surface the message-bearing entries (the conversation
/// spine), their children, the active leaf, and any `Label` entries (branch
/// names) bound to fork points.
pub async fn get_branch_tree(
    State(state): State<SharedState>,
    Path((project_id, conv_id)): Path<(String, String)>,
) -> Response {
    let harness = match state.get_or_build_harness(&project_id, &conv_id).await {
        Ok(h) => h,
        Err(e) => return (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    };

    let entries = harness.session().get_entries().await;
    let raw_leaf_id = harness.session().get_leaf_id().await;

    // Build an id → entry index so we can walk parent chains. Non-message
    // entries (thinking_level_change, model_change, leaf, label, compaction,
    // …) sit on the chain between messages — each append sets its parent to the
    // current leaf, so a user prompt after a model/thinking change ends up
    // parented to that *metadata* entry, not to the preceding message. We
    // collapse those out: a message's effective parent is the nearest message
    // ancestor, so the graph the panel renders is the conversation spine.
    let by_id: std::collections::HashMap<String, &flown_agent::SessionTreeEntry> = entries
        .iter()
        .map(|e| (e.id().to_string(), e))
        .collect();

    // Index labels: target entry id → label text. A `Label` entry points at a
    // branch node and carries its human-readable name; the panel shows these.
    let mut branch_labels: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    // Effective-children index: resolved message parent id → child message ids.
    let mut children: std::collections::HashMap<String, Vec<String>> =
        std::collections::HashMap::new();
    let mut nodes: Vec<dto::BranchNodeDto> = Vec::new();

    for entry in &entries {
        match entry {
            flown_agent::SessionTreeEntry::Label {
                target_id,
                label: Some(lbl),
                ..
            } => {
                branch_labels.insert(target_id.clone(), lbl.clone());
            }
            // Only Message entries are conversation rows worth showing on the
            // branch graph; Leaf/Label/Compaction/etc. are metadata.
            flown_agent::SessionTreeEntry::Message { .. } => {
                // Resolve through any intervening metadata entries so the panel
                // renders the conversation spine, not a forest of disconnected
                // roots.
                let resolved_parent =
                    effective_message_parent(entry, &by_id, entries.len() + 2);
                if let Some(mut node) = branch_node_from_entry(entry) {
                    node.parent_id = resolved_parent.clone();
                    if let Some(pid) = &resolved_parent {
                        children
                            .entry(pid.clone())
                            .or_default()
                            .push(node.entry_id.clone());
                    }
                    nodes.push(node);
                }
            }
            _ => {}
        }
    }

    // Resolve the active leaf to the nearest message on its chain too, so the
    // panel highlights the right branch even when the leaf is a metadata entry.
    let active_leaf_id = raw_leaf_id.as_deref().and_then(|lid| {
        if by_id.get(lid).map_or(false, |e| is_message_entry(e)) {
            Some(lid.to_string())
        } else {
            // Walk from the leaf's own parent (the leaf entry itself is a
            // metadata `Leaf`/`Label`/etc., so start the search at its parent).
            by_id
                .get(lid)
                .and_then(|e| e.parent_id())
                .and_then(|pid| effective_message_ancestor(pid, &by_id, entries.len() + 2))
        }
    });

    // Attach children + branch-point flag to each node now that the index is
    // complete. A node is a branch point when it has more than one child.
    for node in &mut nodes {
        let kids = children.get(&node.entry_id).cloned().unwrap_or_default();
        node.is_branch_point = kids.len() > 1;
        node.children = kids;
    }

    (
        StatusCode::OK,
        Json(dto::BranchTreeResponse {
            nodes,
            active_leaf_id,
            branch_labels,
        }),
    )
        .into_response()
}

/// True when this entry is a message-bearing node (the only kind the branch
/// panel renders as a graph node).
fn is_message_entry(e: &flown_agent::SessionTreeEntry) -> bool {
    matches!(e, flown_agent::SessionTreeEntry::Message { .. })
}

/// Walk parent_ids from `start` until we land on a message entry (or run out).
/// Returns the nearest message ancestor's id, or None when the chain bottoms
/// out before reaching one. `max_hops` just caps the walk so a malformed cycle
/// can't loop forever (the tree is finite and acyclic in practice).
fn effective_message_ancestor(
    start: &str,
    by_id: &std::collections::HashMap<String, &flown_agent::SessionTreeEntry>,
    max_hops: usize,
) -> Option<String> {
    let mut cursor = start.to_string();
    let mut hops = 0;
    while hops < max_hops {
        let entry = by_id.get(&cursor)?;
        match entry.parent_id() {
            Some(pid) => {
                if let Some(parent) = by_id.get(pid) {
                    if is_message_entry(parent) {
                        return Some(pid.to_string());
                    }
                    cursor = pid.to_string();
                    hops += 1;
                } else {
                    return None;
                }
            }
            None => return None,
        }
    }
    None
}

/// The effective parent of a message node for the branch panel: the nearest
/// message ancestor, collapsing out intervening metadata entries
/// (thinking_level_change / model_change / leaf / label / …). Returns None for
/// a root message (no message ancestor).
fn effective_message_parent(
    entry: &flown_agent::SessionTreeEntry,
    by_id: &std::collections::HashMap<String, &flown_agent::SessionTreeEntry>,
    max_hops: usize,
) -> Option<String> {
    let direct = entry.parent_id()?;
    // Fast path: the direct parent is itself a message.
    if by_id.get(direct).map_or(false, |p| is_message_entry(p)) {
        return Some(direct.to_string());
    }
    effective_message_ancestor(direct, by_id, max_hops)
}

/// Map a Message `SessionTreeEntry` into a branch node (role + short preview).
/// Returns `None` for entries that aren't worth a graph node. The returned
/// `parent_id` is the raw entry parent; the caller rewrites it to the effective
/// (message-to-message) parent so the panel renders the conversation spine.
fn branch_node_from_entry(entry: &flown_agent::SessionTreeEntry) -> Option<dto::BranchNodeDto> {
    let flown_agent::SessionTreeEntry::Message { id, parent_id, message, .. } = entry else {
        return None;
    };
    let (role, preview) = match &message.0 {
        flown_agent::AgentMessage::User(u) => {
            let text = user_message_text(u)
                .map(|t| truncate_preview(&t, 80))
                .unwrap_or_default();
            (dto::BranchRole::User, Some(text))
        }
        flown_agent::AgentMessage::Assistant(a) => {
            let mut text = String::new();
            for content in &a.content {
                if let flown_ai::AssistantContent::Text(t) = content {
                    text.push_str(&t.text);
                }
            }
            (
                dto::BranchRole::Assistant,
                if text.is_empty() {
                    None
                } else {
                    Some(truncate_preview(&text, 80))
                },
            )
        }
        flown_agent::AgentMessage::ToolResult(tr) => (
            dto::BranchRole::ToolResult,
            Some(tr.tool_name.clone()),
        ),
        flown_agent::AgentMessage::Custom(_) => (dto::BranchRole::Other, None),
    };
    Some(dto::BranchNodeDto {
        entry_id: id.clone(),
        parent_id: parent_id.clone(),
        role,
        preview,
        children: Vec::new(),
        is_branch_point: false,
    })
}

/// Truncate a string to `max` chars, appending an ellipsis if it was cut.
fn truncate_preview(s: &str, max: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= max {
        s.trim().to_string()
    } else {
        let mut t: String = chars[..max].iter().collect();
        t.push('…');
        t
    }
}

/// Switch the conversation's active branch to `leaf_id`. This is the "commit
/// branch" primitive: appending a `Leaf` entry persists the new active branch
/// and survives reload. Refused while a turn/compaction is in flight (would
/// race the context build).
pub async fn set_leaf(
    State(state): State<SharedState>,
    Path((project_id, conv_id)): Path<(String, String)>,
    Json(req): Json<dto::SetLeafRequest>,
) -> Response {
    let harness = match state.get_or_build_harness(&project_id, &conv_id).await {
        Ok(h) => h,
        Err(e) => return (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    };

    // The session's leaf pointer is read at prompt/compaction time to build the
    // active context, so flipping it mid-turn would corrupt the running branch.
    if harness.phase().await != flown_agent::AgentHarnessPhase::Idle {
        return (
            StatusCode::CONFLICT,
            "conversation is busy; wait for the current turn to finish".to_string(),
        )
            .into_response();
    }

    if let Err(e) = harness.session().set_leaf_id(&req.leaf_id).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("failed to switch branch: {e}"),
        )
            .into_response();
    }

    StatusCode::NO_CONTENT.into_response()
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
// ── Brain (flown-brain memory system) ──────────────────────────────────

/// Query param for scoping brain operations to a project.
#[derive(Deserialize, Default)]
pub struct ProjectQuery {
    pub project: Option<String>,
}

/// GET /api/brain — brain info (dir + project list).
pub async fn brain_info(State(state): State<SharedState>) -> Json<dto::BrainInfoDto> {
    let projects = state
        .brain
        .list_projects()
        .await
        .unwrap_or_default();
    Json(dto::BrainInfoDto {
        dir: state.brain.dir().to_string_lossy().to_string(),
        projects,
    })
}

/// POST /api/brain/ensure?project=X — ensure a project has a brain.
pub async fn ensure_brain(
    State(state): State<SharedState>,
    Query(q): Query<ProjectQuery>,
) -> Response {
    let project = match q.project {
        Some(p) if !p.is_empty() => p,
        _ => return (StatusCode::BAD_REQUEST, "missing project param").into_response(),
    };
    match state.brain.ensure_project(&project).await {
        Ok(_) => Json(dto::EnsureBrainResponse { ok: true }).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// GET /api/brain/pages?project=X — list pages for a project.
pub async fn brain_list_pages(
    State(state): State<SharedState>,
    Query(q): Query<ProjectQuery>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    match state.brain.list_pages(&project).await {
        Ok(meta) => Json(dto::BrainIndexDto {
            project: meta.project,
            pages: meta
                .pages
                .into_iter()
                .map(|p| dto::PageSummaryDto {
                    id: p.id,
                    title: p.title,
                    category: p.category.to_string(),
                    status: p.status.to_string(),
                    tags: p.tags,
                    updated: p.updated.format("%+").to_string(),
                })
                .collect(),
            root_pages: meta
                .root_pages
                .into_iter()
                .map(|r| dto::RootPageMetaDto {
                    slug: r.slug,
                    title: r.title,
                    updated: r.updated.format("%Y-%m-%d").to_string(),
                })
                .collect(),
        })
        .into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// GET /api/brain/pages/:id?project=X — read a single page.
pub async fn brain_read_page(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Query(q): Query<ProjectQuery>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    match state.brain.read_page(&project, &id).await {
        Ok(page) => Json(page_to_dto(page)).into_response(),
        Err(e) => (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    }
}

/// POST /api/brain/pages?project=X — create a new page.
pub async fn brain_create_page(
    State(state): State<SharedState>,
    Query(q): Query<ProjectQuery>,
    Json(req): Json<dto::CreatePageDto>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    let category = match PageCategory::from_str(&req.category) {
        Some(c) => c,
        None => return (StatusCode::BAD_REQUEST, format!("invalid category: {}", req.category)).into_response(),
    };
    match state
        .brain
        .create_page(
            &project,
            CreatePage {
                id: req.id,
                title: req.title,
                category,
                tags: req.tags,
                compiled_truth: req.compiled_truth,
                source: req.source,
            },
        )
        .await
    {
        Ok(page) => (StatusCode::CREATED, Json(page_to_dto(page))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// PUT /api/brain/pages/:id/truth?project=X — atomic truth + timeline update.
pub async fn brain_update_truth(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Query(q): Query<ProjectQuery>,
    Json(req): Json<dto::UpdateTruthDto>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    match state.brain.update_truth(&project, &id, &req.body, &req.summary, req.source.as_deref()).await {
        Ok(page) => Json(page_to_dto(page)).into_response(),
        Err(e) => (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    }
}

/// POST /api/brain/pages/:id/timeline?project=X — append timeline entry.
pub async fn brain_append_timeline(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Query(q): Query<ProjectQuery>,
    Json(req): Json<dto::AppendTimelineDto>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    let kind = match TimelineKind::from_str(&req.kind) {
        Some(k) => k,
        None => return (StatusCode::BAD_REQUEST, format!("invalid timeline kind: {}", req.kind)).into_response(),
    };
    match state
        .brain
        .append_timeline(
            &project,
            &id,
            NewTimelineEntry {
                kind,
                summary: req.summary,
                source: req.source,
                affects: req.affects,
            },
        )
        .await
    {
        Ok(page) => Json(page_to_dto(page)).into_response(),
        Err(e) => (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    }
}

/// PATCH /api/brain/pages/:id/tags?project=X — replace tags.
pub async fn brain_set_tags(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Query(q): Query<ProjectQuery>,
    Json(req): Json<dto::SetTagsDto>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    match state.brain.set_page_tags(&project, &id, &req.tags).await {
        Ok(page) => Json(page_to_dto(page)).into_response(),
        Err(e) => (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    }
}

/// DELETE /api/brain/pages/:id?project=X&reversalSummary=... — archive page.
pub async fn brain_archive_page(
    State(state): State<SharedState>,
    Path(id): Path<String>,
    Query(q): Query<ProjectQuery>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    match state.brain.archive_page(&project, &id, None).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    }
}

/// GET /api/brain/root/:slug?project=X — read a root page.
pub async fn brain_read_root(
    State(state): State<SharedState>,
    Path(slug): Path<String>,
    Query(q): Query<ProjectQuery>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    match state.brain.read_root(&project, &slug).await {
        Ok(page) => Json(dto::RootPageDto {
            slug: page.slug,
            title: page.title,
            role: page.role,
            updated: page.updated.format("%Y-%m-%d").to_string(),
            body: page.body,
        })
        .into_response(),
        Err(e) => (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    }
}

/// PUT /api/brain/root/:slug?project=X — rewrite a root page.
pub async fn brain_update_root(
    State(state): State<SharedState>,
    Path(slug): Path<String>,
    Query(q): Query<ProjectQuery>,
    Json(req): Json<dto::UpdateRootDto>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    let valid = flown_brain::ROOT_PAGE_SLUGS.contains(&slug.as_str());
    if !valid {
        return (StatusCode::BAD_REQUEST, format!("invalid slug: {slug}")).into_response();
    }
    match state.brain.update_root(&project, &slug, &req.body).await {
        Ok(page) => Json(dto::RootPageDto {
            slug: page.slug,
            title: page.title,
            role: page.role,
            updated: page.updated.format("%Y-%m-%d").to_string(),
            body: page.body,
        })
        .into_response(),
        Err(e) => (StatusCode::NOT_FOUND, e.to_string()).into_response(),
    }
}

/// POST /api/brain/reindex?project=X — rebuild index.md.
pub async fn brain_reindex(
    State(state): State<SharedState>,
    Query(q): Query<ProjectQuery>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    match state.brain.reindex(&project).await {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// GET /api/brain/links?project=X — check [[wiki-links]].
pub async fn brain_lint_links(
    State(state): State<SharedState>,
    Query(q): Query<ProjectQuery>,
) -> Response {
    let project = match require_project(q) {
                Ok(p) => p,
                Err(e) => return e,
            };
    match state.brain.lint_links(&project).await {
        Ok(broken) => Json(dto::LintLinksDto {
            broken_links: broken
                .into_iter()
                .map(|l| dto::BrokenLinkDto {
                    source_page: l.source_page,
                    target: l.target,
                })
                .collect(),
        })
        .into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

// ── Brain helpers ────────────────────────────────────────────────────────

fn require_project(q: ProjectQuery) -> Result<String, Response> {
    match q.project {
        Some(p) if !p.is_empty() => Ok(p),
        _ => Err((StatusCode::BAD_REQUEST, "missing project query param").into_response()),
    }
}

fn page_to_dto(page: flown_brain::Page) -> dto::PageDto {
    dto::PageDto {
        id: page.id,
        title: page.title,
        category: page.category.to_string(),
        status: page.status.to_string(),
        tags: page.tags,
        created: page.created.format("%+").to_string(),
        updated: page.updated.format("%+").to_string(),
        compiled_truth: page.compiled_truth,
        timeline: page
            .timeline
            .into_iter()
            .map(|e| dto::TimelineEntryDto {
                time: e.time.format("%+").to_string(),
                kind: e.kind.to_string(),
                summary: e.summary,
                source: e.source,
                affects: e.affects,
            })
            .collect(),
    }
}

#[cfg(test)]
mod slash_tests {
    use super::parse_slash_command;

    #[test]
    fn parses_compact_with_no_args() {
        let c = parse_slash_command("/compact").unwrap();
        assert_eq!(c.name, "compact");
        assert!(c.args.is_empty());
    }

    #[test]
    fn parses_compact_with_instructions() {
        let c = parse_slash_command("/compact  focus on the API design").unwrap();
        assert_eq!(c.name, "compact");
        assert_eq!(c.args, "focus on the API design");
    }

    #[test]
    fn normalizes_command_name_to_lowercase() {
        let c = parse_slash_command("/COMPACT").unwrap();
        assert_eq!(c.name, "compact");
    }

    #[test]
    fn leading_whitespace_is_ok() {
        let c = parse_slash_command("   /compact now").unwrap();
        assert_eq!(c.name, "compact");
        assert_eq!(c.args, "now");
    }

    #[test]
    fn plain_text_is_not_a_command() {
        assert!(parse_slash_command("hello world").is_none());
    }

    #[test]
    fn bare_slash_is_not_a_command() {
        assert!(parse_slash_command("/").is_none());
        assert!(parse_slash_command("   /  ").is_none());
    }

    #[test]
    fn unknown_command_still_parses() {
        // Unknown commands fall through to the LLM verbatim, but the parser
        // still recognizes their shape so future dispatch can route them.
        let c = parse_slash_command("/btw what is 2+2").unwrap();
        assert_eq!(c.name, "btw");
        assert_eq!(c.args, "what is 2+2");
    }
}

#[cfg(test)]
mod branch_tree_tests {
    use super::{effective_message_ancestor, effective_message_parent, is_message_entry};
    use flown_agent::SessionTreeEntry;
    use std::collections::HashMap;

    /// Build a `SessionTreeEntry` from its JSON line (the entries derive
    /// Deserialize), so the test can describe a realistic mixed chain without
    /// hand-assembling `AgentMessage` payloads.
    fn entry(json: &str) -> SessionTreeEntry {
        serde_json::from_str(json).expect("valid entry json")
    }

    fn msg(id: &str, parent: Option<&str>) -> SessionTreeEntry {
        let parent_field = parent
            .map(|p| format!(",\"parentId\":\"{p}\""))
            .unwrap_or_default();
        entry(&format!(
            r#"{{"type":"message","id":"{id}"{parent_field},"timestamp":"2026-06-27T00:00:00Z","message":{{"role":"user","content":"x","timestamp":"2026-06-27T00:00:00Z"}}}}"#
        ))
    }

    fn meta(id: &str, parent: &str, ty: &str) -> SessionTreeEntry {
        // Both metadata variants the test exercises: thinking_level_change
        // carries a level, model_change carries provider + modelId. Either is
        // enough to stand between two messages on the parent chain.
        let payload = match ty {
            "model_change" => r#""provider":"p","modelId":"m""#,
            _ => r#""thinkingLevel":"medium""#,
        };
        entry(&format!(
            r#"{{"type":"{ty}","id":"{id}","parentId":"{parent}","timestamp":"2026-06-27T00:00:00Z",{payload}}}"#
        ))
    }

    fn index(entries: &[SessionTreeEntry]) -> HashMap<String, &SessionTreeEntry> {
        entries.iter().map(|e| (e.id().to_string(), e)).collect()
    }

    #[test]
    fn identifies_message_entries() {
        assert!(is_message_entry(&msg("m1", None)));
        assert!(!is_message_entry(&meta("x", "m1", "thinking_level_change")));
    }

    #[test]
    fn direct_message_parent_is_returned_as_is() {
        // m1 ← m2 : m2's parent is already a message.
        let entries = [msg("m1", None), msg("m2", Some("m1"))];
        let by_id = index(&entries);
        assert_eq!(
            effective_message_parent(&entries[1], &by_id, 16),
            Some("m1".to_string())
        );
    }

    #[test]
    fn message_parented_to_metadata_collapses_to_nearest_message_ancestor() {
        // The real-world bug: m1 → [thinking_level_change t1] → m2. m2's raw
        // parent is t1 (a metadata entry); the panel must see m2 as a child of
        // m1, or the tree fragments into disconnected roots.
        let entries = [
            msg("m1", None),
            meta("t1", "m1", "thinking_level_change"),
            msg("m2", Some("t1")),
        ];
        let by_id = index(&entries);
        assert_eq!(
            effective_message_parent(&entries[2], &by_id, 16),
            Some("m1".to_string())
        );
    }

    #[test]
    fn collapses_a_run_of_metadata_entries() {
        // m1 → t1 → model1 → m2 : m2 resolves back to m1 across two metadata
        // entries (e.g. a thinking change then a model change before the next
        // turn).
        let entries = [
            msg("m1", None),
            meta("t1", "m1", "thinking_level_change"),
            meta("model1", "t1", "model_change"),
            msg("m2", Some("model1")),
        ];
        let by_id = index(&entries);
        assert_eq!(
            effective_message_parent(&entries[3], &by_id, 16),
            Some("m1".to_string())
        );
    }

    #[test]
    fn root_message_has_no_message_ancestor() {
        let entries = [msg("m1", None)];
        let by_id = index(&entries);
        assert_eq!(effective_message_parent(&entries[0], &by_id, 16), None);
    }

    #[test]
    fn ancestor_walk_from_a_leaf_metadata_entry() {
        // active leaf sits on a metadata entry; resolve to the nearest message.
        let entries = [
            msg("m1", None),
            meta("t1", "m1", "thinking_level_change"),
        ];
        let by_id = index(&entries);
        assert_eq!(
            effective_message_ancestor("t1", &by_id, 16),
            Some("m1".to_string())
        );
    }
}
