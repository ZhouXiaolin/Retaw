import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "../components/Markdown";
import { ChatVirtualList } from "../features/chat/ChatVirtualList";
import type { ChatEntry } from "../store/app";

vi.mock("react-window", async () => {
  const React = await import("react");

  interface ListProps {
    children: React.ComponentType<{ index: number; style: React.CSSProperties; data: unknown }>;
    itemCount: number;
    itemData: unknown;
    itemSize: (index: number) => number;
    onItemsRendered?: (info: { visibleStopIndex: number }) => void;
    onScroll?: (info: { scrollDirection: "forward" | "backward"; scrollOffset: number; scrollUpdateWasRequested: boolean }) => void;
    outerRef?: React.MutableRefObject<HTMLDivElement | null>;
    height: number;
    width: number;
  }

  // Test-only mock; forwardRef is harmless here and the rule is a style pref.
  // react-doctor-disable-next-line no-react19-deprecated-apis
  const VariableSizeList = React.forwardRef(
    ({ children: Row, itemCount, itemData, itemSize, onItemsRendered, outerRef, height, width }: ListProps, ref) => {
      const innerRef = React.useRef<HTMLDivElement>(null);
      const resetAfterIndex = vi.fn();

      React.useImperativeHandle(ref, () => ({
        resetAfterIndex,
        scrollToItem: vi.fn(),
      }));

      React.useEffect(() => {
        onItemsRendered?.({ visibleStopIndex: itemCount - 1 });
      }, [itemCount, onItemsRendered]);

      const rows = Array.from({ length: itemCount }, (_, index) => (
        <Row key={index} index={index} style={{ minHeight: itemSize(index) }} data={itemData} />
      ));

      return (
        <div
          ref={(node) => {
            innerRef.current = node;
            if (outerRef) outerRef.current = node;
            if (node) {
              // jsdom does no layout; model scrollHeight as the sum of row sizes
              // so the "pinned to bottom" assertion is meaningful.
              const totalHeight = () =>
                Array.from({ length: itemCount }, (_, index) => itemSize(index)).reduce((sum, h) => sum + h, 0);
              Object.defineProperty(node, "scrollHeight", {
                configurable: true,
                get: () => Math.max(height, totalHeight()),
              });
            }
          }}
          data-testid="virtual-scroll"
          style={{ height, width, overflow: "auto" }}
        >
          {rows}
        </div>
      );
    },
  );

  return { VariableSizeList };
});

class ResizeObserverMock {
  private callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }

  observe(target: Element) {
    this.callback([{ target, contentRect: target.getBoundingClientRect() } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }

  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 0),
  );
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => window.clearTimeout(handle));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const element = this;
    if (element.dataset.testContainer === "true" || element.parentElement?.dataset.testContainer === "true") {
      return { width: 640, height: 240, top: 0, left: 0, right: 640, bottom: 240, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    }
    const text = element.textContent ?? "";
    const height = Math.max(32, Math.ceil(text.length / 24) * 24);
    return { width: 640, height, top: 0, left: 0, right: 640, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  cleanup();
});

describe("streaming chat rendering", () => {
  it("formats a live strong token before promoting it to stable markdown", () => {
    render(<Markdown streaming>This is **bold**</Markdown>);

    expect(screen.getByText("bold").tagName.toLowerCase()).toBe("strong");
    expect(document.body.textContent).not.toContain("**");
  });

  it("renders an in-progress fenced code block as a closed, highlighted block without raw fences", () => {
    render(<Markdown streaming>{"```ts\nconst answer = 42;\n```"}</Markdown>);

    // The streaming code fence is promoted to a closed-block look (dark frame
    // + highlighted body) rather than plain line-by-line text.
    expect(document.querySelector(".streaming-code-block")?.textContent).toContain("const answer = 42;");
    expect(document.body.textContent).not.toContain("```");
  });

  it("applies syntax highlighting to the streaming code block", () => {
    render(<Markdown streaming>{"```ts\nconst answer = 42;\n```"}</Markdown>);

    // The closed-block look includes hljs syntax-highlight spans, so the
    // streamed code reads as a finished, highlighted block, not plain text.
    const body = document.querySelector(".streaming-code-body");
    expect(body?.innerHTML).toContain("hljs-");
    expect(body?.innerHTML).toContain("const");
  });

  it("streams a growing multi-line code block into the closed block, keeping all lines", () => {
    // Two complete lines + a partial third line still streaming. The first
    // render highlights the settled prefix; the in-flight tail is appended as
    // plain text so nothing is dropped between re-highlights.
    const code = "const a = 1;\nconst b = 2;\nconst c";
    const { rerender } = render(<Markdown streaming>{`\`\`\`ts\n${code}`}</Markdown>);

    let block = document.querySelector(".streaming-code-block");
    expect(block?.textContent).toContain("const a = 1;");
    expect(block?.textContent).toContain("const b = 2;");

    // Grow the block: the new line shows up in the rendered block.
    rerender(<Markdown streaming>{`\`\`\`ts\n${code}\nconst d = 4;\n`}</Markdown>);
    block = document.querySelector(".streaming-code-block");
    expect(block?.textContent).toContain("const c");
    expect(block?.textContent).toContain("const d = 4;");
    expect(document.body.textContent).not.toContain("```");
  });

  it("sticks to the latest streaming row when message height grows", async () => {
    const shortEntries: ChatEntry[] = [
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `history-${index}`,
        kind: "assistant-markdown" as const,
        text: `History ${index}`,
      })),
      {
        id: "live",
        kind: "assistant-markdown",
        text: "first line",
        streaming: true,
      },
    ];

    const { rerender } = render(
      <div data-test-container="true" style={{ height: 240, width: 640 }}>
        <ChatVirtualList entries={shortEntries} />
      </div>,
    );

    const longEntries = shortEntries.map((entry) =>
      entry.id === "live"
        ? { ...entry, text: `${entry.text}\n${Array.from({ length: 80 }, (_, index) => `new word ${index}`).join(" ")}` }
        : entry,
    );

    rerender(
      <div data-test-container="true" style={{ height: 240, width: 640 }}>
        <ChatVirtualList entries={longEntries} />
      </div>,
    );

    await new Promise((resolve) => setTimeout(resolve, 5));

    const scroller = screen.getByTestId("virtual-scroll");
    // The newest content is rendered, and the scroller is driven to its
    // bottom (scrollTop pinned to scrollHeight) rather than left behind.
    expect(scroller.textContent).toMatch(/new word\s*79/);
    expect(scroller.scrollTop).toBe(scroller.scrollHeight);
  });
});
