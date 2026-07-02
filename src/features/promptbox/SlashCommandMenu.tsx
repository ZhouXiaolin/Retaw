// Slash command popover — a status-popover surface anchored above (or below)
// the prompt input. Mirrors the chip popovers in StatusLine.
//
// This is a *controlled* view: the parent owns the active highlight index and
// decides what "complete" means (Tab / Enter / click all funnel into
// `onComplete`). The menu only renders, scrolls the highlight into view, and
// keeps its visible rows capped at `maxVisible` (default 5). Hover reports the
// hovered row's index upward so keyboard and mouse never disagree.
import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { BUILTIN_COMMANDS, isSkill, type SlashCommand } from "./slashCommands";

export type { SlashCommand } from "./slashCommands";

// Module-scope empty array so the `skills` default never gets a fresh identity
// each render (which would invalidate the `catalog` useMemo below).
const EMPTY_SKILLS: SlashCommand[] = [];

interface SlashCommandMenuProps {
  /** Filtered query (the text after the leading "/"). */
  query: string;
  /** Index of the highlighted row, owned by the parent (keyboard / hover). */
  highlightIndex: number;
  /** Report a new highlight (keyboard arrow or mouse hover). */
  onHighlightChange: (index: number) => void;
  /** Tab / Enter / mouse click — the parent turns the command into a chip. */
  onComplete: (cmd: SlashCommand) => void;
  /** Outside click / Escape — the parent closes the menu. */
  onClose: () => void;
  /**
   * Skills from the store (sourced from ~/.flown/skills via the backend).
   * Empty ⇒ the Skills section is hidden.
   */
  skills?: SlashCommand[];
  /** Max visible rows before the list scrolls. Defaults to 5. */
  maxVisible?: number;
}

export function SlashCommandMenu({
  query,
  highlightIndex,
  onHighlightChange,
  onComplete,
  onClose,
  skills = EMPTY_SKILLS,
  maxVisible = 5,
}: SlashCommandMenuProps) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // The full catalog = built-ins + the dynamic skills. Order is stable so the
  // flat highlight index (built-ins first, then skills) is predictable.
  const catalog = useMemo(
    () => [...BUILTIN_COMMANDS, ...skills],
    [skills],
  );

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return catalog;
    return catalog.filter((c) =>
      `${c.name} ${c.description}`.toLowerCase().includes(needle),
    );
  }, [catalog, query]);

  const builtins = filtered.filter((c) => !isSkill(c));
  const skillRows = filtered.filter(isSkill);
  const skillsOffset = builtins.length;

  // Close on outside click. ESC handled by the parent (it owns the trigger).
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  // Keep the highlighted row scrolled into view as the user arrows through.
  useEffect(() => {
    rowRefs.current[highlightIndex]?.scrollIntoView({ block: "nearest" });
  }, [highlightIndex]);

  const maxHeight = maxVisible * 36; // ~36px per row → cap the scroll region.

  const renderRow = (cmd: SlashCommand, flatIndex: number) => {
    const active = flatIndex === highlightIndex;
    return (
      <button
        key={cmd.name}
        ref={(el) => {
          rowRefs.current[flatIndex] = el;
        }}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onMouseMove={() => onHighlightChange(flatIndex)}
        onClick={() => onComplete(cmd)}
        className={`flex w-full items-baseline gap-3 rounded-[var(--radius-md)] px-2.5 py-1.5 text-left ${
          active ? "bg-[var(--color-surface-card)]" : ""
        }`}
      >
        <span className="font-mono text-[13px] text-[var(--color-ink)]">
          /{cmd.name}
        </span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--color-muted)]">
          {cmd.description}
        </span>
      </button>
    );
  };

  return (
    <div ref={rootRef} className="slash-menu w-auto max-w-[480px]">
      <p className="border-b border-[var(--color-hairline)] px-3 py-1.5 text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
        {t("slash.heading")}
      </p>
      <div
        className="overflow-y-auto p-1.5"
        style={{ maxHeight }}
      >
        {filtered.length === 0 && (
          <p className="px-2 py-4 text-center text-[13px] text-[var(--color-muted-soft)]">
            {t("slash.empty")}
          </p>
        )}
        {builtins.length > 0 && (
          <section className="mb-1">
            <SectionLabel label={t("slash.commandsLabel")} />
            {builtins.map((cmd, i) => renderRow(cmd, i))}
          </section>
        )}
        {skillRows.length > 0 && (
          <section>
            <SectionLabel label={t("slash.skillsLabel")} />
            {skillRows.map((cmd, i) => renderRow(cmd, skillsOffset + i))}
          </section>
        )}
      </div>
    </div>
  );
}

// Section header — tiny, muted, non-interactive.
function SectionLabel({ label }: { label: string }) {
  return (
    <p className="px-2.5 pb-0.5 pt-1 text-[10px] font-medium uppercase tracking-[1px] text-[var(--color-muted-soft)]">
      {label}
    </p>
  );
}
