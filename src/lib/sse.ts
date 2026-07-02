// Fetch-based SSE streamer for the prompt endpoint.
// We parse `text/event-stream` manually (EventSource can't POST), yielding
// typed events the chat view consumes for streaming fade-in rendering.
import { promptUrl, type PromptRequest, type SseEvent } from "./api";

// SseEvent (the discriminated union mirroring flown-server's bridge.rs) is
// generated into ./api/bindings by ts-rs. Re-exported here for the chat hook.
export type { SseEvent };

/**
 * Stream a prompt. Calls `onEvent` for each SSE event as it arrives.
 * Resolves when the stream closes (agent_end / [DONE]).
 */
export async function streamPrompt(
  projectId: string,
  convId: string,
  req: PromptRequest,
  onEvent: (e: SseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(promptUrl(projectId, convId), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(`prompt failed: ${res.status} ${res.statusText}`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    // Sequential reads are inherent to streaming — each chunk only arrives
    // after the previous one; they can't be parallelized.
    // react-doctor-disable-next-line async-await-in-loop
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE frames are separated by a blank line. Process complete frames.
    let sep: number;
    // indexOf finds the frame delimiter in the growing buffer; this is the
    // SSE framing scan, not a repeated membership lookup to memoize in a Set.
    // react-doctor-disable-next-line js-set-map-lookups
    while ((sep = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const evt = parseFrame(frame);
      if (evt) onEvent(evt);
    }
  }
}

function parseFrame(frame: string): SseEvent | null {
  // Each frame is a series of `data: <json>` lines; concatenate them.
  const dataLines = frame
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trimStart());
  if (dataLines.length === 0) return null;
  const payload = dataLines.join("\n");
  if (payload === "[DONE]") return { type: "agent_end" };
  try {
    return JSON.parse(payload) as SseEvent;
  } catch {
    return null;
  }
}
