import { describe, expect, it } from "vitest";
import { historyRowToEntries } from "../features/chat/useConversationHistory";
import type { HistoryMessageDto } from "../lib/api";

describe("historyRowToEntries", () => {
  it("maps a user row to a single user-message entry", () => {
    const msg: HistoryMessageDto = { role: "user", text: "hello" };
    const entries = historyRowToEntries(msg);
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe("user-message");
    expect(entries[0].text).toBe("hello");
  });

  it("emits thinking then assistant markdown when an assistant row has both", () => {
    const msg: HistoryMessageDto = {
      role: "assistant",
      text: "answer",
      thinking: "reasoning",
    };
    const entries = historyRowToEntries(msg);
    expect(entries.map((e) => e.kind)).toEqual([
      "thinking-message",
      "assistant-markdown",
    ]);
    expect(entries[0].text).toBe("reasoning");
    expect(entries[1].text).toBe("answer");
  });

  it("does not emit an (empty) assistant-markdown row for a thinking-only assistant message", () => {
    // The backend marks an assistant message with empty `text` when its content
    // is only thinking + tool calls (no text block). Such a row must map to a
    // single thinking entry — emitting an empty markdown row would render a
    // stray teal-dot placeholder (with copy/fork buttons) between the thinking
    // block and the following tool call.
    const msg: HistoryMessageDto = {
      role: "assistant",
      text: "",
      thinking: "deciding to call a tool",
    };
    const entries = historyRowToEntries(msg);
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe("thinking-message");
  });

  it("maps a toolCall row to a tool entry that normalizes the tool name", () => {
    const msg: HistoryMessageDto = {
      role: "toolCall",
      toolCallId: "tc1",
      toolName: "Bash",
      input: { command: "ls", cwd: "/tmp" },
    };
    const entries = historyRowToEntries(msg, null);
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry.kind).toBe("tool");
    if (entry.kind === "tool") {
      expect(entry.toolName).toBe("bash"); // normalized to lowercase
      expect(entry.toolCallId).toBe("tc1");
      expect(entry.title).toContain("ls");
    }
  });

  it("maps a toolResult row preserving error flag and output", () => {
    const msg: HistoryMessageDto = {
      role: "toolResult",
      toolCallId: "tc1",
      toolName: "Bash",
      isError: true,
      output: "boom",
    };
    const entries = historyRowToEntries(msg);
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry.kind).toBe("tool-result");
    if (entry.kind === "tool-result") {
      expect(entry.isError).toBe(true);
      expect(entry.text).toBe("boom");
      expect(entry.toolCallId).toBe("tc1");
    }
  });
});
