// Kanban view: one column per option of the view's `groupField` (a select or
// tag field), plus an "empty" column for ungrouped records. Dragging a card
// across columns rewrites that record's grouping cell to the target option.
// Cards show the first text/richtext field as a title plus the group value's
// tone dot. Kept deliberately simple (no within-column reorder persistence).
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  useDroppable,
  useDraggable,
  type DragEndEvent,
} from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import { Plus } from "lucide-react";
import type { CellValue, DataRecord, FieldConfig, Table, ViewDef } from "../types";
import { useDataStore, useDerivedRecords } from "../store";
import { toneDot } from "../table/tokens";
import { getTone } from "../fieldTypes";
import { coverTone, coverEdgeBar } from "./coverTone";
import { Select } from "../../../components/form";

/** Fields that make sense to group by. Mirrors GridView's GroupPopover. */
const GROUPABLE_TYPES = new Set(["select", "tag", "text", "checkbox", "formula"]);

export function KanbanView({ table }: { table: Table }) {
  const { t } = useTranslation();
  const view = table.views.find((v) => v.id === table.activeViewId) ?? table.views[0];
  const updateCell = useDataStore((s) => s.updateCell);
  const updateView = useDataStore((s) => s.updateView);
  // Formula/source overlay — keeps card values in sync with the reactive table.
  const derived = useDerivedRecords(table.id);

  const groupField = useMemo(
    () => table.fields.find((f) => f.id === view.groupField),
    [table.fields, view.groupField],
  );

  const columns = useMemo(() => {
    const opts = groupField?.options ?? [];
    const cols = opts.map((opt) => ({ id: opt, name: opt, records: table.records.filter((r) => String(r.cells[groupField!.id] ?? "") === opt) }));
    const empty = table.records.filter((r) => {
      const v = groupField ? r.cells[groupField.id] : null;
      return v === null || v === undefined || v === "";
    });
    if (empty.length) cols.push({ id: "__empty__", name: t("data.emptyValue"), records: empty });
    return cols;
  }, [table.records, groupField, t]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over) return;
    const colId = String(over.id);
    if (colId === "__empty__") return;
    const recordId = String(active.id);
    const newValue: CellValue = colId;
    updateCell(table.id, recordId, groupField!.id, newValue);
  };

  if (!groupField) {
    // No group field → the kanban has no columns. The empty state IS the
    // entry point: surface a field picker right here so the user can fix it
    // without bouncing back to the grid view's toolbar.
    const candidates = table.fields.filter((f) => GROUPABLE_TYPES.has(f.type));
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-[13px] text-[var(--color-muted)]">
        <span>{t("data.kanbanNoGroup")}</span>
        {candidates.length > 0 ? (
          <div className="flex items-center gap-2">
            <span className="text-[12px] text-[var(--color-muted-soft)]">{t("data.dialog.groupField")}</span>
            <Select
              value=""
              onChange={(v) => updateView(table.id, view.id, { groupField: v || null })}
              options={[
                { value: "", label: t("data.dialog.noGroup") },
                ...candidates.map((f) => ({ value: f.id, label: f.name })),
              ]}
            />
          </div>
        ) : (
          <span className="text-[12px] text-[var(--color-muted-soft)]">{t("data.kanbanNoGroupableField")}</span>
        )}
      </div>
    );
  }

  const titleField = table.fields.find((f) => f.type === "text" || f.type === "richtext");
  // Cover field drives the card edge bar; falls back to first visible field.
  const shownFields = table.fields.filter((f) => !view.hiddenFields.includes(f.id));
  const coverField: FieldConfig | undefined = view.coverFieldId
    ? shownFields.find((f) => f.id === view.coverFieldId) ?? shownFields[0]
    : shownFields[0];

  return (
    <DndContext sensors={sensors} onDragEnd={handleDragEnd}>
      <div className="flex h-full min-h-0 gap-3 overflow-x-auto p-4">
        {columns.map((col) => (
          <Column
            key={col.id}
            col={col}
            titleField={titleField}
            groupFieldId={groupField.id}
            derived={derived}
            coverField={coverField}
          />
        ))}
        {/* New-column (new grouped kanban) affordance — a ghost lane that
            clones the current view with a different group field, so users can
            spin up multiple kanbans over the same table quickly. */}
        <NewLaneButton table={table} view={view} />
      </div>
    </DndContext>
  );
}

/** A trailing "+" lane that creates another kanban view. Picks the next
 *  groupable field (cycling past the current one) so each click yields a
 *  meaningfully different board. Lets users build several kanbans over one
 *  table straight from the board, no toolbar round-trip. */
function NewLaneButton({ table, view }: { table: Table; view: ViewDef }) {
  const { t } = useTranslation();
  const createView = useDataStore((s) => s.createView);
  const updateView = useDataStore((s) => s.updateView);
  const groupable = table.fields.filter((f) => GROUPABLE_TYPES.has(f.type));
  // Cycle to the next groupable field after the current groupField, if any.
  const nextField = (() => {
    if (groupable.length === 0) return undefined;
    const idx = view.groupField ? groupable.findIndex((f) => f.id === view.groupField) : -1;
    return groupable[(idx + 1) % groupable.length];
  })();
  return (
    <button
      type="button"
      disabled={!nextField}
      onClick={() => {
        if (!nextField) return;
        const newId = createView(table.id, "kanban", `${nextField.name}${t("data.kanbanBoardSuffix")}`);
        // createView auto-picks the first select/tag; override with the cycled
        // field so each board groups by a distinct dimension.
        updateView(table.id, newId, { groupField: nextField.id, coverFieldId: nextField.id });
      }}
      title={nextField ? t("data.kanbanNewByField", { field: nextField.name }) : t("data.kanbanNoGroupableField")}
      className="flex w-64 shrink-0 items-center justify-center rounded-[var(--radius-lg)] border border-dashed border-[var(--color-hairline)] text-[var(--color-muted-soft)] transition-colors hover:border-[var(--color-primary)]/40 hover:bg-[var(--color-surface-soft)] hover:text-[var(--color-ink)]"
    >
      <span className="flex flex-col items-center gap-1.5 text-[12px]">
        <Plus size={18} />
        {nextField ? t("data.kanbanNewByField", { field: nextField.name }) : t("data.kanbanNoGroupableField")}
      </span>
    </button>
  );
}

function Column({
  col,
  titleField,
  groupFieldId,
  derived,
  coverField,
}: {
  col: { id: string; name: string; records: Table["records"] };
  titleField: { id: string; type: string } | undefined;
  groupFieldId: string;
  derived: Map<string, DataRecord>;
  coverField: FieldConfig | undefined;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: col.id });
  const tone = col.id === "__empty__" ? "muted" : getTone(col.name);
  return (
    <div
      ref={setNodeRef}
      className={`flex w-64 shrink-0 flex-col rounded-[var(--radius-lg)] border bg-[var(--color-surface-soft)] ${
        isOver ? "border-[var(--color-primary)]/40" : "border-[var(--color-hairline)]"
      }`}
    >
      <div className="flex shrink-0 items-center gap-2 px-3 py-2 text-[12px] font-medium text-[var(--color-body)]">
        <span className={toneDot(tone)} />
        {col.name}
        <span className="ml-auto text-[var(--color-muted-soft)]">{col.records.length}</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        {col.records.map((rec) => (
          <Card
            key={rec.id}
            record={rec}
            titleField={titleField}
            groupFieldId={groupFieldId}
            derived={derived}
            coverField={coverField}
          />
        ))}
        {col.records.length === 0 && (
          <div className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-hairline)] py-6 text-center text-[11px] text-[var(--color-muted-soft)]">
            —
          </div>
        )}
      </div>
    </div>
  );
}

function Card({
  record,
  titleField,
  groupFieldId,
  derived,
  coverField,
}: {
  record: Table["records"][number];
  titleField: { id: string; type: string } | undefined;
  groupFieldId: string;
  derived: Map<string, DataRecord>;
  coverField: FieldConfig | undefined;
}) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: record.id });
  // Overlay formula/source values so titles + state reflect the reactive table.
  const resolved = derived.get(record.id) ?? record;
  const cells = resolved.cells;
  const title = titleField ? String(cells[titleField.id] ?? "") : "";
  const groupVal = String(cells[groupFieldId] ?? "");
  const coverStyle = coverTone(coverField, coverField ? cells[coverField.id] : null);
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), opacity: isDragging ? 0.4 : 1 }}
      {...attributes}
      {...listeners}
      className={`relative cursor-grab overflow-hidden rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-3 pl-4 shadow-[var(--shadow-soft)] hover:border-[var(--color-primary)]/30`}
    >
      <div className={`absolute left-0 top-0 h-full w-1 ${coverEdgeBar(coverStyle.tone)}`} />
      <div className="text-[13px] text-[var(--color-ink)]">{title || <span className="text-[var(--color-muted-soft)]">—</span>}</div>
      {groupVal && (
        <div className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-[var(--color-muted)]">
          <span className={toneDot(getTone(groupVal))} />
          {groupVal}
        </div>
      )}
    </div>
  );
}
