// Table editor — the typed multi-dimensional table surface reached from
// "新建多维表格" / a recent table.
//
// The header row is the signature element the user asked for: each column shows
// its TYPE glyph + name (文本/日期/单选框/复选框/流程), so the schema reads at a
// glance. Body cells render according to their column's type:
//   • text          → plain string
//   • date          → short locale date
//   • single-select → the chosen option as a pill (or — if empty)
//   • checkbox      → a check glyph (filled when true)
//   • workflow      → a coloured stage pill (todo / in-progress / done)
//
// Scope is read-rendering + structural add (row / column). Inline rich editing
// (option pickers, date pickers) is intentionally out of scope for this pass —
// clicking a checkbox toggles it (the only trivially editable type), and "+ 行
// / + 列" append empty structures. The state lives in DataView; this component
// is presentational + calls back on change.
//
// Design language: header band on `surface-soft`, body on `canvas`, 1px
// `hairline-soft` row dividers, caption-uppercase column-type labels. No new
// colours — workflow stages reuse teal/amber/muted-soft.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Plus, Check, X } from "lucide-react";
import type { DataTable, Column } from "./mockData";
import {
  COLUMN_TYPES,
  COLUMN_TYPE_META,
  ColumnTypeIcon,
  WorkflowPill,
  type CellValue,
  type WorkflowStage,
  type ColumnType,
} from "./columnTypes";

export function TableEditor({
  table,
  onBack,
  onChange,
}: {
  table: DataTable;
  onBack: () => void;
  /** Patch the active table in place (rows/columns). DataView owns the list. */
  onChange: (next: DataTable) => void;
}) {
  const { t } = useTranslation();

  const addRow = () => {
    const next: DataTable = {
      ...table,
      rows: [...table.rows, { id: `row-${Date.now()}`, cells: {} }],
    };
    onChange(next);
  };

  const addColumn = (name: string, type: ColumnType) => {
    const col: Column = {
      id: `col-${Date.now()}`,
      name,
      type,
      ...(type === "single-select" ? { options: ["选项 A", "选项 B"] } : {}),
    };
    onChange({ ...table, columns: [...table.columns, col] });
  };

  const toggleCheckbox = (rowId: string, colId: string) => {
    const rows = table.rows.map((r) => {
      if (r.id !== rowId) return r;
      const cur = r.cells[colId];
      return { ...r, cells: { ...r.cells, [colId]: !cur } };
    });
    onChange({ ...table, rows });
  };

  // New-column popover. Opens from the "+ 新建" header button; the popover
  // collects the column's title + type, then commits via addColumn. The
  // default type is text (the most common column).
  const [colPopoverOpen, setColPopoverOpen] = useState(false);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Toolbar: back (← 回退) on the left, table name center-left, add-row
          on the right. Back returns to the table home (DataView controls that). */}
      <header className="flex shrink-0 items-center gap-3 border-b border-[var(--color-hairline)] bg-[var(--color-canvas)] px-4 py-2.5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 py-1 text-[13px] font-medium text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
        >
          <ArrowLeft size={15} />
          {t("data.editorBack")}
        </button>
        <span className="font-display text-[18px] text-[var(--color-ink)]">{table.name}</span>
        <button
          type="button"
          onClick={addRow}
          className="ml-auto inline-flex items-center gap-1.5 rounded-[var(--radius-md)] bg-[var(--color-primary)] px-3 py-1.5 text-[13px] font-medium text-[var(--color-on-primary)] hover:bg-[var(--color-primary-active)]"
        >
          <Plus size={14} />
          {t("data.editorAddRow")}
        </button>
      </header>

      {/* The grid. Horizontal scroll keeps wide tables legible (matches the
          design system's "code blocks scroll rather than wrap" rule). When the
          table has no columns yet (a freshly created table), the header IS just
          the "+ 新建" affordance — rendered as a prominent empty-state band so
          the first action is obvious. */}
      <div className="min-w-0 flex-1 overflow-auto">
        {table.columns.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-16">
            <button
              type="button"
              onClick={() => setColPopoverOpen(true)}
              className="inline-flex items-center gap-2 rounded-[var(--radius-md)] border border-dashed border-[var(--color-hairline)] bg-[var(--color-canvas)] px-5 py-3 text-[14px] font-medium text-[var(--color-muted)] hover:border-[var(--color-primary)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
            >
              <Plus size={16} />
              {t("data.editorAddColumn")}
            </button>
            <p className="mt-3 text-[12px] text-[var(--color-muted-soft)]">
              {t("data.editorEmptyColumns")}
            </p>
          </div>
        ) : (
        <table className="w-full border-collapse text-left">
          <thead className="sticky top-0 z-10">
            <tr className="bg-[var(--color-surface-soft)]">
              {table.columns.map((col) => (
                <th
                  key={col.id}
                  className="border-b border-[var(--color-hairline)] px-4 py-2.5"
                >
                  <div className="flex items-center gap-1.5">
                    <span className="text-[var(--color-muted)]">
                      <ColumnTypeIcon type={col.type} />
                    </span>
                    <span className="text-[13px] font-medium text-[var(--color-ink)]">
                      {col.name}
                    </span>
                    <span className="text-[10px] font-medium uppercase tracking-[1.2px] text-[var(--color-muted-soft)]">
                      {t(COLUMN_TYPE_META[col.type].labelKey)}
                    </span>
                  </div>
                </th>
              ))}
              {/* + 新建 column affordance in the header tail. Opens the
                  title+type popover rather than a bare type dropdown. */}
              <th className="w-32 border-b border-[var(--color-hairline)] px-2 py-2.5">
                <button
                  type="button"
                  onClick={() => setColPopoverOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1 text-[12px] font-medium text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
                >
                  <Plus size={14} />
                  {t("data.editorAddColumn")}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {table.rows.length === 0 ? (
              <tr>
                <td
                  colSpan={table.columns.length + 1}
                  className="px-4 py-10 text-center text-[13px] text-[var(--color-muted-soft)]"
                >
                  {t("data.editorEmpty")}
                </td>
              </tr>
            ) : (
              table.rows.map((row) => (
                <tr
                  key={row.id}
                  className="group border-b border-[var(--color-hairline-soft)] transition-colors hover:bg-[var(--color-surface-card)]"
                >
                  {table.columns.map((col) => (
                    <td key={col.id} className="px-4 py-2.5 align-middle">
                      <Cell
                        column={col}
                        value={row.cells[col.id] ?? null}
                        onToggleCheckbox={
                          col.type === "checkbox"
                            ? () => toggleCheckbox(row.id, col.id)
                            : undefined
                        }
                      />
                    </td>
                  ))}
                  <td />
                </tr>
              ))
            )}
          </tbody>
        </table>
        )}
      </div>

      {/* New-column popover: title input + type picker. Renders above the grid
          as a small centered sheet over a scrim; closes on Esc / cancel /
          confirm. */}
      {colPopoverOpen && (
        <AddColumnPopover
          onCancel={() => setColPopoverOpen(false)}
          onConfirm={(name, type) => {
            addColumn(name, type);
            setColPopoverOpen(false);
          }}
        />
      )}
    </div>
  );
}

/** Render a single cell according to its column type. */
function Cell({
  column,
  value,
  onToggleCheckbox,
}: {
  column: Column;
  value: CellValue;
  onToggleCheckbox?: () => void;
}) {
  switch (column.type) {
    case "text":
      return (
        <span className="text-[13px] text-[var(--color-ink)]">
          {typeof value === "string" && value ? value : <Empty />}
        </span>
      );
    case "date":
      return (
        <span className="whitespace-nowrap text-[13px] text-[var(--color-body)]">
          {typeof value === "string" && value ? formatDate(value) : <Empty />}
        </span>
      );
    case "single-select":
      return typeof value === "string" && value ? (
        <span className="inline-flex items-center rounded-[var(--radius-pill)] bg-[var(--color-surface-card)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--color-body-strong)]">
          {value}
        </span>
      ) : (
        <Empty />
      );
    case "checkbox":
      return (
        <button
          type="button"
          onClick={onToggleCheckbox}
          aria-label={value ? "checked" : "unchecked"}
          className={`flex h-4 w-4 items-center justify-center rounded-[3px] border transition-colors ${
            value
              ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-on-primary)]"
              : "border-[var(--color-hairline)] hover:border-[var(--color-primary)]"
          }`}
        >
          {value ? <Check size={11} strokeWidth={3} /> : null}
        </button>
      );
    case "workflow": {
      const stage = (typeof value === "string" ? value : "todo") as WorkflowStage;
      return <WorkflowPill stage={stage} />;
    }
    default:
      return <Empty />;
  }
}

/** New-column popover — a small centered sheet over a scrim. Collects the
 *  column's title (text input) and type (a selectable grid of the available
 *  types with icon + label), then commits both via onConfirm.
 *
 *  Mirrors the Settings overlay's dialog treatment: scrim backdrop, cream card
 *  with hairline + radius-lg, header with title + close, footer with cancel +
 *  primary confirm. Closes on Esc. The title input auto-focuses so the user can
 *  type immediately; Enter confirms. */
function AddColumnPopover({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void;
  onConfirm: (name: string, type: ColumnType) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [type, setType] = useState<ColumnType>("text");

  const submit = () => {
    const trimmed = name.trim();
    onConfirm(trimmed.length > 0 ? trimmed : t(COLUMN_TYPE_META[type].labelKey), type);
  };

  return (
    <div
      className="absolute inset-0 z-30 flex items-start justify-center bg-[var(--color-scrim)] px-6 pt-[12vh]"
      onClick={onCancel}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}
      // The scrim is a focusable surface so the Esc handler is reachable even
      // before the input focuses. role=presentation: it carries no semantic.
      tabIndex={-1}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-[min(440px,94vw)] overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] shadow-[var(--shadow-elevated)]"
      >
        {/* Header */}
        <header className="flex items-center justify-between border-b border-[var(--color-hairline)] px-5 py-3">
          <h3 className="font-display text-[16px] text-[var(--color-ink)]">
            {t("data.colPopoverTitle")}
          </h3>
          <button
            type="button"
            onClick={onCancel}
            aria-label={t("data.colPopoverCancel")}
            className="rounded-[var(--radius-sm)] p-1 text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
          >
            <X size={15} />
          </button>
        </header>

        <div className="space-y-4 px-5 py-4">
          {/* Title field — `text-input` token, auto-focus. Enter submits. */}
          <label className="block space-y-1.5">
            <span className="block text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
              {t("data.colPopoverNameLabel")}
            </span>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={t("data.colPopoverNamePlaceholder")}
              className="h-[40px] w-full rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-3 text-[14px] text-[var(--color-ink)] outline-none transition-colors focus:border-[var(--color-primary)]"
            />
          </label>

          {/* Type picker — a grid of selectable type tiles. Selected tile gets
              a coral ring + surface-card fill; the rest stay cream + hairline. */}
          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
              {t("data.colPopoverTypeLabel")}
            </span>
            <div className="grid grid-cols-2 gap-2">
              {COLUMN_TYPES.map((ct) => {
                const selected = ct === type;
                return (
                  <button
                    key={ct}
                    type="button"
                    onClick={() => setType(ct)}
                    className={`flex items-center gap-2 rounded-[var(--radius-md)] border px-3 py-2 text-left text-[13px] transition-colors ${
                      selected
                        ? "border-[var(--color-primary)] bg-[var(--color-surface-card)] text-[var(--color-ink)]"
                        : "border-[var(--color-hairline)] bg-[var(--color-canvas)] text-[var(--color-body-strong)] hover:bg-[var(--color-surface-card)]"
                    }`}
                  >
                    <span className={selected ? "text-[var(--color-primary)]" : "text-[var(--color-muted)]"}>
                      <ColumnTypeIcon type={ct} />
                    </span>
                    {t(COLUMN_TYPE_META[ct].labelKey)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer: cancel + confirm. Confirm is the primary coral CTA. */}
        <footer className="flex justify-end gap-2 border-t border-[var(--color-hairline)] px-5 py-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-[var(--radius-sm)] px-3 py-1.5 text-[13px] text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
          >
            {t("data.colPopoverCancel")}
          </button>
          <button
            type="button"
            onClick={submit}
            className="rounded-[var(--radius-sm)] bg-[var(--color-primary)] px-3 py-1.5 text-[13px] font-medium text-[var(--color-on-primary)] hover:bg-[var(--color-primary-active)]"
          >
            {t("data.colPopoverConfirm")}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** A quiet placeholder for empty cells. */
function Empty() {
  return <span className="text-[var(--color-muted-soft)]">—</span>;
}

/** Format a YYYY-MM-DD string as a short locale date (parsed as local midnight
 *  to avoid an off-by-one from UTC parsing). */
function formatDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
