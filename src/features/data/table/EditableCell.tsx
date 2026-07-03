// Inline-editable cell. Click to edit; Enter / blur commits, Esc reverts.
// Two modes: plain text and date (native `<input type=date>` — the warm-token
// input style; a full react-day-picker popover can replace this later without
// changing the commit contract). Replaces pxcharts' EditableCell.
import { useEffect, useRef, useState } from "react";

export function EditableCell({
  value,
  onSave,
  type = "text",
  className = "",
  placeholder,
}: {
  value: string;
  onSave: (value: string) => void;
  type?: "text" | "date";
  className?: string;
  placeholder?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  const commit = () => {
    setEditing(false);
    if (draft !== value) onSave(draft);
  };
  const cancel = () => {
    setDraft(value);
    setEditing(false);
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        type={type}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") cancel();
        }}
        className={`block w-full rounded-[var(--radius-sm)] border border-[var(--color-primary)] bg-[var(--color-canvas)] px-2 py-1 text-[13px] text-[var(--color-ink)] outline-none ${className}`}
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        setDraft(value);
        setEditing(true);
      }}
      className={`block w-full truncate rounded-[var(--radius-sm)] px-2 py-1 text-left text-[13px] text-[var(--color-ink)] hover:bg-[var(--color-surface-card)] ${className}`}
      title={value || placeholder}
    >
      {value || <span className="text-[var(--color-muted-soft)]">{placeholder}</span>}
    </button>
  );
}
