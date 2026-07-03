// React hook that watches a table's derived records and fires `field-change`
// rules when any cell value (manual, source, or computed-formula) changes.
//
// Why watch derived records, not raw: rules need to see formula results (e.g.
// "盈亏 < 0"). Formula cells are overlaid at render time via
// `useDerivedRecords`, so we diff the derived snapshot each render. This means
// rule firing is tied to re-renders of the editor — acceptable for Phase 1
// (the editor is always mounted while the table is open).
//
// Re-fire guard: the effect keys on a content hash of the derived snapshot so
// it only re-runs when a cell value actually changed — not on every render
// (which would include re-renders caused by our own `notify` writes). Each
// (record, field) is compared to the previous snapshot; only genuine diffs fire.
import { useEffect, useRef } from "react";
import type { Table } from "../types";
import { useDataStore, useDerivedRecords } from "../store";
import { computeFieldChangeFirings } from "./engine";

export function useRuleEngine(table: Table): void {
  const derived = useDerivedRecords(table.id);
  const rules = table.rules ?? [];
  const hasRules = rules.length > 0;

  // Build a content hash of the current derived snapshot so the effect only
  // re-runs when something actually changed. Using JSON of all cells is O(rows
  // × fields) but tables are small in Phase 1; revisit if they grow.
  let snapshotKey = "";
  if (hasRules) {
    const parts: string[] = [];
    for (const rec of table.records) {
      const derivedRec = derived.get(rec.id) ?? rec;
      for (const field of table.fields) {
        parts.push(`${rec.id}/${field.id}=${JSON.stringify(derivedRec.cells[field.id] ?? null)}`);
      }
    }
    snapshotKey = parts.join("|");
  }

  // Previous snapshot key + per-cell values for diffing.
  const prevKeyRef = useRef<string>("");
  const prevCellsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (!hasRules) {
      prevKeyRef.current = "";
      prevCellsRef.current.clear();
      return;
    }
    // Skip the very first run — we have no baseline to diff against, so firing
    // would treat every cell as "changed" and spam notifications on mount.
    const isFirstRun = prevKeyRef.current === "";
    if (isFirstRun) {
      prevKeyRef.current = snapshotKey;
      // Seed the per-cell map without firing.
      prevCellsRef.current = buildCellMap(table, derived);
      return;
    }
    // No change since last run → nothing to do.
    if (prevKeyRef.current === snapshotKey) return;
    prevKeyRef.current = snapshotKey;

    const prev = prevCellsRef.current;
    const next = buildCellMap(table, derived);
    const runRuleActions = useDataStore.getState().runRuleActions;

    for (const rec of table.records) {
      for (const field of table.fields) {
        const key = `${rec.id}/${field.id}`;
        const oldVal = prev.get(key);
        const newVal = next.get(key);
        if (oldVal !== undefined && oldVal !== newVal) {
          const firings = computeFieldChangeFirings(table, field.id, rec.id);
          for (const f of firings) {
            runRuleActions(table.id, f.record.id, f.rule.actions);
          }
        }
      }
    }
    prevCellsRef.current = next;
    // Re-run only when the derived snapshot's content changes.
  }, [snapshotKey, hasRules, table, derived]);
}

/** Build recordId/fieldId → stringified value for the current snapshot. */
function buildCellMap(
  table: Table,
  derived: Map<string, { id: string; cells: Record<string, unknown> }>,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const rec of table.records) {
    const derivedRec = derived.get(rec.id);
    const cells = derivedRec ? derivedRec.cells : rec.cells;
    for (const field of table.fields) {
      out.set(`${rec.id}/${field.id}`, JSON.stringify(cells[field.id] ?? null));
    }
  }
  return out;
}
