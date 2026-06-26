import type { SseEvent } from "../../lib/sse";
import type { HistoryMessageDto } from "../../lib/api";
import type { ChatEntry } from "../../store/app";

export function toolCallEntry(
  event: Extract<SseEvent, { type: "tool_call" }>,
  homeDir?: string | null,
  id = uid(),
): Extract<ChatEntry, { kind: "tool" }> {
  const toolName = normalizeToolName(event.toolName);
  const formatted = formatToolInput(toolName, event.input, homeDir);
  return {
    id,
    kind: "tool",
    text: formatted.text,
    createdAt: Date.now(),
    toolCallId: event.toolCallId,
    toolName,
    title: formatted.title,
    body: formatted.body,
    input: event.input,
  };
}

export function toolResultEntry(
  event: Extract<SseEvent, { type: "tool_result" }>,
  id = uid(),
): Extract<ChatEntry, { kind: "tool-result" }> {
  return {
    id,
    kind: "tool-result",
    text: event.output ?? "",
    createdAt: Date.now(),
    toolCallId: event.toolCallId,
    toolName: normalizeToolName(event.toolName),
    isError: event.isError,
    details: event.details,
  };
}

// History variants: same rendering as the live stream, but the source is a
// persisted transcript row from the conversation history endpoint. Kept as
// thin wrappers over the shared formatToolInput helper so live + historical
// tool rows never diverge.
export function toolCallEntryFromHistory(
  msg: Extract<HistoryMessageDto, { role: "toolCall" }>,
  homeDir?: string | null,
  id = uid(),
): Extract<ChatEntry, { kind: "tool" }> {
  const toolName = normalizeToolName(msg.toolName);
  const formatted = formatToolInput(toolName, msg.input, homeDir);
  return {
    id,
    kind: "tool",
    text: formatted.text,
    createdAt: Date.now(),
    toolCallId: msg.toolCallId,
    toolName,
    title: formatted.title,
    body: formatted.body,
    input: msg.input,
  };
}

export function toolResultEntryFromHistory(
  msg: Extract<HistoryMessageDto, { role: "toolResult" }>,
  id = uid(),
): Extract<ChatEntry, { kind: "tool-result" }> {
  return {
    id,
    kind: "tool-result",
    text: msg.output ?? "",
    createdAt: Date.now(),
    toolCallId: msg.toolCallId,
    toolName: normalizeToolName(msg.toolName),
    isError: msg.isError,
    details: msg.details,
  };
}

export function detectLanguage(path: string) {
  const ext = path.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "rs":
      return "rust";
    case "py":
      return "python";
    case "js":
      return "javascript";
    case "ts":
    case "tsx":
      return "typescript";
    case "json":
      return "json";
    case "toml":
      return "toml";
    case "yaml":
    case "yml":
      return "yaml";
    case "md":
      return "markdown";
    case "sh":
      return "bash";
    case "html":
      return "html";
    case "css":
      return "css";
    default:
      return "";
  }
}

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeToolName(name: string) {
  return name.trim().toLowerCase();
}

function formatToolInput(toolName: string, input: unknown, homeDir?: string | null) {
  const args = asRecord(input);
  switch (toolName) {
    case "bash": {
      const command = stringArg(args, "command");
      const cwd = tildeHome(stringArg(args, "cwd"), homeDir) || ".";
      return { title: `${cwd}: ${command}`, text: `Bash(${cwd}: ${command})` };
    }
    case "read": {
      const path = tildeHome(stringArg(args, "path"), homeDir);
      const suffix = [numberArg(args, "offset"), numberArg(args, "limit")]
        .map((value, index) =>
          value == null ? null : `${index === 0 ? "offset" : "limit"}: ${value}`,
        )
        .filter(Boolean)
        .join(", ");
      const title = suffix ? `${path} (${suffix})` : path;
      return { title, text: `Read(${title})` };
    }
    case "write": {
      const path = tildeHome(stringArg(args, "path"), homeDir);
      const content = stringArg(args, "content");
      const language = detectLanguage(path);
      return {
        title: path,
        text: `Write(${path})`,
        body: `\`\`\`${language}\n${truncateFirstLines(content, 5)}\n\`\`\``,
      };
    }
    case "edit": {
      const path = tildeHome(stringArg(args, "path"), homeDir);
      const diff = buildEditDiff(args);
      return {
        title: path,
        text: `Edit(${path})`,
        body: diff.body,
      };
    }
    default:
      return { title: toolName || "tool", text: `Tool(${toolName || "tool"})` };
  }
}

function tildeHome(path: string, homeDir?: string | null) {
  if (!path) return "";
  const normalizedHome = homeDir?.replace(/\/$/, "");
  if (!normalizedHome) return path;
  if (path === normalizedHome) return "~";
  if (path.startsWith(`${normalizedHome}/`)) return `~/${path.slice(normalizedHome.length + 1)}`;
  return path;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringArg(args: Record<string, unknown>, key: string) {
  const value = args[key];
  return typeof value === "string" ? value : "";
}

function numberArg(args: Record<string, unknown>, key: string) {
  const value = args[key];
  return typeof value === "number" ? value : null;
}

function truncateFirstLines(text: string, maxLines = 100) {
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  return [...lines.slice(0, maxLines), "..."].join("\n");
}

function buildEditDiff(args: Record<string, unknown>) {
  const edits = Array.isArray(args.edits) ? args.edits : [];
  const hunks: string[] = [];

  for (const edit of edits) {
    const record = asRecord(edit);
    const oldText = stringArg(record, "oldText");
    const newText = stringArg(record, "newText");
    hunks.push(...compactReplacementDiff(oldText, newText));
  }

  return { body: hunks.join("\n") };
}

function compactReplacementDiff(oldText: string, newText: string, contextLines = 2) {
  const oldLines = oldText.split("\n");
  const newLines = newText.split("\n");
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const beforeStart = Math.max(0, prefix - contextLines);
  const afterOldStart = oldLines.length - suffix;
  const afterNewStart = newLines.length - suffix;
  const oldChange = oldLines.slice(prefix, afterOldStart);
  const newChange = newLines.slice(prefix, afterNewStart);
  const before = oldLines.slice(beforeStart, prefix);
  const after = newLines.slice(afterNewStart, Math.min(newLines.length, afterNewStart + contextLines));
  const lines: string[] = [];

  if (beforeStart > 0) lines.push(" ...");
  lines.push(...before.map((line) => ` ${line}`));
  lines.push(...oldChange.map((line) => `-${line}`));
  lines.push(...newChange.map((line) => `+${line}`));
  lines.push(...after.map((line) => ` ${line}`));
  if (afterNewStart + contextLines < newLines.length) lines.push(" ...");

  return lines.length ? lines : [" ..."];
}

