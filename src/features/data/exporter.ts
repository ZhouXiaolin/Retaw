// Table export helpers — CSV (what you see) and JSON (full round-trip).
//
// CSV exports the *derived* view: formula/source values are resolved so the
// file matches the screen. JSON exports the raw table definition (fields,
// records, dataSources, rules, views) so it can be re-imported losslessly.
//
// Both trigger a browser download via a synthetic <a> + Blob. In the Tauri
// build this still works (the webview handles blob downloads); a future native
// file-save dialog could replace the anchor click.
import type { DataRecord, Table } from "./types";
import { computeDerivedMap } from "./store";

/** Resolve a table's records with derived values overlaid (source values are
 *  already in the raw cells). Exported so CSV matches the rendered grid.
 *
 *  Shares the two-layer derived computation with `useDerivedRecords` via
 *  `computeDerivedMap`, so export and screen never drift. The optional `tables`
 *  map is needed only when the table has rollup fields (rollup does a
 *  cross-table reverse lookup); without it, rollup columns stay empty in the
 *  export. */
export function resolveRecords(
  table: Table,
  tables?: Record<string, Table>,
): DataRecord[] {
  const derived = computeDerivedMap(table, tables ?? { [table.id]: table });
  return table.records.map((r) => {
    const d = derived.get(r.id);
    return d ?? r;
  });
}

/** Quote a CSV cell: wrap in quotes if it contains comma/quote/newline, and
 *  double any embedded quotes. */
function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = Array.isArray(v) ? v.join(", ") : String(v);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Export the table as CSV (header row = field names, one row per record).
 *  Uses resolved values so formula/source/rollup cells appear computed. Pass
 *  `tables` so rollup columns resolve (cross-table reverse lookup). */
export function exportCsv(table: Table, tables?: Record<string, Table>): string {
  const records = resolveRecords(table, tables);
  const header = table.fields.map((f) => csvCell(f.name)).join(",");
  const lines = [header];
  for (const r of records) {
    lines.push(table.fields.map((f) => csvCell(r.cells[f.id])).join(","));
  }
  // CRLF for max spreadsheet-app compatibility (Excel).
  return lines.join("\r\n") + "\r\n";
}

/** Export the full table as pretty JSON — fields, records, views, dataSources,
 *  rules. This is the lossless round-trip format. */
export function exportJson(table: Table): string {
  return JSON.stringify(table, null, 2);
}

/** Trigger a browser download of `content` as `filename`. */
export function downloadFile(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Revoke on the next tick so the download has time to start.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Sanitise a table name into a filesystem-safe slug. */
function slugify(name: string): string {
  return name.replace(/[^\w\u4e00-\u9fa5.-]+/g, "_").replace(/^_+|_+$/g, "") || "table";
}

/** Convenience: export + download CSV. Pass `tables` so rollup columns
 *  resolve. */
export function downloadCsv(table: Table, tables?: Record<string, Table>): void {
  downloadFile(exportCsv(table, tables), `${slugify(table.name)}.csv`, "text/csv;charset=utf-8");
}

/** Convenience: export + download JSON. */
export function downloadJson(table: Table): void {
  downloadFile(exportJson(table), `${slugify(table.name)}.json`, "application/json");
}
