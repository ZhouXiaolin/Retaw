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
//   • a `formula` field (盈亏) computed from (现价 - 买入价) × 持仓
//   • a `rollup` field (关联任务数) reverse-looking-up 任务管理 via its relation
//   • a `field-change` rule that notifies when 盈亏 < 0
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
  // A relation field pointing at the 股票持仓 table — demonstrates a
  // cross-table many-to-one pointer. The cell stores a bare recordId (e.g.
  // seed-stock-0); the renderer reverse-looks-up that row's primary field
  // (名称) to show "半导体设备ETF国泰" instead of the opaque id. See #9.
  { id: "linkedHolding", name: "关联持仓", type: "relation", width: 160, relation: { foreignTableId: "tbl-stocks" } },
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
      // Bare recordId pointer into 股票持仓 (or null). See TASK_HOLDING_LINK.
      linkedHolding: TASK_HOLDING_LINK[id] ?? null,
    };
    return { id, cells };
  });
}

/** Two seeded cross-table links so the relation field has a live demo out of
 *  the box: the first task → 半导体设备ETF国泰, the third → 通信ETF国泰. The cell
 *  stores the bare recordId; the renderer shows the holding's 名称. */
const TASK_HOLDING_LINK: Record<string, string> = {
  "seed-1": "seed-stock-0",
  "seed-3": "seed-stock-1",
};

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
  { id: "cost", name: "成本", type: "number", width: 90 },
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
  { id: "qty", name: "持仓", type: "number", width: 80 },
  { id: "pnl", name: "盈亏", type: "formula", width: 110, formula: "({现价} - {成本}) * {持仓}" },
  { id: "pnlPct", name: "收益率", type: "formula", width: 90, formula: "({现价} - {成本}) / {成本}" },
  { id: "isLoss", name: "是否亏损", type: "formula", width: 90, formula: "{盈亏} < 0" },
  // A rollup field — reverse-looks-up the 任务管理 table via its `linkedHolding`
  // relation field (which points back here) and counts how many tasks reference
  // each holding. Demonstrates the cross-table aggregation chain end-to-end
  // (issue #10). The full 流水→持仓 demo is deferred to #11.
  {
    id: "linkedTaskCount",
    name: "关联任务数",
    type: "rollup",
    width: 110,
    rollup: { through: { tableId: "tbl-tasks", fieldId: "linkedHolding" }, formula: "COUNT()" },
  },
  { id: "note", name: "备注", type: "text", width: 100 },
];

/** The "股票持仓" table's primary field id — its first text field ("名称").
 *  Renders as the standalone first column, excluded from every view's order.
 *  Derived from `portfolioFields[0]` so it can't drift from the field it labels. */
const STOCK_PRIMARY_FIELD_ID = portfolioFields[0].id;

/** Portfolio field ids excluding the primary field, for seeding view `fieldOrder`. */
const stockDataFieldIds = portfolioFields.slice(1).map((f) => f.id);

/** Holdings. 成本 vs the mock 现价 base is tuned so 通信ETF opens in loss (its
 *  ~1.576 现价 is below its 1.75 成本) and visibly arms the rules at load,
 *  while 半导体设备ETF sits marginally in profit and drifts as prices jitter. */
const SEED_HOLDINGS: { name: string; cost: number; qty: number }[] = [
  { name: "半导体设备ETF国泰", cost: 1.789, qty: 6900 },
  { name: "通信ETF国泰", cost: 1.75, qty: 7100 },
];

function portfolioRecords(): DataRecord[] {
  return SEED_HOLDINGS.map((h, i) => ({
    id: `seed-stock-${i}`,
    cells: { name: h.name, cost: h.cost, qty: h.qty, note: null },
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
  return {
    tables: { [taskTable.id]: taskTable, [stockTable.id]: stockTable },
    // Stocks first — it's the headline demo of the reactive layers.
    tableOrder: [stockTable.id, taskTable.id],
  };
}
