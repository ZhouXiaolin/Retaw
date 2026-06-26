// Lightweight app state: current selection (project/conversation) + the chat
// messages for the active conversation. Kept minimal — enough to wire the
// sidebar, promptbox, and chat view together.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";
import { api, type ModelRef, type ModelSummary, type RuntimeConfig, type SkillDto } from "../lib/api";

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
}

export type ChatEntry =
  | (BaseEntry & { kind: "user-message" | "assistant-markdown" | "thinking-message" | "error-message" | "system-message" })
  | (BaseEntry & { kind: "tool"; toolCallId: string; toolName: string; title: string; body?: string; input?: unknown })
  | (BaseEntry & { kind: "tool-result"; toolCallId: string; toolName: string; isError: boolean; details?: unknown });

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

interface AppState {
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
  /** Whether the Settings overlay is open. */
  settingsOpen: boolean;
}

type Action =
  | { type: "select_conversation"; projectId: string; conversationId: string; cwd?: string }
  | { type: "new_task" }
  | { type: "set_messages"; messages: ChatEntry[] }
  | { type: "add_entry"; entry: ChatEntry }
  | { type: "start_response" }
  | { type: "start_assistant_content"; contentIndex: number }
  | { type: "append_assistant_delta"; contentIndex: number; delta: string }
  | { type: "end_assistant_content"; contentIndex: number; content?: string }
  | { type: "start_thinking"; contentIndex: number }
  | { type: "append_thinking_delta"; contentIndex: number; delta: string }
  | { type: "end_thinking"; contentIndex: number; content?: string }
  | { type: "end_assistant" }
  | { type: "touch_conversation" }
  | { type: "touch_projects" }
  | { type: "add_tool_call"; entry: Extract<ChatEntry, { kind: "tool" }> }
  | { type: "add_tool_result"; entry: Extract<ChatEntry, { kind: "tool-result" }> }
  | { type: "set_runtime_config"; config: RuntimeConfig }
  | { type: "set_skills"; skills: SkillDto[] }
  | { type: "set_model"; model: ModelRef }
  | { type: "set_thinking_level"; thinkingLevel: string }
  | { type: "set_active_cwd"; cwd: string }
  | { type: "set_ui_prefs"; patch: Partial<UiPrefs> }
  | { type: "add_custom_provider"; provider: CustomProvider }
  | { type: "remove_custom_provider"; id: string }
  | { type: "set_provider_enabled"; id: string; enabled: boolean }
  | { type: "open_settings" }
  | { type: "close_settings" };

type DispatchAction = Action | StreamingDeltaAction;

type StreamingDeltaAction =
  | { type: "append_assistant_delta"; contentIndex: number; delta: string }
  | { type: "append_thinking_delta"; contentIndex: number; delta: string };

const initialState: AppState = {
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
  settingsOpen: false,
};

function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "select_conversation":
      return {
        ...state,
        projectId: action.projectId,
        conversationId: action.conversationId,
        activeCwd: action.cwd ?? state.activeCwd,
        messages: [],
        streaming: false,
      };
    case "new_task":
      // Start a fresh, not-yet-persisted conversation: drop the current
      // selection/messages but keep the working directory so the prompt box
      // stays docked and the first prompt can create the conversation lazily.
      return {
        ...state,
        projectId: null,
        conversationId: null,
        messages: [],
        streaming: false,
      };
    case "set_messages":
      return { ...state, messages: action.messages };
    case "add_entry":
      return { ...state, messages: [...state.messages, action.entry] };
    case "start_response":
      return { ...state, streaming: true };
    case "start_assistant_content": {
      const messages = [...state.messages];
      const entry = messages[messages.length - 1];
      if (entry?.kind === "assistant-markdown" && entry.contentIndex === action.contentIndex) {
        messages[messages.length - 1] = { ...entry, streaming: true };
      } else {
        messages.push({
          id: uid(),
          kind: "assistant-markdown",
          text: "",
          createdAt: Date.now(),
          contentIndex: action.contentIndex,
          streaming: true,
        });
      }
      return { ...state, streaming: true, messages };
    }
    case "append_assistant_delta": {
      const messages = [...state.messages];
      const index = messages.length - 1;
      const entry = messages[index];
      if (
        entry?.kind === "assistant-markdown" &&
        entry.contentIndex === action.contentIndex &&
        Boolean(entry.streaming)
      ) {
        messages[index] = { ...entry, text: entry.text + action.delta };
      } else {
        messages.push({
          id: uid(),
          kind: "assistant-markdown",
          text: action.delta,
          createdAt: Date.now(),
          contentIndex: action.contentIndex,
          streaming: true,
        });
      }
      return { ...state, streaming: true, messages };
    }
    case "end_assistant_content":
      return endStreamingContent(state, "assistant-markdown", action.contentIndex, action.content);
    case "start_thinking": {
      const messages = [...state.messages];
      const entry = messages[messages.length - 1];
      if (entry?.kind === "thinking-message" && entry.contentIndex === action.contentIndex) {
        messages[messages.length - 1] = { ...entry, streaming: true };
      } else {
        messages.push({
          id: uid(),
          kind: "thinking-message",
          text: "",
          createdAt: Date.now(),
          contentIndex: action.contentIndex,
          streaming: true,
        });
      }
      return { ...state, streaming: true, messages };
    }
    case "append_thinking_delta": {
      const messages = [...state.messages];
      const index = messages.length - 1;
      const entry = messages[index];
      if (
        entry?.kind === "thinking-message" &&
        entry.contentIndex === action.contentIndex &&
        Boolean(entry.streaming)
      ) {
        messages[index] = { ...entry, text: entry.text + action.delta };
      } else {
        messages.push({
          id: uid(),
          kind: "thinking-message",
          text: action.delta,
          createdAt: Date.now(),
          contentIndex: action.contentIndex,
          streaming: true,
        });
      }
      return { ...state, streaming: true, messages };
    }
    case "end_thinking":
      return endStreamingContent(state, "thinking-message", action.contentIndex, action.content);

    case "add_tool_call":
      return { ...state, messages: [...state.messages, action.entry] };
    case "add_tool_result":
      return { ...state, messages: [...state.messages, action.entry] };
    case "end_assistant": {
      const messages = state.messages.map((m) =>
        m.streaming ? { ...m, streaming: false } : m,
      );
      return { ...state, streaming: false, messages };
    }
    case "touch_conversation":
      return { ...state, conversationTouchedAt: state.conversationTouchedAt + 1 };
    case "touch_projects":
      return { ...state, projectTouchedAt: state.projectTouchedAt + 1 };
    case "set_runtime_config": {
      const normalized = normalizeRuntimeConfig(action.config);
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
        ...state,
        config: normalized,
        models: normalized.models,
        model: { model, thinkingLevel },
      };
    }
    case "set_skills":
      return { ...state, skills: action.skills };
    case "set_model": {
      const summary = state.models.find(
        (m) => m.provider === action.model.provider && m.id === action.model.modelId,
      );
      const thinkingLevel = summary?.thinkingLevels.includes(state.model.thinkingLevel)
        ? state.model.thinkingLevel
        : (summary?.thinkingLevels.find((l) => l !== "off") ??
          summary?.thinkingLevels[0] ??
          state.model.thinkingLevel);
      return { ...state, model: { model: action.model, thinkingLevel } };
    }
    case "set_thinking_level":
      return { ...state, model: { ...state.model, thinkingLevel: action.thinkingLevel } };
    case "set_active_cwd":
      return { ...state, activeCwd: action.cwd };
    case "set_ui_prefs":
      return { ...state, ui: { ...state.ui, ...action.patch } };
    case "add_custom_provider":
      return { ...state, customProviders: [...state.customProviders, action.provider] };
    case "remove_custom_provider":
      return {
        ...state,
        customProviders: state.customProviders.filter((p) => p.id !== action.id),
      };
    case "set_provider_enabled":
      return {
        ...state,
        customProviders: state.customProviders.map((p) =>
          p.id === action.id ? { ...p, enabled: action.enabled } : p,
        ),
      };
    case "open_settings":
      return { ...state, settingsOpen: true };
    case "close_settings":
      return { ...state, settingsOpen: false };
    default:
      return state;
  }
}

interface Ctx {
  state: AppState;
  dispatch: React.Dispatch<DispatchAction>;
}

const AppCtx = createContext<Ctx | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, baseDispatch] = useReducer(reducer, initialState);
  const deltaBufferRef = useRef(new Map<string, StreamingDeltaAction>());
  const flushRef = useRef<number | null>(null);

  const flushStreamingDeltas = useCallback(() => {
    flushRef.current = null;
    const pending = Array.from(deltaBufferRef.current.values());
    deltaBufferRef.current.clear();
    for (const action of pending) {
      baseDispatch(action);
    }
  }, []);

  const dispatch = useCallback<React.Dispatch<DispatchAction>>(
    (action) => {
      if (action.type !== "append_assistant_delta" && action.type !== "append_thinking_delta") {
        if (flushRef.current !== null) {
          cancelAnimationFrame(flushRef.current);
          flushStreamingDeltas();
        }
        baseDispatch(action);
        return;
      }

      const key = `${action.type}:${action.contentIndex}`;
      const pending = deltaBufferRef.current.get(key);
      deltaBufferRef.current.set(
        key,
        pending ? { ...action, delta: pending.delta + action.delta } : action,
      );
      if (flushRef.current === null) {
        flushRef.current = requestAnimationFrame(flushStreamingDeltas);
      }
    },
    [flushStreamingDeltas],
  );

  useEffect(() => {
    let cancelled = false;
    api
      .config()
      .then((config) => {
        if (!cancelled) dispatch({ type: "set_runtime_config", config });
      })
      .catch((e) => console.warn("load config failed", e));
    return () => {
      cancelled = true;
    };
  }, [dispatch]);

  // Skills come from ~/.flown/skills (+ <cwd>/.claude/skills). Refetched when
  // the active cwd changes so project-local skills surface in the menu.
  useEffect(() => {
    let cancelled = false;
    api
      .skills(state.activeCwd ?? undefined)
      .then((skills) => {
        if (!cancelled) dispatch({ type: "set_skills", skills });
      })
      .catch((e) => console.warn("load skills failed", e));
    return () => {
      cancelled = true;
    };
  }, [dispatch, state.activeCwd]);

  // Apply the user's theme preference to <html data-theme>. "auto" follows
  // prefers-color-scheme and re-applies live when the OS theme changes; the
  // listener cleans up on theme change / unmount.
  useEffect(() => {
    const root = document.documentElement;
    const choice = state.ui.theme;

    if (choice !== "auto") {
      root.dataset.theme = choice;
      return;
    }

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      root.dataset.theme = media.matches ? "dark" : "light";
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [state.ui.theme]);

  useEffect(() => {
    return () => {
      if (flushRef.current !== null) cancelAnimationFrame(flushRef.current);
    };
  }, []);

  const value = useMemo(() => ({ state, dispatch }), [state, dispatch]);
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

export function useApp() {
  const ctx = useContext(AppCtx);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function endStreamingContent(
  state: AppState,
  kind: "assistant-markdown" | "thinking-message",
  contentIndex: number,
  content?: string,
): AppState {
  const messages = [...state.messages];
  const index = messages.length - 1;
  const entry = messages[index];
  if (entry?.kind === kind && entry.contentIndex === contentIndex && entry.streaming) {
    messages[index] = {
      ...entry,
      text: content && content.length > entry.text.length ? content : entry.text,
      streaming: false,
    };
  }
  return { ...state, streaming: true, messages };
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
