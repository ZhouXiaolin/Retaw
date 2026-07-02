// Pure parsing helpers for subagent invocations, split out of AgentCard so the
// component file exports only components (react-doctor only-export-components).
// AgentCard and MessageItem both consume parseAgentCommand to decide whether a
// `Bash(...)` row should render as an AgentCard instead of a plain command.

/**
 * If a bash tool-call's command is a `curl` to `/api/agents/run`, extract the
 * `agent` name and `prompt` from its JSON body. Returns `null` for any other
 * command (so non-subagent bash calls render normally).
 *
 * Best-effort parse: the model shapes the curl freely, so we look for the
 * `/api/agents/run` substring anywhere in the command and then scan for a
 * JSON object (`-d '{...}'` or `--data '...'`).
 */
export function parseAgentCommand(input: unknown): { agent: string; prompt: string } | null {
  const command = readCommand(input);
  if (!command || !command.includes("/api/agents/run")) return null;

  const json = extractJsonBody(command);
  if (!json) return null;

  const obj = safeParse(json);
  if (!obj) return null;

  const agent = typeof obj.agent === "string" ? obj.agent : "";
  const prompt = typeof obj.prompt === "string" ? obj.prompt : "";
  if (!agent && !prompt) return null;
  return { agent: agent || "subagent", prompt: prompt.trim() };
}

function readCommand(input: unknown): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const cmd = (input as Record<string, unknown>).command;
  return typeof cmd === "string" ? cmd : null;
}

/** Pull the first JSON object body from a curl command string. */
function extractJsonBody(command: string): string | null {
  // Match `-d '{...}'` / `--data '{...}'` / `--data-raw '{...}'`, tolerating
  // single or double quotes around the payload and embedded quotes inside.
  const dataMatch = command.match(
    /(?:--data(?:-raw)?|-d)\s+(['"])(\{[\s\S]*?\})\1/,
  );
  if (dataMatch?.[2]) return dataMatch[2];

  // Fallback: first balanced {...} block in the command.
  const start = command.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inStr: string | null = null;
  for (let i = start; i < command.length; i++) {
    const ch = command[i];
    if (inStr) {
      if (ch === "\\") {
        i++; // skip escaped char
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) return command.slice(start, i + 1);
    }
  }
  return null;
}

/** Shared by AgentCard's parseRunStart — exported here to avoid duplicating. */
export function safeParse(json: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
