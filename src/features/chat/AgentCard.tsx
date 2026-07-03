import { memo, useMemo } from "react";
import { Bot, ExternalLink } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore, type ChatEntry } from "../../store/app";
import { useSubagentTabs } from "./SubagentTabs";
import { parseAgentCommand, safeParse } from "./agentCommand";

/**
 * An inline card shown in place of a plain `Bash(...)` row when the command is
 * a subagent invocation — a curl to `POST /api/agents/run`. The card surfaces
 * the subagent's identity (name + prompt) at a glance.
 *
 * The run creates a *real conversation* (linked back to the parent), and the
 * run endpoint announces its id in a leading `run_start` SSE event that lands
 * in the curl's stdout. Clicking the card opens that conversation as a tab
 * (live-polling history replay) — the subagent renders identically to the main
 * chat. The card is disabled until we've parsed the conversation id from the
 * result.
 */
export const AgentCard = memo(function AgentCard({
  entry,
}: {
  entry: Extract<ChatEntry, { kind: "tool" }>;
}) {
  const { messages, streaming, projectId } = useAppStore(
    useShallow((s) => ({
      messages: s.messages,
      streaming: s.streaming,
      projectId: s.projectId,
    })),
  );
  const { openTab, setActiveTab, tabs } = useSubagentTabs();

  const parsed = useMemo(() => parseAgentCommand(entry.input), [entry.input]);
  // The matching tool-result (same toolCallId) holds the curl's stdout, which
  // begins with the `run_start` event carrying the subagent's conversation id.
  const result = useMemo(() => {
    return messages.find(
      (m): m is Extract<ChatEntry, { kind: "tool-result" }> =>
        m.kind === "tool-result" && m.toolCallId === entry.toolCallId,
    );
  }, [messages, entry.toolCallId]);

  const runStart = useMemo(
    () => (result ? parseRunStart(result.text) : null),
    [result],
  );

  const streamingNow =
    !result && (entry.streaming || streaming);
  const errored = !!result?.isError;

  const agentName = parsed?.agent ?? "subagent";
  const promptPreview = parsed?.prompt ?? entry.title;
  const convId = runStart?.convId ?? null;
  const alreadyOpen = convId ? tabs.some((t) => t.convId === convId) : false;

  const onClick = () => {
    if (!convId || !projectId) return;
    if (alreadyOpen) {
      setActiveTab(convId);
    } else {
      openTab({
        convId,
        projectId,
        agent: agentName,
        prompt: promptPreview,
      });
    }
  };

  return (
    <div className="my-0.5 rounded-[var(--radius-md)] border border-[var(--color-hairline-soft)] bg-[var(--color-surface-soft)]">
      <button
        type="button"
        onClick={onClick}
        disabled={!convId}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors enabled:hover:bg-[var(--color-surface-card)] disabled:cursor-default"
        title={convId ? "Open subagent transcript in a tab" : undefined}
      >
        <Bot size={14} className="shrink-0 text-[var(--color-accent-teal)]" />
        <span className="shrink-0 font-mono text-[12px] font-semibold text-[var(--color-accent-teal)]">
          {agentName}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--color-muted-soft)]">
          {promptPreview}
        </span>
        <AgentStatus streaming={streamingNow} errored={errored} done={!!result} />
        {convId ? (
          <ExternalLink size={13} className="shrink-0 text-[var(--color-muted-soft)]" />
        ) : null}
      </button>
    </div>
  );
});

function AgentStatus({
  streaming,
  errored,
  done,
}: {
  streaming: boolean;
  errored: boolean;
  done: boolean;
}) {
  let label = "done";
  let cls = "text-[var(--color-muted-soft)]";
  if (streaming) {
    label = "running";
    cls = "text-[var(--color-accent-amber)]";
  } else if (errored) {
    label = "error";
    cls = "text-[var(--color-error)]";
  } else if (!done) {
    label = "queued";
    cls = "text-[var(--color-muted-soft)]";
  }
  return (
    <span className={`shrink-0 font-mono text-[11px] ${cls}`}>
      <span className="mr-1 inline-block h-1.5 w-1.5 translate-y-[-1px] rounded-full bg-current" />
      {label}
    </span>
  );
}

/**
 * The parent's curl writes the run's SSE stream to its bash stdout. The first
 * event is `run_start` carrying the conversation id the run created. Parse it
 * out of that stdout text so we can open the subagent's conversation as a tab.
 * Returns null until the result has landed and the id is visible.
 */
function parseRunStart(stdout: string | undefined): {
  runId: string;
  convId: string;
  agent: string;
  prompt: string;
} | null {
  if (!stdout) return null;
  // The SSE body may be `data: {...}` lines or the raw JSON. Scan for the
  // run_start payload anywhere in the text.
  const start = stdout.indexOf('"run_start"');
  if (start === -1) return null;
  // Find the enclosing object: walk back to '{' and forward to the match.
  const objStart = stdout.lastIndexOf("{", start);
  if (objStart === -1) return null;
  const json = balancedObject(stdout, objStart);
  if (!json) return null;
  const obj = safeParse(json);
  if (!obj) return null;
  const convId = typeof obj.convId === "string" ? obj.convId : null;
  if (!convId) return null;
  return {
    runId: typeof obj.runId === "string" ? obj.runId : convId,
    convId,
    agent: typeof obj.agent === "string" ? obj.agent : "subagent",
    prompt: typeof obj.prompt === "string" ? obj.prompt : "",
  };
}

/** Return the first balanced `{...}` substring starting at `from`. */
function balancedObject(s: string, from: number): string | null {
  let depth = 0;
  let inStr: string | null = null;
  for (let i = from; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") inStr = ch;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return s.slice(from, i + 1);
    }
  }
  return null;
}
