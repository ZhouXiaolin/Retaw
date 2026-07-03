// Lightweight app state: current selection (project/conversation) + the chat
// messages for the active conversation. Implemented with Zustand (single
// store, domain-grouped actions) — migrated from a useReducer+Context design.
//
// The streaming-delta rAF coalescing is preserved as module-level state: bursty
// `appendAssistantDelta`/`appendThinkingDelta` calls are buffered in a Map
// (concatenating per key) and flushed once per animation frame. Any non-delta
// action flushes the buffer synchronously before mutating, so ordering
// invariants (e.g. `endAssistantContent` picking the longer text,
// `addToolCall` not interleaving before the assistant text) hold.
import { create } from "zustand";
import {
  type ModelRef,
  type ModelSummary,
  type RuntimeConfig,
  type SkillDto,
} from "../lib/api";

export type EntryKind =
  | "user-message"
  | "assistant-markdown"
  | "thinking-message"
  | "tool"
  | "tool-result"
  | "error-message"
  | "system-message";

interface BaseEntry {
  id: string;
  kind: EntryKind;
  text: string;
  createdAt?: number;
  contentIndex?: number;
  streaming?: boolean;
  /**
   * Server-side session entry id this row originated from (set when loaded
   * from history; undefined for live-streamed rows until reload). Used by the
   * message-level branch button to branch the conversation at an exact entry.
   */
  entryId?: string;
}

export type ChatEntry =
  | (BaseEntry & {
      kind:
        | "user-message"
        | "assistant-markdown"
        | "thinking-message"
        | "error-message"
        | "system-message";
    })
  | (BaseEntry & {
      kind: "tool";
      toolCallId: string;
      toolName: string;
      title: string;
      body?: string;
      input?: unknown;
    })
  | (BaseEntry & {
      kind: "tool-result";
      toolCallId: string;
      toolName: string;
      isError: boolean;
      details?: unknown;
    });

export interface ModelState {
  model?: ModelRef;
  thinkingLevel: string;
}

export type ApiFormat = "anthropic" | "chat" | "openai-responses";

/** A user-authored provider configured from the Settings overlay. Lives only on
 *  the client for now — wiring it through to the backend's runtime config can
 *  come later. */
export interface CustomProvider {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  apiFormat: ApiFormat;
  enabled: boolean;
  models: CustomProviderModel[];
}

export interface CustomProviderModel {
  id: string;
  contextWindow: number;
  // Registry-derived (populated by the "Fetch from registry" flow in Settings →
  // Model). Optional so a manually-added model still only carries `{ id,
  // contextWindow }` — fetched models keep their full metadata so the UI can
  // show badges and the form can pre-fill base URL / API format.
  name?: string;
  apiFormat?: ApiFormat;
  reasoning?: boolean;
  maxTokens?: number;
  thinkingLevels?: string[];
}

export interface UiPrefs {
  theme: "light" | "dark" | "auto";
  language: "zh" | "en";
  codeThemeLight: string;
  codeThemeDark: string;
  showLineNumbers: boolean;
  wrapLongLines: boolean;
  codeFontSize: number;
}

const DEFAULT_MODEL: ModelRef = {
  provider: "deepseek",
  modelId: "deepseek-v4-flash",
};

const DEFAULT_MODEL_SUMMARY: ModelSummary = {
  id: DEFAULT_MODEL.modelId,
  name: "DeepSeek V4 Flash",
  provider: DEFAULT_MODEL.provider,
  api: "openai-compatible",
  reasoning: true,
  contextWindow: 1_000_000,
  maxTokens: 8192,
  thinkingLevels: ["off", "minimal", "low", "medium", "high"],
};

export interface AppState {
  projectId: string | null;
  conversationId: string | null;
  messages: ChatEntry[];
  streaming: boolean;
  /** Active model/thinking selection shown in the status line. */
  model: ModelState;
  /** Runtime config loaded from ~/.flown/config.json via the backend. */
  config: RuntimeConfig | null;
  models: ModelSummary[];
  /** Discoverable skills from ~/.flown/skills (slash-command menu source). */
  skills: SkillDto[];
  activeCwd: string | null;
  /**
   * Monotonic counter bumped whenever a conversation's server-side data may
   * have changed (e.g. its title was generated after the first turn). The
   * sidebar watches it to re-fetch the conversation list.
   */
  conversationTouchedAt: number;
  /**
   * Monotonic counter bumped whenever the project index may have changed
   * (e.g. a new project was created by sending in a freshly picked cwd). The
   * sidebar watches it to re-fetch projects.json.
   */
  projectTouchedAt: number;
  /** UI preferences (Settings → General). Persisted only in-memory for now. */
  ui: UiPrefs;
  /** Custom providers added through Settings → Model. */
  customProviders: CustomProvider[];
  /** Which top-level view owns the main region. "chat" is the default
   *  conversation surface; "data" swaps in the multi-dimensional table /
   *  calendar view. A single field (rather than one boolean per view) keeps
   *  the "who owns <main>" decision unambiguous. */
  activeView: "chat" | "data";
  /** Whether the Settings overlay is open. */
  settingsOpen: boolean;
  /** Latest estimated token usage of the active conversation's context.
   *  Surfaced from the conversation-history endpoint and updated on
   *  compaction events so the status-line context chip reflects reality. */
  contextTokens: number | null;
  /** Whether the branch/fork tree panel is open. */
  branchesOpen: boolean;
  /**
   * In-conversation branching: the server entry id the user clicked "branch" on.
   * While set, the chat is *temporarily* cropped to that entry (the messages
   * below it are hidden, but nothing is written to the backend yet) and the
   * PromptBox waits for input. The first message sent becomes the branch name
   * and commits the branch (POST /leaf). `null` = not in branch-preview mode.
   *
   * `branchPreviewBackup` holds the pre-crop messages so Esc can restore them
   * without a refetch; it is cleared once the branch commits or cancels.
   */
  branchFromEntryId: string | null;
  branchPreviewBackup: ChatEntry[] | null;
}

// --- Streaming delta rAF coalescing --------------------------------------
// Module-level buffer + rAF handle. `appendAssistantDelta`/`appendThinkingDelta`
// write here (concatenating per `${kind}:${contentIndex}` key) and schedule a
// frame; `flushStreamingDeltas` drains the Map and commits once. Every
// non-delta action calls `flushStreamingDeltas()` first so a buffered delta can
// never be ordered after a later action.
interface PendingDelta {
  kind: "assistant-markdown" | "thinking-message";
  contentIndex: number;
  delta: string;
}
let deltaBuffer: Map<string, PendingDelta> | null = null;
let rafHandle: number | null = null;

function getBuffer(): Map<string, PendingDelta> {
  if (deltaBuffer === null) deltaBuffer = new Map();
  return deltaBuffer;
}

function scheduleFlush(flush: () => void) {
  if (rafHandle === null) {
    rafHandle = requestAnimationFrame(flush);
  }
}

/** Drains the pending-delta buffer and applies the coalesced deltas. Module
 *  level so it can be called both from the rAF callback and synchronously from
 *  any non-delta action. No-op when nothing is buffered. */
function flushStreamingDeltas(set: (fn: (s: AppState) => Partial<AppState>) => void) {
  if (rafHandle !== null) {
    cancelAnimationFrame(rafHandle);
    rafHandle = null;
  }
  const buf = getBuffer();
  if (buf.size === 0) return;
  const pending = Array.from(buf.values());
  buf.clear();
  set((state) => {
    const messages = [...state.messages];
    for (const d of pending) {
      applyDelta(messages, d);
    }
    return { messages, streaming: true };
  });
}

/** Mutates `messages` in place by appending/concatenating a streamed delta to
 *  the last row when it matches the kind+contentIndex, else pushing a new row. */
function applyDelta(messages: ChatEntry[], d: PendingDelta) {
  const index = messages.length - 1;
  const entry = messages[index];
  if (
    entry?.kind === d.kind &&
    entry.contentIndex === d.contentIndex &&
    Boolean(entry.streaming)
  ) {
    messages[index] = { ...entry, text: entry.text + d.delta };
  } else {
    messages.push({
      id: uid(),
      kind: d.kind,
      text: d.delta,
      createdAt: Date.now(),
      contentIndex: d.contentIndex,
      streaming: true,
    });
  }
}

// --- Initial state -------------------------------------------------------
function makeInitialState(): AppState {
  return {
    projectId: null,
    conversationId: null,
    messages: [],
    streaming: false,
    model: { model: DEFAULT_MODEL, thinkingLevel: "high" },
    config: null,
    models: [DEFAULT_MODEL_SUMMARY],
    skills: [],
    activeCwd: null,
    conversationTouchedAt: 0,
    projectTouchedAt: 0,
    ui: {
      theme: "light",
      language: "zh",
      codeThemeLight: "github",
      codeThemeDark: "github-dark",
      showLineNumbers: true,
      wrapLongLines: false,
      codeFontSize: 13,
    },
    customProviders: [],
    activeView: "chat",
    settingsOpen: false,
    contextTokens: null,
    branchesOpen: false,
    branchFromEntryId: null,
    branchPreviewBackup: null,
  };
}

// --- Store ---------------------------------------------------------------
export const useAppStore = create<AppState & AppActions>((set) => ({
  ...makeInitialState(),

  // --- chat / streaming ---
  selectConversation: (projectId, conversationId, cwd) =>
    set((state) => {
      // No-op when the target conversation is already active. Without this,
      // a double-click on the sidebar row dispatches select_conversation
      // twice: the first clears messages and kicks off a history fetch; the
      // second (same target, so conversationId/touchedAt are unchanged and
      // useConversationHistory's effect doesn't re-fire) clears messages
      // AGAIN and nothing restores them — the chat ends up empty, which reads
      // as "new task". Branch switches go through a different path (they bump
      // conversationTouchedAt), so they still force a reload.
      if (
        projectId === state.projectId &&
        conversationId === state.conversationId &&
        cwd === state.activeCwd
      ) {
        return {};
      }
      return {
        projectId,
        conversationId,
        activeCwd: cwd ?? state.activeCwd,
        messages: [],
        streaming: false,
        contextTokens: null,
        branchFromEntryId: null,
        branchPreviewBackup: null,
        // Opening a conversation is a chat action — surface the chat view even
        // if the user was last looking at the data view.
        activeView: "chat",
      };
    }),
  newTask: () =>
    set(() => ({
      projectId: null,
      conversationId: null,
      messages: [],
      streaming: false,
      contextTokens: null,
      branchFromEntryId: null,
      branchPreviewBackup: null,
      activeView: "chat",
    })),
  setMessages: (messages) => set({ messages }),
  addEntry: (entry) => set((state) => ({ messages: [...state.messages, entry] })),
  setContextTokens: (tokens) => set({ contextTokens: tokens }),
  startResponse: () => {
    flushStreamingDeltas(set);
    set({ streaming: true });
  },
  startAssistantContent: () => {
    // A `text_start` doesn't carry any text yet. We intentionally do NOT
    // create an assistant-markdown row here: turns whose assistant message is
    // only thinking + tool calls can still emit a (empty) text_start, and a
    // pre-created empty row would render as a stray teal-dot "…" placeholder.
    // The row is created lazily on the first real delta below. This keeps the
    // live order identical to the persisted/reload order produced by the
    // backend (which only emits an assistant row when there is text).
    flushStreamingDeltas(set);
    set({ streaming: true });
  },
  appendAssistantDelta: (contentIndex, delta) => {
    const buf = getBuffer();
    const key = `assistant-markdown:${contentIndex}`;
    const pending = buf.get(key);
    buf.set(key, pending ? { ...pending, delta: pending.delta + delta } : { kind: "assistant-markdown", contentIndex, delta });
    scheduleFlush(() => flushStreamingDeltas(set));
  },
  endAssistantContent: (contentIndex, content) => {
    flushStreamingDeltas(set);
    set((state) => ({
      messages: endStreamingContent(state.messages, "assistant-markdown", contentIndex, content),
      streaming: true,
    }));
  },
  startThinking: (contentIndex) => {
    flushStreamingDeltas(set);
    set((state) => {
      const messages = [...state.messages];
      const entry = messages[messages.length - 1];
      if (entry?.kind === "thinking-message" && entry.contentIndex === contentIndex) {
        messages[messages.length - 1] = { ...entry, streaming: true };
      } else {
        messages.push({
          id: uid(),
          kind: "thinking-message",
          text: "",
          createdAt: Date.now(),
          contentIndex,
          streaming: true,
        });
      }
      return { streaming: true, messages };
    });
  },
  appendThinkingDelta: (contentIndex, delta) => {
    const buf = getBuffer();
    const key = `thinking-message:${contentIndex}`;
    const pending = buf.get(key);
    buf.set(key, pending ? { ...pending, delta: pending.delta + delta } : { kind: "thinking-message", contentIndex, delta });
    scheduleFlush(() => flushStreamingDeltas(set));
  },
  endThinking: (contentIndex, content) => {
    flushStreamingDeltas(set);
    set((state) => ({
      messages: endStreamingContent(state.messages, "thinking-message", contentIndex, content),
      streaming: true,
    }));
  },
  addToolCall: (entry) => {
    flushStreamingDeltas(set);
    set((state) => ({ messages: [...state.messages, entry] }));
  },
  addToolResult: (entry) => {
    flushStreamingDeltas(set);
    set((state) => ({ messages: [...state.messages, entry] }));
  },
  endAssistant: () => {
    flushStreamingDeltas(set);
    set((state) => ({
      // react-doctor-disable-next-line js-combine-iterations
      // Drop assistant-markdown rows that never received any text. These are
      // created optimistically on a `text_start` (or a stray empty delta)
      // for turns whose assistant message is only thinking + tool calls —
      // leaving them in renders a stray teal-dot "…" placeholder between the
      // thinking block and the tool call.
      // Two-pass inside a pure reducer, fires once per turn — negligible.
      messages: state.messages
        .filter((m) => !(m.kind === "assistant-markdown" && m.text.trim() === ""))
        .map((m) => (m.streaming ? { ...m, streaming: false } : m)),
      streaming: false,
    }));
  },

  // --- cwd / touch counters ---
  setActiveCwd: (cwd) => set({ activeCwd: cwd }),
  touchConversation: () => set((state) => ({ conversationTouchedAt: state.conversationTouchedAt + 1 })),
  touchProjects: () => set((state) => ({ projectTouchedAt: state.projectTouchedAt + 1 })),

  // --- config / model ---
  setRuntimeConfig: (config) =>
    set((state) => {
      const normalized = normalizeRuntimeConfig(config);
      const model = normalized.defaultModel ?? DEFAULT_MODEL;
      const summary = normalized.models.find(
        (m) => m.provider === model.provider && m.id === model.modelId,
      );
      const thinkingLevel = summary?.thinkingLevels.includes(state.model.thinkingLevel)
        ? state.model.thinkingLevel
        : (summary?.thinkingLevels.find((l) => l !== "off") ??
          summary?.thinkingLevels[0] ??
          state.model.thinkingLevel);
      return {
        config: normalized,
        models: normalized.models,
        model: { model, thinkingLevel },
      };
    }),
  setSkills: (skills) => set({ skills }),
  setModel: (model) =>
    set((state) => {
      const summary = state.models.find(
        (m) => m.provider === model.provider && m.id === model.modelId,
      );
      const thinkingLevel = summary?.thinkingLevels.includes(state.model.thinkingLevel)
        ? state.model.thinkingLevel
        : (summary?.thinkingLevels.find((l) => l !== "off") ??
          summary?.thinkingLevels[0] ??
          state.model.thinkingLevel);
      return { model: { model, thinkingLevel } };
    }),
  setThinkingLevel: (thinkingLevel) =>
    set((state) => ({ model: { ...state.model, thinkingLevel } })),

  // --- UI prefs / providers ---
  setUiPrefs: (patch) => set((state) => ({ ui: { ...state.ui, ...patch } })),
  addCustomProvider: (provider) =>
    set((state) => ({ customProviders: [...state.customProviders, provider] })),
  removeCustomProvider: (id) =>
    set((state) => ({ customProviders: state.customProviders.filter((p) => p.id !== id) })),
  setProviderEnabled: (id, enabled) =>
    set((state) => ({
      customProviders: state.customProviders.map((p) => (p.id === id ? { ...p, enabled } : p)),
    })),

  // --- views / panels ---
  openSettings: () => set({ settingsOpen: true }),
  closeSettings: () => set({ settingsOpen: false }),
  openDataView: () => set({ activeView: "data" }),
  openChatView: () => set({ activeView: "chat" }),
  toggleBranches: () => set((state) => ({ branchesOpen: !state.branchesOpen })),
  setBranchesOpen: (open) => set({ branchesOpen: open }),

  // --- branching ---
  startBranchPreview: (fromEntryId) =>
    set((state) => {
      // Temporarily crop the chat to the clicked entry: keep everything up to
      // and including it, hide the rest. The cropped tail is stashed in
      // `branchPreviewBackup` so Esc can restore it without a refetch. Nothing
      // is sent to the backend until the user actually sends a message.
      const idx = state.messages.findIndex((m) => m.entryId === fromEntryId);
      if (idx === -1) return {};
      const kept = state.messages.slice(0, idx + 1);
      // No-op if there's nothing below the branch point to crop.
      if (kept.length === state.messages.length) return {};
      return {
        branchFromEntryId: fromEntryId,
        branchPreviewBackup: state.messages,
        messages: kept,
      };
    }),
  cancelBranchPreview: () =>
    set((state) => ({
      // Esc: restore the pre-crop messages and drop the preview state. Pure
      // frontend — no backend branch was ever written.
      branchFromEntryId: null,
      branchPreviewBackup: null,
      messages: state.branchPreviewBackup ?? state.messages,
    })),
  commitBranch: () =>
    set(() => ({
      // The branch was committed server-side (leaf switched + label written)
      // and the prompt streamed onto the new branch. Drop the backup; the live
      // messages already reflect the new branch.
      branchFromEntryId: null,
      branchPreviewBackup: null,
    })),
}));

// --- Action type (exported for shim + consumers) -------------------------
export interface AppActions {
  // chat / streaming
  selectConversation: (projectId: string, conversationId: string, cwd?: string) => void;
  newTask: () => void;
  setMessages: (messages: ChatEntry[]) => void;
  addEntry: (entry: ChatEntry) => void;
  setContextTokens: (tokens: number | null) => void;
  startResponse: () => void;
  startAssistantContent: (contentIndex: number) => void;
  appendAssistantDelta: (contentIndex: number, delta: string) => void;
  endAssistantContent: (contentIndex: number, content?: string) => void;
  startThinking: (contentIndex: number) => void;
  appendThinkingDelta: (contentIndex: number, delta: string) => void;
  endThinking: (contentIndex: number, content?: string) => void;
  endAssistant: () => void;
  addToolCall: (entry: Extract<ChatEntry, { kind: "tool" }>) => void;
  addToolResult: (entry: Extract<ChatEntry, { kind: "tool-result" }>) => void;
  // cwd / touch counters
  setActiveCwd: (cwd: string) => void;
  touchConversation: () => void;
  touchProjects: () => void;
  // config / model
  setRuntimeConfig: (config: RuntimeConfig) => void;
  setSkills: (skills: SkillDto[]) => void;
  setModel: (model: ModelRef) => void;
  setThinkingLevel: (thinkingLevel: string) => void;
  // UI prefs / providers
  setUiPrefs: (patch: Partial<UiPrefs>) => void;
  addCustomProvider: (provider: CustomProvider) => void;
  removeCustomProvider: (id: string) => void;
  setProviderEnabled: (id: string, enabled: boolean) => void;
  // views / panels
  openSettings: () => void;
  closeSettings: () => void;
  openDataView: () => void;
  openChatView: () => void;
  toggleBranches: () => void;
  setBranchesOpen: (open: boolean) => void;
  // branching
  startBranchPreview: (fromEntryId: string) => void;
  cancelBranchPreview: () => void;
  commitBranch: () => void;
}

// --- Helpers -------------------------------------------------------------
function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function endStreamingContent(
  messages: ChatEntry[],
  kind: "assistant-markdown" | "thinking-message",
  contentIndex: number,
  content?: string,
): ChatEntry[] {
  const next = [...messages];
  const index = next.length - 1;
  const entry = next[index];
  if (entry?.kind === kind && entry.contentIndex === contentIndex && entry.streaming) {
    next[index] = {
      ...entry,
      text: content && content.length > entry.text.length ? content : entry.text,
      streaming: false,
    };
  }
  return next;
}

function normalizeRuntimeConfig(config: RuntimeConfig): RuntimeConfig {
  type RawModelRef = ModelRef & { model_id?: string };
  type RawModelSummary = ModelSummary & {
    context_window?: number;
    max_tokens?: number;
    thinking_levels?: string[];
  };
  const raw = config as RuntimeConfig & {
    default_model?: RawModelRef;
    defaultModel?: RawModelRef;
    models?: RawModelSummary[];
  };

  const defaultModel = normalizeModelRef(
    raw.defaultModel ?? raw.default_model ?? parseDefaultModel(config.agent),
  );
  const models = (raw.models ?? []).map((rawModel) => {
    const model = rawModel as RawModelSummary;
    return {
      ...model,
      contextWindow: model.contextWindow ?? model.context_window ?? 0,
      maxTokens: model.maxTokens ?? model.max_tokens ?? 0,
      thinkingLevels: model.thinkingLevels ?? model.thinking_levels ?? ["off"],
    };
  });
  const ensuredModels = ensureModelSummary(models, defaultModel ?? DEFAULT_MODEL);

  const homeDir = raw.homeDir ?? (raw as RuntimeConfig & { home_dir?: string | null }).home_dir;

  return {
    ...config,
    defaultModel: defaultModel ?? null,
    models: ensuredModels,
    homeDir: homeDir ?? null,
  };
}

function normalizeModelRef(ref?: (ModelRef & { model_id?: string }) | null): ModelRef | undefined {
  if (!ref) return undefined;
  const modelId = ref.modelId ?? ref.model_id;
  if (!ref.provider || !modelId) return undefined;
  return { provider: ref.provider, modelId };
}

function ensureModelSummary(models: ModelSummary[], ref: ModelRef) {
  if (models.some((m) => m.provider === ref.provider && m.id === ref.modelId)) {
    return models;
  }
  if (ref.provider === DEFAULT_MODEL.provider && ref.modelId === DEFAULT_MODEL.modelId) {
    return [...models, DEFAULT_MODEL_SUMMARY];
  }
  return [
    ...models,
    {
      ...DEFAULT_MODEL_SUMMARY,
      id: ref.modelId,
      name: ref.modelId,
      provider: ref.provider,
    },
  ];
}

/** The `agent` subtree of ~/.flown/config.json is opaque (`unknown`) on the
 *  wire type. We only need to read `agent.default.model` ("provider/id"), so
 *  narrow it locally here. */
function parseDefaultModel(agent: unknown): ModelRef | undefined {
  const raw = (agent as { default?: { model?: string } } | null | undefined)?.default?.model;
  if (!raw) return undefined;
  const [provider, modelId] = raw.split("/");
  if (!provider || !modelId) return undefined;
  return { provider, modelId };
}

/** Test helper: reset the store to a fresh initial state (and clear the delta
 *  buffer / pending rAF). Zustand stores are module singletons, so tests must
 *  call this in `beforeEach` to avoid state leaking between cases. Actions are
 *  stable and need no reset, so only the data fields are overwritten. */
export function resetAppStore() {
  if (rafHandle !== null) {
    cancelAnimationFrame(rafHandle);
    rafHandle = null;
  }
  getBuffer().clear();
  useAppStore.setState(makeInitialState());
}
