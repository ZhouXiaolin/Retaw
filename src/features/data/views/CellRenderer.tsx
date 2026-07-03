// Generic cell renderer + editor for any field type.
//
// One renderer for every cell in the table: the grid header hands it a
// `FieldConfig` + the raw `CellValue` from the record, and this component
// branches on `field.type` to display/edit. This generalises the old
// `CustomFieldCell` (which only handled `custom_*` fields) to *all* fields.
//
// Per-type behaviour:
//   • text     — single-line inline edit.
//   • number   — single-line edit, coerced to number (empty → null).
//   • date     — native `<input type=date>` inline edit.
//   • checkbox — toggle, commits immediately.
//   • select   — native `<select>` over `field.options`.
//   • tag      — badge with a deterministic tone; `<select>` in edit mode.
//   • richtext — multi-line `<textarea>` (preserves newlines).
//   • image    — URL input + live `<img>` preview.
//   • formula  — read-only computed value (Hyperformula). Errors render as
//                a red `#ERR` token. The value comes from the derived overlay.
//   • source   — read-only fetched value (source engine). A small status dot
//                shows loading/error; the last known value persists.
//   • rollup   — read-only cross-table aggregate (rollup engine). Renders
//                exactly like formula (errors `#ERR`, booleans chip, numbers
//                formatted); the value comes from the derived overlay too.
//   • relation — a cross-table pointer. The cell stores a bare recordId; the
//                renderer reverse-looks-up the foreign record and shows its
//                primary field value. Clicking opens a record picker that
//                writes the chosen recordId. Dangling refs (target record or
//                table gone) render a `—` placeholder, never crash.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Loader2, AlertCircle, Link2 } from "lucide-react";
import type { CellValue, FieldConfig } from "../types";
import { EditableCell } from "../table/EditableCell";
import { toneDot } from "../table/tokens";
import { getTone } from "../fieldTypes";
import { resolveRelationDisplay, useSourceStatus, useDataStore } from "../store";
import { RecordPicker } from "../editor/RecordPicker";

export function CellRenderer({
  field,
  value,
  editMode,
  onSave,
  recordId,
  tableId,
}: {
  field: FieldConfig;
  value: CellValue | undefined;
  editMode: boolean;
  onSave: (value: CellValue) => void;
  /** Needed for `source` fields to look up fetch status. */
  recordId?: string;
  /** The table this cell belongs to. Needed by `relation` cells to read the
   *  foreign table out of the store. */
  tableId?: string;
}) {
  const { t } = useTranslation();

  // Derived (formula / rollup): read-only computed value. Both layers surface
  // errors as `#ERR`-style tokens (the engine stringifies HF / rollup errors as
  // `#TYPE` / `#ERR`). Show them in red. Booleans render as a green/red chip
  // (e.g. a "是否亏损" formula field); numbers get light formatting so PnL reads
  // cleanly. Rollup mirrors formula exactly — only the tooltip expression
  // source differs (field.rollup?.formula vs field.formula). See #10.
  if (field.type === "formula" || field.type === "rollup") {
    const expr = field.type === "rollup" ? field.rollup?.formula : field.formula;
    const v = value ?? null;
    const isErr = typeof v === "string" && v.startsWith("#");
    if (isErr) {
      return (
        <span className="px-1 text-[13px] text-[var(--color-error)]" title={expr ?? ""}>
          {v}
        </span>
      );
    }
    if (typeof v === "boolean") {
      return (
        <span
          className={`inline-flex items-center rounded-[var(--radius-pill)] px-2 py-0.5 text-[12px] font-medium ${
            v
              ? "bg-[var(--color-accent-coral)]/12 text-[var(--color-accent-coral)]"
              : "bg-[var(--color-accent-teal)]/12 text-[var(--color-accent-teal)]"
          }`}
          title={expr ?? ""}
        >
          {v ? t("data.formulaTrue") : t("data.formulaFalse")}
        </span>
      );
    }
    if (typeof v === "number") {
      const neg = v < 0;
      return (
        <span
          className={`px-1 text-[13px] tabular-nums ${neg ? "text-[var(--color-accent-coral)]" : "text-[var(--color-ink)]"}`}
          title={expr ?? ""}
        >
          {neg ? `-${Math.abs(v).toLocaleString()}` : v.toLocaleString()}
        </span>
      );
    }
    return (
      <span className="px-1 text-[13px] text-[var(--color-ink)]" title={expr ?? ""}>
        {v ?? "—"}
      </span>
    );
  }

  // Source: read-only fetched value with a status dot.
  if (field.type === "source") {
    return <SourceCell field={field} value={value} recordId={recordId} />;
  }

  // Relation: cross-table pointer. The cell holds a bare recordId; we render
  // the foreign record's primary field value (reverse lookup) and open a
  // picker on click to set it. Dangling references (deleted record / table)
  // resolve to null and render a muted `—`, never crash. Needs `tableId` to
  // reach the store; without it we degrade to the read-only display.
  if (field.type === "relation") {
    return (
      <RelationCell
        field={field}
        value={value}
        tableId={tableId}
        onSave={onSave}
      />
    );
  }

  if (field.type === "checkbox") {
    const checked = Boolean(value);
    return (
      <button
        type="button"
        onClick={() => onSave(!checked)}
        className={`flex h-5 w-5 items-center justify-center rounded-[var(--radius-xs)] border ${
          checked
            ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-on-primary)]"
            : "border-[var(--color-hairline)]"
        }`}
        aria-pressed={checked}
      >
        {checked && <Check size={12} strokeWidth={3} />}
      </button>
    );
  }

  if (field.type === "select" || field.type === "tag") {
    const str = String(value ?? "");
    if (editMode || field.type === "select") {
      // select always shows its editor (a click reveals the picker); tag uses
      // the editor only in edit mode, otherwise the badge.
      if (field.type === "select" || editMode) {
        return (
          <select
            value={str}
            onChange={(e) => onSave(e.target.value || null)}
            onClick={(e) => e.stopPropagation()}
            className="block w-full rounded-[var(--radius-sm)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2 py-1 text-[13px] text-[var(--color-ink)] outline-none focus:border-[var(--color-primary)]"
          >
            <option value="">—</option>
            {(field.options ?? []).map((o) => (
              <option key={o} value={o}>{o}</option>
            ))}
          </select>
        );
      }
    }
    if (!str) {
      return <span className="text-[12px] text-[var(--color-muted-soft)]">—</span>;
    }
    return (
      <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-[var(--color-surface-card)] px-2 py-0.5 text-[12px] font-medium text-[var(--color-body)]">
        <span className={toneDot(getTone(str))} />
        {str}
      </span>
    );
  }

  if (field.type === "number") {
    return (
      <EditableCell
        value={value == null ? "" : String(value)}
        onSave={(v) => onSave(v === "" ? null : Number(v))}
        placeholder={editMode ? t("data.emptyValue") : ""}
      />
    );
  }

  if (field.type === "date") {
    return (
      <EditableCell
        value={typeof value === "string" ? value : ""}
        onSave={(v) => onSave(v || null)}
        type="date"
        placeholder={editMode ? t("data.emptyValue") : ""}
      />
    );
  }

  if (field.type === "image") {
    return <ImageCell value={value ?? null} onSave={onSave} placeholder={t("data.imageUrlHint")} />;
  }

  if (field.type === "richtext") {
    return <RichtextCell value={value ?? null} onSave={onSave} placeholder={editMode ? t("data.emptyValue") : ""} />;
  }

  // text (default)
  return (
    <EditableCell
      value={value == null ? "" : String(value)}
      onSave={(v) => onSave(v || null)}
      placeholder={editMode ? t("data.emptyValue") : ""}
    />
  );
}

// --- relation (cross-table pointer cell) ------------------------------------

function RelationCell({
  field,
  value,
  tableId,
  onSave,
}: {
  field: FieldConfig;
  value: CellValue | undefined;
  tableId?: string;
  onSave: (value: CellValue) => void;
}) {
  const { t } = useTranslation();
  const tables = useDataStore((s) => s.tables);
  const [picking, setPicking] = useState(false);

  const foreignTableId = field.relation?.foreignTableId;
  // No config yet (e.g. a freshly-created relation field with no target) →
  // prompt the user to configure it rather than rendering a broken cell.
  if (!foreignTableId) {
    return (
      <button
        type="button"
        className="block w-full truncate rounded-[var(--radius-sm)] px-2 py-1 text-left text-[12px] text-[var(--color-muted-soft)] hover:bg-[var(--color-surface-card)]"
        title={t("data.relationTargetTableHint")}
      >
        —
      </button>
    );
  }

  // tableId is only absent in read-only callers (e.g. gallery); there we still
  // want to *show* the value, just without the click-to-pick affordance. When
  // we do have it, the cell is a button that opens the picker.
  const display = resolveRelationDisplay(tables, foreignTableId, value ?? null);
  const isEmpty = display === null || display === undefined || display === "";
  const foreignTable = tables[foreignTableId];

  const inner = (
    <span className="flex min-w-0 items-center gap-1.5">
      <Link2 size={12} className="shrink-0 text-[var(--color-muted-soft)]" />
      <span className={`min-w-0 truncate text-[13px] ${isEmpty ? "text-[var(--color-muted-soft)]" : "text-[var(--color-ink)]"}`}>
        {isEmpty
          ? "—"
          : typeof display === "string" || typeof display === "number"
            ? String(display)
            : ""}
      </span>
    </span>
  );

  // Read-only callers (no tableId / no onSave wiring) can't open the picker.
  if (!tableId) {
    return (
      <span className="block w-full px-2 py-1" title={foreignTable?.name}>
        {inner}
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setPicking(true)}
        className="block w-full rounded-[var(--radius-sm)] px-2 py-1 text-left hover:bg-[var(--color-surface-card)]"
        title={foreignTable?.name}
      >
        {inner}
      </button>
      {picking && (
        <RecordPicker
          foreignTableId={foreignTableId}
          value={typeof value === "string" ? value : null}
          onPick={(recordId) => onSave(recordId)}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

// --- source (live-fetched cell) ---------------------------------------------


function SourceCell({
  field,
  value,
  recordId,
}: {
  field: FieldConfig;
  value: CellValue | undefined;
  recordId?: string;
}) {
  const { t } = useTranslation();
  const status = useSourceStatus(recordId ?? "", field.id);
  const v = value ?? null;
  const loading = status.state === "loading";
  const errored = status.state === "error";
  return (
    <span className="flex items-center gap-1.5">
      <span className="min-w-0 truncate text-[13px] text-[var(--color-ink)]">
        {v ?? (loading ? "" : "—")}
      </span>
      {loading && <Loader2 size={11} className="shrink-0 animate-spin text-[var(--color-muted)]" />}
      {errored && (
        <span title={status.error ?? t("data.sourceError")}>
          <AlertCircle size={11} className="shrink-0 text-[var(--color-error)]" />
        </span>
      )}
      {!loading && !errored && status.state === "ok" && (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-accent-teal)]" title={t("data.sourceLive")} />
      )}
    </span>
  );
}

// --- richtext ---------------------------------------------------------------

function RichtextCell({
  value,
  onSave,
  placeholder,
}: {
  value: CellValue;
  onSave: (value: CellValue) => void;
  placeholder: string;
}) {
  const text = String(value ?? "");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);

  const commit = () => {
    setEditing(false);
    if (draft !== text) onSave(draft || null);
  };
  const cancel = () => {
    setDraft(text);
    setEditing(false);
  };

  if (editing) {
    return (
      <textarea
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) commit();
          else if (e.key === "Escape") cancel();
        }}
        rows={3}
        onClick={(e) => e.stopPropagation()}
        className="block w-full rounded-[var(--radius-sm)] border border-[var(--color-primary)] bg-[var(--color-canvas)] px-2 py-1 text-[13px] text-[var(--color-ink)] outline-none focus:border-[var(--color-primary)]"
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        setDraft(text);
        setEditing(true);
      }}
      className="block w-full whitespace-pre-wrap rounded-[var(--radius-sm)] px-2 py-1 text-left text-[13px] text-[var(--color-ink)] hover:bg-[var(--color-surface-card)]"
      title={text || placeholder}
    >
      {text || <span className="text-[var(--color-muted-soft)]">{placeholder}</span>}
    </button>
  );
}

// --- image ------------------------------------------------------------------

function ImageCell({
  value,
  onSave,
  placeholder,
}: {
  value: CellValue;
  onSave: (value: CellValue) => void;
  placeholder: string;
}) {
  const { t } = useTranslation();
  const url = String(value ?? "");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(url);
  const [broken, setBroken] = useState(false);

  const commit = () => {
    setEditing(false);
    if (draft !== url) onSave(draft || null);
  };

  if (editing) {
    return (
      <input
        autoFocus
        type="url"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") {
            setDraft(url);
            setEditing(false);
          }
        }}
        onClick={(e) => e.stopPropagation()}
        placeholder={placeholder}
        className="block w-full rounded-[var(--radius-sm)] border border-[var(--color-primary)] bg-[var(--color-canvas)] px-2 py-1 text-[12px] text-[var(--color-ink)] outline-none"
      />
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      {url && !broken ? (
        // eslint-disable-next-line jsx-a11y/img-redundant-alt
        <img
          src={url}
          alt=""
          onError={() => setBroken(true)}
          onLoad={() => setBroken(false)}
          className="h-7 w-7 shrink-0 rounded-[var(--radius-xs)] border border-[var(--color-hairline)] object-cover"
        />
      ) : (
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-xs)] border border-[var(--color-hairline)] bg-[var(--color-surface-card)] text-[10px] text-[var(--color-muted-soft)]">
          {broken ? "✕" : ""}
        </div>
      )}
      <button
        type="button"
        onClick={() => {
          setDraft(url);
          setBroken(false);
          setEditing(true);
        }}
        className="min-w-0 flex-1 truncate rounded-[var(--radius-sm)] px-1.5 py-0.5 text-left text-[12px] text-[var(--color-ink)] hover:bg-[var(--color-surface-card)]"
        title={url || placeholder}
      >
        {url ? (
          broken ? (
            <span className="text-[var(--color-error)]">{t("data.imageBroken")}</span>
          ) : (
            url
          )
        ) : (
          <span className="text-[var(--color-muted-soft)]">{placeholder}</span>
        )}
      </button>
    </div>
  );
}
