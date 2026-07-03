// Rollup engine — cross-table aggregation (relation-algebra over a reverse-
// lookup record set).
//
// A `rollup` field lives on a *master* table. Its value for each master record
// is computed by:
//   1. REVERSE LOOKUP — find every record in the *detail* table whose relation
//      field (named by `through`) points at this master record. That set is the
//      rollup's working set (CONTEXT.md §关联反查).
//   2. EVALUATE the field's `formula` over that set. The formula is a friendly
//      relation-algebra DSL — `SUM/AVG/MIN/MAX/COUNT` aggregates, `{field}`
//      array references that resolve per detail record, element-wise
//      arithmetic (`{价格}*{数量}`), and equality predicates (`{方向}="买入"`)
//      that filter the set (CONTEXT.md §聚合: selection / projection /
//      aggregation).
//
// The engine is a stateless pure function: given the table map and a master
// table id, it returns `Record<recordId, Record<fieldId, CellValue>>` for the
// rollup fields only — to be merged into the same derived map as formulas. It
// deliberately does NOT replace HyperFormula (same-table formulas stay there);
// it is the peer module described in docs/adr/0001 + the rollup ADR.
//
// Errors surface as a `#ERR` token (mirrors the formula engine) so the
// renderer can style them; a missing detail table, an unknown field, or a
// type mismatch never crashes the render. See docs/adr/0001 (rollup engine
// section) and CONTEXT.md §反应式计算模型.
import type { CellValue, DataRecord, FieldConfig, Table } from "../types";

/** Sentinel returned for any rollup evaluation error. The renderer styles it
 *  red, mirroring the formula engine's `#TYPE` tokens. */
const ERR = "#ERR";

export interface EvaluatedRollupTable {
  /** recordId → fieldId → computed rollup value, ONLY for rollup fields. */
  rollupValues: Record<string, Record<string, CellValue>>;
}

/** Evaluate every rollup field on `masterTableId` against the table map.
 *
 *  Returns the rollup cells keyed by record/field, ready to merge into the
 *  derived record map alongside formula values. Tables without rollup fields
 *  return an empty map (cheap short-circuit, like the formula engine). */
export function evaluateRollups(
  tables: Record<string, Table>,
  masterTableId: string,
): EvaluatedRollupTable {
  const master = tables[masterTableId];
  if (!master) return { rollupValues: {} };
  const rollupFields = master.fields.filter((f) => f.type === "rollup" && f.rollup);
  if (rollupFields.length === 0) return { rollupValues: {} };

  const rollupValues: EvaluatedRollupTable["rollupValues"] = {};
  for (const field of rollupFields) {
    for (const rec of master.records) {
      const value = evaluateOneRollup(tables, field, rec);
      const recValues = (rollupValues[rec.id] ??= {});
      recValues[field.id] = value;
    }
  }
  return { rollupValues };
}

/** Evaluate a single rollup field for a single master record. Module-private;
 *  the renderer and store go through `evaluateRollups`. Kept separate so the
 *  per-record path is testable in isolation. */
function evaluateOneRollup(
  tables: Record<string, Table>,
  field: FieldConfig,
  masterRec: DataRecord,
): CellValue {
  const cfg = field.rollup;
  // A rollup field with no config (e.g. freshly created) is inert.
  if (!cfg) return null;

  const { tableId: detailTableId, fieldId: relFieldId } = cfg.through;
  const detail = tables[detailTableId];
  // Dangling through (detail table deleted) → #ERR, never crash.
  if (!detail) return ERR;

  // REVERSE LOOKUP: detail records whose relation cell points at this master.
  const set = reverseLookup(detail.records, relFieldId, masterRec.id);

  // Pre-resolve the detail table's fields so the expression evaluator can look
  // up `{字段名}` by name or id in O(1).
  try {
    return evaluateRollupExpression(cfg.formula, set, detail.fields);
  } catch {
    // Any parse/eval failure surfaces as #ERR rather than throwing the render.
    return ERR;
  }
}

/** Find every detail record whose `relFieldId` cell holds the master record's
 *  id. This is the reverse-lookup (CONTEXT.md §关联反查): "which detail rows
 *  point at me?". Null/empty/mismatched cells are skipped; a dangling id that
 *  matches no master simply contributes to no set (handled at the master side
 *  by producing no aggregation — see ADR on relation as bare pointer). */
function reverseLookup(
  detailRecords: DataRecord[],
  relFieldId: string,
  masterRecordId: string,
): DataRecord[] {
  const out: DataRecord[] = [];
  for (const r of detailRecords) {
    const v = r.cells[relFieldId];
    if (v === null || v === undefined || v === "") continue;
    if (String(v) === masterRecordId) out.push(r);
  }
  return out;
}

// ─── Expression DSL ─────────────────────────────────────────────────────────
//
// Grammar (informal), matching issue #10's examples:
//   expr      := term (("+" | "-") term)*
//   term      := factor (("*" | "/") factor)*
//   factor    := number | string | aggregate | "(" expr ")"
//   aggregate := NAME "(" inner ("," predicate)? ")"
//   inner     := element           // an element-wise expression
//   element   := ("{" field "}" | number | string) (op element)*
//   predicate := element ("=" | "!=" | ">" | "<" ...) value
//
// `NAME` ∈ SUM | AVG | MIN | MAX | COUNT. The aggregate's first argument is an
// element-wise expression evaluated PER detail record; if a second argument
// (a predicate) is present, only records where it holds are aggregated.
//
// Outside an aggregate, `{field}` is meaningless (there is no single record to
// read from) — so bare field refs may only appear inside an aggregate. This
// keeps the language honest about its set semantics.

const AGGREGATES = new Set(["SUM", "AVG", "MIN", "MAX", "COUNT"]);

/** A token produced by the lexer. */
type Tok =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "field"; v: string } // {name}
  | { t: "id"; v: string } // SUM, AVG, … (bare identifier)
  | { t: "op"; v: string } // + - * / = != > < >= <=
  | { t: "lp" }
  | { t: "rp" }
  | { t: "comma" };

/** Lexer — split the formula into tokens. Field refs use `{name}` (matching
 *  the formula DSL); string literals use double quotes; numbers are decimal. */
function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    if (c === "{") {
      const j = src.indexOf("}", i + 1);
      if (j === -1) throw new Error("unterminated field ref");
      toks.push({ t: "field", v: src.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if (c === '"') {
      const j = src.indexOf('"', i + 1);
      if (j === -1) throw new Error("unterminated string");
      toks.push({ t: "str", v: src.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    if (c === "(") {
      toks.push({ t: "lp" });
      i++;
      continue;
    }
    if (c === ")") {
      toks.push({ t: "rp" });
      i++;
      continue;
    }
    if (c === ",") {
      toks.push({ t: "comma" });
      i++;
      continue;
    }
    // Two-char operators first (!=, >=, <=) then single-char.
    const two = src.slice(i, i + 2);
    if (two === "!=" || two === ">=" || two === "<=") {
      toks.push({ t: "op", v: two });
      i += 2;
      continue;
    }
    if ("+-*/=<>".includes(c)) {
      toks.push({ t: "op", v: c });
      i++;
      continue;
    }
    // Number — digits and a single decimal point.
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < n && /[0-9.]/.test(src[j])) j++;
      const num = Number(src.slice(i, j));
      if (Number.isNaN(num)) throw new Error("bad number");
      toks.push({ t: "num", v: num });
      i = j;
      continue;
    }
    // Identifier (aggregate name) — A-Z letters.
    if (/[A-Za-z]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
      toks.push({ t: "id", v: src.slice(i, j).toUpperCase() });
      i = j;
      continue;
    }
    throw new Error(`unexpected char ${c}`);
  }
  return toks;
}

/** A recursive-descent parser/evaluator. We evaluate as we parse (no separate
 *  AST) because rollup expressions are tiny; building an AST would add a layer
 *  with no win. The cursor `pos` is closed over by the parse functions. */
function evaluateRollupExpression(
  src: string,
  set: DataRecord[],
  fields: FieldConfig[],
): CellValue {
  const toks = tokenize(src);
  let pos = 0;
  const peek = () => toks[pos];
  const eat = <T extends Tok>(pred: (t: Tok) => t is T): T => {
    const t = toks[pos];
    if (!t || !pred(t)) throw new Error(`unexpected token at ${pos}`);
    pos++;
    return t;
  };

  // Additive: term (("+"|"-") term)*
  function parseExpr(): CellValue {
    let left = parseTerm();
    while (peek()?.t === "op" && (peek() as { v: string }).v === "+" || (peek()?.t === "op" && (peek() as { v: string }).v === "-")) {
      const op = (toks[pos++] as { v: string }).v;
      const right = parseTerm();
      const a = asNumber(left);
      const b = asNumber(right);
      left = op === "+" ? a + b : a - b;
    }
    return left;
  }

  // Multiplicative: factor (("*"|"/") factor)*
  function parseTerm(): CellValue {
    let left = parseFactor();
    while (peek()?.t === "op" && ((peek() as { v: string }).v === "*" || (peek() as { v: string }).v === "/")) {
      const op = (toks[pos++] as { v: string }).v;
      const right = parseFactor();
      const a = asNumber(left);
      const b = asNumber(right);
      if (op === "*") left = a * b;
      else {
        if (b === 0) return ERR;
        left = a / b;
      }
    }
    return left;
  }

  // Factor: number | string | aggregate | "(" expr ")"
  function parseFactor(): CellValue {
    const t = peek();
    if (!t) throw new Error("unexpected end");
    if (t.t === "num") {
      pos++;
      return t.v;
    }
    if (t.t === "str") {
      pos++;
      return t.v;
    }
    if (t.t === "lp") {
      pos++;
      const v = parseExpr();
      eat(isRp);
      return v;
    }
    if (t.t === "id" && AGGREGATES.has(t.v)) {
      return parseAggregate();
    }
    throw new Error(`unexpected token ${JSON.stringify(t)}`);
  }

  // aggregate := NAME "(" [element] ("," predicate)? ")"
  // Evaluates the element-wise expression once per record in the set,
  // optionally filtered by the predicate, then applies the aggregate fn.
  // An *empty* element (COUNT()) means "count the records themselves" — no
  // per-record value is projected; only the filter (if any) gates membership.
  function parseAggregate(): CellValue {
    const name = (toks[pos++] as { v: string }).v;
    eat(isLp);
    // Capture the source span of the element-wise expression by recording the
    // token cursor; the element parser consumes tokens until a comma or `)`.
    // Empty element (COUNT()) is allowed: elementStart === elementEnd.
    const elementStart = pos;
    if (peek()?.t !== "comma" && peek()?.t !== "rp") {
      parseElement(); // validate + advance past the element expression
    }
    const elementEnd = pos;
    const hasElement = elementEnd > elementStart;
    // Optional predicate.
    let predicateStart = -1;
    let predicateEnd = -1;
    if (peek()?.t === "comma") {
      pos++; // consume comma
      predicateStart = pos;
      parsePredicate();
      predicateEnd = pos;
    }
    eat(isRp);

    // COUNT with no element and no predicate just tallies the set size; an
    // empty element with another aggregate (e.g. SUM()) is meaningless → ERR.
    if (!hasElement && name !== "COUNT") return ERR;

    // Now evaluate: for each record, evaluate the element (and predicate) by
    // re-walking the captured token spans with that record bound.
    const values: number[] = [];
    for (const rec of set) {
      if (predicateStart !== -1) {
        const ok = evalPredicateSpan(toks, predicateStart, predicateEnd, rec, fields);
        if (!ok) continue;
      }
      // No element (COUNT()): contribute a 1 per surviving record.
      if (!hasElement) {
        values.push(1);
        continue;
      }
      const v = evalElementSpan(toks, elementStart, elementEnd, rec, fields);
      if (v === ERR) return ERR;
      values.push(asNumber(v));
    }
    return aggregate(name, values);
  }

  // Element-wise: a chain of field-refs / numbers / strings joined by ops.
  // Validates token shape; actual per-record evaluation happens in
  // evalElementSpan. Stops at a comma or `)` (the aggregate's argument list).
  function parseElement(): void {
    // One primary (field/num/str) then optional (op primary)*.
    const first = peek();
    if (!first || (first.t !== "field" && first.t !== "num" && first.t !== "str" && first.t !== "lp")) {
      throw new Error("expected element primary");
    }
    // Consume the whole primary (which may itself be parenthesised).
    consumePrimary();
    while (peek()?.t === "op" && (peek() as { v: string }).v !== "=" && (peek() as { v: string }).v !== "!=" && (peek() as { v: string }).v !== ">" && (peek() as { v: string }).v !== "<" && (peek() as { v: string }).v !== ">=" && (peek() as { v: string }).v !== "<=") {
      pos++; // op
      consumePrimary();
    }
  }

  // Predicate: element OP value. Just validates shape.
  function parsePredicate(): void {
    parseElement();
    const op = peek();
    if (!op || op.t !== "op") throw new Error("expected comparison op");
    pos++;
    consumePrimary();
  }

  // Consume a primary token (field/num/str) or a parenthesised sub-element.
  function consumePrimary(): void {
    const t = peek();
    if (!t) throw new Error("unexpected end");
    if (t.t === "field" || t.t === "num" || t.t === "str") {
      pos++;
      return;
    }
    if (t.t === "lp") {
      pos++;
      parseElement();
      eat(isRp);
      return;
    }
    throw new Error(`unexpected primary ${JSON.stringify(t)}`);
  }

  const result = parseExpr();
  if (pos !== toks.length) throw new Error("trailing tokens");
  return result;
}

// ─── Per-record span evaluators ─────────────────────────────────────────────

/** Evaluate an element-wise token span against a single detail record. Returns
 *  a number/string/boolean — the per-record projection (π in relation algebra).
 *  Field refs resolve by name then id against the detail table's fields. */
function evalElementSpan(
  toks: Tok[],
  start: number,
  end: number,
  rec: DataRecord,
  fields: FieldConfig[],
): CellValue {
  let p = start;
  const at = () => toks[p];

  function primary(): CellValue {
    const t = at();
    if (t.t === "num") {
      p++;
      return t.v;
    }
    if (t.t === "str") {
      p++;
      return t.v;
    }
    if (t.t === "field") {
      p++;
      const field = findField(t.v.trim(), fields);
      if (!field) throw new Error(`unknown field {${t.v}}`);
      return rec.cells[field.id] ?? null;
    }
    if (t.t === "lp") {
      p++;
      const v = element();
      if (at()?.t !== "rp") throw new Error("missing )");
      p++;
      return v;
    }
    throw new Error("bad primary");
  }

  function element(): CellValue {
    let left = primary();
    while (p < end && at()?.t === "op" && "+-*/".includes((at() as { v: string }).v)) {
      const op = (toks[p++] as { v: string }).v;
      const right = primary();
      const a = asNumber(left);
      const b = asNumber(right);
      if (op === "+") left = a + b;
      else if (op === "-") left = a - b;
      else if (op === "*") left = a * b;
      else {
        if (b === 0) return ERR;
        left = a / b;
      }
    }
    return left;
  }

  return element();
}

/** Evaluate a predicate span against a single detail record. Supports = and !=
 *  (string/number equality), plus ordered comparisons (>, <, >=, <=) for
 *  numbers. Returns true if the record passes the filter (σ in relation
 *  algebra). */
function evalPredicateSpan(
  toks: Tok[],
  start: number,
  end: number,
  rec: DataRecord,
  fields: FieldConfig[],
): boolean {
  // A predicate is element OP primary — reuse the element evaluator for the
  // left side, then read the op + right primary directly. We locate the
  // comparison operator first, then slice-evaluate each side around it.
  const opIdx = findComparisonOp(toks, start, end);
  if (opIdx === -1) throw new Error("predicate missing comparison op");
  const op = toks[opIdx] as { v: string };

  const left = evalElementSpan(toks, start, opIdx, rec, fields);
  // Right side is a single primary (number/string/field).
  let right: CellValue;
  const rt = toks[opIdx + 1];
  if (!rt) throw new Error("predicate missing right side");
  if (rt.t === "num") right = rt.v;
  else if (rt.t === "str") right = rt.v;
  else if (rt.t === "field") {
    const field = findField(rt.v.trim(), fields);
    if (!field) throw new Error(`unknown field {${rt.v}}`);
    right = rec.cells[field.id] ?? null;
  } else {
    throw new Error("bad predicate right side");
  }

  switch (op.v) {
    case "=":
      return looseEqual(left, right);
    case "!=":
      return !looseEqual(left, right);
    case ">":
      return asNumber(left) > asNumber(right);
    case "<":
      return asNumber(left) < asNumber(right);
    case ">=":
      return asNumber(left) >= asNumber(right);
    case "<=":
      return asNumber(left) <= asNumber(right);
    default:
      throw new Error(`bad predicate op ${op.v}`);
  }
}

/** Find the index of the top-level comparison operator (= != > < >= <=) within
 *  a token span, skipping any nested parentheses. Returns -1 if none. */
function findComparisonOp(toks: Tok[], start: number, end: number): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    const t = toks[i];
    if (t.t === "lp") depth++;
    else if (t.t === "rp") depth--;
    else if (t.t === "op" && depth === 0 && "=<>!".includes(t.v[0])) {
      return i;
    }
  }
  return -1;
}

// ─── Small helpers ──────────────────────────────────────────────────────────

/** Match a `{name}` against a field by display name first, then id. Mirrors
 *  the formula DSL's findField so users can reference fields either way. */
function findField(name: string, fields: FieldConfig[]): FieldConfig | undefined {
  return (
    fields.find((f) => f.name === name) ??
    fields.find((f) => f.id === name)
  );
}

/** Apply an aggregate function to a (possibly empty) list of numbers. */
function aggregate(name: string, values: number[]): CellValue {
  switch (name) {
    case "SUM":
      return values.reduce((a, b) => a + b, 0);
    case "COUNT":
      return values.length;
    case "AVG":
      return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
    case "MIN":
      return values.length === 0 ? null : Math.min(...values);
    case "MAX":
      return values.length === 0 ? null : Math.max(...values);
    default:
      return ERR;
  }
}

/** Coerce a CellValue to a number for arithmetic. Non-numeric strings throw
 *  (caught by the outer try → #ERR). */
function asNumber(v: CellValue): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === null || v === undefined || v === "") throw new Error("not a number");
  if (typeof v === "string") {
    const n = Number(v);
    if (Number.isNaN(n)) throw new Error(`not a number: ${v}`);
    return n;
  }
  throw new Error("not a number");
}

/** Loose equality for the `=`/`!=` predicates: compares string forms so a
 *  numeric field can match a string literal like `="买入"`. */
function looseEqual(a: CellValue, b: CellValue): boolean {
  return String(a) === String(b);
}

// ─── Token type guards ──────────────────────────────────────────────────────

const isRp = (t: Tok): t is Extract<Tok, { t: "rp" }> => t.t === "rp";
const isLp = (t: Tok): t is Extract<Tok, { t: "lp" }> => t.t === "lp";
