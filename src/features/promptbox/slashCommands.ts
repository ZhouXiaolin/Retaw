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

/**
 * Map the discoverable skills (from `~/.flown/skills`, loaded by the backend)
 * into slash commands. The name keeps the `skill:<id>` form so a completed
 * command reissues `/skill:<id> <args>` through the normal send path — the same
 * text the model would see if it auto-invoked the skill.
 */
export function skillsToCommands(
  skills: { name: string; description: string }[],
): SlashCommand[] {
  return skills.map((s) => ({
    name: s.name.startsWith("skill:") ? s.name : `skill:${s.name}`,
    description: s.description,
  }));
}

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
