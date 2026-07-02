// DataView — the multi-dimensional table (多维表格) main-region surface.
//
// Replaces the chat region when `state.activeView === "data"`. It is a small
// navigation hub with two top-level tabs:
//
//   日历 (calendar) — the schedule view, fed by every date-typed cell across
//                     all tables (tableScheduleItems). This is the 日程提醒 /
//                     预定任务 / cron surface.
//   表格 (tables)   — a two-screen sub-flow:
//                       • home   — quick-create cards + recent tables list
//                       • editor — a typed table editor (← back returns home)
//
// The calendar/tables choice and the home/editor sub-screen are LOCAL feature
// state (not in the global app store): they're irrelevant to the chat/branch/
// settings domains and needn't survive leaving the view. The table LIST itself
// is also local mock state.
//
// Design language: the tab bar reuses `category-tab` / `category-tab-active`
// tokens; the body is cream-on-cream with hairline dividers; no new colours.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Calendar, Table2 } from "lucide-react";
import {
  SEED_TABLES,
  createDefaultTable,
  tableScheduleItems,
  type DataTable,
} from "./mockData";
import { CalendarView } from "./CalendarView";
import { TableHome } from "./TableHome";
import { TableEditor } from "./TableEditor";

type Tab = "calendar" | "tables";
/** Sub-screen of the "tables" tab. `home` = quick-create + recent list;
 *  `editor` = editing one table (identified by `activeTableId`). */
type TablesScreen = "home" | "editor";

export function DataView() {
  const { t } = useTranslation();
  // Top-level tab. Default = calendar (per the user's "日历在表格前面").
  const [tab, setTab] = useState<Tab>("calendar");

  // Local mock state: the user's tables. Seeded so home + editor aren't empty.
  const [tables, setTables] = useState<DataTable[]>(SEED_TABLES);

  // Tables-tab sub-screen + which table is open in the editor.
  const [tablesScreen, setTablesScreen] = useState<TablesScreen>("home");
  const [activeTableId, setActiveTableId] = useState<string | null>(null);

  // Calendar feed: project every date-typed cell across all tables.
  const scheduleItems = useMemo(() => tableScheduleItems(tables), [tables]);

  const activeTable = tables.find((tbl) => tbl.id === activeTableId) ?? null;

  const openTable = (id: string) => {
    setActiveTableId(id);
    setTablesScreen("editor");
  };

  const newTable = () => {
    const created = createDefaultTable(t("data.editorNewTableName"));
    setTables((prev) => [created, ...prev]);
    setActiveTableId(created.id);
    setTablesScreen("editor");
  };

  /** Patch the active table in the list (called by the editor on row/col add). */
  const patchActiveTable = (next: DataTable) => {
    setTables((prev) => prev.map((tbl) => (tbl.id === next.id ? next : tbl)));
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Tab bar — calendar first, then tables. `category-tab` tokens. */}
      <header className="flex shrink-0 items-center gap-2 border-b border-[var(--color-hairline)] bg-[var(--color-canvas)] px-4 py-2.5">
        <h2 className="mr-2 font-display text-[20px] text-[var(--color-ink)]">
          {t("data.title")}
        </h2>
        <TabButton active={tab === "calendar"} onClick={() => setTab("calendar")}>
          <Calendar size={14} />
          {t("data.tabCalendar")}
        </TabButton>
        <TabButton active={tab === "tables"} onClick={() => setTab("tables")}>
          <Table2 size={14} />
          {t("data.tabTables")}
        </TabButton>
      </header>

      {/* Body. Calendar tab → schedule; tables tab → home or editor. */}
      <div className="flex min-h-0 flex-1 flex-col">
        {tab === "calendar" ? (
          <CalendarView items={scheduleItems} />
        ) : tablesScreen === "editor" && activeTable ? (
          <TableEditor
            table={activeTable}
            onBack={() => setTablesScreen("home")}
            onChange={patchActiveTable}
          />
        ) : (
          <TableHome tables={tables} onNewTable={newTable} onOpenTable={openTable} />
        )}
      </div>
    </div>
  );
}

/** A category-tab button: inactive = transparent + muted; active = surface-card
 *  fill + ink. Mirrors the Settings `category-tab` / `category-tab-active`
 *  tokens. Carries an icon + label. */
function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-[var(--radius-md)] px-3 py-1.5 text-[13px] font-medium transition-colors ${
        active
          ? "bg-[var(--color-surface-card)] text-[var(--color-ink)]"
          : "text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
      }`}
    >
      {children}
    </button>
  );
}
