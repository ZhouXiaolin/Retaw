// The table editor — the surface reached after opening/creating a table.
//
// Top bar:  [← back]  table-name (click to rename)  ……… [➕ new view]
// Then a strip of view tabs (click to switch active view; × to delete).
// Body: the active view component (grid / kanban / calendar / gallery).
//
// Navigation: `goHome()` returns to the home screen. The active table/view
// live in the store, so the editor is stateless beyond the local rename/new-view
// UI affordances.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Table2, LayoutGrid, Calendar, Image as ImageIcon, X, Download, FileSpreadsheet, FileJson } from "lucide-react";
import type { Table, ViewType } from "../types";
import { useDataStore } from "../store";
import { GridView } from "../views/GridView";
import { KanbanView } from "../views/KanbanView";
import { GalleryView } from "../views/GalleryView";
import { CalendarView, type ScheduleItem } from "../CalendarView";
import { useSourceEngine } from "../source/useSourceEngine";
import { useRuleEngine } from "../rules/useRuleEngine";
import { NotificationToasts } from "./NotificationToasts";
import { downloadCsv, downloadJson } from "../exporter";
import { Popover } from "../../../components/Popover";

const VIEW_ICON: Record<ViewType, typeof Table2> = {
  grid: Table2,
  kanban: LayoutGrid,
  calendar: Calendar,
  gallery: ImageIcon,
};

export function TableEditor({ table }: { table: Table }) {
  const { t } = useTranslation();
  const goHome = useDataStore((s) => s.goHome);
  const renameTable = useDataStore((s) => s.renameTable);
  const setActiveView = useDataStore((s) => s.setActiveView);
  const deleteView = useDataStore((s) => s.deleteView);
  const renameView = useDataStore((s) => s.renameView);
  /** The full table map — forwarded to the exporter so rollup columns (which
   *  reverse-look-up other tables) resolve in CSV exports. */
  const tables = useDataStore((s) => s.tables);

  const [renamingTable, setRenamingTable] = useState(false);
  const [nameDraft, setNameDraft] = useState(table.name);
  const [exportOpen, setExportOpen] = useState(false);
  const [editingTab, setEditingTab] = useState<string | null>(null);
  const [tabDraft, setTabDraft] = useState("");

  const activeView = table.views.find((v) => v.id === table.activeViewId) ?? table.views[0];

  // Run the source + rule engines while the editor is mounted.
  useSourceEngine(table);
  useRuleEngine(table);

  const commitRenameTable = () => {
    renameTable(table.id, nameDraft.trim() || table.name);
    setRenamingTable(false);
  };

  // Calendar items: project every record's dateField value onto the grid.
  const calendarItems = useMemo<ScheduleItem[]>(() => {
    if (!activeView || activeView.type !== "calendar") return [];
    const dateId = activeView.dateField;
    if (!dateId) return [];
    const titleField = table.fields.find((f) => f.type === "text" || f.type === "richtext");
    return table.records
      .map((r) => {
        const due = r.cells[dateId];
        if (typeof due !== "string" || !due) return null;
        const title = titleField ? String(r.cells[titleField.id] ?? "") : "";
        return { id: r.id, due, title: title || "—", source: table.name } satisfies ScheduleItem;
      })
      .filter((x): x is ScheduleItem => x !== null);
  }, [activeView, table.records, table.fields, table.name]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* top bar */}
      <div className="flex shrink-0 items-center gap-3 border-b border-[var(--color-hairline)] px-4 py-2.5">
        <button
          type="button"
          onClick={goHome}
          className="inline-flex items-center gap-1.5 rounded-[var(--radius-md)] px-2 py-1 text-[13px] font-medium text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
        >
          <ArrowLeft size={15} /> {t("data.editorBack")}
        </button>
        <div className="mx-1 h-4 w-px bg-[var(--color-hairline)]" />
        {renamingTable ? (
          <input
            autoFocus
            value={nameDraft}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={commitRenameTable}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitRenameTable();
              else if (e.key === "Escape") {
                setNameDraft(table.name);
                setRenamingTable(false);
              }
            }}
            className="rounded-[var(--radius-sm)] border border-[var(--color-primary)] bg-[var(--color-canvas)] px-2 py-0.5 font-display text-[17px] text-[var(--color-ink)] outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              setNameDraft(table.name);
              setRenamingTable(true);
            }}
            className="font-display text-[17px] text-[var(--color-ink)] hover:text-[var(--color-primary)]"
          >
            {table.name}
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {/* Export dropdown */}
          <Popover open={exportOpen} onDismiss={() => setExportOpen(false)}>
            <button
              type="button"
              onClick={() => setExportOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--color-ink)] hover:bg-[var(--color-surface-card)]"
              title={t("data.exportTitle")}
            >
              <Download size={14} /> {t("data.export")}
            </button>
            {exportOpen && (
              <div className="absolute right-0 top-9 z-50 w-56 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-2 shadow-[var(--shadow-elevated)]">
                <button
                  type="button"
                  onClick={() => {
                    downloadCsv(table, tables);
                    setExportOpen(false);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 py-2 text-left text-[13px] text-[var(--color-ink)] hover:bg-[var(--color-surface-card)]"
                >
                  <FileSpreadsheet size={15} className="text-[var(--color-accent-teal)]" />
                  <span>
                    <span className="block">{t("data.exportCsv")}</span>
                    <span className="block text-[11px] text-[var(--color-muted-soft)]">{t("data.exportCsvHint")}</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    downloadJson(table);
                    setExportOpen(false);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 py-2 text-left text-[13px] text-[var(--color-ink)] hover:bg-[var(--color-surface-card)]"
                >
                  <FileJson size={15} className="text-[var(--color-accent-amber)]" />
                  <span>
                    <span className="block">{t("data.exportJson")}</span>
                    <span className="block text-[11px] text-[var(--color-muted-soft)]">{t("data.exportJsonHint")}</span>
                  </span>
                </button>
              </div>
            )}
          </Popover>
        </div>
      </div>

      {/* view tabs */}
      <div className="flex shrink-0 items-center gap-1 border-b border-[var(--color-hairline)] px-4 py-1.5">
        {table.views.map((v) => {
          const Icon = VIEW_ICON[v.type];
          const active = v.id === activeView?.id;
          return (
            <div key={v.id} className="group relative flex items-center">
              <button
                type="button"
                onClick={() => setActiveView(table.id, v.id)}
                onDoubleClick={() => {
                  setEditingTab(v.id);
                  setTabDraft(v.name);
                }}
                className={`inline-flex items-center gap-1.5 rounded-[var(--radius-md)] px-3 py-1.5 text-[13px] font-medium ${
                  active
                    ? "bg-[var(--color-surface-card)] text-[var(--color-ink)]"
                    : "text-[var(--color-muted)] hover:bg-[var(--color-surface-soft)] hover:text-[var(--color-ink)]"
                }`}
              >
                <Icon size={13} />
                {editingTab === v.id ? (
                  <input
                    autoFocus
                    value={tabDraft}
                    onChange={(e) => setTabDraft(e.target.value)}
                    onBlur={() => {
                      renameView(table.id, v.id, tabDraft.trim() || v.name);
                      setEditingTab(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        renameView(table.id, v.id, tabDraft.trim() || v.name);
                        setEditingTab(null);
                      } else if (e.key === "Escape") {
                        setEditingTab(null);
                      }
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className="w-24 rounded-[var(--radius-xs)] border border-[var(--color-primary)] bg-[var(--color-canvas)] px-1 outline-none"
                  />
                ) : (
                  v.name
                )}
              </button>
              {table.views.length > 1 && editingTab !== v.id && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteView(table.id, v.id);
                  }}
                  className="ml-0.5 rounded p-0.5 text-[var(--color-muted-soft)] opacity-0 hover:bg-[var(--color-surface-card)] hover:text-[var(--color-error)] group-hover:opacity-100"
                  aria-label="delete view"
                >
                  <X size={11} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* active view body */}
      <div className="min-h-0 flex-1">
        {!activeView ? null : activeView.type === "grid" ? (
          <GridView table={table} />
        ) : activeView.type === "kanban" ? (
          <KanbanView table={table} />
        ) : activeView.type === "calendar" ? (
          <CalendarView items={calendarItems} />
        ) : (
          <GalleryView table={table} />
        )}
      </div>

      {/* rule-fired notification toasts */}
      <NotificationToasts tableId={table.id} />
    </div>
  );
}
