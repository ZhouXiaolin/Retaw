// Cover-tone abstraction — maps a (field, cell value) pair to a colour block
// style, so gallery cards and kanban cards share one rule set and stay
// consistent. The point of the abstraction: a view component never asks "is
// this the 盈亏 column?" — it hands the configured cover field + its derived
// value to `coverTone` and renders whatever comes back. Swap datasets (funds,
// futures, …) with zero component changes; just point `coverFieldId` at the
// right field.
//
// Colour rules:
//   • boolean field (checkbox, or a formula yielding true/false like 是否亏损):
//       true  → coral  (e.g. in loss)
//       false → teal   (e.g. in profit)
//   • number field:  >0 teal, <0 coral, 0 amber
//   • text/select/tag/…: stable hash tone via getTone (decorative, deterministic)
//   • null/empty value: muted neutral
import type { CellValue, FieldConfig } from "../types";
import { getTone, type Tone } from "../fieldTypes";

export interface CoverStyle {
  /** A Tailwind background class for the swatch (solid tint). */
  bg: string;
  /** A short label to show inside the swatch (the value, or 盈/亏 for boolean). */
  label: string;
  /** The raw tone, for edge bars / dots that need a non-bg token. */
  tone: Tone;
}

const BG_BY_TONE: Record<Tone, string> = {
  muted: "bg-[var(--color-surface-card)]",
  amber: "bg-[var(--color-accent-amber)]/25",
  teal: "bg-[var(--color-accent-teal)]/25",
  coral: "bg-[var(--color-primary)]/25",
  error: "bg-[var(--color-error)]/25",
  fuchsia: "bg-[var(--color-accent-fuchsia)]/25",
};

/** Resolve the cover swatch for one record's value of `field`. `field` may be
 *  undefined (no cover field configured and the table has no fields); returns
 *  a muted style in that case. */
export function coverTone(field: FieldConfig | undefined, value: CellValue): CoverStyle {
  // Empty value → neutral, regardless of field type.
  if (value === null || value === undefined || value === "") {
    return { bg: BG_BY_TONE.muted, label: "", tone: "muted" };
  }

  // Boolean-producing fields: checkbox, or a formula whose result is boolean.
  // (We can't statically know a formula's output type, so treat any boolean
  // cell value on a checkbox/formula field as semantic.)
  const isBooleanField = field?.type === "checkbox" || field?.type === "formula";
  if (isBooleanField && typeof value === "boolean") {
    return value
      ? { bg: BG_BY_TONE.coral, label: "亏", tone: "coral" }
      : { bg: BG_BY_TONE.teal, label: "盈", tone: "teal" };
  }

  // Number fields: sign-driven semantic colour.
  if (field?.type === "number" && typeof value === "number") {
    if (value > 0) return { bg: BG_BY_TONE.teal, label: String(value), tone: "teal" };
    if (value < 0) return { bg: BG_BY_TONE.coral, label: String(value), tone: "coral" };
    return { bg: BG_BY_TONE.amber, label: "0", tone: "amber" };
  }
  // A formula returning a number (e.g. 盈亏) — same sign rule.
  if (field?.type === "formula" && typeof value === "number") {
    if (value > 0) return { bg: BG_BY_TONE.teal, label: String(value), tone: "teal" };
    if (value < 0) return { bg: BG_BY_TONE.coral, label: String(value), tone: "coral" };
    return { bg: BG_BY_TONE.amber, label: "0", tone: "amber" };
  }

  // Everything else (text/select/tag/…): stable decorative hash tone.
  const str = Array.isArray(value) ? value.join(", ") : String(value);
  const tone = getTone(str);
  return { bg: BG_BY_TONE[tone], label: str, tone };
}

/** A solid 3px left-edge bar class for the given tone — used on kanban cards
 *  and gallery cards (alongside an image) to signal state without taking over
 *  the whole cover. */
export function coverEdgeBar(tone: Tone): string {
  const EDGE: Record<Tone, string> = {
    muted: "bg-[var(--color-muted-soft)]",
    amber: "bg-[var(--color-accent-amber)]",
    teal: "bg-[var(--color-accent-teal)]",
    coral: "bg-[var(--color-primary)]",
    error: "bg-[var(--color-error)]",
    fuchsia: "bg-[var(--color-accent-fuchsia)]",
  };
  return EDGE[tone];
}
