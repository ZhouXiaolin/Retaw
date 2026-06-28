import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, GitBranch } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Markdown } from "../../components/Markdown";
import { useAppOptional, type ChatEntry } from "../../store/app";
import { DiffView } from "./DiffView";

export const MessageItem = memo(function MessageItem({ entry }: { entry: ChatEntry }) {
  return (
    <div className="chat-entry-grid w-full">
      <EntryDot kind={entry.kind} />
      <div className="min-w-0 pb-2">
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
      return entry.text ? (
        <Markdown streaming={entry.streaming}>{entry.text}</Markdown>
      ) : (
        <EmptyStreaming />
      );
    case "assistant-markdown":
      return (
        <>
          {/* Only show the "…" placeholder while the row is actively streaming
              (text is on its way). A finished-but-empty assistant row — which
              can occur for thinking-only / tool-only turns before the store
              prunes it — renders nothing instead of a stray "…". */}
          {entry.text ? (
            <Markdown streaming={entry.streaming}>{entry.text}</Markdown>
          ) : entry.streaming ? (
            <EmptyStreaming />
          ) : null}
          {/* Action row: hover-revealed copy + fork affordances. Hidden while
              the row is still streaming (no final text / entry id yet). */}
          {!entry.streaming && <AssistantActions entry={entry} />}
        </>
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

function AssistantActions({ entry }: { entry: ChatEntry }) {
  // Optional so this row also renders in tests that mount MessageItem without
  // an AppProvider; outside a provider the branch button is simply disabled.
  const ctx = useAppOptional();
  const state = ctx?.state;
  const dispatch = ctx?.dispatch;
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(entry.text);
      setCopied(true);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard may be unavailable (e.g. insecure context); fail quietly.
    }
  };

  // Branching requires a persisted server entry id + an active conversation.
  // Live rows that haven't been reloaded from history have no entryId yet.
  const canBranch =
    !!entry.entryId && !!state?.projectId && !!state?.conversationId && !!dispatch;

  // Start a *branch preview*: crop the chat to this entry (frontend only) and
  // let the PromptBox wait for input. The next message the user sends both
  // names and commits the branch (handled in useChat.send). Esc cancels.
  const onBranch = () => {
    if (!canBranch || !entry.entryId || !dispatch) return;
    dispatch({ type: "start_branch_preview", fromEntryId: entry.entryId });
  };

  return (
    <div className="mt-1.5 flex items-center justify-end gap-0.5">
      <ActionButton
        icon={copied ? <Check size={13} /> : <Copy size={13} />}
        label={copied ? t("message.copied") : t("message.copy")}
        onClick={onCopy}
      />
      <ActionButton
        icon={<GitBranch size={13} />}
        label={t("message.branch")}
        disabled={!canBranch}
        onClick={onBranch}
      />
    </div>
  );
}

function ActionButton({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: React.ReactNode;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--color-muted-soft)] transition-colors hover:bg-[var(--color-surface-card)] hover:text-[var(--color-muted)] disabled:cursor-not-allowed disabled:opacity-40"
    >
      {icon}
    </button>
  );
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
      {/* While thinking content hasn't streamed yet (text === ""), render the
          block but no placeholder glyph — showing "…" here appeared as a stray
          "..." between the user turn and the first tool call, which read as an
          unexplained artifact. The bordered block alone already signals
          "thinking in progress". */}
      <p className="whitespace-pre-wrap">{text}</p>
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
