// Axios client + typed wrappers for the flown-server REST API.
// The base URL is empty in dev (Vite proxies /api → 127.0.0.1:47821) and in
// the Tauri build we rely on the same proxy via a relative path; if needed the
// BASE_URL can be overridden with VITE_API_BASE.
//
// All wire types come from `./bindings`, generated from the Rust DTOs by ts-rs
// (`bun run gen:types`). A few aliases below bridge the generated names
// (carrying a `Dto` suffix / `Response` suffix) to the names the rest of the
// frontend already uses.
import axios from "axios";
import type {
  AgentDto,
  AgentListResponse,
  BranchTreeResponse,
  ConversationDto,
  ConversationHistoryResponse,
  ConversationListResponse,
  CreateConversationRequest,
  EnsureProjectRequest,
  HealthResponse,
  HistoryMessageDto,
  McpServerDto,
  McpServerListResponse,
  ModelListResponse,
  ModelRef,
  ModelSummary,
  ProjectDto,
  ProjectListResponse,
  PromptRequest,
  ProviderListResponse,
  RuntimeConfigResponse,
  SetLeafRequest,
  SetMcpServerDisabledRequest,
  SetSkillEnabledRequest,
  SseEvent,
  SkillDto,
  SkillListResponse,
  UpdateProjectRequest,
} from "./bindings";

// Re-export every generated type so consumers import from "../lib/api".
export type {
  AgentDto,
  BranchTreeResponse,
  ConversationHistoryResponse,
  ConversationListResponse,
  CreateConversationRequest,
  EnsureProjectRequest,
  HealthResponse,
  HistoryMessageDto,
  McpServerDto,
  ModelListResponse,
  ModelRef,
  ModelSummary,
  ProjectListResponse,
  PromptRequest,
  ProviderListResponse,
  SetLeafRequest,
  SseEvent,
  SkillDto,
  UpdateProjectRequest,
};

// ── Aliases (generated name → frontend name) ────────────────────────────
// Bridge the `Dto`/`Response` suffixes to the short names consumer files
// already use. ConfiguredProvider keeps its generated field shape.
export type { ConfiguredProvider, BranchNodeDto, BranchRole } from "./bindings";
export type Project = ProjectDto;
export type Conversation = ConversationDto;
export type RuntimeConfig = RuntimeConfigResponse;
export type BranchTree = BranchTreeResponse;

// Also re-export the raw DTOs for callers that prefer the exact wire name.
export type { ConversationDto, ProjectDto, RuntimeConfigResponse };

export const BASE_URL = import.meta.env.VITE_API_BASE ?? "";

export const http = axios.create({
  baseURL: BASE_URL,
  headers: { "Content-Type": "application/json" },
});

// ── API ─────────────────────────────────────────────────────────────────

export const api = {
  health: () => http.get<HealthResponse>("/api/health"),

  config: () => http.get<RuntimeConfig>("/api/config").then((r) => r.data),

  providers: () =>
    http.get<ProviderListResponse>("/api/providers").then((r) => r.data.providers),

  models: (provider: string) =>
    http
      .get<ModelListResponse>(`/api/models`, {
        params: { provider },
      })
      .then((r) => r.data.models),

  // Discoverable skills from ~/.flown/skills (+ <cwd>/.claude/skills when a
  // cwd is given). Same source the system prompt's <available_skills> uses,
  // tagged with the user's per-skill enable/disable toggle (Settings → Skills).
  skills: (cwd?: string) =>
    http
      .get<SkillListResponse>("/api/skills", { params: cwd ? { cwd } : {} })
      .then((r) => r.data.skills),

  // Toggle a skill's enabled state (Settings → Skills). Rewrites
  // skillsDisabled in ~/.flown/config.json and evicts cached harnesses so the
  // change applies to the next turn's system prompt.
  setSkillEnabled: (name: string, enabled: boolean) =>
    http
      .patch(`/api/skills/${encodeURIComponent(name)}`, {
        enabled,
      } satisfies SetSkillEnabledRequest)
      .then((r) => r.data),

  // Discoverable subagent templates from ~/.flown/agents (+ <cwd>/.claude/agents
  // when a cwd is given). Same source the system prompt's
  // <available_subagents> uses. The parent agent spawns one by POSTing to
  // `/api/agents/run` (see `agentRunUrl`); this lists what's available.
  agents: (cwd?: string) =>
    http
      .get<AgentListResponse>("/api/agents", { params: cwd ? { cwd } : {} })
      .then((r) => r.data.agents),

  // Configured MCP servers with live connection state + the tools each
  // connected server exposes. Lazily triggers the (heavy) MCP connect on the
  // server side, so the first call may take a moment. Backs Settings → MCP.
  mcpServers: () =>
    http
      .get<McpServerListResponse>("/api/mcp")
      .then((r) => r.data.servers),

  // Toggle an MCP server's enabled state (Settings → MCP). Disabling tears
  // down the live client and removes the server's synthetic skill from the
  // system prompt; enabling reconnects it. Persists
  // mcpServers.<name>.disabled in ~/.flown/config.json.
  setMcpServerDisabled: (name: string, enabled: boolean) =>
    http
      .patch(`/api/mcp/${encodeURIComponent(name)}`, {
        enabled,
      } satisfies SetMcpServerDisabledRequest)
      .then((r) => r.data),

  listProjects: () =>
    http.get<ProjectListResponse>("/api/projects").then((r) => r.data.projects),

  ensureProject: (cwd: string) =>
    http
      .post<Project>("/api/projects/ensure", {
        cwd,
      } satisfies EnsureProjectRequest)
      .then((r) => r.data),

  updateProject: (id: string, patch: UpdateProjectRequest) =>
    http.patch<Project>(`/api/projects/${id}`, patch).then((r) => r.data),

  deleteProject: (id: string) => http.delete(`/api/projects/${id}`),

  listConversations: (projectId: string) =>
    http
      .get<ConversationListResponse>(
        `/api/projects/${projectId}/conversations`,
      )
      .then((r) => r.data.conversations),

  createConversation: (projectId: string, id?: string) =>
    http
      .post<Conversation>(
        `/api/projects/${projectId}/conversations`,
        id === undefined ? {} : { id },
      )
      .then((r) => r.data),

  getConversation: (projectId: string, convId: string) =>
    http
      .get(`/api/projects/${projectId}/conversations/${convId}`)
      .then((r) => r.data),

  getConversationHistory: (projectId: string, convId: string) =>
    http
      .get<ConversationHistoryResponse>(
        `/api/projects/${projectId}/conversations/${convId}`,
      )
      .then((r) => r.data),

  abort: (projectId: string, convId: string) =>
    http.post(`/api/projects/${projectId}/conversations/${convId}/abort`),

  // Read the in-conversation branch tree: every message node, its children, the
  // active leaf, and any branch names (Label entries) bound to fork points.
  // Branches live inside a single conversation (the session tree), not across
  // conversations.
  branches: (projectId: string, convId: string) =>
    http
      .get<BranchTreeResponse>(`/api/projects/${projectId}/conversations/${convId}/branches`)
      .then((r) => r.data),

  // Switch the conversation's active branch to `leafId`. Optionally name the
  // branch (stored as a Label on the leaf entry). This is the "commit branch"
  // primitive — appending a Leaf entry persists the switch and survives reload.
  setLeaf: (projectId: string, convId: string, req: SetLeafRequest) =>
    http.post(
      `/api/projects/${projectId}/conversations/${convId}/leaf`,
      req satisfies SetLeafRequest,
    ),
};

// Build the SSE prompt URL (used by the fetch-based streamer in sse.ts).
export const promptUrl = (projectId: string, convId: string) =>
  `${BASE_URL}/api/projects/${projectId}/conversations/${convId}/prompt`;

// Build the SSE subagent-run URL. The parent agent reaches this itself via
// curl from its bash tool; this helper is for any frontend path that wants to
// stream a run directly (e.g. re-rendering an agent card's transcript). Emits
// the same SseEvent stream shape as a conversation prompt.
export const agentRunUrl = () => `${BASE_URL}/api/agents/run`;
