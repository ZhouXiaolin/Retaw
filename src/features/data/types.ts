// Generic multi-dimensional-table domain model.
//
// A table owns its own fields, records, and named views (Airtable-style).
// Every record is a flat `Record<fieldId, CellValue>` — there is no built-in
// task/assignee/status shape; what used to be a hardcoded `Task` is now just
// one seeded table whose fields happen to model task management.
//
// Field *visibility* and *order* live on the view, not the field: the same
// field can be ordered or hidden differently per view. `FieldConfig` describes
// only the field's identity + type + width.

/** The rich field-type vocabulary. Each type has its own cell renderer/editor
 *  (see `views/CellRenderer.tsx`) and its own sort/parse rules.
 *
 *  `formula`, `source`, and `rollup` are *derived* types: their cell values
 *  are not user-entered. `formula` evaluates a Hyperformula expression over
 *  sibling cells in the same record; `source` is periodically fetched from a
 *  `DataSource`; `rollup` aggregates a field across the reverse-lookup record
 *  set of a relation field (cross-table — see CONTEXT.md §聚合). All three
 *  render read-only (the engine owns their values).
 *
 *  `relation` is a cross-table pointer: its cell value is the bare recordId of
 *  a row in another table (a many-to-one foreign key — see CONTEXT.md §关联字段).
 *  It is editable via a record picker, not free text. */
export type FieldType =
  | "text"
  | "number"
  | "select"
  | "tag"
  | "checkbox"
  | "date"
  | "richtext"
  | "image"
  | "formula"
  | "source"
  | "relation"
  | "rollup";

/** The union of values a cell may hold. `null` = empty. `select`/`tag` store a
 *  single option string; a future multi-select could extend this to `string[]`.
 *  A `relation` cell stores the bare recordId of the referenced record — a
 *  string, so the union already covers it (no separate variant needed). */
export type CellValue = string | number | boolean | string[] | null;

/** A column definition. `options` is the option list for `select`/`tag`.
 *
 *  Fields of type `formula` carry an `expr` (a DSL string using `{field name}`
 *  references that resolve to sibling cells in the same record — see
 *  `formula/dsl.ts`). Fields of type `source` carry a `source` binding
 *  describing which `DataSource` to call, with what parameters, and on what
 *  schedule. */
export interface FieldConfig {
  id: string;
  name: string;
  type: FieldType;
  options?: string[];
  /** Column width in px. Clamped to a minimum of 80 on write. */
  width: number;
  /** `formula` only: the DSL expression. `{现价}` resolves to the sibling
   *  cell of a field named "现价" in the same record. */
  formula?: string;
  /** `source` only: the binding describing how this field's cells are fetched. */
  source?: FieldSourceBinding;
  /** `relation` only: which table this field points at. The cell value is a
   *  bare recordId into that table (a foreign key pointer, not a data copy).
   *  Picked once at creation and fixed thereafter — see CONTEXT.md §关联字段. */
  relation?: { foreignTableId: string };
  /** `rollup` only: a cross-table aggregate derived field. `through` names the
   *  *detail* table and a `relation` field **in that table** whose foreign key
   *  points back here; the engine reverse-looks-up every detail record whose
   *  that-field points at the current master record, then evaluates `formula`
   *  over that set (selection/projection/aggregation — see CONTEXT.md §聚合).
   *  The result is a read-only scalar merged into the derived record map.
   *
   *  `formula` uses `{字段名}` to reference a field of the detail records as a
   *  value array, plus arithmetic, predicate filters, and SUM/AVG/MIN/MAX/COUNT
   *  aggregates, e.g. `SUM({数量}, {方向}="买入") - SUM({数量}, {方向}="卖出")`. */
  rollup?: { through: RollupThrough; formula: string };
}

/** Where a rollup reverse-looks-up its detail records: a `relation` field in
 *  the detail table whose foreign key points at the master table owning the
 *  rollup field. `tableId` is the detail table; `fieldId` is its relation
 *  field. Each master record's rollup set = detail records whose
 *  `cells[fieldId] === masterRecordId`. */
export interface RollupThrough {
  /** The detail (child) table holding the relation field. */
  tableId: string;
  /** A `relation` field in the detail table pointing at the master table. */
  fieldId: string;
}

/** How a `source` field's cells are populated. The `sourceId` names a
 *  `DataSource` (defined on the table); `params` map that source's URL
 *  template placeholders to per-row values (typically another field in the
 *  same record, e.g. a stock ticker); `everyMs` is the refresh interval. */
export interface FieldSourceBinding {
  /** Which `DataSource` (by id) supplies values for this field. */
  sourceId: string;
  /** Map of `{placeholder}` in the source URL/body → where its value comes
   *  from for each record. `from: "field"` reads the sibling cell; `from:
   *  "literal"` is a constant. */
  params: Record<string, ParamSource>;
  /** Refresh interval in ms. The source engine batches all source fields
   *  sharing the same `(sourceId, params)` per tick and dedupes. */
  everyMs: number;
}

export type ParamSource =
  | { from: "field"; fieldId: string }
  | { from: "literal"; value: string };

/** A row. `cells` is keyed by `FieldConfig.id`; absent keys are empty. */
export interface DataRecord {
  id: string;
  cells: Record<string, CellValue>;
}

/** The four view types a user can create from the editor's ➕ menu. */
export type ViewType = "grid" | "kanban" | "calendar" | "gallery";

/** A saved, named view. Holds its own field ordering, hidden fields, sort,
 *  filter, grouping and date/gallery anchors — so the same table can be sliced
 *  many ways. */
export interface ViewDef {
  id: string;
  name: string;
  type: ViewType;
  /** Ordered field ids for the grid header. Fields not listed fall back to
   *  table-field order, appended after. */
  fieldOrder: string[];
  /** Field ids hidden in this view. */
  hiddenFields: string[];
  sort?: { field: string | null; direction: "asc" | "desc" };
  /** Basic single-field equality filter. */
  filter?: { field: string | null; value: CellValue };
  /** Field used to group records (grid groups + kanban columns). */
  groupField?: string | null;
  /** Field used as the date anchor for calendar views. */
  dateField?: string | null;
  /** Field driving the gallery cover swatch (and the kanban card edge bar).
   *  null/undefined → fall back to the first visible field (text/index),
   *  coloured by a stable hash of its value. Set to a boolean/number field
   *  (e.g. 是否亏损 / 盈亏) to get semantic coral/teal cover colours that
   *  track the table's reactive state. */
  coverFieldId?: string | null;
  rowHeight?: "low" | "medium" | "high";
  editMode?: boolean;
}

/** A table: fields + records + views. The unit the home screen lists and the
 *  editor edits. `dataSources` and `rules` are the new reactive layers (see
 *  docs/design/formula-source-rule.md). */
export interface Table {
  id: string;
  name: string;
  icon?: string;
  createdAt: string; // YYYY-MM-DD
  fields: FieldConfig[];
  records: DataRecord[];
  views: ViewDef[];
  activeViewId: string;
  /** This table's identity field — what answers "this record is who". Exactly
   *  one field per table (the conceptual primary key; note uniqueness is NOT
   *  enforced — see CONTEXT.md §设计准则). Locked to the grid's structural first
   *  column (after the `#` row-number slot), undeletable, never hidden/moved
   *  (it is excluded from every view's `fieldOrder` / `hiddenFields`).
   *  Renameable and retypable via `updateField`.
   *  See docs/adr/0002-primary-field-per-table.md. */
  primaryFieldId: string;
  /** Reusable fetchers referenced by `source`-typed fields. */
  dataSources?: DataSource[];
  /** Event/condition/action rules attached to this table. */
  rules?: Rule[];
}

/** A bucket of records produced by grouping (grid grouped rows / kanban cols). */
export interface RecordGroup {
  id: string;
  name: string;
  records: DataRecord[];
}

// ─────────────────────────────────────────────────────────────────────────────
// DataSource — a reusable, stateless, parameterised fetcher. Defines "given
// params, what value comes back" but NOT when to fetch (that lives on the
// `source` field binding). See docs/design/formula-source-rule.md §2.1.
// ─────────────────────────────────────────────────────────────────────────────

export type SourceType = "http" | "mock";

/** A parameterised data source. `{ticker}`-style placeholders in `url`/`body`
 *  are filled per-record by a `FieldSourceBinding.params` map. The `selector`
 *  picks a value out of the response with dot-path notation. */
export interface DataSource {
  id: string;
  name: string;
  type: SourceType;
  /** URL template, e.g. `https://api.example.com/quote/{ticker}`. For `mock`
   *  sources this is a key into the registered mock provider map. */
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
  /** Dot-path into the response JSON, e.g. `data.price`. */
  selector: string;
  /** How to interpret the selected value for downstream rendering. */
  outputType: "text" | "number" | "date";
  responseType?: "json" | "text";
  /** For `mock` sources only: a stable seed so deterministic jitter produces
   *  reproducible-ish values across reloads (for the demo). */
  mockSeed?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Rule — table-level event/condition/action. Handles "things outside the
// grid" (notify, set a cell from a side-effect). condition is evaluated with
// the same Hyperformula engine as formula fields; field-change is stateless
// (re-evaluated on each change, no edge memory) per design doc §5.
// ─────────────────────────────────────────────────────────────────────────────

export type RuleTriggerType = "field-change" | "schedule" | "row-create" | "manual";

export interface RuleTrigger {
  type: RuleTriggerType;
  /** `field-change` only: the field id whose value change arms this rule. */
  fieldId?: string;
  /** `schedule` only: a cron-ish string. Phase 1 only supports a simple
   *  `every <n> <unit>` form parsed minimally. */
  cron?: string;
}

/** One rule action. `value`/`payload`/`cells` are DSL expressions evaluated
 *  against the triggering record (same `$field` reference syntax). */
export type RuleAction =
  | { type: "notify"; message: string }
  | { type: "set-cell"; fieldId: string; value: string };

export interface Rule {
  id: string;
  name: string;
  tableId: string;
  enabled: boolean;
  trigger: RuleTrigger;
  /** Optional predicate (DSL expr). For `field-change`, evaluated against the
   *  triggering record at fire time. Omit = always fire. */
  condition?: string;
  actions: RuleAction[];
}
