// Shared form/control primitives — the design-system vocabulary used across
// the Settings overlay (and available to any other surface). Pure presentation,
// no store coupling. Kept in one file so the vocabulary reads at a glance and
// stays small; promote a control to its own file only if it grows non-trivial
// logic.
import type { ReactNode } from "react";

/** A titled card grouping one or more fields. `fill` makes the group claim its
 *  parent's remaining height (flex-1 + min-h-0) and stretch its body — used by
 *  the Model section so its inner rail + detail panes own their own scroll
 *  instead of the body. Other groups stay content-height. */
export function FieldGroup({
  title,
  children,
  fill,
}: {
  title: string;
  children: ReactNode;
  fill?: boolean;
}) {
  return (
    <section
      className={`rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4 ${
        fill ? "flex min-h-0 flex-1 flex-col" : ""
      }`}
    >
      <p className="pb-3 text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
        {title}
      </p>
      <div className={`space-y-3 ${fill ? "flex min-h-0 flex-1 flex-col" : ""}`}>
        {children}
      </div>
    </section>
  );
}

/** A single horizontal row: label on the left, control(s) on the right. */
export function Row({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[13px] text-[var(--color-body)]">{label}</span>
      <div className="flex items-center">{children}</div>
    </div>
  );
}

/** A labelled field wrapper rendered as a real <label> so the wrapped control
 *  inherits its accessible name. `fill` makes the field claim its parent's
 *  remaining height as a column — used for the selected-models list so it, not
 *  the whole detail pane, is what scrolls when space is short. */
export function Field({
  label,
  hint,
  compact,
  fill,
  children,
}: {
  label: string;
  hint?: string;
  compact?: boolean;
  fill?: boolean;
  children: ReactNode;
}) {
  return (
    <label
      className={`min-h-0 ${
        fill
          ? "flex flex-1 flex-col space-y-1"
          : `block ${compact ? "space-y-0.5" : "space-y-1"}`
      }`}
    >
      <span
        className={`block text-[12px] font-medium text-[var(--color-body-strong)] ${
          fill ? "shrink-0" : ""
        }`}
      >
        {label}
      </span>
      {children}
      {hint && (
        <span className="block shrink-0 text-[11px] text-[var(--color-muted-soft)]">
          {hint}
        </span>
      )}
    </label>
  );
}

/** Standard text input. Always render inside <Field> (a real <label>) so the
 *  input inherits its accessible name from the wrapping label. */
export function TextInput({
  value,
  onChange,
  placeholder,
  type = "text",
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
}) {
  return (
    // TextInput is always rendered inside <Field>, a real <label>, so the
    // input inherits its accessible name from the wrapping label element.
    // react-doctor-disable-next-line control-has-associated-label
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="block w-full rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2.5 py-1.5 text-[13px] text-[var(--color-ink)] outline-none focus:border-[var(--color-primary)]"
    />
  );
}

/** Generic select bound to a string-union value. */
export function Select<T extends string>({
  value,
  onChange,
  options,
  disabled,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  disabled?: boolean;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
      disabled={disabled}
      className="block w-full rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2.5 py-1.5 text-[13px] text-[var(--color-ink)] outline-none focus:border-[var(--color-primary)] disabled:cursor-not-allowed disabled:text-[var(--color-muted)]"
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

/** A compact tab-style switch over a fixed set of string options. */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-0.5">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            className={`rounded-[var(--radius-xs)] px-2.5 py-1 text-[12px] transition-colors ${
              active
                ? "bg-[var(--color-surface-card)] text-[var(--color-ink)]"
                : "text-[var(--color-muted)] hover:text-[var(--color-ink)]"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** Accessible on/off switch (role=switch). */
export function Toggle({
  checked,
  onChange,
  "aria-label": ariaLabel,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  "aria-label"?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={() => onChange(!checked)}
      className={`relative h-[20px] w-[36px] rounded-full transition-colors ${
        checked ? "bg-[var(--color-primary)]" : "bg-[var(--color-hairline)]"
      }`}
    >
      <span
        className={`absolute left-[2px] top-[2px] h-[16px] w-[16px] rounded-full bg-white shadow-sm transition-transform ${
          checked ? "translate-x-[16px]" : "translate-x-0"
        }`}
      />
    </button>
  );
}

/** A read-only labelled value box. Mirrors the `text-input` token but
 *  non-interactive — for surfacing config values for inspection, not editing. */
export function ReadOnlyField({
  label,
  value,
  mono,
}: {
  label: string;
  value?: string | null;
  mono?: boolean;
}) {
  const display = value && value.length > 0 ? value : "—";
  return (
    <label className="block space-y-1">
      <span className="block text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
        {label}
      </span>
      <div
        className={`flex h-[40px] w-full items-center truncate rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-3 text-[13px] text-[var(--color-ink)] ${
          mono ? "font-mono" : ""
        }`}
        title={display}
      >
        {display}
      </div>
    </label>
  );
}

/** Centered "empty state" panel with a dashed border. */
export function Placeholder({ text }: { text: string }) {
  return (
    <div className="flex h-full min-h-[280px] items-center justify-center rounded-[var(--radius-lg)] border border-dashed border-[var(--color-hairline)] bg-[var(--color-surface-soft)] text-[14px] text-[var(--color-muted)]">
      {text}
    </div>
  );
}
