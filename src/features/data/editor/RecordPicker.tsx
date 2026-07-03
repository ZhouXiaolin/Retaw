// Record picker for `relation`-typed cells.
//
// A relation cell stores a bare recordId pointer into another table. Rather
// than have users hand-type an opaque id, clicking the cell opens this picker:
// it lists the foreign table's records (each row showing that record's primary
// field value), supports search, and writes the chosen recordId back via
// `onPick`. A "clear" affordance writes `null` to unset the link.
//
// The picker reads the foreign table straight from the store, so the caller
// only needs to hand it the `foreignTableId` (from the field's `relation`
// config) and the current value. Dangling references (the current recordId
// points at a since-deleted record) render with a "record not found" hint and
// a clear button, so the user can recover without crashing.
//
// See CONTEXT.md §关联字段 / §关联反查. The displayed text is the foreign
// record's *primary field* value (the table's identity field — see ADR 0002).
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link2, Search, X } from "lucide-react";
import { useDataStore } from "../store";
import type { Table } from "../types";

export function RecordPicker({
  foreignTableId,
  value,
  onPick,
  onClose,
}: {
  foreignTableId: string;
  /** The current recordId stored in the cell (may be dangling). */
  value: string | null;
  /** Write a recordId (`null` clears). Caller forwards to `updateCell`. */
  onPick: (recordId: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const table = useDataStore((s) => s.tables[foreignTableId]);
  const [query, setQuery] = useState("");

  const rows = useMemo(() => buildRows(table, query), [table, query]);
  const primaryFieldName =
    table?.fields.find((f) => f.id === table.primaryFieldId)?.name ?? "";
  const currentIsDangling =
    value !== null && value !== "" && !table?.records.some((r) => r.id === value);

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-[var(--color-scrim)]/40 pt-[12vh]" onClick={onClose}>
      <div
        className="w-[min(420px,94vw)] rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4 shadow-[var(--shadow-elevated)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center gap-2">
          <Link2 size={14} className="text-[var(--color-muted)]" />
          <span className="text-[13px] font-medium text-[var(--color-body-strong)]">
            {t("data.relationPickerTitle")}
            {table ? ` · ${table.name}` : ""}
          </span>
        </div>

        {/* search */}
        <div className="relative mb-3">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--color-muted-soft)]"
          />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
            }}
            placeholder={t("data.relationPickerSearch")}
            className="block w-full rounded-[var(--radius-sm)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] py-1.5 pl-8 pr-2 text-[13px] text-[var(--color-ink)] outline-none focus:border-[var(--color-primary)]"
          />
        </div>

        {/* dangling-current banner */}
        {currentIsDangling && (
          <div className="mb-2 flex items-center justify-between rounded-[var(--radius-sm)] bg-[var(--color-accent-coral)]/8 px-2.5 py-1.5 text-[12px] text-[var(--color-accent-coral)]">
            <span>{t("data.relationDangling")}</span>
            <button
              type="button"
              onClick={() => {
                onPick(null);
                onClose();
              }}
              className="font-medium hover:underline"
            >
              {t("data.relationPickerClear")}
            </button>
          </div>
        )}

        {/* list */}
        <div className="max-h-64 overflow-auto rounded-[var(--radius-sm)] border border-[var(--color-hairline-soft)]">
          {rows.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12px] text-[var(--color-muted)]">
              {table ? t("data.relationPickerEmpty") : t("data.relationDangling")}
            </div>
          ) : (
            <ul className="divide-y divide-[var(--color-hairline-soft)]">
              {/* explicit "none" option to clear from inside the list */}
              <li>
                <button
                  type="button"
                  onClick={() => {
                    onPick(null);
                    onClose();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-[var(--color-muted)] hover:bg-[var(--color-surface-card)]"
                >
                  <X size={12} />
                  {t("data.relationPickerNone")}
                </button>
              </li>
              {rows.map((r) => {
                const selected = r.id === value;
                return (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => {
                        onPick(r.id);
                        onClose();
                      }}
                      className={`flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] ${
                        selected
                          ? "bg-[var(--color-primary)]/10 text-[var(--color-primary)]"
                          : "text-[var(--color-ink)] hover:bg-[var(--color-surface-card)]"
                      }`}
                      title={primaryFieldName}
                    >
                      <span className="min-w-0 flex-1 truncate">{r.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/** Build the searchable row list from a foreign table + query. Each row shows
 *  the record's primary field value (its identity — see ADR 0002). Pure. */
function buildRows(
  table: Table | undefined,
  query: string,
): { id: string; label: string }[] {
  if (!table) return [];
  const q = query.trim().toLowerCase();
  return table.records
    .map((r) => {
      const label = String(r.cells[table.primaryFieldId] ?? "");
      return { id: r.id, label };
    })
    .filter((r) => (q ? r.label.toLowerCase().includes(q) : true));
}
