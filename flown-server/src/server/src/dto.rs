//! Request/response DTOs shared across routes. All `Serialize`/`Deserialize`
//! with camelCase to match the frontend convention.
//!
//! Every type derives `ts_rs::TS`; the single frontend `bindings.ts` is
//! produced by `tests/export_bindings.rs` (run via `bun run gen:types`).
//! No per-type files are emitted.
use serde::{Deserialize, Serialize};
use ts_rs::TS;

// ── Runtime config / Models ───────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeConfigResponse {
    /// Raw `agent` subtree from config.json — opaque to the type system.
    #[ts(type = "unknown")]
    pub agent: serde_json::Value,
    pub providers: Vec<ConfiguredProvider>,
    pub models: Vec<ModelSummary>,
    pub default_model: Option<ModelRef>,
    pub home_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ConfiguredProvider {
    pub id: String,
    #[serde(rename = "type")]
    pub provider_type: Option<String>,
    /// Base URL the provider sends API requests to.
    #[ts(optional)]
    pub base_url: Option<String>,
    /// API format identifier (e.g. "anthropic-messages", "openai-completions").
    #[ts(optional)]
    pub api_format: Option<String>,
    /// API key with first 4 and last 2 chars visible, rest masked.
    #[ts(optional)]
    pub api_key_masked: Option<String>,
    /// Model ids this provider is configured to expose (from
    /// `providers.<id>.models` in ~/.flown/config.json). When present, the UI
    /// shows only these as the provider's selectable models instead of the full
    /// registry (which can number in the hundreds for aggregators like
    /// openrouter). `None` means "expose every registered model".
    #[ts(optional)]
    pub models: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderListResponse {
    pub providers: Vec<String>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ModelListResponse {
    pub provider: String,
    pub models: Vec<ModelSummary>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ModelSummary {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub api: String,
    pub reasoning: bool,
    pub context_window: u32,
    pub max_tokens: u32,
    pub thinking_levels: Vec<String>,
}

/// A discoverable skill from `~/.flown/skills` (and project-local
/// `.claude/skills`). Only the name + description are surfaced to the UI — the
/// full body stays server-side (loaded on demand when the model invokes the
/// skill). Same source of truth as the system-prompt `<available_skills>`
/// block, exposed read-only for the slash-command menu.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SkillDto {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SkillListResponse {
    pub skills: Vec<SkillDto>,
}

// ── Projects ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProjectDto {
    pub id: String,
    pub name: String,
    pub cwd: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct EnsureProjectRequest {
    pub cwd: String,
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProjectRequest {
    #[ts(optional)]
    pub name: Option<String>,
    #[ts(optional)]
    pub cwd: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProjectListResponse {
    pub projects: Vec<ProjectDto>,
}

// ── Conversations ───────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ConversationDto {
    pub id: String,
    pub created_at: String,
    pub cwd: String,
    #[ts(optional)]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parent_session_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ConversationListResponse {
    pub conversations: Vec<ConversationDto>,
}

#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CreateConversationRequest {
    /// Optional explicit session id; otherwise a uuidv7 is generated.
    #[ts(optional)]
    pub id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase")]
pub struct PromptRequest {
    pub text: String,
    /// Override model for this turn: `{ provider, modelId }`. If omitted the
    /// harness's configured model is used.
    #[ts(optional)]
    pub model: Option<ModelRef>,
    /// Override thinking level for this turn (off|minimal|low|medium|high|xhigh).
    #[ts(optional)]
    pub thinking_level: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ModelRef {
    pub provider: String,
    pub model_id: String,
}

// ── Conversation history ────────────────────────────────────────────────

/// Full transcript for a conversation, flattened into render rows in the same
/// order the frontend streams them live (root → leaf). Each row maps 1:1 to a
/// `ChatEntry` kind on the client (user text, assistant text/thinking, tool
/// call, tool result).
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ConversationHistoryResponse {
    pub id: String,
    pub project_id: String,
    pub messages: Vec<HistoryMessageDto>,
}

/// One renderable transcript row. Tagged by `role` so the frontend can switch
/// on it without a second discriminator.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(tag = "role", rename_all = "camelCase")]
pub enum HistoryMessageDto {
    User {
        text: String,
    },
    Assistant {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        thinking: Option<String>,
    },
    ToolCall {
        #[serde(rename = "toolCallId")]
        tool_call_id: String,
        #[serde(rename = "toolName")]
        tool_name: String,
        #[ts(type = "unknown")]
        input: serde_json::Value,
    },
    ToolResult {
        #[serde(rename = "toolCallId")]
        tool_call_id: String,
        #[serde(rename = "toolName")]
        tool_name: String,
        #[serde(rename = "isError")]
        is_error: bool,
        output: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional, type = "unknown")]
        details: Option<serde_json::Value>,
    },
}

// ── Health ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: &'static str,
    pub version: &'static str,
}
