// The multi-dimensional-table home screen.
//
// Two regions:
//   1. Quick-create block — a compact horizontal strip of small tiles. The
//      first tile is "新建表格" (creates a blank 5×4 table and jumps to its
//      editor); the second is "日程" (a read-only calendar aggregating every
//      table's date-typed fields).
//   2. Recent tables — a responsive card grid, one card per table. Click opens
//      the editor. Empty state when there are no tables yet.
//
// This reactivates the home/editor sub-flow that was previously dropped: the
// orphaned `data.home.*` i18n keys were written for exactly this screen.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Calendar, Table2, Radio } from "lucide-react";
import type { ScheduleItem } from "../CalendarView";
import { useDataStore } from "../store";
import { CalendarView } from "../CalendarView";

export function HomeScreen() {
  const { t } = useTranslation();
  const tables = useDataStore((s) => s.tables);
  const tableOrder = useDataStore((s) => s.tableOrder);
  const createTable = useDataStore((s) => s.createTable);
  const openTable = useDataStore((s) => s.openTable);
  const deleteTable = useDataStore((s) => s.deleteTable);

  const [showSchedule, setShowSchedule] = useState(false);

  // Aggregate every date-typed cell across all tables for the schedule view.
  const scheduleItems = useMemo<ScheduleItem[]>(() => {
    const items: ScheduleItem[] = [];
    for (const id of tableOrder) {
      const table = tables[id];
      if (!table) continue;
      for (const f of table.fields) {
        if (f.type !== "date") continue;
        const titleField = table.fields.find((ff) => ff.type === "text" || ff.type === "richtext");
        for (const r of table.records) {
          const due = r.cells[f.id];
          if (typeof due !== "string" || !due) continue;
          items.push({
            id: `${table.id}-${r.id}-${f.id}`,
            due,
            title: titleField ? String(r.cells[titleField.id] ?? "") || f.name : f.name,
            source: table.name,
          });
        }
      }
    }
    return items;
  }, [tables, tableOrder]);

  // Collect every data source across all tables, annotated with its host table
  // and the count of fields bound to it — the home screen's "data sources"
  // surface so users can see what's feeding the reactive tables at a glance.
  const dataSourceCards = useMemo(() => {
    const cards: { id: string; name: string; type: string; tableName: string; fieldCount: number }[] = [];
    for (const id of tableOrder) {
      const table = tables[id];
      if (!table || !table.dataSources) continue;
      for (const ds of table.dataSources) {
        const fieldCount = table.fields.filter((f) => f.source?.sourceId === ds.id).length;
        cards.push({ id: `${table.id}/${ds.id}`, name: ds.name, type: ds.type, tableName: table.name, fieldCount });
      }
    }
    return cards;
  }, [tables, tableOrder]);

  if (showSchedule) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--color-hairline)] px-4 py-2.5">
          <button
            type="button"
            onClick={() => setShowSchedule(false)}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-md)] px-2 py-1 text-[13px] font-medium text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
          >
            ← {t("data.editorBack")}
          </button>
          <span className="font-display text-[17px] text-[var(--color-ink)]">{t("data.homeSchedule")}</span>
        </div>
        <CalendarView items={scheduleItems} />
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-5xl px-6 py-8">
        <h1 className="mb-6 font-display text-[28px] text-[var(--color-ink)]">{t("data.title")}</h1>

        {/* Quick-create block */}
        <div className="mb-8 flex gap-3">
          <button
            type="button"
            onClick={() => createTable()}
            className="group flex w-56 items-center gap-3 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-4 py-3 text-left shadow-[var(--shadow-soft)] transition-colors hover:border-[var(--color-primary)]/40"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-primary)]/10 text-[var(--color-primary)]">
              <Plus size={18} />
            </span>
            <span className="min-w-0">
              <span className="block text-[14px] font-medium text-[var(--color-ink)]">{t("data.homeNewTable")}</span>
              <span className="block truncate text-[12px] text-[var(--color-muted)]">{t("data.homeNewTableHint")}</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => setShowSchedule(true)}
            className="group flex w-56 items-center gap-3 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-4 py-3 text-left shadow-[var(--shadow-soft)] transition-colors hover:border-[var(--color-primary)]/40"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-accent-teal)]/15 text-[var(--color-accent-teal)]">
              <Calendar size={18} />
            </span>
            <span className="min-w-0">
              <span className="block text-[14px] font-medium text-[var(--color-ink)]">{t("data.homeSchedule")}</span>
              <span className="block truncate text-[12px] text-[var(--color-muted)]">{t("data.homeScheduleHint")}</span>
            </span>
          </button>
        </div>

        {/* Data sources — every DataSource across all tables, surfaced here so
            users see what feeds the reactive tables. */}
        {dataSourceCards.length > 0 && (
          <>
            <h2 className="mb-3 text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
              {t("data.homeDataSources")}
            </h2>
            <div className="mb-8 grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
              {dataSourceCards.map((ds) => (
                <div
                  key={ds.id}
                  className="flex items-center gap-3 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4 shadow-[var(--shadow-soft)]"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-accent-teal)]/15 text-[var(--color-accent-teal)]">
                    <Radio size={16} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-medium text-[var(--color-ink)]">{ds.name}</div>
                    <div className="flex items-center gap-2 text-[12px] text-[var(--color-muted)]">
                      <span className="rounded-[var(--radius-xs)] bg-[var(--color-surface-card)] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[var(--color-muted-soft)]">
                        {ds.type}
                      </span>
                      <span className="truncate">{ds.tableName}</span>
                      <span>·</span>
                      <span>{t("data.homeDataSourceFields", { count: ds.fieldCount })}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {/* Recent tables */}
        <h2 className="mb-3 text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
          {t("data.homeRecent")}
        </h2>
        {tableOrder.length === 0 ? (
          <div className="rounded-[var(--radius-lg)] border border-dashed border-[var(--color-hairline)] py-16 text-center text-[14px] text-[var(--color-muted)]">
            {t("data.homeNoTables")}
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
            {tableOrder.map((id) => {
              const table = tables[id];
              if (!table) return null;
              return (
                <div
                  key={id}
                  className="group relative cursor-pointer rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4 shadow-[var(--shadow-soft)] transition-colors hover:border-[var(--color-primary)]/40"
                  onClick={() => openTable(id)}
                >
                  <div className="mb-3 flex items-center gap-2">
                    <span className="flex h-9 w-9 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-surface-card)] text-[var(--color-body)]">
                      <Table2 size={16} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-[var(--color-ink)]">
                      {table.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 text-[12px] text-[var(--color-muted)]">
                    <span>{t("data.homeColumnsCount", { count: table.fields.length })}</span>
                    <span>·</span>
                    <span>{t("data.taskCount", { count: table.records.length })}</span>
                    <span>·</span>
                    <span>{t("data.homeCreatedAt", { when: table.createdAt })}</span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirm(t("data.confirmDeleteTable"))) deleteTable(id);
                    }}
                    className="absolute right-2 top-2 rounded p-1 text-[var(--color-muted-soft)] opacity-0 hover:text-[var(--color-error)] group-hover:opacity-100"
                    aria-label="delete table"
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
