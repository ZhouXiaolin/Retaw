import { beforeEach, describe, expect, it } from "vitest";
import { evaluateRollups } from "../features/data/rollup/engine";
import { resetDataStore, useDataStore } from "../features/data/store";
import type { DataRecord, FieldConfig, Table } from "../features/data/types";

/** Build a minimal master + detail table pair wired by a relation field, plus
 *  a rollup field on the master. Returns the table map the engine consumes. */
function buildTables(opts: {
  detailFields?: FieldConfig[];
  detailRecords?: DataRecord[];
  rollupFormula: string;
}): { tables: Record<string, Table>; master: Table; detail: Table } {
  const detailFields: FieldConfig[] = opts.detailFields ?? [
    { id: "name", name: "名称", type: "text", width: 120 },
    { id: "qty", name: "数量", type: "number", width: 80 },
    { id: "dir", name: "方向", type: "select", width: 90, options: ["买入", "卖出"] },
    { id: "price", name: "价格", type: "number", width: 80 },
    // The relation back to the master table.
    { id: "rel", name: "持仓", type: "relation", width: 140, relation: { foreignTableId: "tbl-master" } },
  ];
  const detailRecords: DataRecord[] =
    opts.detailRecords ?? [
      { id: "d1", cells: { name: "买1", qty: 100, dir: "买入", price: 10, rel: "m1" } },
      { id: "d2", cells: { name: "买2", qty: 50, dir: "买入", price: 12, rel: "m1" } },
      { id: "d3", cells: { name: "卖1", qty: 30, dir: "卖出", price: 11, rel: "m1" } },
      // Belongs to a different master — must NOT be aggregated into m1.
      { id: "d4", cells: { name: "其他", qty: 999, dir: "买入", price: 9, rel: "m2" } },
    ];
  const master: Table = {
    id: "tbl-master",
    name: "持仓",
    createdAt: "2024-01-01",
    primaryFieldId: "mname",
    fields: [
      { id: "mname", name: "名称", type: "text", width: 120 },
      {
        id: "rsum",
        name: "聚合",
        type: "rollup",
        width: 120,
        rollup: { through: { tableId: "tbl-detail", fieldId: "rel" }, formula: opts.rollupFormula },
      },
    ],
    records: [
      { id: "m1", cells: { mname: "股票A" } },
      { id: "m2", cells: { mname: "股票B" } },
    ],
    views: [],
    activeViewId: "",
  };
  const detail: Table = {
    id: "tbl-detail",
    name: "流水",
    createdAt: "2024-01-01",
    primaryFieldId: detailFields[0].id,
    fields: detailFields,
    records: detailRecords,
    views: [],
    activeViewId: "",
  };
  return { tables: { "tbl-master": master, "tbl-detail": detail }, master, detail };
}

beforeEach(() => resetDataStore());

// ── Pure expression aggregation ────────────────────────────────────────────

describe("evaluateRollups — aggregation", () => {
  it("SUM aggregates a field across the reverse-lookup set", () => {
    const { tables } = buildTables({ rollupFormula: "SUM({数量})" });
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    // m1 detail set = d1+d2+d3 = 100+50+30 (d4 belongs to m2, excluded).
    expect(rollupValues.m1.rsum).toBe(180);
    expect(rollupValues.m2.rsum).toBe(999);
  });

  it("AVG averages the field values", () => {
    const { tables } = buildTables({ rollupFormula: "AVG({价格})" });
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    // m1: (10 + 12 + 11) / 3
    expect(rollupValues.m1.rsum).toBeCloseTo(11);
  });

  it("MIN/MAX pick the extremes", () => {
    const { tables: tMin } = buildTables({ rollupFormula: "MIN({价格})" });
    expect(evaluateRollups(tMin, "tbl-master").rollupValues.m1.rsum).toBe(10);
    const { tables: tMax } = buildTables({ rollupFormula: "MAX({价格})" });
    expect(evaluateRollups(tMax, "tbl-master").rollupValues.m1.rsum).toBe(12);
  });

  it("COUNT counts the detail records in the set", () => {
    const { tables } = buildTables({ rollupFormula: "COUNT()" });
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    expect(rollupValues.m1.rsum).toBe(3);
    expect(rollupValues.m2.rsum).toBe(1);
  });
});

// ── Predicate filtering (selection) ────────────────────────────────────────

describe("evaluateRollups — predicate filtering", () => {
  it("SUM with an equality predicate filters the set", () => {
    const { tables } = buildTables({ rollupFormula: 'SUM({数量}, {方向}="买入")' });
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    // m1 buys only: d1(100) + d2(50) = 150; d3(卖出) excluded.
    expect(rollupValues.m1.rsum).toBe(150);
  });

  it("buy minus sell computes net position", () => {
    const { tables } = buildTables({
      rollupFormula: 'SUM({数量}, {方向}="买入") - SUM({数量}, {方向}="卖出")',
    });
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    // m1: (100+50) - 30 = 120
    expect(rollupValues.m1.rsum).toBe(120);
  });
});

// ── Element-wise projection ────────────────────────────────────────────────

describe("evaluateRollups — element-wise projection", () => {
  it("SUM of an element-wise product (cost basis)", () => {
    const { tables } = buildTables({
      rollupFormula: 'SUM({价格}*{数量}, {方向}="买入") / SUM({数量}, {方向}="买入")',
    });
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    // m1: (10*100 + 12*50) / (100+50) = (1000+600)/150 = 1600/150
    expect(rollupValues.m1.rsum).toBeCloseTo(1600 / 150);
  });

  it("SUM of an element-wise arithmetic expression", () => {
    const { tables } = buildTables({ rollupFormula: "SUM({数量}+1)" });
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    // m1: (100+1)+(50+1)+(30+1) = 183
    expect(rollupValues.m1.rsum).toBe(183);
  });
});

// ── Edge cases: dangling refs, empty sets, missing config ──────────────────

describe("evaluateRollups — robustness", () => {
  it("returns empty map when the master table has no rollup fields", () => {
    const master: Table = {
      id: "tbl-master",
      name: "持仓",
      createdAt: "2024-01-01",
      primaryFieldId: "mname",
      fields: [{ id: "mname", name: "名称", type: "text", width: 120 }],
      records: [{ id: "m1", cells: { mname: "A" } }],
      views: [],
      activeViewId: "",
    };
    expect(evaluateRollups({ "tbl-master": master }, "tbl-master").rollupValues).toEqual({});
  });

  it("treats a master record with no detail records as an empty set", () => {
    const { tables } = buildTables({ rollupFormula: "SUM({数量})" });
    // m2 already has one record (999); remove it so m2's set is empty.
    tables["tbl-detail"].records = tables["tbl-detail"].records.filter((r) => r.id !== "d4");
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    // SUM over empty set = 0; COUNT = 0.
    expect(rollupValues.m2?.rsum).toBe(0);
  });

  it("COUNT over an empty set is 0 (not an error)", () => {
    const { tables } = buildTables({ rollupFormula: "COUNT()" });
    tables["tbl-detail"].records = tables["tbl-detail"].records.filter((r) => r.id !== "d4");
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    expect(rollupValues.m2?.rsum).toBe(0);
  });

  it("surfaces a missing detail table as a #ERR token, never crashes", () => {
    const { tables } = buildTables({ rollupFormula: "SUM({数量})" });
    // Sever the through reference: point at a non-existent detail table.
    tables["tbl-master"].fields[1].rollup!.through.tableId = "tbl-gone";
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    expect(rollupValues.m1.rsum).toBe("#ERR");
  });

  it("surfaces an unknown field ref as #ERR", () => {
    const { tables } = buildTables({ rollupFormula: "SUM({不存在})" });
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    expect(rollupValues.m1.rsum).toBe("#ERR");
  });

  it("surfaces a non-numeric field summed as #ERR", () => {
    const { tables } = buildTables({ rollupFormula: 'SUM({方向})' });
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    expect(rollupValues.m1.rsum).toBe("#ERR");
  });
});

// ── Through precision: only the named relation field drives the lookup ─────

describe("evaluateRollups — through precision", () => {
  it("only aggregates records linked through the named relation field", () => {
    // Give the detail table TWO relation fields; the rollup must use only the
    // one named in `through.fieldId`, not the other.
    const detailFields: FieldConfig[] = [
      { id: "name", name: "名称", type: "text", width: 120 },
      { id: "qty", name: "数量", type: "number", width: 80 },
      { id: "rel", name: "持仓A", type: "relation", width: 140, relation: { foreignTableId: "tbl-master" } },
      { id: "rel2", name: "持仓B", type: "relation", width: 140, relation: { foreignTableId: "tbl-master" } },
    ];
    const detailRecords: DataRecord[] = [
      { id: "d1", cells: { name: "x", qty: 10, rel: "m1", rel2: "m2" } },
      { id: "d2", cells: { name: "y", qty: 20, rel: null, rel2: "m1" } },
    ];
    const { tables } = buildTables({
      detailFields,
      detailRecords,
      rollupFormula: "SUM({数量})",
    });
    const { rollupValues } = evaluateRollups(tables, "tbl-master");
    // through.fieldId = "rel": m1 ← d1 only (d2's rel is null) = 10.
    expect(rollupValues.m1.rsum).toBe(10);
    // m2 ← nobody via rel (d1.rel2 points at m2 but that's the wrong field).
    expect(rollupValues.m2.rsum).toBe(0);
  });
});

// ── Integration with the seeded store — the 交易流水→持仓 chain (#11) ────────

describe("evaluateRollups — store integration", () => {
  it("derives 持仓 (net position) from the seeded 交易流水 reverse-lookup", () => {
    const tables = useDataStore.getState().tables;
    const stocks = tables["tbl-stocks"];
    expect(stocks).toBeDefined();
    expect(stocks.fields.some((f) => f.id === "qty" && f.type === "rollup")).toBe(true);
    const { rollupValues } = evaluateRollups(tables, "tbl-stocks");
    // 半导体设备ETF国泰: buys 3000+4000, sells 100 → net 6900.
    expect(rollupValues["seed-stock-0"].qty).toBe(6900);
    // 通信ETF国泰: buys 4000+4000, sells 900 → net 7100.
    expect(rollupValues["seed-stock-1"].qty).toBe(7100);
  });

  it("derives 成本 (volume-weighted average buy price) from 交易流水", () => {
    const tables = useDataStore.getState().tables;
    const { rollupValues } = evaluateRollups(tables, "tbl-stocks");
    // 半导体设备: (1.75×3000 + 1.82×4000) / (3000+4000) = 12530/7000 ≈ 1.79.
    expect(rollupValues["seed-stock-0"].cost).toBeCloseTo(1.79, 2);
    // 通信: (1.7×4000 + 1.8×4000) / (4000+4000) = 14000/8000 = 1.75.
    expect(rollupValues["seed-stock-1"].cost).toBeCloseTo(1.75, 2);
  });

  it("uses only the 买入 predicate for cost (sells do not move the basis)", () => {
    const tables = useDataStore.getState().tables;
    const { rollupValues } = evaluateRollups(tables, "tbl-stocks");
    // 半导体设备's sell was at 1.79 × 100. If the predicate leaked sells into
    // the cost basis, the denominator would be 7000 and the numerator would
    // include +179, shifting cost away from 1.79. Asserting the clean 1.79
    // confirms the {方向}="买入" predicate filters sells out of the average.
    expect(rollupValues["seed-stock-0"].cost).toBeCloseTo(1.79, 3);
  });
});
