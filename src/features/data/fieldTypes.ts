// FieldType display metadata for the multi-dimensional table.
//
// Every user-facing label is an i18n key resolved here. Tones are semantic
// (not raw Tailwind colours) so components can map them to Retaw design tokens
// in one place — keeping the warm-editorial palette (coral scarce, teal/amber
// for state) consistent across table cells, kanban cards, and tags.
import {
  Type,
  Hash,
  Tag,
  ListChecks,
  CheckSquare,
  AlignLeft,
  Image as ImageIcon,
  Calendar,
  Sigma,
  SquareSigma,
  Radio,
  Link2,
  type LucideIcon,
} from "lucide-react";
import type { FieldType } from "./types";

/** Semantic colour bucket. Each maps to a Retaw token in the cell renderer. */
export type Tone =
  | "muted"
  | "amber"
  | "teal"
  | "coral"
  | "error"
  | "fuchsia";

export interface FieldTypeMeta {
  labelKey: string;
  icon: LucideIcon;
}

export const FIELD_TYPE_META: Record<FieldType, FieldTypeMeta> = {
  text: { labelKey: "data.fieldType.text", icon: Type },
  number: { labelKey: "data.fieldType.number", icon: Hash },
  tag: { labelKey: "data.fieldType.tag", icon: Tag },
  select: { labelKey: "data.fieldType.select", icon: ListChecks },
  checkbox: { labelKey: "data.fieldType.checkbox", icon: CheckSquare },
  date: { labelKey: "data.fieldType.date", icon: Calendar },
  richtext: { labelKey: "data.fieldType.richtext", icon: AlignLeft },
  image: { labelKey: "data.fieldType.image", icon: ImageIcon },
  formula: { labelKey: "data.fieldType.formula", icon: Sigma },
  source: { labelKey: "data.fieldType.source", icon: Radio },
  relation: { labelKey: "data.fieldType.relation", icon: Link2 },
  rollup: { labelKey: "data.fieldType.rollup", icon: SquareSigma },
};

export const FIELD_TYPE_ORDER: FieldType[] = [
  "text",
  "number",
  "select",
  "tag",
  "checkbox",
  "date",
  "richtext",
  "image",
  "formula",
  "source",
  "relation",
  "rollup",
];

/** Deterministic accent for a free-form string (a tag value, a user id, …).
 *  The same input always maps to the same tone across reloads. The palette is
 *  the warm accents only, so colours stay on-brand regardless of theme. */
const ACCENT_TONES: Tone[] = ["teal", "amber", "fuchsia", "coral"];

export function getTone(id: string): Tone {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0;
  }
  return ACCENT_TONES[Math.abs(hash) % ACCENT_TONES.length];
}
