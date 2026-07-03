// Formula DSL → Hyperformula A1 translation.
//
// Users never write A1 references. Instead they reference sibling fields in
// the same record by name:
//
//   ({现价} - {买入价}) * {持仓}
//
// `translateForRow` rewrites every `{name}` to the A1 address of that field
// for the given row, so the resulting expression can be handed to Hyperformula
// as a single cell formula. `{name}` may also be a field id; both are matched.
//
// Errors surface as `[ref:未知]` markers (kept in the output, which Hyperformula
// will turn into a parse error) so callers can show a meaningful message.
import type { FieldConfig } from "../types";

/** A stable per-table map: field id → Hyperformula column letter. Built once
 *  per table load and rebuilt only when fields are added/removed/reordered.
 *  Row 1 is reserved as a header echo (unused by evaluation but keeps the math
 *  readable when debugging); data starts at row 2. */
export interface SheetLayout {
  /** fieldId → column letter (A, B, C, …). */
  columnOf: Record<string, string>;
  /** Ordered list of field ids matching the sheet's columns. */
  fields: string[];
}

/** Spreadsheet column letter for a 0-based index: 0→A, 25→Z, 26→AA, 52→BA. */
export function columnLetter(index: number): string {
  let n = index;
  let s = "";
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** Build a layout from an ordered field list. Column order = field order. */
export function buildLayout(fields: FieldConfig[]): SheetLayout {
  const columnOf: Record<string, string> = {};
  fields.forEach((f, i) => {
    columnOf[f.id] = columnLetter(i);
  });
  return { columnOf, fields: fields.map((f) => f.id) };
}

/** Match `{name}` against a field by display name first, then id. Returns the
 *  field or null. */
function findField(name: string, fields: FieldConfig[]): FieldConfig | undefined {
  const trimmed = name.trim();
  return (
    fields.find((f) => f.name === trimmed) ??
    fields.find((f) => f.id === trimmed)
  );
}

const REF_RE = /\{([^{}]+)\}/g;

/** Translate a DSL expression to an A1 formula for the given 1-based row.
 *  Unknown field refs are left as `[ref:NAME]` — Hyperformula will report a
 *  parse error, which the engine surfaces to the cell. */
export function translateForRow(
  expr: string,
  row: number,
  layout: SheetLayout,
  fields: FieldConfig[],
): string {
  return expr.replace(REF_RE, (_full, name: string) => {
    const field = findField(name, fields);
    if (!field) return `[ref:${name.trim()}]`;
    const col = layout.columnOf[field.id];
    if (!col) return `[ref:${name.trim()}]`;
    return `${col}${row}`;
  });
}

/** Evaluate a condition/predicate DSL expression for a record. Same translation
 *  as formula fields, but the caller is expected to interpret the boolean
 *  result. Used by the rule engine. Returns the A1 form, not the value. */
export function translatePredicate(
  expr: string,
  row: number,
  layout: SheetLayout,
  fields: FieldConfig[],
): string {
  // Same mechanics; predicates just happen to evaluate to boolean.
  return translateForRow(expr, row, layout, fields);
}
