// useChat: send a prompt to the backend and fold the SSE stream into the
// shared app store. The stream is split into EntryKind-like transcript rows.
import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { api } from "../../lib/api";
import { streamPrompt, type SseEvent } from "../../lib/sse";
import { useApp } from "../../store/app";
import { toolCallEntry, toolResultEntry } from "./toolFormatting";

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export interface UseChatOptions {
  /** Invoked when the user sends a prompt before any working directory is
   *  chosen (the empty state). The host typically opens the directory picker. */
  onNeedDirectory?: () => void;
}

export function useChat(options: UseChatOptions = {}) {
  const { state, dispatch } = useApp();
  const { t } = useTranslation();
  const abortRef = useRef<AbortController | null>(null);

  // Keep the latest callback in a ref so `send`'s identity stays stable and
  // doesn't bust consumers that memoize on it.
  const onNeedDirectoryRef = useRef(options.onNeedDirectory);
  onNeedDirectoryRef.current = options.onNeedDirectory;

  // Track the conversation the UI is currently viewing. While a background
  // stream (from a different conversation) keeps running, its deltas must NOT
  // be written into the active view — they're persisted server-side and
  // reloaded on switch-back. `dispatch` writes to a single global message
  // list, so we gate message-mutating actions on this check.
  const activeConvRef = useRef<{ projectId: string | null; conversationId: string | null }>({
    projectId: state.projectId,
    conversationId: state.conversationId,
  });
  activeConvRef.current = { projectId: state.projectId, conversationId: state.conversationId };

  const send = useCallback(
    async (text: string) => {
      // No working directory yet (empty state): refuse to send and surface a
      // request to pick a folder. The PromptBox/AppShell layer listens for
      // this and opens the directory picker rather than starting a chat.
      if (!state.activeCwd) {
        onNeedDirectoryRef.current?.();
        return;
      }

      // Ensure there's an active conversation in the selected working directory.
      let { projectId, conversationId } = state;
      if (!projectId) {
        const project = await api.ensureProject(state.activeCwd);
        projectId = project.id;
        dispatch({ type: "set_active_cwd", cwd: project.cwd });
        // A brand-new project was just written to projects.json — nudge the
        // sidebar to re-fetch so it appears without a manual refresh.
        dispatch({ type: "touch_projects" });
      }
      if (!conversationId) {
        const conv = await api.createConversation(projectId);
        conversationId = conv.id;
        dispatch({
          type: "select_conversation",
          projectId,
          conversationId,
          cwd: conv.cwd,
        });
      }

      // Branch preview commit: if the user clicked "branch from here", the chat
      // was temporarily cropped to `branchFromEntryId`. The first message they
      // now send commits the branch — we switch the active leaf server-side
      // (to the fork point), then stream onto the new branch, where the new
      // message becomes the branch's first node. We do NOT pass a label: at
      // this moment the new message entry doesn't exist yet (it's created
      // server-side during the turn), so any label could only be bound to the
      // fork point — which would then echo the new message's text in the
      // branch tree (e.g. both the fork and the new message read "什么鬼").
      // The branch tree already shows each node's own message content first,
      // so the new branch is naturally represented by its first message.
      // Slash commands don't make a usable branch, so they cancel the preview.
      const branchFromEntryId = state.branchFromEntryId;
      const isSlashCommand = text.trimStart().startsWith("/");
      if (branchFromEntryId && isSlashCommand) {
        dispatch({ type: "cancel_branch_preview" });
      }
      if (branchFromEntryId && !isSlashCommand) {
        try {
          await api.setLeaf(projectId, conversationId, {
            leafId: branchFromEntryId,
          });
        } catch (err) {
          // The branch switch failed (e.g. conversation busy): bail out without
          // streaming so the message isn't sent on the wrong branch. Restore
          // the main view; the user can retry once the branch commits.
          console.warn("commit branch failed", err);
          dispatch({ type: "cancel_branch_preview" });
          dispatch({ type: "end_assistant" });
          return;
        }
      }

      // 1. Put the user's prompt on screen immediately — except for slash
      // commands, which are dispatched by the backend and shouldn't appear as
      // a user bubble (their result surfaces as a system row instead).
      if (!isSlashCommand) {
        dispatch({ type: "add_entry", entry: { id: uid(), kind: "user-message", text } });
      }

      // 2. Mark the response as streaming. Content rows are appended when their
      // first SSE delta arrives, preserving the server's event order.
      dispatch({ type: "start_response" });

      // 3. Stream SSE events and map each event to its transcript EntryKind.
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      // The conversation this stream belongs to. Deltas are only applied while
      // the UI is still viewing it; if the user switches away mid-stream the
      // background harness keeps running and persists, but we stop mutating the
      // (now different) active view — it'll be reloaded on switch-back.
      const streamConvId = conversationId;
      const isActive = () => activeConvRef.current.conversationId === streamConvId;

      const onEvent = (e: SseEvent) => {
        // Always-apply control events first (they toggle streaming flags /
        // counters and are safe regardless of which conversation is shown).
        if (e.type === "agent_end") {
          dispatch({ type: "end_assistant" });
          // The backend derives the session title after the first turn;
          // nudge the sidebar to re-fetch so the new title shows up.
          dispatch({ type: "touch_conversation" });
          return;
        }
        // Message-mutating events only apply to the active view.
        if (!isActive()) return;
        switch (e.type) {
          case "text_start":
            dispatch({ type: "start_assistant_content", contentIndex: e.contentIndex });
            break;
          case "text_delta":
            dispatch({ type: "append_assistant_delta", contentIndex: e.contentIndex, delta: e.delta });
            break;
          case "text_end":
            dispatch({ type: "end_assistant_content", contentIndex: e.contentIndex, content: e.content });
            break;
          case "thinking_start":
            dispatch({ type: "start_thinking", contentIndex: e.contentIndex });
            break;
          case "thinking_delta":
            dispatch({ type: "append_thinking_delta", contentIndex: e.contentIndex, delta: e.delta });
            break;
          case "thinking_end":
            dispatch({ type: "end_thinking", contentIndex: e.contentIndex, content: e.content });
            break;
          case "tool_call_start":
          case "tool_call_delta":
          case "tool_call_end":
            break;
          case "tool_call":
            dispatch({ type: "add_tool_call", entry: toolCallEntry(e, state.config?.homeDir) });
            break;
          case "tool_result":
            dispatch({ type: "add_tool_result", entry: toolResultEntry(e) });
            break;
          case "compaction_start":
            dispatch({
              type: "add_entry",
              entry: { id: uid(), kind: "system-message", text: t("compaction.starting") },
            });
            break;
          case "compaction_done": {
            const note =
              e.tokensBefore > 0
                ? `${t("compaction.done")} (${e.tokensBefore.toLocaleString()})`
                : t("compaction.done");
            dispatch({
              type: "add_entry",
              entry: { id: uid(), kind: "system-message", text: note },
            });
            break;
          }
          case "error":
            dispatch({
              type: "add_entry",
              entry: { id: uid(), kind: "error-message", text: e.message },
            });
            dispatch({ type: "end_assistant" });
            break;
          default:
            break;
        }
      };

      try {
        await streamPrompt(
          projectId,
          conversationId,
          {
            text,
            model: state.model.model,
            thinkingLevel: state.model.thinkingLevel,
          },
          onEvent,
          ctrl.signal,
        );
      } catch (err) {
        if (!ctrl.signal.aborted && isActive()) {
          dispatch({
            type: "add_entry",
            entry: { id: uid(), kind: "error-message", text: String(err) },
          });
        }
        dispatch({ type: "end_assistant" });
      } finally {
        // Whether the branch committed cleanly (agent_end), errored, or was
        // aborted — clear any pending branch-preview backup so it can't later
        // restore over the new branch's messages. No-op when not previewing.
        if (branchFromEntryId && !isSlashCommand) {
          dispatch({ type: "commit_branch" });
        }
        abortRef.current = null;
      }
    },
    [state, dispatch, t],
  );

  const stop = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    if (state.projectId && state.conversationId) {
      void api.abort(state.projectId, state.conversationId).catch(() => {});
    }
    dispatch({ type: "end_assistant" });
  }, [state.projectId, state.conversationId, dispatch]);

  return { send, stop };
}
