import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, act } from "@testing-library/react";
import { AppProvider, useApp } from "../store/app";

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
});

afterEach(() => {
  vi.unstubAllGlobals();
});

type Dispatch = ReturnType<typeof useApp>["dispatch"];

function dispatchBurst(dispatch: Dispatch, chunks: string[]) {
  dispatch({ type: "start_response" });
  dispatch({ type: "start_assistant_content", contentIndex: 0 });
  for (const delta of chunks) {
    dispatch({ type: "append_assistant_delta", contentIndex: 0, delta });
  }
}

function Harness({ chunks, onCommit }: { chunks: string[]; onCommit: () => void }) {
  const { state, dispatch } = useApp();
  const sent = React.useRef(false);

  React.useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    dispatchBurst(dispatch, chunks);
  }, [chunks, dispatch]);

  React.useEffect(() => {
    onCommit();
  });

  const last = state.messages[state.messages.length - 1];
  return <div data-testid="text">{last?.text ?? ""}</div>;
}

describe("streaming app state", () => {
  it("coalesces bursty assistant deltas into one frame-level commit", async () => {
    vi.useFakeTimers();
    let commits = 0;
    const chunks = Array.from({ length: 120 }, (_, index) => `w${index} `);

    render(
      <AppProvider>
        <Harness chunks={chunks} onCommit={() => commits += 1} />
      </AppProvider>,
    );

    expect(screen.getByTestId("text").textContent).toBe("");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(16);
    });

    expect(screen.getByTestId("text").textContent).toBe(chunks.join(""));
    expect(commits).toBeLessThanOrEqual(4);

    vi.useRealTimers();
  });
});
