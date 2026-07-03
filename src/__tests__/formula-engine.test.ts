import { beforeEach, describe, expect, it } from "vitest";
import { evaluateFormulas, evaluatePredicate } from "../features/data/formula/engine";
import { columnLetter, buildLayout, translateForRow } from "../features/data/formula/dsl";
import { computeFieldChangeFirings } from "../features/data/rules/engine";
import { runSourceTick } from "../features/data/source/engine";
import { exportCsv, exportJson, resolveRecords } from "../features/data/exporter";
import { resetDataStore, useDataStore } from "../features/data/store";
import type { DataRecord, FieldConfig, Table } from "../features/data/types";

/** Minimal table builder for engine tests. The first field is treated as the
 *  primary field (every table must have one). */
function mkTable(
  fields: FieldConfig[],
  records: DataRecord[],
  extra: Partial<Table> = {},
): Table {
  return {
    id: "tbl-test",
    name: "test",
    createdAt: "2024-01-01",
    fields,
    primaryFieldId: fields[0]?.id ?? "",
    records,
    views: [],
    activeViewId: "",
    ...extra,
  };
}

beforeEach(() => resetDataStore());

// ── DSL ────────────────────────────────────────────────────────────────────

describe("dsl", () => {
  it("columnLetter maps 0→A, 25→Z, 26→AA, 52→BA", () => {
    expect(columnLetter(0)).toBe("A");
    expect(columnLetter(25)).toBe("Z");
    expect(columnLetter(26)).toBe("AA");
    expect(columnLetter(52)).toBe("BA");
  });

  it("translateForRow resolves {name} to A1 for the given row", () => {
    const fields: FieldConfig[] = [
      { id: "buy", name: "买入价", type: "number", width: 100 },
      { id: "price", name: "现价", type: "number", width: 100 },
    ];
    const layout = buildLayout(fields);
    expect(translateForRow("({现价} - {买入价})", 2, layout, fields)).toBe("(B2 - A2)");
  });

  it("translateForRow leaves unknown refs as markers", () => {
    const fields: FieldConfig[] = [{ id: "a", name: "A", type: "number", width: 100 }];
    const layout = buildLayout(fields);
    expect(translateForRow("{未知} * 2", 2, layout, fields)).toBe("[ref:未知] * 2");
  });
});

// ── Formula engine ─────────────────────────────────────────────────────────

describe("evaluateFormulas", () => {
  it("computes (现价 - 买入价) × 持仓 per record", () => {
    const table = mkTable(
      [
        { id: "buy", name: "买入价", type: "number", width: 100 },
        { id: "qty", name: "持仓", type: "number", width: 100 },
        { id: "price", name: "现价", type: "number", width: 100 },
        { id: "pnl", name: "盈亏", type: "formula", width: 120, formula: "({现价} - {买入价}) * {持仓}" },
      ],
      [
        { id: "r1", cells: { buy: 150, qty: 100, price: 175 } },
        { id: "r2", cells: { buy: 200, qty: 50, price: 180 } },
      ],
    );
    const ev = evaluateFormulas(table);
    expect(ev.formulaValues.r1.pnl).toBe(2500);
    expect(ev.formulaValues.r2.pnl).toBe(-1000);
  });

  it("returns empty map when no formula fields exist", () => {
    const table = mkTable(
      [{ id: "a", name: "A", type: "number", width: 100 }],
      [{ id: "r1", cells: { a: 1 } }],
    );
    expect(evaluateFormulas(table).formulaValues).toEqual({});
  });

  it("surfaces division errors as #DIV/0!-style tokens", () => {
    const table = mkTable(
      [
        { id: "a", name: "A", type: "number", width: 100 },
        { id: "b", name: "B", type: "number", width: 100 },
        { id: "ratio", name: "比", type: "formula", width: 100, formula: "{A} / {B}" },
      ],
      [{ id: "r1", cells: { a: 1, b: 0 } }],
    );
    const ev = evaluateFormulas(table);
    expect(ev.formulaValues.r1.ratio).toBe("#DIV_BY_ZERO");
  });

  it("feeds rollup values as scalar inputs so a formula can reference a rollup column", () => {
    // A rollup column ("持仓") whose value is computed elsewhere, plus a
    // formula ("市值") that reads it. evaluateFormulas should pick up the
    // rollup value from `derivedInputs` and use it inside the formula — the
    // rollup → formula derived bridge.
    const table = mkTable(
      [
        { id: "price", name: "现价", type: "number", width: 100 },
        { id: "pos", name: "持仓", type: "rollup", width: 100, rollup: { through: { tableId: "x", fieldId: "y" }, formula: "SUM({数量})" } },
        { id: "mv", name: "市值", type: "formula", width: 120, formula: "{现价} * {持仓}" },
      ],
      [{ id: "r1", cells: { price: 10 } }],
    );
    // Pretend the rollup engine produced pos=100 for r1.
    const ev = evaluateFormulas(table, { r1: { pos: 100 } });
    // 市值 = 10 * 100 = 1000.
    expect(ev.formulaValues.r1.mv).toBe(1000);
  });

  it("ignores rollup values when no derivedInputs are supplied (rollup cell reads null)", () => {
    const table = mkTable(
      [
        { id: "price", name: "现价", type: "number", width: 100 },
        { id: "pos", name: "持仓", type: "rollup", width: 100, rollup: { through: { tableId: "x", fieldId: "y" }, formula: "SUM({数量})" } },
        { id: "mv", name: "市值", type: "formula", width: 120, formula: "{现价} * {持仓}" },
      ],
      [{ id: "r1", cells: { price: 10 } }],
    );
    const ev = evaluateFormulas(table);
    // 持仓 is null → 现价 * 0 = 0 (HF treats blank as 0 in arithmetic).
    expect(ev.formulaValues.r1.mv).toBe(0);
  });
});

describe("evaluatePredicate", () => {
  it("returns true when the predicate holds, false otherwise", () => {
    const table = mkTable(
      [
        { id: "pnl", name: "盈亏", type: "number", width: 100 },
      ],
      [
        { id: "r1", cells: { pnl: -500 } },
        { id: "r2", cells: { pnl: 300 } },
      ],
    );
    expect(evaluatePredicate(table, table.records[0], "{盈亏} < 0")).toBe(true);
    expect(evaluatePredicate(table, table.records[1], "{盈亏} < 0")).toBe(false);
  });

  it("returns true for an empty predicate (always-fire)", () => {
    const table = mkTable(
      [{ id: "a", name: "A", type: "number", width: 100 }],
      [{ id: "r1", cells: { a: 1 } }],
    );
    expect(evaluatePredicate(table, table.records[0], "")).toBe(true);
  });
});

// ── Rule engine ────────────────────────────────────────────────────────────

describe("computeFieldChangeFirings", () => {
  it("fires rules whose condition holds for the changed field", () => {
    const table = mkTable(
      [{ id: "pnl", name: "盈亏", type: "number", width: 100 }],
      [{ id: "r1", cells: { pnl: -200 } }],
      {
        rules: [
          {
            id: "rule-1",
            name: "亏损",
            tableId: "tbl-test",
            enabled: true,
            trigger: { type: "field-change", fieldId: "pnl" },
            condition: "{盈亏} < 0",
            actions: [{ type: "notify", message: "亏损" }],
          },
        ],
      },
    );
    const firings = computeFieldChangeFirings(table, "pnl", "r1");
    expect(firings).toHaveLength(1);
    expect(firings[0].rule.id).toBe("rule-1");
  });

  it("does not fire disabled rules", () => {
    const table = mkTable(
      [{ id: "pnl", name: "盈亏", type: "number", width: 100 }],
      [{ id: "r1", cells: { pnl: -200 } }],
      {
        rules: [
          {
            id: "rule-1",
            name: "亏损",
            tableId: "tbl-test",
            enabled: false,
            trigger: { type: "field-change", fieldId: "pnl" },
            actions: [{ type: "notify", message: "亏损" }],
          },
        ],
      },
    );
    expect(computeFieldChangeFirings(table, "pnl", "r1")).toHaveLength(0);
  });

  it("skips rules watching a different field", () => {
    const table = mkTable(
      [
        { id: "pnl", name: "盈亏", type: "number", width: 100 },
        { id: "qty", name: "持仓", type: "number", width: 100 },
      ],
      [{ id: "r1", cells: { pnl: -200, qty: 100 } }],
      {
        rules: [
          {
            id: "rule-1",
            name: "亏损",
            tableId: "tbl-test",
            enabled: true,
            trigger: { type: "field-change", fieldId: "pnl" },
            condition: "{盈亏} < 0",
            actions: [{ type: "notify", message: "亏损" }],
          },
        ],
      },
    );
    expect(computeFieldChangeFirings(table, "qty", "r1")).toHaveLength(0);
  });
});

// ── Source engine ──────────────────────────────────────────────────────────

describe("runSourceTick", () => {
  it("fetches mock prices and writes them to source cells", async () => {
    const table = mkTable(
      [
        { id: "name", name: "名称", type: "text", width: 120 },
        {
          id: "price",
          name: "现价",
          type: "source",
          width: 100,
          source: {
            sourceId: "ds-1",
            params: { ticker: { from: "field", fieldId: "name" } },
            everyMs: 5000,
          },
        },
      ],
      [
        { id: "r1", cells: { name: "半导体设备ETF国泰" } },
        { id: "r2", cells: { name: "通信ETF国泰" } },
      ],
      {
        dataSources: [
          { id: "ds-1", name: "行情", type: "mock", url: "stock-quote", selector: "price", outputType: "number" },
        ],
      },
    );
    // Seed the table into the store so setSourceValue can find it.
    useDataStore.setState((s) => ({ tables: { ...s.tables, [table.id]: table } }));

    await runSourceTick(table, 1);

    const updated = useDataStore.getState().tables[table.id];
    const semiPrice = updated.records[0].cells.price;
    const commPrice = updated.records[1].cells.price;
    expect(typeof semiPrice).toBe("number");
    expect(typeof commPrice).toBe("number");
    // Prices jitter ±3% around their bases (半导体 ~1.794, 通信 ~1.576).
    expect(semiPrice as number).toBeGreaterThan(1.73);
    expect(semiPrice as number).toBeLessThan(1.86);
  });

  it("skips records missing the param field value", async () => {
    const table = mkTable(
      [
        { id: "name", name: "名称", type: "text", width: 120 },
        {
          id: "price",
          name: "现价",
          type: "source",
          width: 100,
          source: {
            sourceId: "ds-1",
            params: { ticker: { from: "field", fieldId: "name" } },
            everyMs: 5000,
          },
        },
      ],
      [
        { id: "r1", cells: { name: "半导体设备ETF国泰" } },
        { id: "r2", cells: {} }, // no name → skipped
      ],
      {
        dataSources: [
          { id: "ds-1", name: "行情", type: "mock", url: "stock-quote", selector: "price", outputType: "number" },
        ],
      },
    );
    useDataStore.setState((s) => ({ tables: { ...s.tables, [table.id]: table } }));

    await runSourceTick(table, 1);

    const updated = useDataStore.getState().tables[table.id];
    expect(updated.records[0].cells.price).toBeDefined();
    // The empty record's price should still be unset (null/undefined).
    expect(updated.records[1].cells.price ?? null).toBeNull();
  });
});

// ── Seed table integration ─────────────────────────────────────────────────

describe("seed stock table", () => {
  it("ships with source/formula fields, a data source, and rules", () => {
    const stocks = useDataStore.getState().tables["tbl-stocks"];
    expect(stocks).toBeDefined();
    expect(stocks.fields.some((f) => f.type === "source")).toBe(true);
    expect(stocks.fields.some((f) => f.type === "formula")).toBe(true);
    expect(stocks.dataSources).toHaveLength(1);
    // Two rules: a notify rule + a set-cell rule.
    expect(stocks.rules).toHaveLength(2);
    expect(stocks.rules?.every((r) => r.trigger.type === "field-change")).toBe(true);
    // The set-cell rule writes 备注 when in loss.
    expect(stocks.rules?.some((r) => r.actions.some((a) => a.type === "set-cell"))).toBe(true);
    expect(stocks.rules?.some((r) => r.actions.some((a) => a.type === "notify"))).toBe(true);
  });
});

// ── Exporter ───────────────────────────────────────────────────────────────

describe("exporter", () => {
  it("exportCsv emits a header row + one row per record, formula values resolved", () => {
    const table = mkTable(
      [
        { id: "name", name: "名称", type: "text", width: 100 },
        { id: "buy", name: "买入价", type: "number", width: 100 },
        { id: "price", name: "现价", type: "number", width: 100 },
        { id: "pnl", name: "盈亏", type: "formula", width: 100, formula: "({现价} - {买入价}) * 1" },
      ],
      [
        { id: "r1", cells: { name: "A", buy: 100, price: 150 } },
        { id: "r2", cells: { name: "B", buy: 200, price: 180 } },
      ],
    );
    const csv = exportCsv(table);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe("名称,买入价,现价,盈亏");
    // r1: pnl = (150-100)*1 = 50
    expect(lines[1]).toBe("A,100,150,50");
    // r2: pnl = (180-200)*1 = -20
    expect(lines[2]).toBe("B,200,180,-20");
  });

  it("exportCsv quotes cells containing commas/quotes/newlines", () => {
    const table = mkTable(
      [{ id: "note", name: "备注", type: "text", width: 100 }],
      [{ id: "r1", cells: { note: 'a, "b"\nc' } }],
    );
    const csv = exportCsv(table);
    // The whole cell is wrapped in quotes; embedded quotes are doubled; the
    // newline stays inside the quoted cell (valid CSV multi-line cell).
    expect(csv).toBe('备注\r\n"a, ""b""\nc"\r\n');
  });

  it("resolveRecords overlays formula values onto raw cells", () => {
    const table = mkTable(
      [
        { id: "a", name: "A", type: "number", width: 100 },
        { id: "b", name: "B", type: "formula", width: 100, formula: "{A} * 2" },
      ],
      [{ id: "r1", cells: { a: 5 } }],
    );
    const resolved = resolveRecords(table);
    expect(resolved[0].cells.b).toBe(10);
    // Original table record is untouched (formula never persisted).
    expect(table.records[0].cells.b).toBeUndefined();
  });

  it("exportJson produces valid, round-trippable JSON", () => {
    const table = mkTable(
      [{ id: "a", name: "A", type: "number", width: 100 }],
      [{ id: "r1", cells: { a: 1 } }],
    );
    const json = exportJson(table);
    const parsed = JSON.parse(json);
    expect(parsed.id).toBe("tbl-test");
    expect(parsed.fields).toHaveLength(1);
    expect(parsed.records[0].cells.a).toBe(1);
  });
});
