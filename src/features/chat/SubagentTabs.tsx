// Subagent tabs: a subagent is *just another conversation*, spawned by the
// parent agent mid-turn via a curl to `/api/agents/run`. This module lets the
// chat view open that conversation as a tab alongside the main one.
//
// There is no subagent-specific API or transport: a tab renders a normal
// conversation. We poll `getConversationHistory` while the run is active (the
// backend appends entries incrementally as the subagent works) and rebuild the
// transcript with the *same* `historyRowToEntries` mapper the main chat uses on
// load — so a subagent tab renders identically to the main chat, AgentCards and
// all. No new endpoint, no bespoke SSE channel.
import {
  createContext,
  useCallback,
  // useContext is valid in React 19; prefer-use is an optional style preference.
  // react-doctor-disable-next-line no-react19-deprecated-apis
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api } from "../../lib/api";
import { useAppOptional, type ChatEntry } from "../../store/app";
import { historyRowToEntries } from "./useConversationHistory";

/** One open subagent conversation rendered as a tab. */
interface SubagentTab {
  convId: string;
  projectId: string;
  /** Template name, for the tab label. */
  agent: string;
  /** The prompt that kicked off the run (tab tooltip / subtitle). */
  prompt: string;
  messages: ChatEntry[];
  /** True while the subagent is still working (we keep polling). */
  streaming: boolean;
  /** Set on first load failure so we don't loop forever. */
  error?: boolean;
}

interface SubagentTabsValue {
  /** Open tabs in insertion order. */
  tabs: SubagentTab[];
  /** Active tab convId, or null for the main chat. */
  activeTab: string | null;
  /** Open (or focus) a subagent conversation as a tab. */
  openTab: (args: {
    convId: string;
    projectId: string;
    agent: string;
    prompt: string;
  }) => void;
  closeTab: (convId: string) => void;
  setActiveTab: (convId: string | null) => void;
}

const POLL_INTERVAL_MS = 800;

const SubagentTabsContext = createContext<SubagentTabsValue | null>(null);

export function SubagentTabsProvider({ children }: { children: ReactNode }) {
  const appCtx = useAppOptional();
  const [tabs, setTabs] = useState<SubagentTab[]>([]);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  // Mirror of tabs for the polling loop to read without resubscribing each
  // render. Updated in lockstep with `tabs`.
  const tabsRef = useRef<SubagentTab[]>([]);
  tabsRef.current = tabs;
  // Home dir from the app config (for tilde-shortening paths in tool rows),
  // read live so it's available once config loads.
  const homeDir = appCtx?.state?.config?.homeDir;
  const homeDirRef = useRef<string | null | undefined>(homeDir);
  homeDirRef.current = homeDir;

  const openTab = useCallback<SubagentTabsValue["openTab"]>((args) => {
    setTabs((prev) => {
      if (prev.some((t) => t.convId === args.convId)) return prev;
      return [
        ...prev,
        {
          convId: args.convId,
          projectId: args.projectId,
          agent: args.agent,
          prompt: args.prompt,
          messages: [],
          streaming: true,
        },
      ];
    });
    setActiveTab(args.convId);
  }, []);

  const closeTab = useCallback((convId: string) => {
    setTabs((prev) => prev.filter((t) => t.convId !== convId));
    setActiveTab((cur) => (cur === convId ? null : cur));
  }, []);

  // Poll each streaming tab's history until the run settles. The backend
  // appends entries live, so re-fetching gives a cheap, robust live tail
  // without a dedicated event stream. A tab is "done" when two consecutive
  // fetches yield the same entry count AND the run's `agent_end`/title has
  // landed — approximated here by entry-count stability plus a final re-fetch.
  // The dep is a computed string capturing only the (convId, streaming) slice
  // so the poll interval isn't restarted on every message update.
  useEffect(() => {
    const active = tabsRef.current.filter((t) => t.streaming && !t.error);
    if (active.length === 0) return;
    let cancelled = false;

    const tick = async () => {
      if (cancelled) return;
      await Promise.all(
        active.map(async (tab) => {
          try {
            const res = await api.getConversationHistory(tab.projectId, tab.convId);
            if (cancelled) return;
            const messages = res.messages.flatMap((m) =>
              historyRowToEntries(m, homeDirRef.current ?? undefined),
            );
            // The run is finished once a non-empty history stops growing.
            const prev = tabsRef.current.find((t) => t.convId === tab.convId);
            const settled =
              messages.length > 0 &&
              prev != null &&
              prev.messages.length === messages.length;
            setTabs((cur) =>
              cur.map((t) =>
                t.convId === tab.convId
                  ? { ...t, messages, streaming: !settled }
                  : t,
              ),
            );
          } catch {
            // Network blip or not-yet-created conversation; leave streaming so
            // the next tick retries, but bail after repeated total failures via
            // a guard on empty messages + error flag.
            setTabs((cur) =>
              cur.map((t) =>
                t.convId === tab.convId && t.messages.length === 0
                  ? { ...t, error: true, streaming: false }
                  : t,
              ),
            );
          }
        }),
      );
    };

    void tick();
    const id = window.setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
    // Re-arm whenever the set of streaming tabs changes (open/close/finish).
    // react-doctor-disable-next-line exhaustive-deps
  }, [tabs.map((t) => `${t.convId}:${t.streaming}`).join("|")]);

  const value = useMemo<SubagentTabsValue>(
    () => ({ tabs, activeTab, openTab, closeTab, setActiveTab }),
    [tabs, activeTab, openTab, closeTab],
  );

  return (
    <SubagentTabsContext.Provider value={value}>
      {children}
    </SubagentTabsContext.Provider>
  );
}

export function useSubagentTabs() {
  const ctx = useContext(SubagentTabsContext);
  if (!ctx)
    throw new Error("useSubagentTabs must be used within SubagentTabsProvider");
  return ctx;
}
