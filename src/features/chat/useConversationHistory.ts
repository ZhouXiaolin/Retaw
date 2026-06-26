// Loads the persisted transcript for the active conversation whenever it
// changes, mapping the backend's history rows into the same `ChatEntry` shape
// the live stream produces (reusing the shared tool formatting helpers so live
// and historical tool rows render identically).
import { useEffect, useRef } from "react";
import { api, type HistoryMessageDto } from "../../lib/api";
import { useApp, type ChatEntry } from "../../store/app";
import {
  toolCallEntryFromHistory,
  toolResultEntryFromHistory,
} from "./toolFormatting";

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Map one history row to one or more chat entries. */
export function historyRowToEntries(
  msg: HistoryMessageDto,
  homeDir?: string | null,
): ChatEntry[] {
  switch (msg.role) {
    case "user":
      return [
        { id: uid(), kind: "user-message", text: msg.text, createdAt: Date.now() },
      ];
    case "assistant": {
      const entries: ChatEntry[] = [];
      if (msg.thinking) {
        entries.push({
          id: uid(),
          kind: "thinking-message",
          text: msg.thinking,
          createdAt: Date.now(),
        });
      }
      entries.push({
        id: uid(),
        kind: "assistant-markdown",
        text: msg.text,
        createdAt: Date.now(),
      });
      return entries;
    }
    case "toolCall":
      return [toolCallEntryFromHistory(msg, homeDir, uid())];
    case "toolResult":
      return [toolResultEntryFromHistory(msg, uid())];
    default:
      return [];
  }
}

export function useConversationHistory() {
  const { state, dispatch } = useApp();
  // Track the last conversation we fetched so we don't refetch on unrelated
  // re-renders (e.g. streaming deltas touching `state.messages`).
  const loadedRef = useRef<string | null>(null);
  // Guard against a stale fetch clobbering a newer selection: only apply a
  // result if the active conversation hasn't moved on by the time it resolves.
  const activeRef = useRef<string | null>(null);

  const { projectId, conversationId } = state;

  useEffect(() => {
    if (!projectId || !conversationId) {
      loadedRef.current = null;
      activeRef.current = null;
      return;
    }
    const key = `${projectId}:${conversationId}`;
    if (loadedRef.current === key) return;
    loadedRef.current = key;
    activeRef.current = key;

    let cancelled = false;
    api
      .getConversationHistory(projectId, conversationId)
      .then((res) => {
        if (cancelled || activeRef.current !== key) return;
        const homeDir = state.config?.homeDir;
        const entries = res.messages.flatMap((m) => historyRowToEntries(m, homeDir));
        dispatch({ type: "set_messages", messages: entries });
      })
      .catch((e) => {
        if (!cancelled) console.warn("load conversation history failed", e);
      });

    return () => {
      cancelled = true;
    };
    // `state.config` is stable after first load; intentionally not a dep.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, conversationId, dispatch]);
}
