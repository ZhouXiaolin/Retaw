import { memo, useEffect, useMemo, useRef } from "react";
import { Markdown } from "../../components/Markdown";
import type { ChatEntry } from "../../store/app";
import { DiffView } from "./DiffView";

export const MessageItem = memo(function MessageItem({ entry }: { entry: ChatEntry }) {
  return (
    <div className="chat-entry-grid w-full">
      <EntryDot kind={entry.kind} />
      <div className="min-w-0 pb-4">
        <EntryBody entry={entry} />
      </div>
    </div>
  );
}, areEntriesEqual);

function areEntriesEqual(prev: { entry: ChatEntry }, next: { entry: ChatEntry }) {
  const a = prev.entry;
  const b = next.entry;
  if (a === b) return true;
  if (a.id !== b.id || a.kind !== b.kind || a.text !== b.text || a.streaming !== b.streaming) {
    return false;
  }

  if (a.kind === "tool" && b.kind === "tool") {
    return a.toolName === b.toolName && a.title === b.title && a.body === b.body && a.input === b.input;
  }
  if (a.kind === "tool-result" && b.kind === "tool-result") {
    return (
      a.toolName === b.toolName &&
      a.isError === b.isError &&
      a.details === b.details &&
      a.toolCallId === b.toolCallId
    );
  }
  return a.contentIndex === b.contentIndex;
}

function EntryDot({ kind }: { kind: ChatEntry["kind"] }) {
  return (
    <div className="flex h-[1.625rem] items-center justify-center" aria-hidden>
      <span className={`h-2 w-2 rounded-full ${dotClass(kind)}`} />
    </div>
  );
}

function EntryBody({ entry }: { entry: ChatEntry }) {
  switch (entry.kind) {
    case "user-message":
    case "assistant-markdown":
      return entry.text ? (
        <Markdown streaming={entry.streaming}>{entry.text}</Markdown>
      ) : (
        <EmptyStreaming />
      );
    case "thinking-message":
      return <ThinkingMessage text={entry.text} />;
    case "tool":
      return <ToolCallEntry entry={entry} />;
    case "tool-result":
      return <ToolResultEntry entry={entry} />;
    case "error-message":
      return (
        <div className="rounded-[var(--radius-md)] border border-[color-mix(in_srgb,var(--color-error)_35%,var(--color-hairline))] bg-[color-mix(in_srgb,var(--color-error)_8%,var(--color-canvas))] px-3 py-2 text-[14px] leading-relaxed text-[var(--color-error)]">
          {entry.text}
        </div>
      );
    case "system-message":
      return (
        <div className="text-[13px] leading-relaxed text-[var(--color-muted)]">
          <Markdown>{entry.text}</Markdown>
        </div>
      );
  }
}

function ThinkingMessage({ text }: { text: string }) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<number | null>(null);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || frameRef.current !== null) return;

    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      scroller.scrollTop = scroller.scrollHeight;
    });

    return () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [text]);

  return (
    <div
      ref={scrollerRef}
      className="max-h-[calc(1.55em*5+1rem)] overflow-y-auto rounded-[var(--radius-md)] border border-[var(--color-hairline-soft)] bg-[var(--color-surface-soft)] px-3 py-2 text-[13px] italic leading-relaxed text-[var(--color-muted-soft)]"
    >
      <p className="whitespace-pre-wrap">{text || "…"}</p>
    </div>
  );
}

function ToolCallEntry({ entry }: { entry: Extract<ChatEntry, { kind: "tool" }> }) {
  const header = useMemo(() => formatToolCall(entry), [entry]);

  if (entry.toolName === "write" && entry.body) {
    return (
      <div className="space-y-2">
        <ToolHeader entry={entry}>{header}</ToolHeader>
        <div className="max-h-[calc(1.55em*5+1rem)] overflow-auto">
          <Markdown>{entry.body}</Markdown>
        </div>
      </div>
    );
  }

  return <ToolHeader entry={entry}>{header}</ToolHeader>;
}

function ToolHeader({
  entry,
  children,
}: {
  entry: Extract<ChatEntry, { kind: "tool" }>;
  children: string;
}) {
  return (
    <div className={`font-mono text-[13px] leading-relaxed ${toolTextClass(entry.toolName)}`}>
      {children}
    </div>
  );
}

function ToolResultEntry({ entry }: { entry: Extract<ChatEntry, { kind: "tool-result" }> }) {
  const diff = useMemo(() => {
    if (entry.toolName !== "edit" || entry.isError) return null;
    return detailsString(entry.details, "diff") ?? detailsString(entry.details, "patch");
  }, [entry.details, entry.isError, entry.toolName]);

  if (diff) return <DiffView diff={diff} showLineNumbers={false} />;

  return <ToolResultBlock entry={entry} />;
}

function ToolResultBlock({ entry }: { entry: Extract<ChatEntry, { kind: "tool-result" }> }) {
  return (
    <pre
      className={`max-h-[calc(1.55em*5+1rem)] overflow-auto whitespace-pre-wrap rounded-[var(--radius-md)] border px-3 py-2 font-mono text-[12px] italic leading-relaxed ${
        entry.isError
          ? "border-[color-mix(in_srgb,var(--color-error)_35%,var(--color-hairline))] bg-[color-mix(in_srgb,var(--color-error)_8%,var(--color-canvas))] text-[var(--color-error)]"
          : "border-[var(--color-hairline-soft)] bg-[var(--color-surface-soft)] text-[var(--color-muted-soft)]"
      }`}
    >
      {entry.text || (entry.isError ? "Error" : "Done")}
    </pre>
  );
}

function detailsString(details: unknown, key: string) {
  if (!details || typeof details !== "object" || Array.isArray(details)) return null;
  const value = (details as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value : null;
}

function EmptyStreaming() {
  return <p className="text-[13px] text-[var(--color-muted-soft)]">…</p>;
}

function formatToolCall(entry: Extract<ChatEntry, { kind: "tool" }>) {
  const name = canonicalToolName(entry.toolName);
  if (entry.toolName === "bash") return `Bash(${entry.title})`;
  if (entry.toolName === "read") return `Read(${entry.title})`;
  if (entry.toolName === "write") return `Write(${entry.title})`;
  if (entry.toolName === "edit") return `Edit(${entry.title})`;
  return `Tool(${entry.toolName || name})`;
}

function canonicalToolName(name: string) {
  return name ? `${name[0].toUpperCase()}${name.slice(1)}` : "Tool";
}

function dotClass(kind: ChatEntry["kind"]) {
  switch (kind) {
    case "user-message":
      return "bg-[var(--color-primary)]";
    case "assistant-markdown":
      return "bg-[var(--color-accent-teal)]";
    case "thinking-message":
      return "bg-[var(--color-muted-soft)]";
    case "tool":
      return "bg-[var(--color-accent-amber)]";
    case "tool-result":
      return "bg-[var(--color-hairline)]";
    case "error-message":
      return "bg-[var(--color-error)]";
    case "system-message":
      return "bg-[var(--color-muted)]";
  }
}

function toolTextClass(name: string) {
  switch (name) {
    case "read":
      return "text-[var(--color-accent-teal)]";
    case "write":
      return "text-[var(--color-success)]";
    case "edit":
      return "text-[var(--color-accent-amber)]";
    case "bash":
      return "text-[var(--color-primary)]";
    default:
      return "text-[var(--color-muted)]";
  }
}
