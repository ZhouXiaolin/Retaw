// Data model + seed content for the multi-dimensional table (多维表格) feature.
//
// A "table" (DataTable) owns an ordered list of typed Columns and a list of
// Rows. Each Row is a map { columnId → CellValue }. CellValue validity is by
// convention (enforced at render time, not in types): a checkbox column holds a
// boolean, a workflow column holds a WorkflowStage string, a single-select
// column holds one of the column's `options`, text/date hold strings.
//
// This is client-side mock: no backend, no persistence. The shape mirrors what
// a future API would return so swapping in a real fetch is localized.
//
// Two seed tables are provided so the "recent" list and the editor aren't empty
// on first open. They also feed the calendar view (their date-typed cells are
// surfaced as schedule items — see `tableScheduleItems`).
import type { CellValue, ColumnType } from "./columnTypes";

export interface Column {
  id: string;
  name: string;
  type: ColumnType;
  /** Fixed option set for `single-select` columns. Ignored for other types. */
  options?: string[];
}

export interface Row {
  id: string;
  /** columnId → value. Missing key reads as empty (null). */
  cells: Record<string, CellValue>;
}

export interface DataTable {
  id: string;
  name: string;
  columns: Column[];
  rows: Row[];
  /** Epoch ms — used by the "recent" list ordering. */
  createdAt: number;
}

// ── id helpers ───────────────────────────────────────────────────────────

let _seq = 0;
/** Compact unique id for client-created tables/columns/rows. Good enough for
 *  in-memory mock; a backend would supply real ids. */
export function uid(prefix = "id"): string {
  _seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${_seq}`;
}

// ── date helper ──────────────────────────────────────────────────────────

/** A `YYYY-MM-DD` string for `day` of the *current* month, so seed dates are
 *  always visible in the calendar regardless of when it's opened. */
export function thisMonthDay(day: number): string {
  const now = new Date();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${now.getFullYear()}-${m}-${d}`;
}

// ── factory: a fresh table with the default 3 columns + sample rows ───────

/** A freshly created table starts EMPTY — no preset columns, no rows. The user
 *  builds the schema by clicking "+ 新建" in the header, which opens the
 *  title+type popover for each new column. (Seed tables keep their own columns;
 *  only "新建多维表格" produces an empty table.) */
export function createDefaultTable(name: string): DataTable {
  return { id: uid("tbl"), name, columns: [], rows: [], createdAt: Date.now() };
}

/** Build a Row from a partial cell map (ids missing → empty). */
export function row(cells: Record<string, CellValue> = {}): Row {
  return { id: uid("row"), cells };
}

// ── seed tables ──────────────────────────────────────────────────────────

/** A "项目任务" table richer than the default — adds an owner single-select
 *  and a checkbox, so the editor shows off every column type at least once. */
function seedProjectTasks(): DataTable {
  const cTitle = "col-title";
  const cStatus = "col-status";
  const cDue = "col-due";
  const cOwner = "col-owner";
  const cDone = "col-done";
  const columns: Column[] = [
    { id: cTitle, name: "标题", type: "text" },
    { id: cStatus, name: "状态", type: "workflow" },
    { id: cDue, name: "截止", type: "date" },
    { id: cOwner, name: "负责人", type: "single-select", options: ["Alice", "Bob", "Carol"] },
    { id: cDone, name: "已对齐", type: "checkbox" },
  ];
  const rows: Row[] = [
    row({ [cTitle]: "完成 Q3 路线图", [cStatus]: "in-progress", [cDue]: thisMonthDay(3), [cOwner]: "Alice", [cDone]: true }),
    row({ [cTitle]: "审查表格设计稿", [cStatus]: "todo", [cDue]: thisMonthDay(7), [cOwner]: "Bob", [cDone]: false }),
    row({ [cTitle]: "定时备份脚本", [cStatus]: "todo", [cDue]: thisMonthDay(10), [cOwner]: "Carol", [cDone]: false }),
    row({ [cTitle]: "依赖升级回归", [cStatus]: "in-progress", [cDue]: thisMonthDay(18), [cOwner]: "Bob", [cDone]: false }),
    row({ [cTitle]: "月度运营报告", [cStatus]: "todo", [cDue]: thisMonthDay(22), [cOwner]: "Carol", [cDone]: true }),
  ];
  return { id: "tbl-seed-tasks", name: "项目任务", columns, rows, createdAt: Date.now() - 86_400_000 };
}

/** A lightweight "日程" table used to feed the calendar with variety. */
function seedSchedule(): DataTable {
  const cTitle = "col-title";
  const cDate = "col-date";
  const cTag = "col-tag";
  const columns: Column[] = [
    { id: cTitle, name: "事项", type: "text" },
    { id: cDate, name: "日期", type: "date" },
    { id: cTag, name: "类型", type: "single-select", options: ["会议", "提醒", "截止"] },
  ];
  const rows: Row[] = [
    row({ [cTitle]: "每周例会", [cDate]: thisMonthDay(15), [cTag]: "会议" }),
    row({ [cTitle]: "客户回访", [cDate]: thisMonthDay(25), [cTag]: "提醒" }),
    row({ [cTitle]: "版本冻结", [cDate]: thisMonthDay(28), [cTag]: "截止" }),
  ];
  return { id: "tbl-seed-schedule", name: "日程", columns, rows, createdAt: Date.now() - 2 * 86_400_000 };
}

/** Seed tables, newest first (the "recent" list order). */
export const SEED_TABLES: DataTable[] = [seedProjectTasks(), seedSchedule()];

// ── calendar feed ────────────────────────────────────────────────────────

export interface ScheduleItem {
  id: string;
  title: string;
  /** ISO date YYYY-MM-DD. */
  due: string;
  source: string;
}

/** Flatten every date-typed cell across all tables into schedule items for the
 *  calendar view. A row's title (its first text-typed column) is used as the
 *  item title; the table name is the source. Rows without a date value are
 *  skipped. This keeps the calendar a real projection of the tables rather
 *  than a parallel data set. */
export function tableScheduleItems(tables: DataTable[]): ScheduleItem[] {
  const items: ScheduleItem[] = [];
  for (const table of tables) {
    const dateCols = table.columns.filter((c) => c.type === "date").map((c) => c.id);
    if (dateCols.length === 0) continue;
    const titleCol = table.columns.find((c) => c.type === "text")?.id;
    for (const r of table.rows) {
      for (const dc of dateCols) {
        const v = r.cells[dc];
        if (typeof v === "string" && v) {
          items.push({
            id: `${r.id}:${dc}`,
            title: (titleCol && (r.cells[titleCol] as string)) || table.name,
            due: v,
            source: table.name,
          });
        }
      }
    }
  }
  return items;
}
