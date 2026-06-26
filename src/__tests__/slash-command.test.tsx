import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import i18n from "../i18n";
import { SlashCommandMenu } from "../features/promptbox/SlashCommandMenu";
import {
  ALL_SLASH_COMMANDS,
  BUILTIN_COMMANDS,
  SKILL_COMMANDS,
  filterCommands,
  isSkill,
  reconstructPrompt,
} from "../features/promptbox/slashCommands";

// The menu pulls translations from i18n; wrap it so keys resolve in tests.
function withI18n(ui: React.ReactElement) {
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

// jsdom doesn't implement scrollIntoView; the menu calls it to keep the
// highlighted row visible. Stub it so rendering doesn't throw.
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

describe("slashCommands catalog", () => {
  it("contains the meaningful commands and no removed placeholders", () => {
    const names = ALL_SLASH_COMMANDS.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining(["compact", "btw", "goal", "skill:browser"]),
    );
    // quit / new / mcp were dropped — they have no real backing here.
    expect(names).not.toContain("quit");
    expect(names).not.toContain("new");
    expect(names).not.toContain("mcp");
  });

  it("separates built-ins from skills", () => {
    expect(BUILTIN_COMMANDS.every((c) => !isSkill(c))).toBe(true);
    expect(SKILL_COMMANDS.every(isSkill)).toBe(true);
  });
});

describe("filterCommands", () => {
  it("returns everything on an empty query", () => {
    expect(filterCommands(ALL_SLASH_COMMANDS, "")).toHaveLength(
      ALL_SLASH_COMMANDS.length,
    );
  });

  it("matches the command name", () => {
    const got = filterCommands(ALL_SLASH_COMMANDS, "skill");
    expect(got.map((c) => c.name)).toEqual(
      expect.arrayContaining(["skill:browser", "skill:research", "skill:design"]),
    );
    expect(got.length).toBe(3);
  });

  it("matches across the description, case-insensitively", () => {
    const got = filterCommands(ALL_SLASH_COMMANDS, "EPHEMERAL");
    expect(got.map((c) => c.name)).toEqual(["btw"]);
  });
});

describe("reconstructPrompt", () => {
  it("emits the bare command with no args", () => {
    expect(reconstructPrompt({ name: "compact", description: "" }, "")).toBe(
      "/compact",
    );
  });

  it("trims whitespace so no trailing space leaks", () => {
    expect(
      reconstructPrompt({ name: "compact", description: "" }, "   "),
    ).toBe("/compact");
  });

  it("appends trimmed args after a single space", () => {
    expect(
      reconstructPrompt({ name: "btw", description: "" }, "  why is x null  "),
    ).toBe("/btw why is x null");
  });
});

describe("SlashCommandMenu (controlled)", () => {
  it("renders all catalog rows and section headers", () => {
    withI18n(
      <SlashCommandMenu
        query=""
        highlightIndex={0}
        onHighlightChange={() => {}}
        onComplete={() => {}}
        onClose={() => {}}
      />,
    );
    // Every command name appears (prefixed with "/").
    for (const cmd of ALL_SLASH_COMMANDS) {
      expect(screen.getByText(`/${cmd.name}`)).toBeTruthy();
    }
    // Both section labels are present (resolve via i18n so this is locale-safe;
    // the suite defaults to zh).
    expect(screen.getByText(i18n.t("slash.commandsLabel"))).toBeTruthy();
    expect(screen.getByText(i18n.t("slash.skillsLabel"))).toBeTruthy();
  });

  it("highlights the row at highlightIndex", () => {
    const { container } = withI18n(
      <SlashCommandMenu
        query=""
        highlightIndex={1}
        onHighlightChange={() => {}}
        onComplete={() => {}}
        onClose={() => {}}
      />,
    );
    const rows = container.querySelectorAll("button");
    // Exactly one row carries the active background.
    const active = Array.from(rows).filter((r) =>
      r.className.includes("bg-[var(--color-surface-card)]"),
    );
    expect(active.length).toBe(1);
  });

  it("reports hover via onHighlightChange and fires onComplete on click", () => {
    const onHighlightChange = vi.fn();
    const onComplete = vi.fn();
    withI18n(
      <SlashCommandMenu
        query=""
        highlightIndex={0}
        onHighlightChange={onHighlightChange}
        onComplete={onComplete}
        onClose={() => {}}
      />,
    );
    const rows = screen.getAllByRole("button");
    // Hover the last row → its flat index is reported.
    fireEvent.mouseMove(rows[rows.length - 1]);
    expect(onHighlightChange).toHaveBeenCalledWith(rows.length - 1);
    // Click the first row → completes with that command.
    fireEvent.click(rows[0]);
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({ name: ALL_SLASH_COMMANDS[0].name }),
    );
  });

  it("filters the visible rows by the query", () => {
    withI18n(
      <SlashCommandMenu
        query="design"
        highlightIndex={0}
        onHighlightChange={() => {}}
        onComplete={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("/skill:design")).toBeTruthy();
    expect(screen.queryByText("/compact")).toBeNull();
  });
});
