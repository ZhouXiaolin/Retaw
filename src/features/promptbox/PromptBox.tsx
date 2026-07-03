// The prompt input — a box-drawing framed box:
//   ╭── ⬢ model > ◕ high > 📁 cwd > ⑂ branch > ◫ ctx ───╮
//   ╰── <textarea grows with content>                    ─╯
//
// Centered in the empty state, docked at the bottom once a conversation
// starts (framer-motion layout handles the transition).
//
// Slash commands: typing "/" opens a popover above the input. ↑/↓ (and hover)
// move the highlight, Tab completes the highlight into a fuchsia,
// non-interactive chip rendered to the left of the textarea (no leading "/"),
// Enter commits. With a chip active the textarea holds the command's args;
// Enter then reissues `/<name> <args>` through `onSend` (the agent just sees
// the text — real skill dispatch is a follow-up).
import { useTranslation } from "react-i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { Square } from "lucide-react";
import { StatusLine } from "./StatusLine";
import { SlashCommandMenu } from "./SlashCommandMenu";
import {
  BUILTIN_COMMANDS,
  filterCommands,
  reconstructPrompt,
  skillsToCommands,
  type SlashCommand,
} from "./slashCommands";
import { useAppStore } from "../../store/app";

interface PromptBoxProps {
  onSend: (text: string) => void;
  onStop?: () => void;
  busy?: boolean;
  cwd?: string;
  gitBranch?: string;
  contextPct?: number;
  contextWindow?: number;
  autoFocus?: boolean;
  onPickDirectory?: () => void;
  popoverPlacement?: "above" | "below";
}

export function PromptBox(props: PromptBoxProps) {
  const { t } = useTranslation();
  const skills = useAppStore((s) => s.skills);
  const [text, setText] = useState("");
  const [activeCommand, setActiveCommand] = useState<SlashCommand | null>(null);
  const [highlightIndex, setHighlightIndex] = useState(0);
  const taRef = useRef<HTMLTextAreaElement>(null);

  // Skills come from the store (sourced from ~/.flown/skills via the backend).
  const skillCommands = useMemo(
    () => skillsToCommands(skills),
    [skills],
  );
  // Built-ins first, then dynamic skills — same order the menu renders.
  const catalog = useMemo(
    () => [...BUILTIN_COMMANDS, ...skillCommands],
    [skillCommands],
  );

  // The slash menu shows when the textarea starts with "/" and is a single
  // token, *and* no command chip is active (the chip owns the command slot).
  // react-doctor-disable-next-line no-event-handler
  const slashMatch = activeCommand ? null : /^\/(\S*)$/.exec(text);
  const slashOpen = slashMatch !== null;
  const slashQuery = slashMatch?.[1] ?? "";

  const filtered = useMemo(
    () => (slashOpen ? filterCommands(catalog, slashQuery) : []),
    [slashOpen, slashQuery, catalog],
  );

  // Keep the highlight inside the filtered list bounds; reset to the top when
  // the query shrinks the list below the current index.
  useEffect(() => {
    // react-doctor-disable-next-line no-event-handler
    if (slashOpen && highlightIndex >= filtered.length) {
      // Single setState, not a chain; clamps highlight into bounds after the
      // filtered list shrinks. Kept as an effect to avoid render-phase writes.
      // react-doctor-disable-next-line no-chain-state-updates
      setHighlightIndex(0);
    }
  }, [slashOpen, filtered.length, highlightIndex]);

  // Auto-grow: reset height then size to scrollHeight, capped at five lines.
  // Imperative DOM sizing of the textarea — exactly what effects are for.
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, maxTextareaHeight(el))}px`;
  }, [text, activeCommand]);

  const submit = () => {
    // Chip active → reissue `/<name> <args>` through the normal send path.
    if (activeCommand) {
      const out = reconstructPrompt(activeCommand, text);
      setActiveCommand(null);
      setText("");
      if (out && !props.busy) props.onSend(out);
      return;
    }
    const trimmed = text.trim();
    if (!trimmed || props.busy) return;
    props.onSend(trimmed);
    setText("");
  };

  // Turn a command into a chip: drop the trigger text, clear the textarea so
  // the user types args fresh, close the menu, and refocus at the caret end.
  const complete = (cmd: SlashCommand) => {
    setActiveCommand(cmd);
    setText("");
    setHighlightIndex(0);
    requestAnimationFrame(() => {
      const el = taRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };

  // Focus the textarea right after a chip is established so typing args
  // doesn't require an extra click.
  useEffect(() => {
    // react-doctor-disable-next-line no-event-handler
    if (activeCommand) {
      requestAnimationFrame(() => taRef.current?.focus());
    }
  }, [activeCommand]);

  return (
    <div className="prompt-frame w-full overflow-visible shadow-[var(--shadow-soft)]">
      <StatusLine
        cwd={props.cwd}
        gitBranch={props.gitBranch}
        contextPct={props.contextPct}
        contextWindow={props.contextWindow}
        onPickDirectory={props.onPickDirectory}
        popoverPlacement={props.popoverPlacement}
      />
      {/* The input rail touches the status line and straddles the bottom border,
          leaving the rounded side arcs visible. Enter sends; Shift+Enter wraps. */}
      <div className="prompt-input-line relative flex items-end gap-2 px-3 py-1">
        {activeCommand && (
          <span className="slash-chip" title={activeCommand.description}>
            {activeCommand.name}
          </span>
        )}
        <textarea
          ref={taRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // ── Slash menu open: navigate / complete / dismiss ───────────
            if (slashOpen) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setHighlightIndex((i) =>
                  filtered.length ? (i + 1) % filtered.length : 0,
                );
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setHighlightIndex((i) =>
                  filtered.length
                    ? (i - 1 + filtered.length) % filtered.length
                    : 0,
                );
                return;
              }
              if (e.key === "Tab" || e.key === "Enter") {
                e.preventDefault();
                const cmd = filtered[highlightIndex];
                if (cmd) complete(cmd);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setText("");
                return;
              }
            }

            // ── Chip active: edit args / remove / commit ─────────────────
            if (activeCommand) {
              if (e.key === "Backspace" && text === "") {
                e.preventDefault();
                setActiveCommand(null);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setActiveCommand(null);
                setText("");
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
                return;
              }
            }

            // ── Default: plain textarea send ─────────────────────────────
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={1}
          autoFocus={props.autoFocus}
          aria-label={t("prompt.placeholder")}
          placeholder={
            activeCommand
              ? t("prompt.commandArgs")
              : t("prompt.placeholder")
          }
          className="prompt-textarea min-h-[32px] flex-1 resize-none overflow-y-auto bg-transparent px-1 py-1.5 text-[15px] leading-relaxed text-[var(--color-ink)] outline-none placeholder:text-[var(--color-muted-soft)]"
        />
        <PromptStop onStop={props.onStop} busy={props.busy} />
      </div>
      {slashOpen && (
        // Hoisted to the frame root (not the input line) so the menu clears the
        // status legend: the input line's own stacking context would otherwise
        // trap the popover's z-index beneath the legend's. See `.slash-menu`.
        <SlashCommandMenu
          query={slashQuery}
          highlightIndex={highlightIndex}
          onHighlightChange={setHighlightIndex}
          onComplete={complete}
          skills={skillCommands}
          onClose={() => {
            // Outside click — clear the lone "/" trigger; keep partial typing.
            if (text === "/") setText("");
          }}
        />
      )}
    </div>
  );
}

// Keep an explicit stop affordance while streaming; sending is keyboard-only.
function PromptStop({ onStop, busy }: { onStop?: () => void; busy?: boolean }) {
  if (!busy) return null;

  return (
    <button
      type="button"
      onClick={onStop}
      className="flex shrink-0 items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[var(--color-error)] hover:bg-[var(--color-surface-card)]"
      title="Stop"
    >
      <Square size={12} fill="currentColor" />
      <span className="text-[11px]">stop</span>
    </button>
  );
}

function maxTextareaHeight(el: HTMLTextAreaElement) {
  const style = window.getComputedStyle(el);
  const lineHeight = Number.parseFloat(style.lineHeight) || 24;
  const paddingTop = Number.parseFloat(style.paddingTop) || 0;
  const paddingBottom = Number.parseFloat(style.paddingBottom) || 0;
  return lineHeight * 5 + paddingTop + paddingBottom;
}
