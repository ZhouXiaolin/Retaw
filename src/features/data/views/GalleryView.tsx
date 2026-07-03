// Gallery view: a responsive card grid. Each card is one record, showing its
// first image field (if any) as a cover, then each visible field as a label +
// value row.
//
// Reactive sync: the gallery reads `useDerivedRecords` so formula/source
// values (现价, 盈亏, 是否亏损) are overlaid on the raw cells — the cover
// swatch therefore tracks the table's live state instead of being a static
// snapshot. The swatch colour is resolved by `coverTone` against the view's
// `coverFieldId` (falling back to the first visible field), so a boolean
// field like 是否亏损 yields coral/teal covers that flip as prices tick.
import { useMemo } from "react";
import type { FieldConfig, Table } from "../types";
import { useDerivedRecords } from "../store";
import { CellRenderer } from "./CellRenderer";
import { coverTone, coverEdgeBar } from "./coverTone";

export function GalleryView({ table }: { table: Table }) {
  const view = table.views.find((v) => v.id === table.activeViewId) ?? table.views[0];
  // Formula/source overlay — keeps the gallery in sync with the reactive table.
  const derived = useDerivedRecords(table.id);

  const shownFields = useMemo(
    () => table.fields.filter((f) => !view.hiddenFields.includes(f.id)),
    [table.fields, view.hiddenFields],
  );
  const imageField = shownFields.find((f) => f.type === "image");
  const titleField = shownFields.find((f) => f.type === "text" || f.type === "richtext");
  // The cover field drives the swatch colour. Explicit `coverFieldId` wins;
  // otherwise fall back to the first visible field (usually 名称 / an index).
  const coverField: FieldConfig | undefined = useMemo(() => {
    if (view.coverFieldId) {
      const explicit = shownFields.find((f) => f.id === view.coverFieldId);
      if (explicit) return explicit;
    }
    return shownFields[0];
  }, [view.coverFieldId, shownFields]);

  if (table.records.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-[13px] text-[var(--color-muted)]">
        {view.name}
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto p-4">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
        {table.records.map((rec) => {
          // Overlay derived (formula/source) values onto the raw cells.
          const resolved = derived.get(rec.id) ?? rec;
          const cells = resolved.cells;
          const cover = imageField ? String(cells[imageField.id] ?? "") : "";
          const title = titleField ? String(cells[titleField.id] ?? "") : "";
          const coverValue = coverField ? cells[coverField.id] : null;
          const style = coverTone(coverField, coverValue);
          return (
            <div
              key={rec.id}
              className="relative flex flex-col overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] shadow-[var(--shadow-soft)]"
            >
              <div className={`relative aspect-[4/3] w-full ${style.bg}`}>
                {cover ? (
                  // eslint-disable-next-line jsx-a11y/img-redundant-alt
                  <img src={cover} alt="" className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full items-center justify-center px-3 text-center text-[13px] font-medium text-[var(--color-body-strong)]">
                    {style.label || <span className="text-[var(--color-muted-soft)]">—</span>}
                  </div>
                )}
                {/* Edge bar — always present, signals state even over an image. */}
                <div className={`absolute left-0 top-0 h-full w-1 ${coverEdgeBar(style.tone)}`} />
              </div>
              <div className="flex flex-1 flex-col gap-2 p-3">
                <div className="truncate text-[14px] font-medium text-[var(--color-ink)]">
                  {title || <span className="text-[var(--color-muted-soft)]">—</span>}
                </div>
                {shownFields
                  .filter((f) => f.id !== titleField?.id && f.id !== imageField?.id && f.id !== coverField?.id)
                  .slice(0, 4)
                  .map((field) => (
                    <div key={field.id} className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="shrink-0 text-[var(--color-muted)]">{field.name}</span>
                      <span className="min-w-0">
                        <CellRenderer field={field} value={cells[field.id]} editMode={false} onSave={() => {}} />
                      </span>
                    </div>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
