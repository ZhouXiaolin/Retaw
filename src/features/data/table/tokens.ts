// Tone → Retaw token class mappings, shared by table cells, kanban cards, and
// statistics. Keeps the warm-editorial palette consistent: status uses
// teal/amber/muted/error, priority uses coral/amber/teal. Soft pills for
// labels, solid dots for indicators.
import type { Tone } from "../fieldTypes";

const PILL_BG: Record<Tone, string> = {
  muted: "bg-[var(--color-surface-card)] text-[var(--color-muted)]",
  amber: "bg-[var(--color-accent-amber)]/15 text-[var(--color-accent-amber)]",
  teal: "bg-[var(--color-accent-teal)]/15 text-[var(--color-accent-teal)]",
  coral: "bg-[var(--color-primary)]/15 text-[var(--color-primary)]",
  error: "bg-[var(--color-error)]/15 text-[var(--color-error)]",
  fuchsia: "bg-[var(--color-accent-fuchsia)]/15 text-[var(--color-accent-fuchsia)]",
};

const DOT_BG: Record<Tone, string> = {
  muted: "bg-[var(--color-muted-soft)]",
  amber: "bg-[var(--color-accent-amber)]",
  teal: "bg-[var(--color-accent-teal)]",
  coral: "bg-[var(--color-primary)]",
  error: "bg-[var(--color-error)]",
  fuchsia: "bg-[var(--color-accent-fuchsia)]",
};

export function tonePill(tone: Tone): string {
  return `inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] px-2.5 py-0.5 text-[12px] font-medium ${PILL_BG[tone]}`;
}

export function toneDot(tone: Tone): string {
  return `h-1.5 w-1.5 rounded-full ${DOT_BG[tone]}`;
}

export function toneText(tone: Tone): string {
  return PILL_BG[tone].split(" ").find((c) => c.startsWith("text-")) ?? "";
}

/** Classes for an inline `<select>` editing a tone'd value (status/priority in
 *  edit mode). Keeps the select visually tied to the value's semantic colour
 *  while remaining a usable native control. */
const SELECT_TONE: Record<Tone, string> = {
  muted: "border-[var(--color-hairline)] text-[var(--color-muted)]",
  amber: "border-[var(--color-accent-amber)]/40 text-[var(--color-accent-amber)]",
  teal: "border-[var(--color-accent-teal)]/40 text-[var(--color-accent-teal)]",
  coral: "border-[var(--color-primary)]/40 text-[var(--color-primary)]",
  error: "border-[var(--color-error)]/40 text-[var(--color-error)]",
  fuchsia: "border-[var(--color-accent-fuchsia)]/40 text-[var(--color-accent-fuchsia)]",
};

export function toneSelectClass(tone: Tone): string {
  return `h-7 rounded-[var(--radius-sm)] border bg-[var(--color-canvas)] px-1.5 text-[12px] font-medium outline-none focus:border-[var(--color-primary)] ${SELECT_TONE[tone]}`;
}
