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
/// block, exposed for the slash-command menu and Settings → Skills.
///
/// `enabled` reflects the user's per-skill toggle (managed from Settings →
/// Skills and persisted in `~/.flown/config.json` under `skillsDisabled`).
/// Disabled skills stay pickable from the slash-command menu, but are dropped
/// from the `<available_skills>` block the model sees when building a system
/// prompt.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SkillDto {
    pub name: String,
    pub description: String,
    pub enabled: bool,
}

/// Body for `PATCH /api/skills/{name}` — flip a skill's enabled state. The
/// persisted `skillsDisabled` set in `~/.flown/config.json` is rewritten and
/// the harness cache is evicted so the change takes effect on the next turn.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SetSkillEnabledRequest {
    pub enabled: bool,
}

/// Body for `PATCH /api/mcp/{name}` — flip an MCP server's enabled state.
/// Disabling tears down the live client and drops the server's synthetic skill
/// from the system prompt; enabling reconnects it. Persists
/// `mcpServers.<name>.disabled` in `~/.flown/config.json`. This is the
/// management surface for the synthetic `mcp-*` skills (Settings → MCP), so
/// they don't need a separate entry in Settings → Skills.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SetMcpServerDisabledRequest {
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SkillListResponse {
    pub skills: Vec<SkillDto>,
}

// ── MCP (virtual skills / HTTP bridge) ──────────────────────────────────

/// Call a tool on an MCP server via the flown-server HTTP bridge
/// (`POST /api/mcp/{server}/call`). The synthetic MCP skill instructs the
/// agent to build this body and curl it.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpCallRequest {
    /// MCP tool name (the raw name, no `mcp__server__` prefix).
    pub tool: String,
    /// Tool arguments, forwarded verbatim to the server as JSON-RPC params.
    #[ts(type = "unknown")]
    pub arguments: serde_json::Value,
}

/// Result of an MCP tool call. Always 200 with `ok: false` on failure so the
/// caller (the agent reading curl output) gets a structured error rather than
/// an HTTP status to interpret.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpCallResponse {
    pub ok: bool,
    /// Tool text output. Empty string when `ok` is false.
    pub result: String,
    /// Human-readable error message. Present only when `ok` is false.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

/// One tool exposed by a connected MCP server, surfaced read-only for the
/// Settings panel. Only `name` + `description` are needed for display; the
/// full JSON schema stays server-side (used when synthesizing the skill body).
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpToolDto {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
}

/// A configured MCP server with its live connection state. `status` is the
/// lowercased enum variant from `McpServerStatus` ("connected" |
/// "disconnected" | "error"). `tools` is populated only when connected.
/// `disabled` reflects the admin toggle in `mcpServers.<name>.disabled`
/// (managed from Settings → MCP) — distinct from `status`: a disabled server
/// still lists here (so the toggle can re-enable it) but reads as disconnected.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpServerDto {
    pub name: String,
    pub status: String,
    pub command: String,
    pub args: Vec<String>,
    /// Raw config argument list as configured in `~/.flown/config.json`.
    pub tool_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    /// Tools exposed by this server. Empty unless `status == "connected"`.
    pub tools: Vec<McpToolDto>,
    /// Admin disabled flag from `mcpServers.<name>.disabled`. When true the
    /// server is torn down (status reads "disconnected") and its synthetic
    /// skill is absent from the system prompt.
    pub disabled: bool,
}

/// Response for `GET /api/mcp` — every configured MCP server with live state.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpServerListResponse {
    pub servers: Vec<McpServerDto>,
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
    /// JSONL path of the spawning conversation when this one was created by a
    /// subagent run. The sidebar hides these; they're reached via the parent's
    /// agent card → tab. `None` for normal conversations.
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

// ── Subagents (headless delegations over the HTTP bridge) ───────────────
//
// A subagent is spawned by the parent agent POSTing to `/api/agents/run`. The
// run streams the subagent's activity back as SSE (same `SseEvent` shape as a
// conversation turn), terminating with an `agent_end` carrying the final text.

/// A subagent template as surfaced to the UI / `GET /api/agents`. Mirrors
/// `coding_core::agents::AgentTemplate` minus the prompt body.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentDto {
    pub name: String,
    pub description: String,
    /// Tool allowlist; `null`/`undefined` ⇒ the full built-in set.
    #[ts(optional)]
    pub tools: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentListResponse {
    pub agents: Vec<AgentDto>,
}

/// Body for `POST /api/agents/run`. The parent agent builds this curl from the
/// `<available_subagents>` block in its system prompt.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AgentRunRequest {
    /// Template name (`general-purpose`, `explore`, or a custom one).
    pub agent: String,
    /// Self-contained first prompt for the subagent (it sees no parent context).
    pub prompt: String,
    /// Working directory to run the subagent in. Should mirror the parent's cwd.
    #[ts(optional)]
    pub cwd: Option<String>,
    /// Override model: `{ provider, modelId }`. Defaults to the template's, then
    /// the server default.
    #[ts(optional)]
    pub model: Option<ModelRef>,
    /// Override thinking level (off|minimal|low|medium|high|xhigh).
    #[ts(optional)]
    pub thinking_level: Option<String>,
    /// JSONL path of the spawning conversation, so the subagent's conversation
    /// is linked back to it (and hidden from the sidebar). Omitted ⇒ a
    /// standalone conversation.
    #[ts(optional)]
    pub parent_session_path: Option<String>,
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
    /// Latest compaction recorded on this branch, if any. Lets the frontend
    /// show a compaction marker and a real context-usage chip.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub compaction: Option<CompactionInfoDto>,
    /// Estimated token usage of the current branch context (when known).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub context_tokens: Option<u32>,
}

/// Summary of a single compaction event, surfaced to the UI so it can render
/// a "Compacted: N tokens" marker and track context pressure.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CompactionInfoDto {
    #[serde(rename = "tokensBefore")]
    pub tokens_before: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub summary: Option<String>,
    #[serde(rename = "keptEntryId")]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub kept_entry_id: Option<String>,
}

/// One renderable transcript row. Tagged by `role` so the frontend can switch
/// on it without a second discriminator. Each variant carries the server
/// `entryId` of the `SessionTreeEntry` it came from so the fork button can
/// branch the conversation at an exact message.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(tag = "role", rename_all = "camelCase")]
pub enum HistoryMessageDto {
    User {
        text: String,
        #[serde(rename = "entryId")]
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        entry_id: Option<String>,
    },
    Assistant {
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        thinking: Option<String>,
        #[serde(rename = "entryId")]
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        entry_id: Option<String>,
    },
    ToolCall {
        #[serde(rename = "toolCallId")]
        tool_call_id: String,
        #[serde(rename = "toolName")]
        tool_name: String,
        #[ts(type = "unknown")]
        input: serde_json::Value,
        #[serde(rename = "entryId")]
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        entry_id: Option<String>,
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
        #[serde(rename = "entryId")]
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        entry_id: Option<String>,
    },
}

// ── In-conversation branching ──────────────────────────────────────────────
//
// Branches live *inside* a single conversation, not across conversations. The
// session tree (a parent/child graph of `SessionTreeEntry` persisted in the
// JSONL) already supports this: a `leafId` pointer marks the active branch, and
// `set_leaf_id` switches it by appending a `Leaf` entry (so it survives
// reload). The DTOs below expose that tree to the UI for a git-style branch
// panel.

/// Coarse role of a tree node, for the branch panel to render an icon/preview
/// without needing the full message payload.
#[derive(Debug, Clone, Copy, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum BranchRole {
    User,
    Assistant,
    ToolCall,
    ToolResult,
    Other,
}

/// One node in the conversation's session tree. `children` carries the child
/// entry ids so the UI can draw the branch graph locally; `is_branch_point`
/// flags a fork (more than one child) which is where a real divergence lives.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BranchNodeDto {
    #[serde(rename = "entryId")]
    pub entry_id: String,
    #[serde(rename = "parentId")]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parent_id: Option<String>,
    pub role: BranchRole,
    /// Short message preview for display (truncated text / tool name).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub preview: Option<String>,
    pub children: Vec<String>,
    /// True when this node has more than one child — a real branch fork.
    pub is_branch_point: bool,
}

/// The whole in-conversation branch tree plus the active leaf and any
/// human-readable branch names (from `Label` entries) bound to fork points.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BranchTreeResponse {
    pub nodes: Vec<BranchNodeDto>,
    #[serde(rename = "activeLeafId")]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub active_leaf_id: Option<String>,
    /// entryId → branch name. Absent entries have no explicit name.
    #[serde(rename = "branchLabels")]
    pub branch_labels: std::collections::HashMap<String, String>,
}

/// Switch the conversation's active branch to `leaf_id`. This is the "commit
/// branch" primitive: appending a `Leaf` entry persists the new active branch
/// and survives reload. A branch is represented in the tree by its own first
/// message (the panel shows each node's own content), so there is no separate
/// branch-name field here.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SetLeafRequest {
    #[serde(rename = "leafId")]
    pub leaf_id: String,
}

// ── Health ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: &'static str,
    pub version: &'static str,
}

// ── Brain (flown-brain) ─────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrainInfoDto {
    pub dir: String,
    pub projects: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CreatePageDto {
    #[ts(optional)]
    pub id: Option<String>,
    pub title: String,
    pub category: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(rename = "compiledTruth")]
    pub compiled_truth: String,
    #[ts(optional)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTruthDto {
    pub body: String,
    pub summary: String,
    #[ts(optional)]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AppendTimelineDto {
    pub kind: String,
    pub summary: String,
    #[ts(optional)]
    pub source: Option<String>,
    #[serde(default)]
    pub affects: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SetTagsDto {
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRootDto {
    pub body: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEntryDto {
    pub time: String,
    pub kind: String,
    pub summary: String,
    #[ts(optional)]
    pub source: Option<String>,
    pub affects: Vec<String>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PageDto {
    pub id: String,
    pub title: String,
    pub category: String,
    pub status: String,
    pub tags: Vec<String>,
    pub created: String,
    pub updated: String,
    #[serde(rename = "compiledTruth")]
    pub compiled_truth: String,
    pub timeline: Vec<TimelineEntryDto>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PageSummaryDto {
    pub id: String,
    pub title: String,
    pub category: String,
    pub status: String,
    pub tags: Vec<String>,
    pub updated: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrainIndexDto {
    pub project: String,
    pub pages: Vec<PageSummaryDto>,
    #[serde(rename = "rootPages")]
    pub root_pages: Vec<RootPageMetaDto>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RootPageDto {
    pub slug: String,
    pub title: String,
    pub role: String,
    pub updated: String,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RootPageMetaDto {
    pub slug: String,
    pub title: String,
    pub updated: String,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct LintLinksDto {
    #[serde(rename = "brokenLinks")]
    pub broken_links: Vec<BrokenLinkDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BrokenLinkDto {
    #[serde(rename = "sourcePage")]
    pub source_page: String,
    pub target: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct EnsureBrainResponse {
    pub ok: bool,
}
