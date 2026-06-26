import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nextProvider } from "react-i18next";
import i18n from "../i18n";
import { SlashCommandMenu } from "../features/promptbox/SlashCommandMenu";
import {
  BUILTIN_COMMANDS,
  filterCommands,
  isSkill,
  reconstructPrompt,
  skillsToCommands,
} from "../features/promptbox/slashCommands";

// The menu pulls translations from i18n; wrap it so keys resolve in tests.
function withI18n(ui: React.ReactElement) {
  return render(<I18nextProvider i18n={i18n}>{ui}</I18nextProvider>);
}

// A representative dynamic skill set (as the backend would return).
const SAMPLE_SKILLS = [
  { name: "browser", description: "Browser automation skill" },
  { name: "research", description: "Deep-research skill" },
  { name: "design", description: "Design / mockups skill" },
];
const sampleSkillCommands = skillsToCommands(SAMPLE_SKILLS);
const fullCatalog = [...BUILTIN_COMMANDS, ...sampleSkillCommands];

// jsdom doesn't implement scrollIntoView; the menu calls it to keep the
// highlighted row visible. Stub it so rendering doesn't throw.
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

describe("slashCommands catalog", () => {
  it("built-ins are the meaningful commands, no removed placeholders", () => {
    const names = BUILTIN_COMMANDS.map((c) => c.name);
    expect(names).toEqual(
      expect.arrayContaining(["compact", "btw", "goal"]),
    );
    // quit / new / mcp were dropped — they have no real backing here.
    expect(names).not.toContain("quit");
    expect(names).not.toContain("new");
    expect(names).not.toContain("mcp");
    // built-ins are never skills.
    expect(BUILTIN_COMMANDS.every((c) => !isSkill(c))).toBe(true);
  });
});

describe("skillsToCommands", () => {
  it("prefixes bare skill names with skill:", () => {
    expect(sampleSkillCommands.map((c) => c.name)).toEqual([
      "skill:browser",
      "skill:research",
      "skill:design",
    ]);
  });

  it("leaves an already-prefixed name untouched", () => {
    expect(
      skillsToCommands([{ name: "skill:foo", description: "x" }]).map(
        (c) => c.name,
      ),
    ).toEqual(["skill:foo"]);
  });

  it("carries the description through", () => {
    expect(sampleSkillCommands[0].description).toBe("Browser automation skill");
  });
});

describe("filterCommands", () => {
  it("returns everything on an empty query", () => {
    expect(filterCommands(fullCatalog, "")).toHaveLength(fullCatalog.length);
  });

  it("matches the command name", () => {
    const got = filterCommands(fullCatalog, "skill");
    expect(got.map((c) => c.name)).toEqual(
      expect.arrayContaining(["skill:browser", "skill:research", "skill:design"]),
    );
    expect(got.length).toBe(3);
  });

  it("matches across the description, case-insensitively", () => {
    const got = filterCommands(fullCatalog, "EPHEMERAL");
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

  it("skill commands reconstruct with the skill: prefix", () => {
    expect(
      reconstructPrompt({ name: "skill:browser", description: "" }, "open /"),
    ).toBe("/skill:browser open /");
  });
});

describe("SlashCommandMenu (controlled)", () => {
  it("renders built-ins + dynamic skills and section headers", () => {
    withI18n(
      <SlashCommandMenu
        query=""
        highlightIndex={0}
        onHighlightChange={() => {}}
        onComplete={() => {}}
        onClose={() => {}}
        skills={sampleSkillCommands}
      />,
    );
    // Every catalog command appears (prefixed with "/").
    for (const cmd of fullCatalog) {
      expect(screen.getByText(`/${cmd.name}`)).toBeTruthy();
    }
    // Both section labels resolve via i18n (locale-safe; suite defaults to zh).
    expect(screen.getByText(i18n.t("slash.commandsLabel"))).toBeTruthy();
    expect(screen.getByText(i18n.t("slash.skillsLabel"))).toBeTruthy();
  });

  it("hides the Skills section when no skills are passed", () => {
    withI18n(
      <SlashCommandMenu
        query=""
        highlightIndex={0}
        onHighlightChange={() => {}}
        onComplete={() => {}}
        onClose={() => {}}
      />,
    );
    for (const cmd of BUILTIN_COMMANDS) {
      expect(screen.getByText(`/${cmd.name}`)).toBeTruthy();
    }
    expect(screen.queryByText(i18n.t("slash.skillsLabel"))).toBeNull();
  });

  it("highlights the row at highlightIndex", () => {
    const { container } = withI18n(
      <SlashCommandMenu
        query=""
        highlightIndex={1}
        onHighlightChange={() => {}}
        onComplete={() => {}}
        onClose={() => {}}
        skills={sampleSkillCommands}
      />,
    );
    const rows = container.querySelectorAll("button");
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
        skills={sampleSkillCommands}
      />,
    );
    const rows = screen.getAllByRole("button");
    // Hover the last row → its flat index is reported.
    fireEvent.mouseMove(rows[rows.length - 1]);
    expect(onHighlightChange).toHaveBeenCalledWith(rows.length - 1);
    // Click the first row → completes with that command.
    fireEvent.click(rows[0]);
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({ name: BUILTIN_COMMANDS[0].name }),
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
        skills={sampleSkillCommands}
      />,
    );
    expect(screen.getByText("/skill:design")).toBeTruthy();
    expect(screen.queryByText("/compact")).toBeNull();
  });
});
