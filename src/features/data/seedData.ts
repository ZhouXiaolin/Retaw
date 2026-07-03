// Seed data for the multi-dimensional table.
//
// The previous single-dataset task manager is reimagined as ONE seeded table —
// "任务管理" — whose fields model task management (title, status, priority,
// owner, dates …). The 9 hand-authored tasks become 9 generic `DataRecord`s.
// The table ships with three preset named views: a grid (grouped by priority),
// a kanban (grouped by status), and a calendar (anchored on the start date).
//
// A second seeded table — "股票持仓" — demonstrates the reactive layers:
//   • a `source` field (现价) bound to a mock stock-quote DataSource that ticks
//   • `rollup` fields (持仓 / 成本) reverse-looking-up 交易流水 via its relation
//   • `formula` fields (盈亏 / 收益率 / 是否亏损) deriving from 现价 + the rollups
//   • a `field-change` rule that notifies when 盈亏 < 0
//
// A third seeded table — "交易流水" — is the rollup detail table: each row is a
// buy/sell whose 关联持仓 relation points at a 股票持仓 row. Six trades reconcile
// to 持仓 6900/7100 and 成本 ≈1.790/1.750 — the headline demo of the full
// cross-table rollup chain (issue #11).
import type { DataRecord, DataSource, FieldConfig, Rule, Table, ViewDef } from "./types";

const USERS = ["周北北", "黄泡泡", "刘贝拉"];
const STATUS_OPTS = ["未开始", "进行中", "已完成", "已停滞"];
const PRIORITY_OPTS = ["重要紧急", "紧急", "重要"];

// --- task → record conversion tables --------------------------------------

/** Legacy English status id → Chinese option string for the seed table. */
const STATUS_LABEL: Record<string, string> = {
  todo: "未开始",
  "in-progress": "进行中",
  done: "已完成",
  stalled: "已停滞",
};
/** Legacy English priority id → Chinese option string. */
const PRIORITY_LABEL: Record<string, string> = {
  "urgent-important": "重要紧急",
  urgent: "紧急",
  important: "重要",
};

// The 9 source tasks, flattened to the values the seeded table needs. Field
// ids here match `seedFields` below so the conversion is positional-by-key.
interface SeedTask {
  id: string;
  title: string;
  summary: string;
  owner: string;
  status: string;
  priority: string;
  startDate?: string;
  expectedEnd?: string;
  actualEnd?: string;
  delayed: boolean;
  completed: boolean;
}

const SEED_TASKS: SeedTask[] = [
  { id: "1", title: "完成年度财务报表", summary: "1. 任务执行人周北北正在进行年度财务报告的制作，已经收集了所有必要的财务数据。\n2. 由于某些原因，任务已经被延期。\n3. 预计下周完成初稿。", owner: "周北北", status: "进行中", priority: "重要紧急", startDate: "2024-11-18", expectedEnd: "2025-11-01", delayed: false, completed: false },
  { id: "2", title: "组织年度员工团建活动", summary: "团建活动计划已完成，包括场地预订、活动安排和预算分配。", owner: "周北北", status: "已完成", priority: "重要紧急", startDate: "2024-11-08", expectedEnd: "2025-12-26", actualEnd: "2024-11-16", delayed: false, completed: true },
  { id: "3", title: "更新公司网站", summary: "网站更新内容已确定，包括新产品信息、团队介绍和客户案例。", owner: "黄泡泡", status: "进行中", priority: "重要紧急", startDate: "2023-02-04", delayed: false, completed: false },
  { id: "4", title: "招聘新员工", summary: "已发布招聘信息，正在筛选简历和安排面试。", owner: "周北北", status: "进行中", priority: "重要紧急", startDate: "2024-11-27", expectedEnd: "2025-11-20", delayed: false, completed: false },
  { id: "5", title: "开发新产品", summary: "产品需求已确定，正在进行原型设计和功能规划。", owner: "黄泡泡", status: "未开始", priority: "紧急", startDate: "2024-12-03", expectedEnd: "2025-10-01", delayed: false, completed: false },
  { id: "6", title: "进行客户满意度调查", summary: "调查问卷已设计完成，准备发送给客户。", owner: "刘贝拉", status: "未开始", priority: "紧急", startDate: "2024-11-30", delayed: false, completed: false },
  { id: "7", title: "优化供应链管理", summary: "正在分析当前供应链流程，识别优化点和改进方案。", owner: "黄泡泡", status: "未开始", priority: "重要", startDate: "2024-11-29", delayed: false, completed: false },
  { id: "8", title: "改善工作环境", summary: "收集员工反馈，制定办公环境改善计划。", owner: "周北北", status: "进行中", priority: "重要", startDate: "2024-11-23", delayed: false, completed: false },
  { id: "9", title: "制定新的销售策略", summary: "分析市场数据，制定针对不同客户群体的销售策略。", owner: "刘贝拉", status: "进行中", priority: "重要", startDate: "2024-11-25", delayed: false, completed: false },
];

const seedFields: FieldConfig[] = [
  { id: "title", name: "标题", type: "text", width: 220 },
  { id: "summary", name: "摘要", type: "richtext", width: 240 },
  { id: "owner", name: "负责人", type: "select", width: 110, options: USERS },
  { id: "status", name: "状态", type: "tag", width: 110, options: STATUS_OPTS },
  { id: "priority", name: "优先级", type: "tag", width: 110, options: PRIORITY_OPTS },
  { id: "startDate", name: "开始日期", type: "date", width: 130 },
  { id: "expectedEnd", name: "预期结束", type: "date", width: 130 },
  { id: "delayed", name: "是否延期", type: "checkbox", width: 90 },
  { id: "actualEnd", name: "实际结束", type: "date", width: 130 },
  { id: "completed", name: "已完成", type: "checkbox", width: 90 },
];

/** The "任务管理" table's primary field id — its first text field ("标题").
 *  It renders as a standalone first column and is excluded from every view's
 *  `fieldOrder` / `hiddenFields` (see docs/adr/0002-primary-field-per-table.md).
 *  Derived from `seedFields[0]` so it can't drift from the field it labels. */
const TASK_PRIMARY_FIELD_ID = seedFields[0].id;

function seedRecords(): DataRecord[] {
  return SEED_TASKS.map((t) => {
    const id = `seed-${t.id}`;
    const cells: DataRecord["cells"] = {
      title: t.title,
      summary: t.summary,
      owner: t.owner,
      status: STATUS_LABEL[t.status] ?? t.status,
      priority: PRIORITY_LABEL[t.priority] ?? t.priority,
      startDate: t.startDate ?? null,
      expectedEnd: t.expectedEnd ?? null,
      delayed: t.delayed,
      actualEnd: t.actualEnd ?? null,
      completed: t.completed,
    };
    return { id, cells };
  });
}

/** Field ids excluding the primary field — used to seed view `fieldOrder`,
 *  since the primary field renders as a standalone first column. */
const taskDataFieldIds = seedFields.slice(1).map((f) => f.id);

function gridPreset(): ViewDef {
  return {
    id: "v-task-grid",
    name: "任务表格",
    type: "grid",
    fieldOrder: taskDataFieldIds,
    hiddenFields: [],
    sort: { field: null, direction: "asc" },
    groupField: "priority",
    rowHeight: "medium",
    editMode: false,
  };
}

function kanbanPreset(): ViewDef {
  return {
    id: "v-task-kanban",
    name: "看板",
    type: "kanban",
    fieldOrder: taskDataFieldIds,
    hiddenFields: ["summary", "expectedEnd", "delayed", "actualEnd", "completed"],
    sort: { field: null, direction: "asc" },
    groupField: "status",
    rowHeight: "medium",
  };
}

function calendarPreset(): ViewDef {
  return {
    id: "v-task-cal",
    name: "日历",
    type: "calendar",
    fieldOrder: taskDataFieldIds,
    hiddenFields: [],
    sort: { field: null, direction: "asc" },
    dateField: "startDate",
  };
}

// ─── ETF 持仓 (portfolio) seed — demonstrates formula + source + rule ──
//
// This table is the headline demo of the three reactive layers:
//   • DataSource  — "行情" (mock): jitters ±3% every tick around each holding's
//                   last price, so 现价 visibly updates.
//   • Binding     — 现价 (source) pulls from it; 盈亏 / 收益率 / 是否亏损
//                   (formula) derive from sibling cells.
//   • Rule        — "亏损提醒" watches 盈亏 and toasts when it goes negative;
//                   "亏损标记" additionally writes 备注 so you can SEE a rule
//                   mutating a cell.
//
// Columns match the user-supplied portfolio sheet: 名称 / 成本 / 现价 / 持仓,
// plus the derived 盈亏 / 收益率 / 是否亏损 and a 备注 the rule can stamp.

/** The mock quote DataSource. `url: "stock-quote"` is the key the mock provider
 *  in source/engine.ts recognises; base prices per name live there too. */
const stockSource: DataSource = {
  id: "ds-stock-quote",
  name: "行情",
  type: "mock",
  url: "stock-quote",
  method: "GET",
  selector: "price",
  outputType: "number",
  responseType: "json",
  mockSeed: 0,
};

const portfolioFields: FieldConfig[] = [
  { id: "name", name: "名称", type: "text", width: 150 },
  // 成本 / 持仓 are now ROLLUP fields — derived from the 交易流水 detail table by
  // reverse-looking-up the trades whose 关联持仓 points at this holding. They
  // replaced the dead `number` constants in the seed; the cell no longer stores
  // a value (rollup cells are never persisted — the engine owns them).
  //   持仓 = buys − sells (net position)
  //   成本 = volume-weighted average buy price
  // Both reference 交易流水 fields by display name; the predicate `{方向}="买入"`
  // filters the reverse-lookup set (relation-algebra selection). See #11 + ADR
  // 0004. The element-wise `{价格}*{数量}` keeps the product inside the rollup
  // expression because the engine reads raw detail cells, not the detail table's
  // `金额` formula value (ADR 0004 §后果).
  {
    id: "cost",
    name: "成本",
    type: "rollup",
    width: 90,
    rollup: {
      through: { tableId: "tbl-trades", fieldId: "stock" },
      formula: 'SUM({价格}*{数量},{方向}="买入") / SUM({数量},{方向}="买入")',
    },
  },
  {
    id: "price",
    name: "现价",
    type: "source",
    width: 90,
    source: {
      sourceId: "ds-stock-quote",
      params: { ticker: { from: "field", fieldId: "name" } },
      everyMs: 4000,
    },
  },
  {
    id: "qty",
    name: "持仓",
    type: "rollup",
    width: 80,
    rollup: {
      through: { tableId: "tbl-trades", fieldId: "stock" },
      formula: 'SUM({数量},{方向}="买入") - SUM({数量},{方向}="卖出")',
    },
  },
  // 盈亏 / 收益率 reference the rollup columns 成本 / 持仓 — the rollup → formula
  // bridge feeds rollup values in as scalar inputs (ADR 0004 §决策 3), so a
  // same-table formula reads `{持仓}` / `{成本}` just like any other column.
  { id: "pnl", name: "盈亏", type: "formula", width: 110, formula: "({现价} - {成本}) * {持仓}" },
  { id: "pnlPct", name: "收益率", type: "formula", width: 90, formula: "({现价} - {成本}) / {成本}" },
  { id: "isLoss", name: "是否亏损", type: "formula", width: 90, formula: "{盈亏} < 0" },
  { id: "note", name: "备注", type: "text", width: 100 },
];

/** The "股票持仓" table's primary field id — its first text field ("名称").
 *  Renders as the standalone first column, excluded from every view's order.
 *  Derived from `portfolioFields[0]` so it can't drift from the field it labels. */
const STOCK_PRIMARY_FIELD_ID = portfolioFields[0].id;

/** Portfolio field ids excluding the primary field, for seeding view `fieldOrder`. */
const stockDataFieldIds = portfolioFields.slice(1).map((f) => f.id);

/** Holdings. 成本 / 持仓 are no longer stored dead values — they are rollup-
 *  derived from 交易流水 (see `portfolioFields`). The cell now stores only the
 *  name (the source ticker) and 备注 (the rule's write target). 成本 vs the mock
 *  现价 base is tuned so 通信ETF opens in loss (its ~1.576 现价 is below the
 *  流水-derived 成本 of 1.75) and visibly arms the rules at load, while
 *  半导体设备ETF sits marginally in profit and drifts as prices jitter. */
const SEED_HOLDINGS: { name: string }[] = [
  { name: "半导体设备ETF国泰" },
  { name: "通信ETF国泰" },
];

function portfolioRecords(): DataRecord[] {
  return SEED_HOLDINGS.map((h, i) => ({
    id: `seed-stock-${i}`,
    cells: { name: h.name, note: null },
  }));
}

function portfolioGridView(): ViewDef {
  return {
    id: "v-stock-grid",
    name: "持仓",
    type: "grid",
    fieldOrder: stockDataFieldIds,
    hiddenFields: [],
    sort: { field: "pnl", direction: "desc" },
    groupField: null,
    rowHeight: "medium",
    editMode: false,
  };
}

/** A second view: kanban grouped by 是否亏损 — a *formula* field. Demonstrates
 *  that derived boolean fields can drive grouping just like tag/select. */
function portfolioKanbanView(): ViewDef {
  return {
    id: "v-stock-kanban",
    name: "盈亏看板",
    type: "kanban",
    fieldOrder: stockDataFieldIds,
    hiddenFields: ["pnlPct"],
    sort: { field: null, direction: "asc" },
    // groupField references a boolean formula field; groupRecords buckets on
    // String(cellValue) → "true"/"false".
    groupField: "isLoss",
    // Edge bar colour tracks the same boolean so cards stay in sync with the
    // reactive table.
    coverFieldId: "isLoss",
    rowHeight: "medium",
  };
}

/** A third view: gallery. The cover swatch is wired to 是否亏损 (boolean
 *  formula) so cards flip coral/teal as prices tick — the headline demo of a
 *  view that's truly derived from the reactive table, not a static snapshot. */
function portfolioGalleryView(): ViewDef {
  return {
    id: "v-stock-gallery",
    name: "持仓画廊",
    type: "gallery",
    fieldOrder: stockDataFieldIds,
    hiddenFields: ["pnlPct", "isLoss"],
    sort: { field: null, direction: "asc" },
    coverFieldId: "isLoss",
  };
}

/** Rule 1: toast when a holding flips into loss. Pure notify — no cell write. */
const lossNotifyRule: Rule = {
  id: "rule-loss-notify",
  name: "亏损提醒",
  tableId: "tbl-stocks",
  enabled: true,
  trigger: { type: "field-change", fieldId: "pnl" },
  condition: "{盈亏} < 0",
  actions: [
    { type: "notify", message: "⚠️ 有持仓转入亏损，请关注" },
  ],
};

/** Rule 2: when a holding is in loss, stamp 备注 = "⚠️ 亏损". This is the
 *  set-cell action — you can watch the 备注 column change as prices move. */
const lossMarkRule: Rule = {
  id: "rule-loss-mark",
  name: "亏损标记",
  tableId: "tbl-stocks",
  enabled: true,
  trigger: { type: "field-change", fieldId: "pnl" },
  condition: "{盈亏} < 0",
  actions: [
    { type: "set-cell", fieldId: "note", value: "⚠️ 亏损" },
  ],
};

/** Build the seeded "股票持仓" table. */
function seedStockTable(): Table {
  const views = [portfolioGridView(), portfolioKanbanView(), portfolioGalleryView()];
  return {
    id: "tbl-stocks",
    name: "股票持仓",
    icon: "📈",
    createdAt: "2024-11-08",
    fields: portfolioFields,
    primaryFieldId: STOCK_PRIMARY_FIELD_ID,
    records: portfolioRecords(),
    views,
    activeViewId: views[0].id,
    dataSources: [stockSource],
    rules: [lossNotifyRule, lossMarkRule],
  };
}

// ─── 交易流水 (trade ledger) seed — the rollup detail table ─────────────
//
// 交易流水 is the *detail* table that feeds 股票持仓's 持仓 / 成本 rollup
// columns. Each row is one buy/sell action; its 关联持仓 relation cell stores
// the bare recordId of a 股票持仓 row (a many-to-one foreign key — ADR 0003).
// The rollup engine reverse-looks-up "which trades point at this holding?" and
// aggregates them into the master's derived columns (ADR 0004). This is the
// full cross-table chain that validates the Rollup PRD end-to-end (#11).
//
// Six trades — three per ETF — are tuned so 持仓 / 成本 reconcile exactly:
//   半导体设备ETF国泰 (seed-stock-0): buy 1.750×3000, buy 1.820×4000, sell 1.790×100
//     → 持仓 = 6900,  成本 = (5250+7280)/7000 = 1.79
//   通信ETF国泰      (seed-stock-1): buy 1.700×4000, buy 1.800×4000, sell 1.600×900
//     → 持仓 = 7100,  成本 = (6800+7200)/8000 = 1.75
//
// `金额` is a *display-only* formula column ({价格}*{数量}). The rollup engine
// does NOT read it — ADR 0004 §后果 records that rollup reads raw detail cells,
// not the detail table's parsed formula values, so the cost rollup re-does the
// multiply inside its own expression (`SUM({价格}*{数量}, …)`).

/** Trade direction options — shared between the field config and the seed rows. */
const DIRECTION_OPTS = ["买入", "卖出"];

const tradeFields: FieldConfig[] = [
  // Primary field = 日期 (date). Issue #11 explicitly requires the ledger's
  // primary field to be the date; this departs from the text-primary convention
  // of the other two seeded tables, but ADR 0002 only mandates "one primary,
  // first column, non-deletable" — a date primary is natural for a ledger.
  { id: "date", name: "日期", type: "date", width: 130 },
  { id: "stock", name: "关联持仓", type: "relation", width: 160, relation: { foreignTableId: "tbl-stocks" } },
  { id: "dir", name: "方向", type: "select", width: 90, options: DIRECTION_OPTS },
  { id: "price", name: "价格", type: "number", width: 90 },
  { id: "qty", name: "数量", type: "number", width: 90 },
  // Display-only element-wise product. The cost rollup redoes this multiply
  // inside its expression rather than reading this formula value (ADR 0004).
  { id: "amount", name: "金额", type: "formula", width: 110, formula: "{价格}*{数量}" },
];

/** The "交易流水" table's primary field id — its first field ("日期", a date).
 *  Renders as the standalone first column, excluded from view `fieldOrder`. */
const TRADE_PRIMARY_FIELD_ID = tradeFields[0].id;

/** Ledger field ids excluding the primary field, for seeding view `fieldOrder`. */
const tradeDataFieldIds = tradeFields.slice(1).map((f) => f.id);

/** The six seed trades. recordId is stable (`seed-trade-N`) so rollup tests can
 *  reference detail rows deterministically. The `stock` cell is the bare
 *  recordId pointer into 股票持仓 (ADR 0003). */
interface SeedTrade {
  date: string;
  stockId: string;
  dir: "买入" | "卖出";
  price: number;
  qty: number;
}

const SEED_TRADES: SeedTrade[] = [
  // 半导体设备ETF国泰 — net 6900, cost ≈ 1.790
  { date: "2024-11-18", stockId: "seed-stock-0", dir: "买入", price: 1.75, qty: 3000 },
  { date: "2024-11-20", stockId: "seed-stock-0", dir: "买入", price: 1.82, qty: 4000 },
  { date: "2024-11-22", stockId: "seed-stock-0", dir: "卖出", price: 1.79, qty: 100 },
  // 通信ETF国泰 — net 7100, cost = 1.750 (opens in loss: 现价 base 1.576 < cost)
  { date: "2024-11-19", stockId: "seed-stock-1", dir: "买入", price: 1.7, qty: 4000 },
  { date: "2024-11-21", stockId: "seed-stock-1", dir: "买入", price: 1.8, qty: 4000 },
  { date: "2024-11-23", stockId: "seed-stock-1", dir: "卖出", price: 1.6, qty: 900 },
];

function tradeRecords(): DataRecord[] {
  return SEED_TRADES.map((t, i) => ({
    id: `seed-trade-${i}`,
    cells: { date: t.date, stock: t.stockId, dir: t.dir, price: t.price, qty: t.qty },
  }));
}

function tradeGridView(): ViewDef {
  return {
    id: "v-trade-grid",
    name: "流水",
    type: "grid",
    fieldOrder: tradeDataFieldIds,
    hiddenFields: [],
    sort: { field: "date", direction: "asc" },
    groupField: null,
    rowHeight: "medium",
    editMode: false,
  };
}

/** Build the seeded "交易流水" detail table. */
function seedTradesTable(): Table {
  const views = [tradeGridView()];
  return {
    id: "tbl-trades",
    name: "交易流水",
    icon: "💸",
    createdAt: "2024-11-08",
    fields: tradeFields,
    primaryFieldId: TRADE_PRIMARY_FIELD_ID,
    records: tradeRecords(),
    views,
    activeViewId: views[0].id,
  };
}

/** Build the seeded "任务管理" table. */
export function seedTables(): { tables: Record<string, Table>; tableOrder: string[] } {
  const views = [gridPreset(), kanbanPreset(), calendarPreset()];
  const taskTable: Table = {
    id: "tbl-tasks",
    name: "任务管理",
    icon: "✓",
    createdAt: "2024-11-08",
    fields: seedFields,
    primaryFieldId: TASK_PRIMARY_FIELD_ID,
    records: seedRecords(),
    views,
    activeViewId: views[0].id,
  };
  const stockTable = seedStockTable();
  const tradeTable = seedTradesTable();
  return {
    tables: { [taskTable.id]: taskTable, [stockTable.id]: stockTable, [tradeTable.id]: tradeTable },
    // Stocks first (headline demo of the reactive layers), then its 交易流水
    // detail table right beside it so the rollup chain's master + detail are
    // adjacent in the sidebar, then 任务管理.
    tableOrder: [stockTable.id, tradeTable.id, taskTable.id],
  };
}
