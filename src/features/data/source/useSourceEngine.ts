// React hook that runs the source engine for a table while its editor is
// mounted. Stops on unmount so hidden tables don't poll.
//
// Scheduling: find the smallest `everyMs` across the table's source fields and
// tick at that cadence (a faster field drives the clock; slower fields are
// satisfied by the same tick since `runSourceTick` fetches everything). When
// the tab is hidden, the interval is paused (visibility throttling) to avoid
// wasted requests — see design doc §4.
//
// CRITICAL: the effect must NOT depend on the `table` object itself. Every
// `setSourceValue` write produces a new `table` reference (immer), so a
// `[table]` dep would tear down + re-run the effect on each tick, and since
// `start()` fires an immediate tick, that becomes a synchronous infinite loop
// (Maximum update depth exceeded). Instead we key on stable primitives (table
// id + cadence) and read the latest table from a ref each tick.
import { useEffect, useRef } from "react";
import type { Table } from "../types";
import { runSourceTick } from "./engine";

export function useSourceEngine(table: Table | null): void {
  const tickRef = useRef(0);
  // Always-current table reference; updated every render without subscribing
  // the effect to it.
  const tableRef = useRef(table);
  tableRef.current = table;

  // Stable cadence: only recompute the interval when the fastest source
  // field's `everyMs` actually changes, not on every record/cell edit.
  const sourceFields = table?.fields.filter((f) => f.type === "source" && f.source) ?? [];
  const hasSources = sourceFields.length > 0;
  const intervals = sourceFields.map((f) => f.source!.everyMs);
  const everyMs = hasSources ? Math.max(2000, Math.min(...intervals, 60000)) : 0;
  const tableId = table?.id ?? "";

  useEffect(() => {
    if (!hasSources || everyMs === 0) return;

    let timer: ReturnType<typeof setInterval> | null = null;

    const tick = () => {
      tickRef.current += 1;
      // Read the latest table from the ref so structural changes (added rows,
      // edited param fields) are respected each tick — without re-subscribing
      // the effect to the table object.
      const current = tableRef.current;
      if (current) void runSourceTick(current, tickRef.current);
    };

    const start = () => {
      if (timer) return;
      timer = setInterval(tick, everyMs);
      // Fire one immediate tick so values appear without waiting. Defer to a
      // microtask so it doesn't run during the commit that mounted the effect
      // (which can interact badly with concurrent rendering).
      Promise.resolve().then(tick);
    };
    const stop = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };

    // Visibility throttling: pause when the tab is hidden.
    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };
    document.addEventListener("visibilitychange", onVisibility);

    if (!document.hidden) start();

    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // Intentionally NOT depending on `table` — see the file header.
  }, [hasSources, everyMs, tableId]);
}
