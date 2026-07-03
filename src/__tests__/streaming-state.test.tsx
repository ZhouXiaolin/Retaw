import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { resetAppStore, useAppStore } from "../store/app";

vi.mock("../lib/api", () => ({
  api: {
    config: vi.fn().mockResolvedValue({ models: [] }),
    skills: vi.fn().mockResolvedValue([]),
  },
}));

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 16),
  );
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => window.clearTimeout(handle));
  resetAppStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function dispatchBurst(chunks: string[]) {
  const store = useAppStore.getState();
  store.startResponse();
  store.startAssistantContent(0);
  for (const delta of chunks) {
    store.appendAssistantDelta(0, delta);
  }
}

function Harness({ chunks, onCommit }: { chunks: string[]; onCommit: () => void }) {
  const messages = useAppStore((s) => s.messages);
  const sent = React.useRef(false);

  React.useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    dispatchBurst(chunks);
  }, [chunks]);

  React.useEffect(() => {
    onCommit();
  });

  const last = messages[messages.length - 1];
  return <div data-testid="text">{last?.text ?? ""}</div>;
}

describe("streaming app state", () => {
  it("coalesces bursty assistant deltas into one frame-level commit", async () => {
    vi.useFakeTimers();
    let commits = 0;
    const chunks = Array.from({ length: 120 }, (_, index) => `w${index} `);

    render(<Harness chunks={chunks} onCommit={() => (commits += 1)} />);

    expect(screen.getByTestId("text").textContent).toBe("");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(16);
    });

    expect(screen.getByTestId("text").textContent).toBe(chunks.join(""));
    expect(commits).toBeLessThanOrEqual(4);

    vi.useRealTimers();
  });
});
