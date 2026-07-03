// The grid (table) view — the primary editor surface.
//
// Borrows the column-resize / header-reorder / row-reorder mechanics from the
// old TaskTable but operates on the generic `Table`/`DataRecord` model:
//   • top row  = field headers (drag the grip to reorder; drag the right edge
//                to resize; right-click or click the name → field config).
//   • left col = row-number slots (drag to reorder records).
//   • body     = one `CellRenderer` per (record, field).
// Field visibility comes from the view's `hiddenFields`; order from
// `view.fieldOrder`. All mutations go through the per-table store actions.
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  GripVertical,
  Plus,
  Pencil,
  Copy,
  Trash2,
  ArrowUp,
  ArrowDown,
  Columns3,
} from "lucide-react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  horizontalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { CellValue, DataRecord, FieldConfig, Table, ViewDef } from "../types";
import { useDataStore, useGridView, computeGridView } from "../store";
import { CellRenderer } from "./CellRenderer";
import { FieldConfigPopover } from "../editor/FieldConfigPopover";
import { NewViewMenu } from "../editor/NewViewMenu";
import { SecondaryButton } from "../ui/Dialog";
import { Popover } from "../../../components/Popover";
import { Field, TextInput, Select, SegmentedControl } from "../../../components/form";

export function GridView({ table }: { table: Table }) {
  const { t } = useTranslation();
  const view = table.views.find((v) => v.id === table.activeViewId) ?? table.views[0];

  // Derived rows via the store's memoised selector.
  const groups = useGridView(table.id);

  const updateCell = useDataStore((s) => s.updateCell);
  const reorderRecords = useDataStore((s) => s.reorderRecords);
  const reorderFields = useDataStore((s) => s.reorderFields);
  const updateFieldWidth = useDataStore((s) => s.updateFieldWidth);
  const addRecord = useDataStore((s) => s.addRecord);
  const insertRecord = useDataStore((s) => s.insertRecord);
  const duplicateRecord = useDataStore((s) => s.duplicateRecord);
  const deleteRecord = useDataStore((s) => s.deleteRecord);
  const addField = useDataStore((s) => s.addField);
  const updateView = useDataStore((s) => s.updateView);
  const createView = useDataStore((s) => s.createView);

  const [liveWidths, setLiveWidths] = useState<Record<string, number>>({});
  const [configField, setConfigField] = useState<FieldConfig | null>(null);
  const [addingField, setAddingField] = useState(false);
  const [newViewOpen, setNewViewOpen] = useState(false);
  // Right-click row menu: anchored at the cursor, dismissed by the overlay.
  const [rowMenu, setRowMenu] = useState<{
    x: number;
    y: number;
    recordId: string;
    index: number;
  } | null>(null);
  // Right-click on the trailing + affordances: a small cursor-anchored menu
  // (append-default vs configure). Left-click on those + buttons already
  // appends; the menu is the "rich" path. `kind` tells the shared renderer
  // which options to show.
  const [addMenu, setAddMenu] = useState<{ x: number; y: number; kind: "row" | "col" } | null>(null);
  const [sortOpen, setSortOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const resizeRef = useRef<{ fieldId: string; startX: number; startWidth: number; last: number } | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );

  // The visible + ordered fields for THIS view. The primary field is NEVER here:
  // it renders as a standalone structural first column (after the `#` row-number
  // slot), outside the drag region, so fieldOrder/hiddenFields describe data
  // columns only. See docs/adr/0002-primary-field-per-table.md.
  const shownFields = useMemo<FieldConfig[]>(() => {
    const byId = new Map(table.fields.map((f) => [f.id, f]));
    const ordered = view.fieldOrder
      .map((id) => byId.get(id))
      .filter((f): f is FieldConfig => Boolean(f));
    const tail = table.fields.filter(
      (f) =>
        f.id !== table.primaryFieldId &&
        !view.fieldOrder.includes(f.id) &&
        !view.hiddenFields.includes(f.id),
    );
    return [...ordered, ...tail].filter(
      (f) => f.id !== table.primaryFieldId && !view.hiddenFields.includes(f.id),
    );
  }, [table.fields, table.primaryFieldId, view.fieldOrder, view.hiddenFields]);

  // The primary field — a standalone first column. Looked up once; rendered
  // outside the SortableContext (no drag listener) just like the `#` slot.
  const primaryField = useMemo(
    () => table.fields.find((f) => f.id === table.primaryFieldId) ?? null,
    [table.fields, table.primaryFieldId],
  );

  const widthOf = (f: FieldConfig) => liveWidths[f.id] ?? f.width;
  const recordCount = groups.reduce((n, g) => n + g.records.length, 0);

  // --- column resize (live feedback + single commit, no <style> injection) -
  const onResizeStart = (e: React.PointerEvent, field: FieldConfig) => {
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = {
      fieldId: field.id,
      startX: e.clientX,
      startWidth: field.width,
      last: field.width,
    };
    setLiveWidths((m) => ({ ...m, [field.id]: field.width }));
    const onMove = (ev: PointerEvent) => {
      const r = resizeRef.current;
      if (!r) return;
      r.last = Math.max(80, r.startWidth + (ev.clientX - r.startX));
      setLiveWidths((m) => ({ ...m, [r.fieldId]: r.last }));
    };
    const onUp = () => {
      const r = resizeRef.current;
      if (r) updateFieldWidth(table.id, r.fieldId, r.last);
      resizeRef.current = null;
      setLiveWidths({});
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // --- header drag-reorder -------------------------------------------------
  const handleHeaderDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const ids = shownFields.map((f) => f.id);
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex !== -1 && newIndex !== -1) reorderFields(table.id, oldIndex, newIndex);
  };

  // --- row drag-reorder ----------------------------------------------------
  const handleRowDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = table.records.findIndex((r) => r.id === active.id);
    const to = table.records.findIndex((r) => r.id === over.id);
    if (from !== -1 && to !== -1) reorderRecords(table.id, from, to);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--color-hairline)] px-4 py-2">
        <span className="text-[12px] text-[var(--color-muted)]">
          {t("data.taskCount", { count: recordCount })}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <SecondaryButton active={view.editMode} onClick={() => updateView(table.id, view.id, { editMode: !view.editMode })}>
            <Pencil size={14} /> {view.editMode ? t("data.toolbar.exitEdit") : t("data.toolbar.edit")}
          </SecondaryButton>
          <SecondaryButton active={Boolean(view.sort?.field)} onClick={() => setSortOpen((v) => !v)}>
            {t("data.toolbar.sort")}
          </SecondaryButton>
          <Popover open={sortOpen} onDismiss={() => setSortOpen(false)}>
            <span />
            {sortOpen && (
              <SortPopover
                view={view}
                fields={table.fields}
                onApply={(patch) => updateView(table.id, view.id, { sort: patch })}
              />
            )}
          </Popover>
          <SecondaryButton active={Boolean(view.groupField)} onClick={() => setGroupOpen((v) => !v)}>
            <Columns3 size={14} /> {t("data.toolbar.group")}
          </SecondaryButton>
          <Popover open={groupOpen} onDismiss={() => setGroupOpen(false)}>
            <span />
            {groupOpen && (
              <GroupPopover
                view={view}
                fields={table.fields}
                onApply={(groupField) => updateView(table.id, view.id, { groupField })}
              />
            )}
          </Popover>
          {/* New view — moved here from the editor top bar so all view-level
              controls live on one strip. Replaces the old "new column" button. */}
          <div className="relative">
            <SecondaryButton onClick={() => setNewViewOpen((v) => !v)}>
              <Plus size={14} /> {t("data.editorNewView")}
            </SecondaryButton>
            <NewViewMenu
              open={newViewOpen}
              onDismiss={() => setNewViewOpen(false)}
              onCreate={(type, name) => createView(table.id, type, name)}
            />
          </div>
        </div>
      </div>

      {/* grid body */}
      <div className="min-h-0 flex-1 overflow-auto">
        {shownFields.length === 0 ? (
          <div className="flex h-full items-center justify-center text-[13px] text-[var(--color-muted)]">
            {t("data.editorEmptyColumns")}
          </div>
        ) : (
          <div className="min-w-max">
            {/* header row */}
            <div className="sticky top-0 z-10 flex items-stretch border-b border-[var(--color-hairline)] bg-[var(--color-surface-soft)]">
              <div className="sticky left-0 z-10 w-12 shrink-0 border-r border-[var(--color-hairline)] bg-[var(--color-surface-soft)] px-2 py-2 text-right text-[11px] font-medium uppercase tracking-wider text-[var(--color-muted-soft)]">
                #
              </div>
              {primaryField && (
                <PrimaryHeaderCell
                  field={primaryField}
                  width={widthOf(primaryField)}
                  onResize={(e) => onResizeStart(e, primaryField)}
                  onConfig={() => setConfigField(primaryField)}
                />
              )}
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleHeaderDragEnd}>
                <SortableContext items={shownFields.map((f) => f.id)} strategy={horizontalListSortingStrategy}>
                  {shownFields.map((field) => (
                    <SortableHeaderCell
                      key={field.id}
                      field={field}
                      width={widthOf(field)}
                      onResize={(e) => onResizeStart(e, field)}
                      onConfig={() => setConfigField(field)}
                    />
                  ))}
                </SortableContext>
              </DndContext>
              {/* add-column affordance — left-click appends a default text
                  column; right-click opens a cursor menu (append default /
                  configure a typed field). */}
              <button
                type="button"
                onClick={() => {
                  addField(table.id, {
                    id: `f_col_${Math.random().toString(36).slice(2, 7)}`,
                    name: t("data.defaultColumnName", { n: shownFields.length + 1 }),
                    type: "text",
                  });
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setAddMenu({ x: e.clientX, y: e.clientY, kind: "col" });
                }}
                className="flex w-10 shrink-0 items-center justify-center border-r border-[var(--color-hairline)] text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
                title={t("data.editorAddColumn")}
              >
                <Plus size={14} />
              </button>
            </div>

            {/* rows */}
            {recordCount === 0 ? (
              <div className="px-4 py-8 text-center text-[13px] text-[var(--color-muted)]">
                {t("data.editorEmpty")}
              </div>
            ) : (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleRowDragEnd}>
                <SortableContext items={groups.flatMap((g) => g.records.map((r) => r.id))} strategy={verticalListSortingStrategy}>
                  {groups.flatMap((g, gi) => {
                    const showGroupHeader = groups.length > 1 || g.id !== "all";
                    const nodes: React.ReactNode[] = [];
                    if (showGroupHeader) {
                      nodes.push(
                        <div key={`g-${gi}`} className="flex items-center gap-2 border-b border-[var(--color-hairline-soft)] bg-[var(--color-canvas)] px-4 py-1.5 text-[12px] font-medium text-[var(--color-muted)]">
                          <ChevronDown size={12} />
                          {g.name} <span className="text-[var(--color-muted-soft)]">({g.records.length})</span>
                        </div>,
                      );
                    }
                    g.records.forEach((rec, ri) => {
                      const indexInTable = table.records.findIndex((r) => r.id === rec.id);
                      const rowIndex = indexInTable === -1 ? ri : indexInTable;
                      nodes.push(
                        <Row
                          key={rec.id}
                          record={rec}
                          index={rowIndex}
                          fields={shownFields}
                          primaryField={primaryField}
                          widthOf={widthOf}
                          editMode={Boolean(view.editMode)}
                          tableId={table.id}
                          onCell={(fieldId, value) => updateCell(table.id, rec.id, fieldId, value)}
                          onContext={(e) => {
                            e.preventDefault();
                            setRowMenu({ x: e.clientX, y: e.clientY, recordId: rec.id, index: rowIndex });
                          }}
                        />,
                      );
                    });
                    return nodes;
                  })}
                </SortableContext>
              </DndContext>
            )}
            {/* inline add-row affordance — a compact + in the row-number slot.
                Left-click appends a row at the end; right-click opens a
                cursor menu (append / insert above the last row). Per-row
                insert/duplicate/delete live on each row's own right-click. */}
            <button
              type="button"
              onClick={() => addRecord(table.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                setAddMenu({ x: e.clientX, y: e.clientY, kind: "row" });
              }}
              title={t("data.editorAddRow")}
              className="flex w-12 shrink-0 items-center justify-center border-b border-[var(--color-hairline-soft)] py-2 text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
            >
              <Plus size={14} />
            </button>
          </div>
        )}
      </div>

      {/* field config popover (edit existing) */}
      <FieldConfigPopover
        field={configField}
        tableId={table.id}
        onClose={() => setConfigField(null)}
      />
      {/* new-field popover */}
      <Popover open={addingField} onDismiss={() => setAddingField(false)}>
        <span />
        {addingField && (
          <div className="absolute right-4 top-14 z-50 w-72 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4 shadow-[var(--shadow-elevated)]">
            <NewFieldForm
              tableId={table.id}
              onCancel={() => setAddingField(false)}
              onCreate={(f) => {
                addField(table.id, f);
                setAddingField(false);
              }}
            />
          </div>
        )}
      </Popover>

      {/* right-click row context menu */}
      <RowContextMenu
        menu={rowMenu}
        onDismiss={() => setRowMenu(null)}
        onInsertAbove={() => {
          if (rowMenu) insertRecord(table.id, rowMenu.index);
          setRowMenu(null);
        }}
        onInsertBelow={() => {
          if (rowMenu) insertRecord(table.id, rowMenu.index + 1);
          setRowMenu(null);
        }}
        onDuplicate={() => {
          if (rowMenu) duplicateRecord(table.id, rowMenu.recordId);
          setRowMenu(null);
        }}
        onDelete={() => {
          if (rowMenu) deleteRecord(table.id, rowMenu.recordId);
          setRowMenu(null);
        }}
      />

      {/* right-click menu on the trailing + affordances (row / col) */}
      <AddContextMenu
        menu={addMenu}
        onDismiss={() => setAddMenu(null)}
        onAppendRow={() => {
          addRecord(table.id);
          setAddMenu(null);
        }}
        onInsertRowAboveLast={() => {
          insertRecord(table.id, Math.max(0, table.records.length - 1));
          setAddMenu(null);
        }}
        onAppendDefaultColumn={() => {
          addField(table.id, {
            id: `f_col_${Math.random().toString(36).slice(2, 7)}`,
            name: t("data.defaultColumnName", { n: shownFields.length + 1 }),
            type: "text",
          });
          setAddMenu(null);
        }}
        onConfigureColumn={() => {
          setAddingField(true);
          setAddMenu(null);
        }}
      />
    </div>
  );
}

// --- sort popover -----------------------------------------------------------

function SortPopover({
  view,
  fields,
  onApply,
}: {
  view: ViewDef;
  fields: FieldConfig[];
  onApply: (patch: { field: string | null; direction: "asc" | "desc" }) => void;
}) {
  const { t } = useTranslation();
  const sort = view.sort ?? { field: null, direction: "asc" as const };
  return (
    <div className="absolute right-0 top-9 z-50 w-64 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4 shadow-[var(--shadow-elevated)]">
      <div className="flex flex-col gap-3">
        <Field label={t("data.dialog.sortField")}>
          <Select
            value={sort.field ?? ""}
            onChange={(v) => onApply({ field: v || null, direction: sort.direction })}
            options={[
              { value: "", label: t("data.dialog.any") },
              ...fields.map((f) => ({ value: f.id, label: f.name })),
            ]}
          />
        </Field>
        <Field label={t("data.dialog.sortDirection")}>
          <SegmentedControl
            value={sort.direction}
            onChange={(v) => onApply({ field: sort.field, direction: v })}
            options={[
              { value: "asc", label: t("data.dialog.asc") },
              { value: "desc", label: t("data.dialog.desc") },
            ]}
          />
        </Field>
      </div>
    </div>
  );
}

// --- group popover ----------------------------------------------------------

/** Fields that make sense to group by. select/tag have explicit option
 *  buckets; text/checkbox/formula bucket by their (coerced) string value.
 *  number/date/source/image/richtext are too discrete to group usefully. */
const GROUPABLE_TYPES = new Set(["select", "tag", "text", "checkbox", "formula", "rollup"]);

function GroupPopover({
  view,
  fields,
  onApply,
}: {
  view: ViewDef;
  fields: FieldConfig[];
  onApply: (groupField: string | null) => void;
}) {
  const { t } = useTranslation();
  const candidates = fields.filter((f) => GROUPABLE_TYPES.has(f.type));
  return (
    <div className="absolute right-0 top-9 z-50 w-64 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4 shadow-[var(--shadow-elevated)]">
      <div className="flex flex-col gap-3">
        <Field label={t("data.dialog.groupField")}>
          <Select
            value={view.groupField ?? ""}
            onChange={(v) => onApply(v || null)}
            options={[
              { value: "", label: t("data.dialog.noGroup") },
              ...candidates.map((f) => ({ value: f.id, label: f.name })),
            ]}
          />
        </Field>
      </div>
    </div>
  );
}

// --- new-field form ---------------------------------------------------------

function NewFieldForm({
  tableId,
  onCancel,
  onCreate,
}: {
  tableId: string;
  onCancel: () => void;
  onCreate: (f: {
    id: string;
    name: string;
    type: import("../types").FieldType;
    options?: string[];
    formula?: string;
    relation?: { foreignTableId: string };
    rollup?: { through: { tableId: string; fieldId: string }; formula: string };
  }) => void;
}) {
  const { t } = useTranslation();
  const tables = useDataStore((s) => s.tables);
  const otherTables = Object.values(tables).filter((t2) => t2.id !== tableId);
  const [name, setName] = useState("");
  const [type, setType] = useState<import("../types").FieldType>("text");
  const [options, setOptions] = useState("");
  const [formula, setFormula] = useState("");
  const [foreignTableId, setForeignTableId] = useState(otherTables[0]?.id ?? "");
  // Rollup state: the detail table + its relation field pointing back here.
  const detailTables = Object.values(tables).filter(
    (t2) =>
      t2.id !== tableId &&
      t2.fields.some((f) => f.type === "relation" && f.relation?.foreignTableId === tableId),
  );
  const [rollupTableId, setRollupTableId] = useState(detailTables[0]?.id ?? "");
  const detailFields = rollupTableId
    ? (tables[rollupTableId]?.fields ?? []).filter(
        (f) => f.type === "relation" && f.relation?.foreignTableId === tableId,
      )
    : [];
  const [rollupFieldId, setRollupFieldId] = useState(detailFields[0]?.id ?? "");
  const [rollupFormula, setRollupFormula] = useState("");
  const needsOptions = type === "select" || type === "tag";
  const needsRelation = type === "relation";
  const needsRollup = type === "rollup";
  // A relation field can only be created if at least one other table exists.
  const relationBlocked = needsRelation && otherTables.length === 0;
  // A rollup needs a detail table that links back here.
  const rollupBlocked = needsRollup && detailTables.length === 0;
  return (
    <div className="flex flex-col gap-3">
      <Field label={t("data.colPopoverNameLabel")}>
        <TextInput value={name} onChange={setName} placeholder={t("data.colPopoverNamePlaceholder")} />
      </Field>
      <Field label={t("data.colPopoverTypeLabel")}>
        <Select
          value={type}
          onChange={setType}
          options={[
            { value: "text", label: t("data.fieldType.text") },
            { value: "number", label: t("data.fieldType.number") },
            { value: "select", label: t("data.fieldType.select") },
            { value: "tag", label: t("data.fieldType.tag") },
            { value: "checkbox", label: t("data.fieldType.checkbox") },
            { value: "date", label: t("data.fieldType.date") },
            { value: "richtext", label: t("data.fieldType.richtext") },
            { value: "image", label: t("data.fieldType.image") },
            { value: "formula", label: t("data.fieldType.formula") },
            { value: "source", label: t("data.fieldType.source") },
            { value: "relation", label: t("data.fieldType.relation") },
            { value: "rollup", label: t("data.fieldType.rollup") },
          ]}
        />
      </Field>
      {needsOptions && (
        <Field label={t("data.dialog.fieldOptions")} hint={t("data.dialog.fieldOptionsHint")}>
          <TextInput value={options} onChange={setOptions} placeholder={t("data.dialog.fieldOptionsHint")} />
        </Field>
      )}
      {type === "formula" && (
        <Field label={t("data.formulaLabel")} hint={t("data.formulaHint")}>
          <TextInput value={formula} onChange={setFormula} placeholder="({现价} - {买入价}) * {持仓}" />
        </Field>
      )}
      {needsRelation && (
        <Field label={t("data.relationTargetTable")} hint={t("data.relationTargetTableHint")}>
          {relationBlocked ? (
            <div className="text-[12px] text-[var(--color-muted)]">{t("data.relationPickerEmpty")}</div>
          ) : (
            <Select
              value={foreignTableId}
              onChange={setForeignTableId}
              options={otherTables.map((t2) => ({ value: t2.id, label: t2.name }))}
            />
          )}
        </Field>
      )}
      {needsRollup && (
        <>
          {rollupBlocked ? (
            <div className="text-[12px] text-[var(--color-muted)]">{t("data.rollupNoRelation")}</div>
          ) : (
            <>
              <Field label={t("data.rollupThroughTable")} hint={t("data.rollupThroughTableHint")}>
                <Select
                  value={rollupTableId}
                  onChange={(v) => {
                    setRollupTableId(v);
                    const firstRel = (tables[v]?.fields ?? []).find(
                      (f) => f.type === "relation" && f.relation?.foreignTableId === tableId,
                    );
                    setRollupFieldId(firstRel?.id ?? "");
                  }}
                  options={detailTables.map((t2) => ({ value: t2.id, label: t2.name }))}
                />
              </Field>
              <Field label={t("data.rollupThroughField")} hint={t("data.rollupThroughFieldHint")}>
                <Select
                  value={rollupFieldId}
                  onChange={setRollupFieldId}
                  options={detailFields.map((f) => ({ value: f.id, label: f.name }))}
                />
              </Field>
              <Field label={t("data.rollupFormula")} hint={t("data.rollupFormulaHint")}>
                <TextInput
                  value={rollupFormula}
                  onChange={setRollupFormula}
                  placeholder='SUM({数量}, {方向}="买入") - SUM({数量}, {方向}="卖出")'
                />
              </Field>
            </>
          )}
        </>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <SecondaryButton onClick={onCancel}>{t("data.colPopoverCancel")}</SecondaryButton>
        <SecondaryButton
          active={name.trim().length > 0 && !relationBlocked && !rollupBlocked}
          onClick={() => {
            if (!name.trim() || relationBlocked || rollupBlocked) return;
            onCreate({
              id: `f_${name.trim().toLowerCase().replace(/\s+/g, "_")}_${Math.random().toString(36).slice(2, 5)}`,
              name: name.trim(),
              type,
              options: needsOptions
                ? options.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)
                : undefined,
              formula: type === "formula" ? formula : undefined,
              relation: needsRelation && foreignTableId ? { foreignTableId } : undefined,
              rollup:
                needsRollup && rollupTableId && rollupFieldId
                  ? { through: { tableId: rollupTableId, fieldId: rollupFieldId }, formula: rollupFormula }
                  : undefined,
            });
          }}
        >
          {t("data.colPopoverConfirm")}
        </SecondaryButton>
      </div>
    </div>
  );
}

// --- header cell -------------------------------------------------------------

/** The primary field's header. Rendered OUTSIDE the SortableContext (no drag
 *  handle / listener) — it is always the first data column after the `#` slot
 *  and cannot be reordered or hidden. Still supports resize + field config
 *  (rename/retype). Mirrors SortableHeaderCell minus the grip + dnd plumbing. */
function PrimaryHeaderCell({
  field,
  width,
  onResize,
  onConfig,
}: {
  field: FieldConfig;
  width: number;
  onResize: (e: React.PointerEvent) => void;
  onConfig: () => void;
}) {
  return (
    <div
      style={{ width }}
      // Sticky at left-12 (3rem) so it stays pinned just after the `#` slot
      // (w-12) during horizontal scroll, mirroring how `#` is sticky at left-0.
      // Opaque bg so scrolled data columns pass under it, not through it.
      className="sticky left-12 z-10 flex shrink-0 items-center gap-1 border-r border-[var(--color-hairline)] bg-[var(--color-surface-soft)] px-3 py-2 text-[12px] font-medium uppercase tracking-wider text-[var(--color-muted)]"
    >
      {/* No drag grip: the primary column is pinned and not part of the
          SortableContext. */}
      <button
        type="button"
        onClick={onConfig}
        onContextMenu={(e) => {
          e.preventDefault();
          onConfig();
        }}
        className="min-w-0 flex-1 truncate text-left hover:text-[var(--color-ink)]"
        title={field.name}
      >
        {field.name}
      </button>
      <div
        onPointerDown={onResize}
        className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-[var(--color-primary)]/30"
      />
    </div>
  );
}

function SortableHeaderCell({
  field,
  width,
  onResize,
  onConfig,
}: {
  field: FieldConfig;
  width: number;
  onResize: (e: React.PointerEvent) => void;
  onConfig: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: field.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, width }}
      className={`group relative flex shrink-0 items-center gap-1 border-r border-[var(--color-hairline)] px-3 py-2 text-[12px] font-medium uppercase tracking-wider text-[var(--color-muted)] ${
        isDragging ? "z-20 opacity-60" : ""
      }`}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        className="cursor-grab text-[var(--color-muted-soft)] hover:text-[var(--color-ink)]"
        aria-label="drag column"
      >
        <GripVertical size={12} />
      </button>
      <button
        type="button"
        onClick={onConfig}
        onContextMenu={(e) => {
          e.preventDefault();
          onConfig();
        }}
        className="min-w-0 flex-1 truncate text-left hover:text-[var(--color-ink)]"
        title={field.name}
      >
        {field.name}
      </button>
      <div
        onPointerDown={onResize}
        className="absolute right-0 top-0 h-full w-1.5 cursor-col-resize hover:bg-[var(--color-primary)]/30"
      />
    </div>
  );
}

// --- row ---------------------------------------------------------------------

function Row({
  record,
  index,
  fields,
  primaryField,
  widthOf,
  editMode,
  tableId,
  onCell,
  onContext,
}: {
  record: DataRecord;
  index: number;
  fields: FieldConfig[];
  /** The table's primary field, rendered as a structural first column after
   *  the `#` slot. null only if the table somehow lacks one. */
  primaryField: FieldConfig | null;
  widthOf: (f: FieldConfig) => number;
  editMode: boolean;
  /** Owning table id — forwarded to CellRenderer so `relation` cells can reach
   *  the store for their cross-table reverse lookup. */
  tableId: string;
  onCell: (fieldId: string, value: CellValue) => void;
  /** Right-click anywhere on the row opens the row-action context menu. */
  onContext: (e: React.MouseEvent) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: record.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      onContextMenu={onContext}
      className={`group flex items-stretch border-b border-[var(--color-hairline-soft)] ${
        isDragging ? "opacity-60" : ""
      }`}
    >
      {/* Row-number slot — drag handle only. Context menu is on right-click. */}
      <div
        {...attributes}
        {...listeners}
        className={`sticky left-0 z-10 flex w-12 shrink-0 cursor-grab items-center justify-center border-r border-[var(--color-hairline)] bg-[var(--color-canvas)] py-2 text-[12px] text-[var(--color-muted-soft)]`}
      >
        {index + 1}
      </div>
      {/* Primary field — structural first data column, pinned (sticky left-12)
          so it stays visible during horizontal scroll, like the `#` slot. */}
      {primaryField && (
        <div
          style={{ width: widthOf(primaryField) }}
          className="sticky left-12 z-10 flex shrink-0 items-center border-r border-[var(--color-hairline-soft)] bg-[var(--color-canvas)] px-2 py-2"
        >
          <CellRenderer
            field={primaryField}
            value={record.cells[primaryField.id]}
            editMode={editMode}
            onSave={(value) => onCell(primaryField.id, value)}
            recordId={record.id}
            tableId={tableId}
          />
        </div>
      )}
      {fields.map((field) => (
        <div
          key={field.id}
          style={{ width: widthOf(field) }}
          className={`flex shrink-0 items-center border-r border-[var(--color-hairline-soft)] px-2 py-2`}
        >
          <CellRenderer
            field={field}
            value={record.cells[field.id]}
            editMode={editMode}
            onSave={(value) => onCell(field.id, value)}
            recordId={record.id}
            tableId={tableId}
          />
        </div>
      ))}
    </div>
  );
}

/** A fixed-position context menu anchored at the cursor, dismissed by a
 *  full-screen overlay behind it. Mirrors a native right-click menu. */
function RowContextMenu({
  menu,
  onDismiss,
  onInsertAbove,
  onInsertBelow,
  onDuplicate,
  onDelete,
}: {
  menu: { x: number; y: number } | null;
  onDismiss: () => void;
  onInsertAbove: () => void;
  onInsertBelow: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  if (!menu) return null;
  // Keep the menu on-screen if the cursor is near the right/bottom edge.
  const left = Math.min(menu.x, window.innerWidth - 200);
  const top = Math.min(menu.y, window.innerHeight - 180);
  return (
    <div className="fixed inset-0 z-50" onClick={onDismiss} onContextMenu={(e) => { e.preventDefault(); onDismiss(); }}>
      <div
        className="absolute w-44 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] py-1 shadow-[var(--shadow-elevated)]"
        style={{ left, top }}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
      >
        <RowMenuItem icon={<ArrowUp size={13} />} label={t("data.rowInsertAbove")} onClick={onInsertAbove} />
        <RowMenuItem icon={<ArrowDown size={13} />} label={t("data.rowInsertBelow")} onClick={onInsertBelow} />
        <RowMenuItem icon={<Copy size={13} />} label={t("data.rowDuplicate")} onClick={onDuplicate} />
        <div className="my-1 border-t border-[var(--color-hairline-soft)]" />
        <RowMenuItem icon={<Trash2 size={13} />} label={t("data.rowDelete")} danger onClick={onDelete} />
      </div>
    </div>
  );
}

/** One entry in the row-action menu. */
function RowMenuItem({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] transition-colors hover:bg-[var(--color-surface-card)] ${
        danger ? "text-[var(--color-error)]" : "text-[var(--color-body)]"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

/** Cursor-anchored menu for the trailing + affordances. Mirrors RowContextMenu's
 *  fixed-position overlay pattern so it appears exactly at the cursor wherever
 *  the + sits (deep in the scroll area), unlike a Popover anchored to a host. */
function AddContextMenu({
  menu,
  onDismiss,
  onAppendRow,
  onInsertRowAboveLast,
  onAppendDefaultColumn,
  onConfigureColumn,
}: {
  menu: { x: number; y: number; kind: "row" | "col" } | null;
  onDismiss: () => void;
  onAppendRow: () => void;
  onInsertRowAboveLast: () => void;
  onAppendDefaultColumn: () => void;
  onConfigureColumn: () => void;
}) {
  const { t } = useTranslation();
  if (!menu) return null;
  const left = Math.min(menu.x, window.innerWidth - 210);
  const top = Math.min(menu.y, window.innerHeight - 160);
  return (
    <div className="fixed inset-0 z-50" onClick={onDismiss} onContextMenu={(e) => { e.preventDefault(); onDismiss(); }}>
      <div
        className="absolute w-48 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] py-1 shadow-[var(--shadow-elevated)]"
        style={{ left, top }}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
      >
        {menu.kind === "row" ? (
          <>
            <RowMenuItem icon={<ArrowDown size={13} />} label={t("data.rowAppend")} onClick={onAppendRow} />
            <RowMenuItem icon={<ArrowUp size={13} />} label={t("data.rowInsertAboveLast")} onClick={onInsertRowAboveLast} />
          </>
        ) : (
          <>
            <RowMenuItem icon={<Plus size={13} />} label={t("data.colAppendDefault")} onClick={onAppendDefaultColumn} />
            <RowMenuItem icon={<Pencil size={13} />} label={t("data.colConfigure")} onClick={onConfigureColumn} />
          </>
        )}
      </div>
    </div>
  );
}

// re-export for editor/kanban reuse of the pure projection.
export { computeGridView };
