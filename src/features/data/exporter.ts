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
import { evaluateFormulas } from "./formula/engine";

/** Resolve a table's records with formula values overlaid (source values are
 *  already in the raw cells). Exported so CSV matches the rendered grid. */
export function resolveRecords(table: Table): DataRecord[] {
  const { formulaValues } = evaluateFormulas(table);
  return table.records.map((r) => {
    const fv = formulaValues[r.id];
    return fv ? { id: r.id, cells: { ...r.cells, ...fv } } : r;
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
 *  Uses resolved values so formula/source cells appear computed. */
export function exportCsv(table: Table): string {
  const records = resolveRecords(table);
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

/** Convenience: export + download CSV. */
export function downloadCsv(table: Table): void {
  downloadFile(exportCsv(table), `${slugify(table.name)}.csv`, "text/csv;charset=utf-8");
}

/** Convenience: export + download JSON. */
export function downloadJson(table: Table): void {
  downloadFile(exportJson(table), `${slugify(table.name)}.json`, "application/json");
}
