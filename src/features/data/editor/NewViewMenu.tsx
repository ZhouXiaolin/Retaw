// The ➕ menu in the table editor: lets the user create a new named view of a
// chosen type (grid / kanban / calendar / gallery). A small dropdown anchored
// to the ➕ button; dismisses on outside-pointerdown / Esc via the Popover host.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Table2, LayoutGrid, Calendar, Image as ImageIcon, Plus } from "lucide-react";
import { Popover } from "../../../components/Popover";
import { Field, TextInput } from "../../../components/form";
import type { ViewType } from "../types";

const VIEW_TYPES: { type: ViewType; icon: typeof Table2; labelKey: string }[] = [
  { type: "grid", icon: Table2, labelKey: "data.viewType.grid" },
  { type: "kanban", icon: LayoutGrid, labelKey: "data.viewType.kanban" },
  { type: "calendar", icon: Calendar, labelKey: "data.viewType.calendar" },
  { type: "gallery", icon: ImageIcon, labelKey: "data.viewType.gallery" },
];

export function NewViewMenu({
  open,
  onDismiss,
  onCreate,
}: {
  open: boolean;
  onDismiss: () => void;
  onCreate: (type: ViewType, name: string) => void;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<ViewType>("grid");
  const [name, setName] = useState("");

  return (
    <Popover open={open} onDismiss={onDismiss}>
      <span />
      {open && (
        <div className="absolute right-0 top-9 z-50 w-72 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4 shadow-[var(--shadow-elevated)]">
          <div className="mb-3 text-[13px] font-medium text-[var(--color-body-strong)]">
            {t("data.newViewTitle")}
          </div>
          <div className="mb-3 grid grid-cols-2 gap-2">
            {VIEW_TYPES.map(({ type, icon: Icon, labelKey }) => {
              const active = selected === type;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => setSelected(type)}
                  className={`flex flex-col items-center gap-1.5 rounded-[var(--radius-md)] border px-2 py-3 text-[12px] transition-colors ${
                    active
                      ? "border-[var(--color-primary)] bg-[var(--color-primary)]/5 text-[var(--color-primary)]"
                      : "border-[var(--color-hairline)] text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
                  }`}
                >
                  <Icon size={18} />
                  {t(labelKey)}
                </button>
              );
            })}
          </div>
          <Field label={t("data.colPopoverNameLabel")}>
            <TextInput
              value={name}
              onChange={setName}
              placeholder={t("data.newViewNameHint")}
            />
          </Field>
          <div className="mt-3 flex justify-end">
            <button
              type="button"
              onClick={() => {
                onCreate(selected, name.trim() || t(`data.viewType.${selected}`));
                setName("");
                setSelected("grid");
                onDismiss();
              }}
              className="inline-flex items-center gap-1.5 rounded-[var(--radius-md)] bg-[var(--color-primary)] px-3 py-1.5 text-[13px] font-medium text-[var(--color-on-primary)] hover:bg-[var(--color-primary-active)]"
            >
              <Plus size={14} /> {t("data.dialog.add")}
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}
