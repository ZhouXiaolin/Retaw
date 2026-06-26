// Slash command catalog + pure helpers. Split out of SlashCommandMenu so the
// matching / reconstruction logic is unit-testable without a render, and so the
// menu component stays a thin controlled view.
//
// The catalog is a UI affordance only — there is no backend slash/skill
// protocol yet. Picking a command turns it into a chip (Tab) and Enter reissues
// `/<name> <args>` through the normal prompt send path; the agent just sees the
// text. Real skill dispatch is a follow-up.

export interface SlashCommand {
  name: string;
  description: string;
}

// Built-in commands — the ones that carry meaning in this design (compact the
// session, ask a side question, set a persistent goal). `quit` / `new` / `mcp`
// were placeholders with no real backing and have been dropped.
export const BUILTIN_COMMANDS: SlashCommand[] = [
  { name: "compact", description: "Manually compact the session context" },
  { name: "btw", description: "Ask an ephemeral side question using the current context" },
  { name: "goal", description: "Toggle goal mode (persistent autonomous objective)" },
];

// Connected skills. Kept as its own array so a future backend skill registry
// can swap this list without touching the built-ins.
export const SKILL_COMMANDS: SlashCommand[] = [
  { name: "skill:browser", description: "Browser automation skill" },
  { name: "skill:research", description: "Deep-research skill" },
  { name: "skill:design", description: "Design / mockups skill" },
];

export const ALL_SLASH_COMMANDS: SlashCommand[] = [
  ...BUILTIN_COMMANDS,
  ...SKILL_COMMANDS,
];

export function isSkill(cmd: SlashCommand): boolean {
  return cmd.name.startsWith("skill:");
}

// Substring match across name + description, case-insensitive. Empty query
// returns the full list (the menu still caps visible rows at `maxVisible`).
export function filterCommands(
  commands: SlashCommand[],
  query: string,
): SlashCommand[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return commands;
  return commands.filter((c) =>
    `${c.name} ${c.description}`.toLowerCase().includes(needle),
  );
}

// Rebuild the textual prompt for a command + its args. No trailing space when
// there are no args so the agent sees exactly `/compact`, never `/compact `.
export function reconstructPrompt(cmd: SlashCommand, args: string): string {
  const trimmed = args.trim();
  return trimmed ? `/${cmd.name} ${trimmed}` : `/${cmd.name}`;
}
