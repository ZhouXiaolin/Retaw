// Column type system for the multi-dimensional table (多维表格).
//
// A column's type decides both how its header reads (icon + label) and how each
// cell renders (text, date, a pill, a checkbox, a workflow stage). This file is
// the single source of truth for the type union, its icon/label metadata, and
// the small shared cell primitives (status pills, priority dots) that both the
// table editor and the calendar reuse.
import { useTranslation } from "react-i18next";
import {
  Type,
  Calendar,
  CircleDot,
  CheckSquare,
  Workflow,
  type LucideIcon,
} from "lucide-react";

/** The field types a column can be. Drives cell rendering + the header glyph.
 *
 *  - text          → free-form string
 *  - date          → ISO date (YYYY-MM-DD), rendered as a short locale date
 *  - single-select → one value from a fixed option set (`column.options`)
 *  - checkbox      → boolean
 *  - workflow      → a stage in todo/in-progress/done (the 流程 column) */
export type ColumnType = "text" | "date" | "single-select" | "checkbox" | "workflow";

export interface ColumnTypeMeta {
  /** i18n key fragment under `data.colType.*`. */
  labelKey: string;
  icon: LucideIcon;
}

/** Ordered list of types — the order the "+ column" picker surfaces them. */
export const COLUMN_TYPES: ColumnType[] = [
  "text",
  "date",
  "single-select",
  "checkbox",
  "workflow",
];

export const COLUMN_TYPE_META: Record<ColumnType, ColumnTypeMeta> = {
  text: { labelKey: "data.colType.text", icon: Type },
  date: { labelKey: "data.colType.date", icon: Calendar },
  "single-select": { labelKey: "data.colType.singleSelect", icon: CircleDot },
  checkbox: { labelKey: "data.colType.checkbox", icon: CheckSquare },
  workflow: { labelKey: "data.colType.workflow", icon: Workflow },
};

/** Workflow stages — the 流程 column's fixed value set. Ordered low→high so a
 *  progress-ish colour ramp reads naturally (teal → amber → coral primary).
 *  No new hues: stays inside the design-system trinity. */
export const WORKFLOW_STAGES = ["todo", "in-progress", "done"] as const;
export type WorkflowStage = (typeof WORKFLOW_STAGES)[number];

/** Workflow stage → colour class (bar/dot). Coral is reserved for the
 *  highest-pressure stage, matching the brand's "coral = emphasis" rule. */
export function workflowStageColor(stage: WorkflowStage): string {
  switch (stage) {
    case "done":
      return "bg-[var(--color-accent-teal)]";
    case "in-progress":
      return "bg-[var(--color-accent-amber)]";
    case "todo":
    default:
      return "bg-[var(--color-muted-soft)]";
  }
}

/** Priority colour dot — shared by the table editor and the calendar. Kept here
 *  (not in DataGrid) so deleting/replacing the grid view doesn't strand the
 *  calendar's import. Stays within the trinity: low=teal, medium=amber,
 *  high=coral primary. */
export type Priority = "low" | "medium" | "high";

export function PriorityDot({
  priority,
  withLabel,
}: {
  priority: Priority;
  withLabel?: boolean;
}) {
  const { t } = useTranslation();
  const color =
    priority === "high"
      ? "bg-[var(--color-primary)]"
      : priority === "medium"
        ? "bg-[var(--color-accent-amber)]"
        : "bg-[var(--color-accent-teal)]";
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-[var(--color-body)]">
      <span className={`h-2 w-2 shrink-0 rounded-full ${color}`} />
      {withLabel && <span>{t(`data.priority.${priority}`)}</span>}
    </span>
  );
}

/** A typed cell value. `null` = empty. Booleans only apply to checkbox columns;
 *  workflow stages only to workflow columns; the option id (string) to
 *  single-select columns. */
export type CellValue = string | boolean | null;

/** Render a workflow stage as a coloured pill (the 流程 cell). */
export function WorkflowPill({ stage }: { stage: WorkflowStage }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-[var(--color-surface-card)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--color-body-strong)]">
      <span className={`h-2 w-2 rounded-full ${workflowStageColor(stage)}`} />
      {t(`data.status.${stage}`)}
    </span>
  );
}

/** Convenience: the icon node for a column type, sized for a header. */
export function ColumnTypeIcon({ type, size = 13 }: { type: ColumnType; size?: number }) {
  const Icon = COLUMN_TYPE_META[type].icon;
  return <Icon size={size} />;
}
