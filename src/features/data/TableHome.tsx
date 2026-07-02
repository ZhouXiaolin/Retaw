// Table home — the landing screen of the "表格" tab.
//
// Layout (top → bottom):
//   1. "快速创建" section: two side-by-side cards.
//      • 新建多维表格 → creates a fresh default table and opens it in the editor.
//      • 新建应用    → placeholder; rendered as a disabled card with a
//        "即将上线 / coming soon" caption (per scope: only the table flow ships).
//   2. "最近创建" section: a vertical list of existing tables, each showing the
//      table name, its column count, and a relative creation time. Clicking a
//      row opens that table in the editor.
//
// Cards reuse the connector-tile / feature-card tokens (canvas + hairline +
// radius-lg). The "new app" card stays in the visual grid but is visibly inert,
// matching the editorial rule that depth comes from surface contrast, not grey.
import { useTranslation } from "react-i18next";
import { Table2, AppWindow, Plus } from "lucide-react";
import type { DataTable } from "./mockData";

export function TableHome({
  tables,
  onNewTable,
  onOpenTable,
}: {
  tables: DataTable[];
  onNewTable: () => void;
  onOpenTable: (id: string) => void;
}) {
  const { t } = useTranslation();
  const recent = [...tables].sort((a, b) => b.createdAt - a.createdAt);

  return (
    <div className="scrollbar-inset min-h-0 flex-1 overflow-y-auto px-6 py-5">
      {/* ── Quick create ── */}
      <section className="mb-7">
        <h3 className="mb-3 px-0.5 text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
          {t("data.homeQuickCreate")}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* 新建多维表格 — primary create affordance. */}
          <button
            type="button"
            onClick={onNewTable}
            className="group flex items-start gap-3 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4 text-left transition-colors hover:border-[var(--color-primary)] hover:bg-[var(--color-surface-card)]"
          >
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-primary)]/10 text-[var(--color-primary)]">
              <Table2 size={16} />
            </span>
            <span className="min-w-0">
              <span className="block text-[14px] font-medium text-[var(--color-ink)]">
                {t("data.homeNewTable")}
              </span>
              <span className="mt-0.5 block text-[12px] leading-relaxed text-[var(--color-muted)]">
                {t("data.homeNewTableHint")}
              </span>
            </span>
          </button>

          {/* 新建应用 — placeholder. Disabled (not focusable) but kept in the
              grid so the quick-create row stays balanced; a "coming soon"
              caption signals the state without a separate disabled style. */}
          <div
            aria-disabled="true"
            className="flex items-start gap-3 rounded-[var(--radius-lg)] border border-dashed border-[var(--color-hairline)] bg-[var(--color-surface-soft)] p-4 opacity-80"
          >
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-surface-card)] text-[var(--color-muted)]">
              <AppWindow size={16} />
            </span>
            <span className="min-w-0">
              <span className="block text-[14px] font-medium text-[var(--color-muted)]">
                {t("data.homeNewApp")}
              </span>
              <span className="mt-0.5 block text-[12px] leading-relaxed text-[var(--color-muted-soft)]">
                {t("data.homeAppSoon")}
              </span>
            </span>
          </div>
        </div>
      </section>

      {/* ── Recent tables ── */}
      <section>
        <h3 className="mb-3 px-0.5 text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
          {t("data.homeRecent")}
        </h3>
        {recent.length === 0 ? (
          <div className="rounded-[var(--radius-lg)] border border-dashed border-[var(--color-hairline)] bg-[var(--color-surface-soft)] px-4 py-8 text-center text-[13px] text-[var(--color-muted-soft)]">
            {t("data.homeNoTables")}
          </div>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {recent.map((tbl) => (
              <li key={tbl.id}>
                <button
                  type="button"
                  onClick={() => onOpenTable(tbl.id)}
                  className="group flex w-full items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-3 py-2.5 text-left transition-colors hover:border-[var(--color-primary)] hover:bg-[var(--color-surface-card)]"
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--color-surface-card)] text-[var(--color-muted)] group-hover:text-[var(--color-primary)]">
                    <Table2 size={14} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-[var(--color-ink)]">
                      {tbl.name}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-[var(--color-muted-soft)]">
                      {t("data.homeColumnsCount", { count: tbl.columns.length })}
                      <span className="px-1">·</span>
                      {t("data.homeCreatedAt", { when: relativeTime(tbl.createdAt) })}
                    </span>
                  </span>
                  <Plus
                    size={14}
                    className="shrink-0 text-[var(--color-muted-soft)] opacity-0 transition-opacity group-hover:opacity-100"
                  />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Coarse relative-time label ("just now" / "Nd ago"). Good enough for a mock
 *  recent list without pulling in a date library. */
function relativeTime(ms: number): string {
  const diff = Date.now() - ms;
  const day = 86_400_000;
  if (diff < day) return "今天";
  const days = Math.round(diff / day);
  if (days === 1) return "昨天";
  if (days < 30) return `${days} 天前`;
  const months = Math.round(days / 30);
  return `${months} 个月前`;
}
