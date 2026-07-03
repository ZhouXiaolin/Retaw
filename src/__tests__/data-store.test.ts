import { beforeEach, describe, expect, it } from "vitest";
import {
  computeDerivedMap,
  computeGridView,
  filterRecords,
  groupRecords,
  resetDataStore,
  resolveRelationDisplay,
  sortRecords,
  useDataStore,
} from "../features/data/store";
import type { DataRecord, FieldConfig, Table } from "../features/data/types";

beforeEach(() => {
  resetDataStore();
});

/** The seeded "任务管理" table id. */
const SEED_TABLE = "tbl-tasks";

function getTable(id = SEED_TABLE): Table {
  const t = useDataStore.getState().tables[id];
  if (!t) throw new Error(`table ${id} missing`);
  return t;
}

function field(table: Table, id: string): FieldConfig {
  const f = table.fields.find((x) => x.id === id);
  if (!f) throw new Error(`field ${id} missing`);
  return f;
}

describe("primary field", () => {
  it("every seed table has a primaryFieldId pointing at its first field", () => {
    const tasks = getTable("tbl-tasks");
    expect(tasks.primaryFieldId).toBe("title");
    expect(tasks.fields.find((f) => f.id === "title")?.type).toBe("text");

    const stocks = getTable("tbl-stocks");
    expect(stocks.primaryFieldId).toBe("name");
    expect(stocks.fields.find((f) => f.id === "name")?.type).toBe("text");

    // 交易流水's primary field is 日期 (date) — issue #11 explicitly requires a
    // date primary for the ledger, departing from the text-primary convention.
    const trades = getTable("tbl-trades");
    expect(trades.primaryFieldId).toBe("date");
    expect(trades.fields.find((f) => f.id === "date")?.type).toBe("date");
  });

  it("a brand-new table (createBlankTable) ships with a primary field", () => {
    const id = useDataStore.getState().createTable("临时表");
    const t = getTable(id);
    expect(typeof t.primaryFieldId).toBe("string");
    // The default first field is the text "名称".
    expect(t.primaryFieldId).toBe("title");
    expect(t.fields.find((f) => f.id === t.primaryFieldId)?.type).toBe("text");
  });

  it("the primary field is never in any view's fieldOrder or hiddenFields", () => {
    for (const tableId of ["tbl-tasks", "tbl-stocks", "tbl-trades"]) {
      const t = getTable(tableId);
      for (const v of t.views) {
        expect(v.fieldOrder).not.toContain(t.primaryFieldId);
        expect(v.hiddenFields).not.toContain(t.primaryFieldId);
      }
    }
  });

  it("the primary field can be renamed (updateField does not block it)", () => {
    useDataStore.getState().updateField(SEED_TABLE, "title", { name: "事项" });
    expect(field(getTable(), "title").name).toBe("事项");
  });

  it("the primary field can be retyped (updateField does not block it)", () => {
    useDataStore.getState().updateField(SEED_TABLE, "title", { type: "number" });
    expect(field(getTable(), "title").type).toBe("number");
  });

  it("deleteField silently refuses to remove the primary field", () => {
    const before = getTable();
    const primaryId = before.primaryFieldId;
    useDataStore.getState().deleteField(SEED_TABLE, primaryId);
    const after = getTable();
    // Still there, no throw, unchanged.
    expect(after.fields.some((f) => f.id === primaryId)).toBe(true);
    expect(after.primaryFieldId).toBe(primaryId);
    // Records untouched.
    for (const r of after.records) {
      expect(r.cells[primaryId]).toBe(before.records.find((x) => x.id === r.id)?.cells[primaryId]);
    }
  });

  it("addField never puts a new field into the primary slot, and a non-primary field deletes normally", () => {
    useDataStore.getState().addField(SEED_TABLE, { id: "f_tmp", name: "临时", type: "text" });
    expect(getTable().primaryFieldId).toBe("title"); // unchanged
    useDataStore.getState().deleteField(SEED_TABLE, "f_tmp");
    expect(getTable().fields.some((f) => f.id === "f_tmp")).toBe(false);
  });
});

describe("relation field", () => {
  /** The seeded "股票持仓" table id (the relation target — its primary field is
   *  "名称", a text field). */
  const STOCKS = "tbl-stocks";

  it("addField stores the relation config (foreignTableId) on the field", () => {
    useDataStore.getState().addField(SEED_TABLE, {
      id: "f_link",
      name: "持仓",
      type: "relation",
      relation: { foreignTableId: STOCKS },
    });
    const f = field(getTable(), "f_link");
    expect(f.type).toBe("relation");
    expect(f.relation).toEqual({ foreignTableId: STOCKS });
  });

  it("a relation cell stores the bare recordId pointer, not a display value", () => {
    useDataStore.getState().addField(SEED_TABLE, {
      id: "f_link",
      name: "持仓",
      type: "relation",
      relation: { foreignTableId: STOCKS },
    });
    const rec = getTable().records[0];
    // Pick the first stock record's id as the pointer.
    const stockRec = getTable(STOCKS).records[0];
    useDataStore.getState().updateCell(SEED_TABLE, rec.id, "f_link", stockRec.id);
    // The stored value is the recordId verbatim — no display-text copy.
    expect(getTable().records[0].cells.f_link).toBe(stockRec.id);
  });

  it("resolveRelationDisplay returns the foreign record's primary field value", () => {
    const tables = useDataStore.getState().tables;
    const stockRec = getTable(STOCKS).records[0];
    // The stocks table's primary field is 名称 (the holding's name).
    const expected = stockRec.cells[getTable(STOCKS).primaryFieldId];
    expect(resolveRelationDisplay(tables, STOCKS, stockRec.id)).toBe(expected);
  });

  it("resolveRelationDisplay returns null for a dangling reference (deleted target)", () => {
    const tables = useDataStore.getState().tables;
    // A recordId that no row in the stocks table has.
    expect(resolveRelationDisplay(tables, STOCKS, "seed-stock-deleted")).toBeNull();
  });

  it("resolveRelationDisplay returns null when the foreign table is missing", () => {
    const tables = useDataStore.getState().tables;
    expect(resolveRelationDisplay(tables, "tbl-does-not-exist", "any")).toBeNull();
  });

  it("resolveRelationDisplay returns null for an empty cell", () => {
    const tables = useDataStore.getState().tables;
    expect(resolveRelationDisplay(tables, STOCKS, null)).toBeNull();
    expect(resolveRelationDisplay(tables, STOCKS, "")).toBeNull();
  });

  it("deleting the target record turns a live reference into a dangling one", () => {
    const rec = getTable().records[0];
    const stockRec = getTable(STOCKS).records[0];
    useDataStore.getState().addField(SEED_TABLE, {
      id: "f_link",
      name: "持仓",
      type: "relation",
      relation: { foreignTableId: STOCKS },
    });
    useDataStore.getState().updateCell(SEED_TABLE, rec.id, "f_link", stockRec.id);

    // Live before deletion.
    let tables = useDataStore.getState().tables;
    expect(resolveRelationDisplay(tables, STOCKS, tables[SEED_TABLE].records[0].cells.f_link)).not.toBeNull();

    // Delete the target → the pointer is now dangling (renders `—`, no crash).
    useDataStore.getState().deleteRecord(STOCKS, stockRec.id);
    tables = useDataStore.getState().tables;
    expect(resolveRelationDisplay(tables, STOCKS, tables[SEED_TABLE].records[0].cells.f_link)).toBeNull();
    // The pointer string itself is unchanged (relation cells don't cascade-delete).
    expect(tables[SEED_TABLE].records[0].cells.f_link).toBe(stockRec.id);
  });
});

describe("createTable", () => {
  it("creates a 5-field × 4-empty-row table and navigates to its editor", () => {
    const id = useDataStore.getState().createTable("临时表");
    const t = useDataStore.getState().tables[id];
    expect(t).toBeDefined();
    expect(t.fields).toHaveLength(5);
    expect(t.records).toHaveLength(4);
    // 4 empty records: no cells populated.
    expect(t.records.every((r) => Object.keys(r.cells).length === 0)).toBe(true);
    // One default grid view, marked active.
    expect(t.views).toHaveLength(1);
    expect(t.views[0].type).toBe("grid");
    expect(t.activeViewId).toBe(t.views[0].id);
    expect(useDataStore.getState().activeTableId).toBe(id);
    expect(useDataStore.getState().dataScreen).toBe("editor");
    // New table jumps to the front of the list.
    expect(useDataStore.getState().tableOrder[0]).toBe(id);
  });
});

describe("field CRUD", () => {
  it("addField appends and registers the field in every view's order", () => {
    useDataStore.getState().addField(SEED_TABLE, {
      id: "f_budget",
      name: "预算",
      type: "number",
    });
    const t = getTable();
    expect(t.fields.some((f) => f.id === "f_budget")).toBe(true);
    for (const v of t.views) {
      expect(v.fieldOrder).toContain("f_budget");
    }
  });

  it("reorderFields moves the field in every view's order", () => {
    // The primary field (title) is NOT in fieldOrder, so data columns start at
    // index 0: summary(0) owner(1) status(2) priority(3) ...
    useDataStore.getState().reorderFields(SEED_TABLE, 0, 2);
    const t = getTable();
    const order = t.views[0].fieldOrder;
    expect(order[2]).toBe("summary");
    expect(order[0]).toBe("owner");
  });

  it("deleteField removes the field, its cells, and cleans view refs", () => {
    useDataStore.getState().deleteField(SEED_TABLE, "status");
    const t = getTable();
    expect(t.fields.some((f) => f.id === "status")).toBe(false);
    expect(t.records.every((r) => r.cells.status === undefined)).toBe(true);
    for (const v of t.views) {
      expect(v.fieldOrder).not.toContain("status");
      // The kanban view grouped by status → should be cleared.
      if (v.type === "kanban") expect(v.groupField).toBeNull();
    }
  });

  it("updateFieldWidth clamps to a minimum of 80", () => {
    useDataStore.getState().updateFieldWidth(SEED_TABLE, "title", 40);
    expect(field(getTable(), "title").width).toBe(80);
  });
});

describe("record CRUD", () => {
  it("addRecord appends an empty record", () => {
    const before = getTable().records.length;
    useDataStore.getState().addRecord(SEED_TABLE);
    const t = getTable();
    expect(t.records).toHaveLength(before + 1);
    expect(Object.keys(t.records[before].cells)).toHaveLength(0);
  });

  it("updateCell writes a value and normalizes empty strings to null", () => {
    const rec = getTable().records[0];
    useDataStore.getState().updateCell(SEED_TABLE, rec.id, "title", "新标题");
    expect(getTable().records[0].cells.title).toBe("新标题");
    useDataStore.getState().updateCell(SEED_TABLE, rec.id, "title", "");
    expect(getTable().records[0].cells.title).toBeNull();
  });

  it("reorderRecords moves a record within the table", () => {
    const ids = getTable().records.map((r) => r.id);
    useDataStore.getState().reorderRecords(SEED_TABLE, 0, 2);
    const after = getTable().records.map((r) => r.id);
    expect(after[2]).toBe(ids[0]);
    expect(after[0]).toBe(ids[1]);
  });

  it("deleteRecord removes the record", () => {
    const before = getTable().records.length;
    const target = getTable().records[0].id;
    useDataStore.getState().deleteRecord(SEED_TABLE, target);
    expect(getTable().records).toHaveLength(before - 1);
    expect(getTable().records.some((r) => r.id === target)).toBe(false);
  });

  it("insertRecord places an empty row at the given index", () => {
    const ids = getTable().records.map((r) => r.id);
    useDataStore.getState().insertRecord(SEED_TABLE, 1);
    const after = getTable().records;
    expect(after).toHaveLength(ids.length + 1);
    // The new row sits at index 1; the original first row stays at 0, the
    // original second row shifts down to index 2.
    expect(after[0].id).toBe(ids[0]);
    expect(Object.keys(after[1].cells)).toHaveLength(0);
    expect(after[2].id).toBe(ids[1]);
  });

  it("insertRecord clamps out-of-range indexes to append", () => {
    const before = getTable().records.length;
    useDataStore.getState().insertRecord(SEED_TABLE, 9999);
    expect(getTable().records).toHaveLength(before + 1);
  });

  it("duplicateRecord inserts an independent copy right after the source", () => {
    const target = getTable().records[0];
    useDataStore.getState().updateCell(SEED_TABLE, target.id, "title", "唯一");
    useDataStore.getState().duplicateRecord(SEED_TABLE, target.id);
    const after = getTable().records;
    expect(after[1].cells.title).toBe("唯一"); // copied
    expect(after[1].id).not.toBe(target.id); // but distinct id
    // Mutating the copy must not touch the original.
    useDataStore.getState().updateCell(SEED_TABLE, after[1].id, "title", "副本");
    expect(getTable().records[0].cells.title).toBe("唯一");
  });
});

describe("named-view CRUD", () => {
  it("createView adds a view, makes it active, and anchors sensible defaults", () => {
    const id = useDataStore.getState().createView(SEED_TABLE, "kanban", "我的看板");
    const t = getTable();
    expect(t.activeViewId).toBe(id);
    const v = t.views.find((x) => x.id === id);
    expect(v?.type).toBe("kanban");
    expect(v?.name).toBe("我的看板");
    // kanban auto-picks a select/tag field to group by.
    const gf = t.fields.find((f) => f.id === v?.groupField);
    expect(["select", "tag"]).toContain(gf?.type);
  });

  it("deleteView never removes the last view", () => {
    // The seed ships with 3 views — delete all but one first.
    const t0 = getTable();
    for (const v of t0.views.slice(0, -1)) {
      useDataStore.getState().deleteView(SEED_TABLE, v.id);
    }
    expect(getTable().views).toHaveLength(1);
    const only = getTable().views[0].id;
    useDataStore.getState().deleteView(SEED_TABLE, only);
    // Still exactly one view — the last view is never deleted.
    expect(getTable().views).toHaveLength(1);
    expect(getTable().views[0].id).toBe(only);
  });

  it("setActiveView switches the active view", () => {
    const kanban = getTable().views.find((v) => v.type === "kanban")!.id;
    useDataStore.getState().setActiveView(SEED_TABLE, kanban);
    expect(getTable().activeViewId).toBe(kanban);
  });
});

describe("pure helpers", () => {
  const fields: FieldConfig[] = [
    { id: "name", name: "Name", type: "text", width: 120 },
    { id: "stage", name: "Stage", type: "select", width: 100, options: ["A", "B"] },
    { id: "due", name: "Due", type: "date", width: 120 },
  ];
  const records: DataRecord[] = [
    { id: "r1", cells: { name: "Zed", stage: "A", due: "2024-03-01" } },
    { id: "r2", cells: { name: "Alpha", stage: "B", due: "2024-01-01" } },
    { id: "r3", cells: { name: "Mid", stage: "A", due: null } },
  ];

  it("sortRecords asc/desc by a date field, missing last", () => {
    const asc = sortRecords(records, fields, { field: "due", direction: "asc" });
    expect(asc.map((r) => r.id)).toEqual(["r2", "r1", "r3"]); // r3 has no date → last
    const desc = sortRecords(records, fields, { field: "due", direction: "desc" });
    expect(desc.map((r) => r.id)).toEqual(["r1", "r2", "r3"]);
  });

  it("filterRecords by single-field equality", () => {
    const out = filterRecords(records, { field: "stage", value: "A" });
    expect(out.map((r) => r.id).sort()).toEqual(["r1", "r3"]);
  });

  it("groupRecords buckets by select options + an empty bucket", () => {
    const groups = groupRecords(records, fields[1]);
    const byId = new Map(groups.map((g) => [g.id, g.records.map((r) => r.id)]));
    expect(byId.get("A")?.sort()).toEqual(["r1", "r3"]);
    expect(byId.get("B")).toEqual(["r2"]);
  });
});

describe("computeGridView", () => {
  it("applies filter → sort → group in order on the seeded table", () => {
    const t = getTable();
    const view = t.views.find((v) => v.type === "grid")!;
    // Group by priority, sort by title asc.
    const result = computeGridView(t, {
      ...view,
      groupField: "priority",
      sort: { field: "title", direction: "asc" },
    });
    // Three priority buckets from the seed, in field-option order.
    expect(result.map((g) => g.name)).toEqual(["重要紧急", "紧急", "重要"]);
    // Each group's records are sorted by title asc.
    for (const g of result) {
      const titles = g.records.map((r) => r.cells.title as string);
      const sorted = [...titles].sort((a, b) => a.localeCompare(b));
      expect(titles).toEqual(sorted);
    }
  });
});

// ── 交易流水 → 股票持仓 rollup chain (issue #11 acceptance) ───────────────
//
// The headline demo: editing ONE trade re-derives the master's 持仓 (rollup) →
// 成本 (rollup) → 盈亏 (formula, reads the rollups) → 是否亏损 (formula, reads
// 盈亏). `computeDerivedMap` runs both layers (rollup then formula) in one call,
// so this exercises the full reactive chain against the real seeded tables.

describe("交易流水 → 持仓 derived chain", () => {
  /** Recompute the derived overlay for 股票持仓 against the live store. */
  function derivedStocks() {
    const tables = useDataStore.getState().tables;
    return computeDerivedMap(tables["tbl-stocks"], tables);
  }

  it("持仓 reconciles to 6900 / 7100 from the six seed trades", () => {
    const d = derivedStocks();
    expect(d.get("seed-stock-0")!.cells.qty).toBe(6900);
    expect(d.get("seed-stock-1")!.cells.qty).toBe(7100);
  });

  it("成本 reconciles to ≈1.79 / 1.75 (volume-weighted average of buys)", () => {
    const d = derivedStocks();
    expect(d.get("seed-stock-0")!.cells.cost).toBeCloseTo(1.79, 2);
    expect(d.get("seed-stock-1")!.cells.cost).toBeCloseTo(1.75, 2);
  });

  it("editing a trade's 数量 re-derives 持仓 / 成本 / 盈亏 / 是否亏损 in lockstep", () => {
    // Before: 半导体设备 first buy = 1.75 × 3000 (seed-trade-0). Bump qty to 5000.
    useDataStore.getState().updateCell("tbl-trades", "seed-trade-0", "qty", 5000);
    const d = derivedStocks();
    // 持仓: buys (5000+4000) − sells 100 = 8900.
    expect(d.get("seed-stock-0")!.cells.qty).toBe(8900);
    // 成本: (1.75×5000 + 1.82×4000) / (5000+4000) = 16030/9000 ≈ 1.7811.
    expect(d.get("seed-stock-0")!.cells.cost).toBeCloseTo(16030 / 9000, 3);
    // 盈亏 = (现价 − 成本) × 持仓. 现价 is null in the raw seed (no source tick in
    // this test), so the formula reads 现价 as 0 → 盈亏 = (0 − cost) × qty, a loss.
    const cost = d.get("seed-stock-0")!.cells.cost as number;
    const qty = d.get("seed-stock-0")!.cells.qty as number;
    expect(d.get("seed-stock-0")!.cells.pnl).toBeCloseTo((0 - cost) * qty, 2);
    // 是否亏损 is a boolean formula on {盈亏} < 0 → true here.
    expect(d.get("seed-stock-0")!.cells.isLoss).toBe(true);
    // 通信ETF (seed-stock-1) is untouched by this edit.
    expect(d.get("seed-stock-1")!.cells.qty).toBe(7100);
  });

  it("changing a trade's 方向 from 买入 to 卖出 flips the master's 持仓", () => {
    // seed-trade-4 is 通信ETF's second buy (1.8 × 4000). Flip it to a sell.
    useDataStore.getState().updateCell("tbl-trades", "seed-trade-4", "dir", "卖出");
    const d = derivedStocks();
    // 通信ETF 持仓: buys 4000 − sells (4000 [new] + 900) = 4000 − 4900 = −900.
    // A negative position is semantically valid (oversold) and surfaces as a
    // real number — the engine does not clamp.
    expect(d.get("seed-stock-1")!.cells.qty).toBe(-900);
  });
});
