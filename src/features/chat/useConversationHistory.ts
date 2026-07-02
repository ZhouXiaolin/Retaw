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
        {
          id: uid(),
          kind: "user-message",
          text: msg.text,
          createdAt: Date.now(),
          entryId: msg.entryId,
        },
      ];
    case "assistant": {
      const entries: ChatEntry[] = [];
      if (msg.thinking) {
        entries.push({
          id: uid(),
          kind: "thinking-message",
          text: msg.thinking,
          createdAt: Date.now(),
          entryId: msg.entryId,
        });
      }
      // Only emit an assistant-markdown row when there's actual text. The
      // backend marks an assistant message with an empty `text` when its
      // content is only thinking + tool calls (no text block); pushing an empty
      // markdown row here rendered a stray teal-dot row (with copy/fork
      // buttons, since it's non-streaming) between the thinking block and the
      // tool call. This mirrors the backend's `push_assistant` guard, which
      // only emits an assistant row when text/thinking is non-empty.
      if (msg.text) {
        entries.push({
          id: uid(),
          kind: "assistant-markdown",
          text: msg.text,
          createdAt: Date.now(),
          entryId: msg.entryId,
        });
      }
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
  // Track the last conversation (and the touch counter value at fetch time) so
  // we don't refetch on unrelated re-renders (e.g. streaming deltas touching
  // `state.messages`).
  const loadedRef = useRef<string | null>(null);
  // Guard against a stale fetch clobbering a newer selection: only apply a
  // result if the active conversation hasn't moved on by the time it resolves.
  const activeRef = useRef<string | null>(null);
  // `state.config` is stable after first load, but reading it inside the
  // effect closure would flag exhaustive-deps. Mirror it into a ref (the same
  // stable-ref escape hatch used by loadedRef/activeRef) so the effect reads
  // the latest value without listing `state.config` as a dependency.
  const configRef = useRef(state.config);
  configRef.current = state.config;

  const { projectId, conversationId, conversationTouchedAt } = state;

  useEffect(() => {
    if (!projectId || !conversationId) {
      loadedRef.current = null;
      activeRef.current = null;
      return;
    }
    // Re-fetch when the conversation changes OR when its server-side data may
    // have changed (e.g. a branch was switched in the same conversation — the
    // active leaf moved, so the cropped history is now different). Key on the
    // touch counter so a branch switch forces a refresh.
    const key = `${projectId}:${conversationId}:${conversationTouchedAt}`;
    if (loadedRef.current === key) return;
    loadedRef.current = key;
    activeRef.current = key;

    let cancelled = false;
    api
      .getConversationHistory(projectId, conversationId)
      .then((res) => {
        if (cancelled || activeRef.current !== key) return;
        const homeDir = configRef.current?.homeDir;
        const entries = res.messages.flatMap((m) => historyRowToEntries(m, homeDir));
        dispatch({ type: "set_messages", messages: entries });
        // Surface the backend's context-token estimate so the status-line
        // context chip reflects real usage (and auto-compact pressure).
        dispatch({ type: "set_context_tokens", tokens: res.contextTokens ?? null });
      })
      .catch((e) => {
        if (cancelled) console.warn("load conversation history failed", e);
      });

    return () => {
      cancelled = true;
    };
  }, [projectId, conversationId, conversationTouchedAt, dispatch]);
}
