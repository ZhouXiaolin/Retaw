// Multi-dimensional-table store (generic, multi-table, Airtable-style).
//
// Built on `zustand + immer + persist`. Each `Table` owns its own fields,
// records, and named views; the store is a flat `Record<tableId, Table>` plus
// an ordered list of ids and the current screen ("home" | "editor").
//
// Derived state (filtered/sorted/grouped view rows) is NEVER stored — it is
// computed on demand via the pure `computeGridView` helper. Only the tables,
// order, and current selection are persisted.
//
// Formula evaluation is layered on top: raw records hold manual + source
// values; `useDerivedRecords` overlays formula values via Hyperformula on each
// render. Source status (loading/error/fetchedAt) lives in an in-memory
// (non-persisted) slice so reloaded cells aren't blank.
//
// Backend seam (future): today persistence = localStorage via the `persist`
// middleware. When the real backend lands, swap ONLY the storage layer — supply
// a custom `StateStorage` (`getItem`/`setItem` calling axios) to `persist`. The
// actions stay pure-synchronous.
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { persist, createJSONStorage, type StateStorage } from "zustand/middleware";
import { produce } from "immer";
import { useMemo } from "react";
import type {
  CellValue,
  DataRecord,
  DataSource,
  FieldConfig,
  FieldType,
  FieldSourceBinding,
  ParamSource,
  RecordGroup,
  RollupThrough,
  Rule,
  RuleAction,
  Table,
  ViewDef,
  ViewType,
} from "./types";
import { seedTables } from "./seedData";
import { evaluateFormulas } from "./formula/engine";
import { evaluateRollups } from "./rollup/engine";

// --- factory: a fresh blank table (5 fields × 4 empty rows) -----------------

/** The default 5 fields a brand-new table starts with. Field ids are stable
 *  so seed data and tests can reference them. The first field (`title`, text)
 *  is the table's primary field — it renders as the structural first column and
 *  is excluded from `view.fieldOrder` (see docs/adr/0002-primary-field-per-table.md). */
export const DEFAULT_FIELDS: FieldConfig[] = [
  { id: "title", name: "名称", type: "text", width: 220 },
  { id: "status", name: "状态", type: "select", width: 120, options: ["进行中", "已完成", "未开始"] },
  { id: "owner", name: "负责人", type: "select", width: 120, options: [] },
  { id: "priority", name: "优先级", type: "tag", width: 110, options: ["高", "中", "低"] },
  { id: "date", name: "日期", type: "date", width: 130 },
];

/** The id of the primary field on every blank/new table (the first DEFAULT_FIELDS
 *  entry — a text field named 名称). Exported so callers can refer to it without
 *  hardcoding the string. */
export const DEFAULT_PRIMARY_FIELD_ID = DEFAULT_FIELDS[0].id;

/** The default grid view attached to every new table. The primary field is
 *  intentionally absent from `fieldOrder` — it renders as a standalone first
 *  column outside the drag region, so the order list describes data columns only. */
function defaultView(): ViewDef {
  return {
    id: `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: "表格",
    type: "grid",
    fieldOrder: DEFAULT_FIELDS.slice(1).map((f) => f.id),
    hiddenFields: [],
    sort: { field: null, direction: "asc" },
    groupField: null,
    rowHeight: "medium",
    editMode: false,
  };
}

/** Build a fresh table: 5 default fields, 4 empty records, one grid view. The
 *  first default field (`title`) is the primary field. */
function createBlankTable(name: string): Table {
  const view = defaultView();
  return {
    id: `tbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    createdAt: today(),
    fields: DEFAULT_FIELDS.map((f) => ({ ...f })),
    primaryFieldId: DEFAULT_PRIMARY_FIELD_ID,
    records: Array.from({ length: 4 }, () => ({ id: uid(), cells: {} })),
    views: [view],
    activeViewId: view.id,
  };
}

// --- store shape -----------------------------------------------------------

/** Per-cell fetch status for `source` fields. In-memory only (not persisted);
 *  the source engine writes here on each tick. Keys: `${recordId}/${fieldId}`. */
export interface SourceStatus {
  state: "idle" | "loading" | "ok" | "error";
  fetchedAt?: number;
  error?: string;
}

interface DataState {
  tables: Record<string, Table>;
  tableOrder: string[];
  activeTableId: string | null;
  /** "home" = table list; "editor" = editing the active table. */
  dataScreen: "home" | "editor";
  /** Non-persisted source fetch metadata, keyed `${recordId}/${fieldId}`. */
  sourceStatus: Record<string, SourceStatus>;
  /** Last-fired rule notifications (toast log), newest first. Non-persisted. */
  notifications: { id: string; message: string; tableId: string; at: number }[];

  // table CRUD
  createTable: (name?: string) => string; // creates + navigates to its editor
  deleteTable: (tableId: string) => void;
  renameTable: (tableId: string, name: string) => void;
  reorderTables: (from: number, to: number) => void;
  openTable: (tableId: string) => void;
  goHome: () => void;

  // field CRUD
  addField: (tableId: string, field: { id: string; name: string; type: FieldType; options?: string[]; formula?: string; source?: FieldSourceBinding; relation?: { foreignTableId: string }; rollup?: { through: RollupThrough; formula: string } }) => void;
  updateField: (tableId: string, fieldId: string, patch: Partial<Omit<FieldConfig, "id">>) => void;
  reorderFields: (tableId: string, from: number, to: number) => void;
  updateFieldWidth: (tableId: string, fieldId: string, width: number) => void;
  deleteField: (tableId: string, fieldId: string) => void;

  // record CRUD
  addRecord: (tableId: string) => void;
  /** Insert an empty record at `index` (clamped). Negative or past-end → append. */
  insertRecord: (tableId: string, index: number) => void;
  /** Insert a copy of `recordId` immediately after it. */
  duplicateRecord: (tableId: string, recordId: string) => void;
  updateCell: (tableId: string, recordId: string, fieldId: string, value: CellValue) => void;
  reorderRecords: (tableId: string, from: number, to: number) => void;
  deleteRecord: (tableId: string, recordId: string) => void;

  // named-view CRUD
  createView: (tableId: string, type: ViewType, name?: string) => string;
  deleteView: (tableId: string, viewId: string) => void;
  renameView: (tableId: string, viewId: string, name: string) => void;
  setActiveView: (tableId: string, viewId: string) => void;
  updateView: (tableId: string, viewId: string, patch: Partial<Omit<ViewDef, "id">>) => void;

  // field binding extension (formula + source + rollup) — non-breaking on addField
  addFieldFormula: (tableId: string, field: { id: string; name: string; formula: string }) => void;
  addFieldSource: (tableId: string, field: { id: string; name: string; source: FieldSourceBinding; outputType: "text" | "number" | "date" }) => void;
  addFieldRollup: (tableId: string, field: { id: string; name: string; through: RollupThrough; formula: string }) => void;

  // data source + rule CRUD
  addDataSource: (tableId: string, source: Omit<DataSource, "id">) => string;
  updateDataSource: (tableId: string, sourceId: string, patch: Partial<Omit<DataSource, "id">>) => void;
  deleteDataSource: (tableId: string, sourceId: string) => void;
  addRule: (tableId: string, rule: Omit<Rule, "id" | "tableId">) => string;
  updateRule: (tableId: string, ruleId: string, patch: Partial<Omit<Rule, "id" | "tableId">>) => void;
  deleteRule: (tableId: string, ruleId: string) => void;

  // source engine seam: called by the live-refresh engine to write a fetched
  // value + status. Bypasses the rule-change-detection intentionally (source
  // writes are not user edits) — rules that watch source fields fire via the
  // rule engine's own scheduling.
  setSourceValue: (tableId: string, recordId: string, fieldId: string, value: CellValue, status: SourceStatus) => void;
  getSourceStatus: (recordId: string, fieldId: string) => SourceStatus;

  // rule engine seam: run a rule's actions against a record.
  runRuleActions: (tableId: string, recordId: string, actions: RuleAction[]) => void;
  pushNotification: (tableId: string, message: string) => void;
  dismissNotification: (id: string) => void;
}

const seed = seedTables();

export const useDataStore = create<DataState>()(
  persist(
    (set) => ({
      tables: seed.tables,
      tableOrder: seed.tableOrder,
      activeTableId: null,
      dataScreen: "home",
      sourceStatus: {},
      notifications: [],

      // --- table CRUD ------------------------------------------------------
      createTable: (name) => {
        const table = createBlankTable(name || "未命名表格");
        set(
          produce((s: DataState) => {
            s.tables[table.id] = table;
            s.tableOrder.unshift(table.id);
            s.activeTableId = table.id;
            s.dataScreen = "editor";
          }),
        );
        return table.id;
      },

      deleteTable: (tableId) =>
        set(
          produce((s: DataState) => {
            delete s.tables[tableId];
            s.tableOrder = s.tableOrder.filter((id) => id !== tableId);
            if (s.activeTableId === tableId) {
              s.activeTableId = s.tableOrder[0] ?? null;
              if (!s.activeTableId) s.dataScreen = "home";
            }
          }),
        ),

      renameTable: (tableId, name) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (t) t.name = name;
          }),
        ),

      reorderTables: (from, to) =>
        set(
          produce((s: DataState) => {
            const [removed] = s.tableOrder.splice(from, 1);
            if (removed) s.tableOrder.splice(to, 0, removed);
          }),
        ),

      openTable: (tableId) =>
        set(
          produce((s: DataState) => {
            if (s.tables[tableId]) {
              s.activeTableId = tableId;
              s.dataScreen = "editor";
            }
          }),
        ),

      goHome: () => set({ dataScreen: "home", activeTableId: null }),

      // --- field CRUD ------------------------------------------------------
      addField: (tableId, field) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            if (t.fields.some((f) => f.id === field.id)) return;
            t.fields.push({
              id: field.id,
              name: field.name,
              type: field.type,
              options: field.options,
              formula: field.formula,
              source: field.source,
              relation: field.relation,
              rollup: field.rollup,
              width: 150,
            });
            // Append to every view's field order so it shows up.
            for (const v of t.views) v.fieldOrder.push(field.id);
          }),
        ),

      updateField: (tableId, fieldId, patch) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            const field = t.fields.find((f) => f.id === fieldId);
            if (!field) return;
            Object.assign(field, patch);
          }),
        ),

      reorderFields: (tableId, from, to) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            // Reorder in every view's fieldOrder (kept in lockstep) so the
            // change is consistent regardless of which view is active.
            for (const v of t.views) {
              if (from < 0 || from >= v.fieldOrder.length) continue;
              const [removed] = v.fieldOrder.splice(from, 1);
              v.fieldOrder.splice(Math.min(to, v.fieldOrder.length), 0, removed);
            }
          }),
        ),

      updateFieldWidth: (tableId, fieldId, width) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            const field = t.fields.find((f) => f.id === fieldId);
            if (field) field.width = Math.max(80, Math.round(width));
          }),
        ),

      deleteField: (tableId, fieldId) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            // The primary field is the table's identity and can never be
            // deleted. Silently refuse (no throw) so callers don't special-case it.
            if (fieldId === t.primaryFieldId) return;
            t.fields = t.fields.filter((f) => f.id !== fieldId);
            for (const r of t.records) delete r.cells[fieldId];
            for (const v of t.views) {
              v.fieldOrder = v.fieldOrder.filter((id) => id !== fieldId);
              v.hiddenFields = v.hiddenFields.filter((id) => id !== fieldId);
              if (v.sort?.field === fieldId) v.sort = { field: null, direction: "asc" };
              if (v.filter?.field === fieldId) v.filter = undefined;
              if (v.groupField === fieldId) v.groupField = null;
              if (v.dateField === fieldId) v.dateField = null;
            }
          }),
        ),

      // --- record CRUD -----------------------------------------------------
      addRecord: (tableId) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (t) t.records.push({ id: uid(), cells: {} });
          }),
        ),

      insertRecord: (tableId, index) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            const at =
              index < 0 || index > t.records.length ? t.records.length : index;
            t.records.splice(at, 0, { id: uid(), cells: {} });
          }),
        ),

      duplicateRecord: (tableId, recordId) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            const i = t.records.findIndex((r) => r.id === recordId);
            if (i === -1) return;
            // Shallow-copy the cells map (CellValue primitives / arrays) so the
            // duplicate is independent; ids are fresh.
            t.records.splice(i + 1, 0, {
              id: uid(),
              cells: { ...t.records[i].cells },
            });
          }),
        ),

      updateCell: (tableId, recordId, fieldId, value) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            const r = t.records.find((rec) => rec.id === recordId);
            if (!r) return;
            // Normalize empty → null so cells stay consistent.
            r.cells[fieldId] = value === "" ? null : value;
          }),
        ),

      reorderRecords: (tableId, from, to) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            const [removed] = t.records.splice(from, 1);
            if (removed) t.records.splice(Math.min(to, t.records.length), 0, removed);
          }),
        ),

      deleteRecord: (tableId, recordId) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (t) t.records = t.records.filter((r) => r.id !== recordId);
          }),
        ),

      // --- named-view CRUD -------------------------------------------------
      createView: (tableId, type, name) => {
        const id = `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            const view: ViewDef = {
              id,
              name: name ?? type,
              type,
              // The primary field renders as a standalone first column outside
              // the drag region, so fieldOrder lists data columns only.
              fieldOrder: t.fields.filter((f) => f.id !== t.primaryFieldId).map((f) => f.id),
              hiddenFields: [],
              sort: { field: null, direction: "asc" },
              rowHeight: "medium",
              editMode: false,
            };
            // Anchor calendar/gallery on a sensible default field.
            const firstDate = t.fields.find((f) => f.type === "date");
            if (type === "calendar") view.dateField = firstDate?.id ?? t.fields[0]?.id ?? null;
            if (type === "kanban") {
              const grouping = t.fields.find((f) => f.type === "select" || f.type === "tag");
              view.groupField = grouping?.id ?? null;
            }
            t.views.push(view);
            t.activeViewId = id;
          }),
        );
        return id;
      },

      deleteView: (tableId, viewId) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            if (t.views.length <= 1) return; // never delete the last view
            t.views = t.views.filter((v) => v.id !== viewId);
            if (t.activeViewId === viewId) t.activeViewId = t.views[0].id;
          }),
        ),

      renameView: (tableId, viewId, name) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            const v = t?.views.find((vv) => vv.id === viewId);
            if (v) v.name = name;
          }),
        ),

      setActiveView: (tableId, viewId) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (t && t.views.some((v) => v.id === viewId)) t.activeViewId = viewId;
          }),
        ),

      updateView: (tableId, viewId, patch) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            const v = t?.views.find((vv) => vv.id === viewId);
            if (v) Object.assign(v, patch);
          }),
        ),

      // --- field binding extensions (formula + source) ---------------------
      addFieldFormula: (tableId, field) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            if (t.fields.some((f) => f.id === field.id)) return;
            t.fields.push({
              id: field.id,
              name: field.name,
              type: "formula",
              formula: field.formula,
              width: 150,
            });
            for (const v of t.views) v.fieldOrder.push(field.id);
          }),
        ),

      addFieldSource: (tableId, field) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            if (t.fields.some((f) => f.id === field.id)) return;
            t.fields.push({
              id: field.id,
              name: field.name,
              type: "source",
              source: field.source,
              width: 150,
            });
            void field.outputType; // reserved for future typed source fields
            for (const v of t.views) v.fieldOrder.push(field.id);
          }),
        ),

      addFieldRollup: (tableId, field) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            if (t.fields.some((f) => f.id === field.id)) return;
            t.fields.push({
              id: field.id,
              name: field.name,
              type: "rollup",
              rollup: { through: field.through, formula: field.formula },
              width: 150,
            });
            for (const v of t.views) v.fieldOrder.push(field.id);
          }),
        ),

      // --- data source + rule CRUD -----------------------------------------
      addDataSource: (tableId, source) => {
        const id = `ds-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            if (!t.dataSources) t.dataSources = [];
            t.dataSources.push({ ...source, id });
          }),
        );
        return id;
      },

      updateDataSource: (tableId, sourceId, patch) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            const ds = t?.dataSources?.find((d) => d.id === sourceId);
            if (ds) Object.assign(ds, patch);
          }),
        ),

      deleteDataSource: (tableId, sourceId) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t?.dataSources) return;
            t.dataSources = t.dataSources.filter((d) => d.id !== sourceId);
          }),
        ),

      addRule: (tableId, rule) => {
        const id = `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t) return;
            if (!t.rules) t.rules = [];
            t.rules.push({ ...rule, id, tableId });
          }),
        );
        return id;
      },

      updateRule: (tableId, ruleId, patch) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            const r = t?.rules?.find((rr) => rr.id === ruleId);
            if (r) Object.assign(r, patch);
          }),
        ),

      deleteRule: (tableId, ruleId) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            if (!t?.rules) return;
            t.rules = t.rules.filter((r) => r.id !== ruleId);
          }),
        ),

      // --- source + rule engine seams --------------------------------------
      setSourceValue: (tableId, recordId, fieldId, value, status) =>
        set(
          produce((s: DataState) => {
            const t = s.tables[tableId];
            const r = t?.records.find((rec) => rec.id === recordId);
            if (!r) return;
            r.cells[fieldId] = value === "" ? null : value;
            s.sourceStatus[`${recordId}/${fieldId}`] = status;
          }),
        ),

      getSourceStatus: (recordId: string, fieldId: string): SourceStatus =>
        useDataStore.getState().sourceStatus[`${recordId}/${fieldId}`] ?? { state: "idle" },

      runRuleActions: (tableId: string, recordId: string, actions: RuleAction[]) => {
        // Evaluate DSL expressions in actions against the triggering record.
        const table = useDataStore.getState().tables[tableId];
        if (!table) return;
        const record = table.records.find((r) => r.id === recordId);
        if (!record) return;
        for (const action of actions) {
          if (action.type === "notify") {
            useDataStore.getState().pushNotification(tableId, action.message);
          } else if (action.type === "set-cell") {
            // value is a DSL expr; for now support literal numbers/strings.
            const v = resolveActionValue(action.value, record, table);
            useDataStore.getState().updateCell(tableId, recordId, action.fieldId, v);
          }
        }
      },

      pushNotification: (tableId: string, message: string) =>
        set(
          produce((s: DataState) => {
            s.notifications.unshift({
              id: `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
              message,
              tableId,
              at: Date.now(),
            });
            // Keep the toast log bounded.
            if (s.notifications.length > 50) s.notifications.length = 50;
          }),
        ),

      dismissNotification: (id: string) =>
        set(
          produce((s: DataState) => {
            s.notifications = s.notifications.filter((n) => n.id !== id);
          }),
        ),
    }),
    {
      // Bumped v5 → v6 for issue #11: 股票持仓's 成本/持仓 became rollup fields
      // reverse-looking-up a new 交易流水 detail table (the full cross-table
      // demo), and the临时 关联任务数 rollup / 关联持仓 relation were removed. The
      // schema is backward-compatible, but a persisted v5 blob would shadow the
      // restructured seed (dead number constants where rollups now live, missing
      // 交易流水), so we drop it and let seed rebuild.
      name: "retaw-data-store-v6",
      // `window.localStorage` is the production target, but some embed/test
      // environments expose a `localStorage` whose methods are missing. Fall
      // back to an in-memory shim so the store never throws on persist.
      storage: createJSONStorage(safeLocalStorage),
      // Persist only source-of-truth state. The derived view is recomputed.
      partialize: (s) => ({
        tables: s.tables,
        tableOrder: s.tableOrder,
        // Do not persist navigation so the app always opens on the home screen.
      }),
    },
  ),
);

// --- pure helpers (module-level; the axios seam never touches these) -------

/** Returns a `StateStorage` backed by `window.localStorage` when it works,
 *  otherwise an in-memory shim. The shim is module-level so a single fallback
 *  instance survives for the store's lifetime within a session. */
function safeLocalStorage(): StateStorage {
  const ls =
    typeof globalThis !== "undefined"
      ? (globalThis as { localStorage?: Storage }).localStorage
      : undefined;
  if (ls && typeof ls.setItem === "function") return ls;
  return memStorage;
}

const memStorage: StateStorage = {
  getItem: (name) => memStorageMap.get(name) ?? null,
  setItem: (name, value) => void memStorageMap.set(name, value),
  removeItem: (name) => void memStorageMap.delete(name),
};
const memStorageMap = new Map<string, string>();

/** Short unique id. */
export function uid(): string {
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** `YYYY-MM-DD` for today (local time). */
export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

/** Parse `YYYY-MM-DD` to a local-midnight timestamp, or `null` if invalid. */
export function parseDate(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const [, y, mo, d] = m;
  const n = new Date(Number(y), Number(mo) - 1, Number(d)).getTime();
  return Number.isNaN(n) ? null : n;
}

/** Compare two cell values for sorting. Missing/empty sort last (+Infinity
 *  for numbers, "" for strings — both treated as greater-than). Returns a
 *  number usable by `Array.sort`. */
function compareValues(a: CellValue, b: CellValue, type: FieldType): number {
  // formula/source cells produce numbers/dates/strings depending on their
  // binding; compare by the *value's* runtime type, not the field type, so a
  // numeric formula sorts numerically.
  if (type === "number" || type === "formula" || type === "source") {
    // Numeric comparison when both look numeric; otherwise fall through to
    // lexicographic (covers text-returning formulas/sources).
    const na = typeof a === "number" ? a : Number(a);
    const nb = typeof b === "number" ? b : Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      return na - nb;
    }
    return String(a ?? "").localeCompare(String(b ?? ""));
  }
  if (type === "checkbox") {
    return (a ? 1 : 0) - (b ? 1 : 0);
  }
  if (type === "date") {
    const va = parseDate(typeof a === "string" ? a : null) ?? Number.POSITIVE_INFINITY;
    const vb = parseDate(typeof b === "string" ? b : null) ?? Number.POSITIVE_INFINITY;
    return va - vb;
  }
  // text / select / tag / richtext / image → lexicographic.
  return String(a ?? "").localeCompare(String(b ?? ""));
}

/** Filter a record list by a single-field equality (the view's `filter`). Pure. */
export function filterRecords(
  records: DataRecord[],
  filter: { field: string | null; value: CellValue } | undefined,
): DataRecord[] {
  if (!filter || !filter.field || filter.value === null) return records;
  const { field, value } = filter;
  return records.filter((r) => r.cells[field] === value);
}

/** Sort a record list by a field. Pure. Missing/empty values always sort
 *  last, regardless of direction (matches the original dataset's contract). */
export function sortRecords(
  records: DataRecord[],
  fields: FieldConfig[],
  sort: { field: string | null; direction: "asc" | "desc" } | undefined,
): DataRecord[] {
  if (!sort || !sort.field) return records;
  const field = fields.find((f) => f.id === sort.field);
  if (!field) return records;
  const dir = sort.direction === "asc" ? 1 : -1;
  const isEmpty = (v: CellValue) => v === null || v === undefined || v === "";
  return [...records].sort((a, b) => {
    const va = a.cells[sort.field!];
    const vb = b.cells[sort.field!];
    const ea = isEmpty(va);
    const eb = isEmpty(vb);
    if (ea && eb) return 0;
    if (ea) return 1; // empty always last
    if (eb) return -1;
    return compareValues(va, vb, field.type) * dir;
  });
}

/** Group a record list by a field's value (select/tag/text/checkbox). Returns
 *  buckets ordered by the field's `options` when available, then any stragglers
 *  (values outside the option list), then an "empty" bucket for blanks. Pure. */
export function groupRecords(
  records: DataRecord[],
  field: FieldConfig | undefined,
): RecordGroup[] {
  if (!field) return [{ id: "all", name: "全部", records }];
  const options = field.options ?? [];
  const buckets = new Map<string, DataRecord[]>();
  for (const opt of options) buckets.set(opt, []);
  let empty: DataRecord[] = [];
  for (const r of records) {
    const v = r.cells[field.id];
    if (v === null || v === undefined || v === "") {
      empty.push(r);
      continue;
    }
    const key = String(v);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(r);
  }
  const groups: RecordGroup[] = [];
  for (const opt of options) {
    const list = buckets.get(opt) ?? [];
    if (list.length) groups.push({ id: opt, name: opt, records: list });
  }
  // Stragglers: values present in records but not in `options`.
  for (const [key, list] of buckets) {
    if (options.includes(key)) continue;
    if (list.length) groups.push({ id: key, name: key, records: list });
  }
  if (empty.length) {
    groups.push({ id: "__empty__", name: "空", records: empty });
  }
  return groups;
}

/** The single source of truth for what a view renders: filter → sort → group,
 *  in that order. Pure; call from a selector so components stay in sync without
 *  cached derived state. Pass `derived` to overlay formula values on the raw
 *  records (formula cells are never persisted; they're recomputed each render). */
export function computeGridView(
  table: Table,
  view: ViewDef,
  derived?: Map<string, DataRecord>,
): RecordGroup[] {
  const base = derived
    ? table.records.map((r) => derived.get(r.id) ?? r)
    : table.records;
  let records = filterRecords(base, view.filter);
  records = sortRecords(records, table.fields, view.sort);
  if (view.groupField) {
    const field = table.fields.find((f) => f.id === view.groupField);
    return groupRecords(records, field);
  }
  return [{ id: "all", name: "全部", records }];
}

/** Compute the derived cell overlay for one table: rollup values (layer 1)
 *  then formula values fed those as scalar inputs (layer 2), merged per record.
 *  Pure — shared by the render-time `useDerivedRecords` hook and the exporter's
 *  `resolveRecords` so the two never drift (CONTEXT.md §反应式计算模型).
 *
 *  `rollupTables` must contain at least the master table plus every detail
 *  table a rollup field reverse-looks-up; pass the whole `tables` map when you
 *  have it (exporter) or a focused subset (the hook, for dependency tracking). */
export function computeDerivedMap(
  table: Table,
  rollupTables: Record<string, Table>,
): Map<string, DataRecord> {
  const hasFormulas = table.fields.some((f) => f.type === "formula" && f.formula);
  const hasRollups = table.fields.some((f) => f.type === "rollup");
  const out = new Map<string, DataRecord>();
  if (!hasFormulas && !hasRollups) return out;

  // Layer 1 — rollup. Empty map when there are no rollup fields.
  const { rollupValues } = hasRollups ? evaluateRollups(rollupTables, table.id) : { rollupValues: {} };
  // Layer 2 — formula, with rollup values fed in as scalar inputs so a
  // formula can reference a rollup column (the rollup → formula bridge).
  const { formulaValues } = hasFormulas
    ? evaluateFormulas(table, rollupValues)
    : { formulaValues: {} };

  for (const rec of table.records) {
    const rv = rollupValues[rec.id];
    const fv = formulaValues[rec.id];
    if (!rv && !fv) continue;
    out.set(rec.id, { id: rec.id, cells: { ...rec.cells, ...rv, ...fv } });
  }
  return out;
}

/** Compute derived records: raw records with derived cell values overlaid.
 *
 *  Two derived layers run here, in order (CONTEXT.md §反应式计算模型):
 *    1. ROLLUP — cross-table reverse-lookup aggregation. Runs first because a
 *       same-table formula may reference a rollup column (the bridge forming
 *       the rollup → formula derived chain).
 *    2. FORMULA — same-record Hyperformula evaluation, fed the rollup values
 *       as scalar inputs so `{rollup列}` resolves inside a formula.
 *
 *  Both results merge into one map keyed by record id for O(1) overlay. Source
 *  values are already in the raw cells (the source engine writes them), so
 *  they need no re-evaluation here.
 *
 *  Dependency tracking leans on React referential equality: the rollup memo
 *  depends ONLY on the *detail* table object references the rollup fields name
 *  via `through` (not the whole table map). A 现价 source tick on the master
 *  table mutates the master object — which `table` already keys the memo on —
 *  but does NOT change the detail tables' references, so rollup recomputes
 *  only when a detail record actually changes (see ADR 0004 §后果). */
export function useDerivedRecords(tableId: string | null): Map<string, DataRecord> {
  const table = useDataStore((s) => (tableId ? s.tables[tableId] : undefined));
  // Select ONLY the detail tables this table's rollup fields reverse-look-up,
  // not the entire table map. The memo below depends on these object refs, so
  // a change to an unrelated table (or a 现价 tick on the master) doesn't bump
  // them and doesn't re-trigger rollup. `useShallow` keeps the array reference
  // stable across renders unless one of the detail-table identities actually
  // changes — without it the selector returns a fresh array every render.
  const detailTables = useDataStore(
    useShallow((s) => {
      if (!tableId) return [] as Table[];
      const t = s.tables[tableId];
      if (!t) return [] as Table[];
      const ids = new Set<string>();
      for (const f of t.fields) {
        if (f.type === "rollup" && f.rollup) ids.add(f.rollup.through.tableId);
      }
      const out: Table[] = [];
      for (const id of ids) {
        const dt = s.tables[id];
        if (dt) out.push(dt);
      }
      return out;
    }),
  );
  return useMemo(() => {
    if (!table) return new Map();
    // Build the minimal table map the rollup engine needs (master + its detail
    // tables). Using the focused `detailTables` here keeps recompute tied to
    // the detail objects' identities, not the whole store.
    const rollupTables: Record<string, Table> = { [table.id]: table };
    for (const dt of detailTables) rollupTables[dt.id] = dt;
    return computeDerivedMap(table, rollupTables);
  }, [table, detailTables]);
}

/** Convenience selector: the active table's computed view rows, memoised on
 *  the inputs that affect it. Overlays formula values before filtering/sorting. */
export function useGridView(tableId: string | null): RecordGroup[] {
  const table = useDataStore((s) => (tableId ? s.tables[tableId] : undefined));
  const activeView = table?.views.find((v) => v.id === table.activeViewId);
  const derived = useDerivedRecords(tableId);
  return useMemo(
    () => (table && activeView ? computeGridView(table, activeView, derived) : []),
    [table, activeView, derived],
  );
}

/** Test helper: reset to seed state and clear persisted localStorage. Zustand
 *  stores are module singletons, so tests must call this in `beforeEach`. */
export function resetDataStore(): void {
  const fresh = seedTables();
  useDataStore.setState({
    tables: fresh.tables,
    tableOrder: fresh.tableOrder,
    activeTableId: null,
    dataScreen: "home",
    sourceStatus: {},
    notifications: [],
  });
  // Clear both stale keys so a downgrade/upgrade never loads incompatible state.
  safeLocalStorage().removeItem("retaw-data-store-v1");
  safeLocalStorage().removeItem("retaw-data-store-v2");
  safeLocalStorage().removeItem("retaw-data-store-v3");
  safeLocalStorage().removeItem("retaw-data-store-v4");
  safeLocalStorage().removeItem("retaw-data-store-v5");
}

/** Resolve a rule action's value expression against a record. Phase 1 supports:
 *  - a `{field}` reference (the sibling cell value)
 *  - a numeric/string literal
 *  Future: full DSL eval via the formula engine. */
function resolveActionValue(
  expr: string,
  record: DataRecord,
  table: Table,
): CellValue {
  const trimmed = expr.trim();
  const refMatch = /^\{([^{}]+)\}$/.exec(trimmed);
  if (refMatch) {
    const name = refMatch[1].trim();
    const field =
      table.fields.find((f) => f.name === name) ?? table.fields.find((f) => f.id === name);
    if (field) return record.cells[field.id] ?? null;
    return null;
  }
  // numeric literal
  const num = Number(trimmed);
  if (!Number.isNaN(num) && trimmed !== "") return num;
  return trimmed;
}

/** Subscribe to a single cell's source status. Returns the current status and
 *  re-renders when it changes. Used by CellRenderer to show loading/error. */
/** Stable sentinel for the idle status. `useSyncExternalStore` compares
 *  snapshots with `Object.is`, so returning a fresh `{ state: "idle" }` from
 *  the selector on every call (when a cell has no status yet) yields a new
 *  object each render → "getSnapshot should be cached" → infinite re-render
 *  loop. A module-level constant keeps the snapshot referentially stable. */
const IDLE_STATUS: SourceStatus = { state: "idle" };

export function useSourceStatus(recordId: string, fieldId: string): SourceStatus {
  const key = `${recordId}/${fieldId}`;
  return useDataStore((s) => s.sourceStatus[key] ?? IDLE_STATUS);
}

/** Helper used by the source engine: read the raw record value for a field
 *  (used as the param source). Exported so the engine stays decoupled. */
export function getParamValue(record: DataRecord, param: ParamSource): string | null {
  if (param.from === "literal") return param.value;
  const v = record.cells[param.fieldId];
  if (v === null || v === undefined) return null;
  return String(v);
}

/** Resolve a relation cell's display value: look up the referenced recordId in
 *  the foreign table and return that record's *primary field* value. Returns
 *  `null` when the cell is empty, the foreign table is missing, the record was
 *  deleted (a dangling reference), or the foreign table has no primary field —
 *  so the renderer can uniformly show a `—` placeholder without crashing.
 *
 *  Pure: takes the table map directly so it's testable without a store. The
 *  relation cell stores a bare recordId pointer, not a data copy (see
 *  CONTEXT.md §关联字段 / §设计准则). */
export function resolveRelationDisplay(
  tables: Record<string, Table>,
  foreignTableId: string | undefined,
  recordId: CellValue,
): CellValue {
  if (recordId === null || recordId === undefined || recordId === "") return null;
  const foreign = tables[foreignTableId ?? ""];
  if (!foreign) return null;
  const rec = foreign.records.find((r) => r.id === String(recordId));
  if (!rec) return null; // dangling reference
  return rec.cells[foreign.primaryFieldId] ?? null;
}

