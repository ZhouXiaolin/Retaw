// Standalone perf-harness entry (mounted via createRoot in perf-streaming.html,
// never imported). The component below isn't exported, but only-export-components
// flags any component file regardless — disable it for this harness entry only.
/* eslint-disable react-doctor/only-export-components */
import { Profiler, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatVirtualList } from "../features/chat/ChatVirtualList";
import type { ChatEntry } from "../store/app";
import "katex/dist/katex.min.css";
import "../index.css";

const TOTAL_TOKENS = 1_800;
const TOKENS_PER_FRAME = 8;
const MAX_COMMIT_MS = 28;
const MAX_FRAME_GAP_MS = 50;
const MAX_LONG_TASK_MS = 50;
const MAX_P95_FRAME_GAP_MS = 34;

interface PerfResult {
  commits: number;
  failed: boolean;
  frameGaps: number[];
  longTasks: number[];
  maxCommitMs: number;
  maxFrameGapMs: number;
  maxLongTaskMs: number;
  p95FrameGapMs: number;
  reason?: string;
}

declare global {
  interface Window {
    __retawPerfResult?: PerfResult;
  }
}

function uid(index: number) {
  return `perf-${index}`;
}

function seedEntries(): ChatEntry[] {
  return Array.from({ length: 80 }, (_, index) => ({
    id: uid(index),
    kind: index % 7 === 0 ? "system-message" : index % 5 === 0 ? "user-message" : "assistant-markdown",
    text:
      index % 7 === 0
        ? `System checkpoint ${index}: warm canvas remains stable.`
        : index % 5 === 0
          ? `User asks for checkpoint ${index}.`
          : `Historical assistant paragraph ${index}.\n\n- Stable item A\n- Stable item B\n\n`,
  })) as ChatEntry[];
}

function tokenAt(index: number) {
  if (index === 120) return "\n\n```ts\n";
  if (index > 120 && index < 520) return `const value${index} = ${index};\n`;
  if (index === 520) return "```\n\n";
  if (index === 900) return "\n\n| file | status |\n| --- | --- |\n| app.tsx | changed |\n\n";
  return `word${index} `;
}

function percentile(values: number[], p: number) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

// Standalone perf-harness entry (mounted via createRoot below, not imported);
// there are no exports here, so only-export-components doesn't apply.
function PerfApp() {
  const [entries, setEntries] = useState<ChatEntry[]>(() => [
    ...seedEntries(),
    {
      id: "streaming-assistant",
      kind: "assistant-markdown",
      text: "",
      streaming: true,
      contentIndex: 0,
    },
  ]);

  const metrics = useMemo(
    () => ({
      commits: 0,
      frameGaps: [] as number[],
      longTasks: [] as number[],
      maxCommitMs: 0,
      lastFrameAt: performance.now(),
    }),
    [],
  );

  useEffect(() => {
    let observer: PerformanceObserver | null = null;
    if ("PerformanceObserver" in window) {
      try {
        observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) metrics.longTasks.push(entry.duration);
        });
        observer.observe({ entryTypes: ["longtask"] });
      } catch {
        observer = null;
      }
    }

    let raf = 0;
    const sampleFrame = (time: number) => {
      metrics.frameGaps.push(time - metrics.lastFrameAt);
      metrics.lastFrameAt = time;
      raf = requestAnimationFrame(sampleFrame);
    };
    raf = requestAnimationFrame(sampleFrame);

    let token = 0;
    let text = "";
    const stream = () => {
      for (let i = 0; i < TOKENS_PER_FRAME && token < TOTAL_TOKENS; i += 1) {
        text += tokenAt(token);
        token += 1;
      }

      setEntries((previous) => {
        const next = previous.slice();
        next[next.length - 1] = {
          ...next[next.length - 1],
          text,
          streaming: token < TOTAL_TOKENS,
        } as ChatEntry;

        if (token === 760 && !next.some((entry) => entry.id === "perf-tool")) {
          next.splice(next.length - 1, 0, {
            id: "perf-tool",
            kind: "tool",
            text: "",
            toolCallId: "tool-1",
            toolName: "bash",
            title: "bun run build",
          });
        }

        if (token === 1_160 && !next.some((entry) => entry.id === "perf-tool-result")) {
          next.splice(next.length - 1, 0, {
            id: "perf-tool-result",
            kind: "tool-result",
            text: "Done",
            toolCallId: "tool-1",
            toolName: "edit",
            isError: false,
            details: {
              diff: Array.from({ length: 180 }, (_, line) =>
                line % 3 === 0 ? `+added line ${line}` : line % 3 === 1 ? `-removed line ${line}` : ` context line ${line}`,
              ).join("\n"),
            },
          });
        }

        return next;
      });

      if (token < TOTAL_TOKENS) {
        requestAnimationFrame(stream);
        return;
      }

      requestAnimationFrame(() => {
        cancelAnimationFrame(raf);
        observer?.disconnect();
        const result: PerfResult = {
          commits: metrics.commits,
          failed: false,
          frameGaps: metrics.frameGaps,
          longTasks: metrics.longTasks,
          maxCommitMs: metrics.maxCommitMs,
          maxFrameGapMs: Math.max(0, ...metrics.frameGaps),
          maxLongTaskMs: Math.max(0, ...metrics.longTasks),
          p95FrameGapMs: percentile(metrics.frameGaps, 0.95),
        };

        const failures = [
          result.maxCommitMs > MAX_COMMIT_MS ? `maxCommit ${result.maxCommitMs.toFixed(1)}ms > ${MAX_COMMIT_MS}ms` : null,
          result.maxFrameGapMs > MAX_FRAME_GAP_MS ? `maxFrameGap ${result.maxFrameGapMs.toFixed(1)}ms > ${MAX_FRAME_GAP_MS}ms` : null,
          result.p95FrameGapMs > MAX_P95_FRAME_GAP_MS ? `p95FrameGap ${result.p95FrameGapMs.toFixed(1)}ms > ${MAX_P95_FRAME_GAP_MS}ms` : null,
          result.maxLongTaskMs > MAX_LONG_TASK_MS ? `longTask ${result.maxLongTaskMs.toFixed(1)}ms > ${MAX_LONG_TASK_MS}ms` : null,
        ].filter(Boolean);

        result.failed = failures.length > 0;
        result.reason = failures.join("; ") || undefined;
        window.__retawPerfResult = result;
      });
    };

    requestAnimationFrame(stream);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [metrics]);

  return (
    <Profiler
      id="chat-stream"
      onRender={(_, __, actualDuration) => {
        metrics.commits += 1;
        metrics.maxCommitMs = Math.max(metrics.maxCommitMs, actualDuration);
      }}
    >
      <div style={{ height: 720, width: 900, margin: "0 auto" }}>
        <ChatVirtualList entries={entries} />
      </div>
    </Profiler>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<PerfApp />);
