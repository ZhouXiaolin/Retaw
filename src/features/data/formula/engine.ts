// Hyperformula wrapper — the bridge between the table model and the
// spreadsheet engine.
//
// One HyperFormula instance per evaluation pass. Each table becomes one
// sheet; each record is a row (data starts at row 2; row 1 is a header echo
// for debugging). Formula fields are written as live `=…` formulas;
// non-formula fields are plain values. After a recompute, formula cells are
// read back and merged into a derived record set.
//
// The engine is stateless across calls (a fresh HF instance per evaluation)
// but idempotent: the same input always yields the same derived cells. The
// store calls `evaluateFormulas` whenever records or fields change. HF's
// batch API is fast enough for hundreds of rows; revisit beyond ~1k.
import { HyperFormula, type CellValue as HFCellValue } from "hyperformula";
import type { CellValue, DataRecord, Table } from "../types";
import { buildLayout, translateForRow, type SheetLayout } from "./dsl";

/** Header row sits at HF row 0 (1-based row 1). Data starts at HF row 1. */
const HEADER_ROW_INDEX = 0;
const FIRST_DATA_ROW_INDEX = 1;
/** 1-based row number for DSL translation (HF addresses are 1-based in A1). */
const FIRST_DATA_ROW = FIRST_DATA_ROW_INDEX + 1;

/** Coerce a CellValue into something Hyperformula accepts. CellValue minus
 *  string[] (no spreadsheet representation) becomes null. */
function toHF(v: CellValue | undefined): string | number | boolean | null {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return null;
  return v;
}

/** Coerce a Hyperformula cell value back to CellValue. Errors surface as a
 *  `#ERR`-style token the renderer can style; primitives pass through. */
function fromHF(v: HFCellValue): CellValue {
  if (v === null || v === undefined) return null;
  // DetailedCellError carries a `.type` like "DIV_BY_ZERO".
  if (typeof v === "object" && v !== null && "type" in v) {
    const err = v as { type?: string };
    return `#${(err.type ?? "ERR").toUpperCase()}`;
  }
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return v;
  return null;
}

export interface EvaluatedTable {
  /** recordId → fieldId → computed value, ONLY for formula fields. */
  formulaValues: Record<string, Record<string, CellValue>>;
}

/**
 * Synchronise a table's records + fields into a fresh HF sheet, recompute,
 * and read back formula cell values.
 *
 * `derivedInputs` carries rollup (and any other pre-computed derived) cell
 * values keyed by recordId → fieldId. When a field is a rollup, its value is
 * read from there (not the raw record — rollup cells are never stored) so a
 * formula can reference the rollup column as a scalar. This is the bridge that
 * forms the rollup → formula multi-layer derived chain (CONTEXT.md §反应式计
 * 算模型). Omit it for plain single-layer formula evaluation.
 */
export function evaluateFormulas(
  table: Table,
  derivedInputs?: Record<string, Record<string, CellValue>>,
): EvaluatedTable {
  const formulaFields = table.fields.filter((f) => f.type === "formula" && f.formula);
  if (formulaFields.length === 0) return { formulaValues: {} };

  const layout: SheetLayout = buildLayout(table.fields);
  const hf = HyperFormula.buildEmpty({ licenseKey: "gpl-v3" });
  const sheetName = table.id;
  hf.addSheet(sheetName);
  const sheetId = hf.getSheetId(sheetName);
  if (sheetId === undefined) {
    hf.destroy();
    return { formulaValues: {} };
  }

  // Header echo (aids debugging via getCellSerialized; never evaluated).
  const headerRow: (string | null)[] = table.fields.map((f) => f.name);
  hf.setCellContents({ sheet: sheetId, row: HEADER_ROW_INDEX, col: 0 }, [headerRow]);

  // Write each record's row.
  table.records.forEach((rec, ri) => {
    const hfRow = ri + FIRST_DATA_ROW_INDEX;
    const row: (string | number | boolean | null)[] = table.fields.map((field) => {
      if (field.type === "formula" && field.formula) {
        const a1 = translateForRow(field.formula, ri + FIRST_DATA_ROW, layout, table.fields);
        return `=${a1}`;
      }
      // Rollup columns are derived read-only inputs: feed their pre-computed
      // value into HF so same-table formulas can read it as a scalar.
      if (field.type === "rollup" && derivedInputs) {
        const v = derivedInputs[rec.id]?.[field.id];
        return toHF(v);
      }
      return toHF(rec.cells[field.id]);
    });
    hf.setCellContents({ sheet: sheetId, row: hfRow, col: 0 }, [row]);
  });

  const formulaValues: EvaluatedTable["formulaValues"] = {};
  for (const field of formulaFields) {
    const ci = table.fields.findIndex((f) => f.id === field.id);
    table.records.forEach((rec, ri) => {
      const v = hf.getCellValue({ sheet: sheetId, row: ri + FIRST_DATA_ROW_INDEX, col: ci });
      const recValues = (formulaValues[rec.id] ??= {});
      recValues[field.id] = fromHF(v);
    });
  }

  hf.destroy();
  return { formulaValues };
}

/** Evaluate a single predicate expression against a table + record, returning
 *  a boolean (or null if it errors). Used by the rule engine to evaluate
 *  inline `condition`s. The expression uses the same `{field}` DSL as formula
 *  fields. */
export function evaluatePredicate(
  table: Table,
  record: DataRecord,
  expr: string,
): boolean | null {
  if (!expr.trim()) return true;
  const layout: SheetLayout = buildLayout(table.fields);
  const hf = HyperFormula.buildEmpty({ licenseKey: "gpl-v3" });
  hf.addSheet(table.id);
  const sheetId = hf.getSheetId(table.id);
  if (sheetId === undefined) {
    hf.destroy();
    return null;
  }

  // Write the record's row so the predicate can read sibling cells.
  hf.setCellContents(
    { sheet: sheetId, row: HEADER_ROW_INDEX, col: 0 },
    [table.fields.map((f) => f.name)],
  );
  hf.setCellContents(
    { sheet: sheetId, row: FIRST_DATA_ROW_INDEX, col: 0 },
    [
      table.fields.map((field) => {
        const raw = record.cells[field.id];
        if (field.type === "formula" && field.formula) {
          const a1 = translateForRow(field.formula, FIRST_DATA_ROW, layout, table.fields);
          return `=${a1}`;
        }
        return toHF(raw);
      }),
    ],
  );

  // Write the predicate as a formula in a spare row below.
  const a1 = translateForRow(expr, FIRST_DATA_ROW, layout, table.fields);
  const predRow = FIRST_DATA_ROW_INDEX + 1;
  hf.setCellContents({ sheet: sheetId, row: predRow, col: 0 }, [[`=${a1}`]]);

  const v = hf.getCellValue({ sheet: sheetId, row: predRow, col: 0 });
  hf.destroy();
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  return null;
}
