// Inline popover for editing an existing field's name, type and options, or
// deleting it. Triggered by right-clicking (or clicking) a field header in the
// grid. Mirrors the Airtable "customize field" affordance. The popover host
// handles dismiss-on-outside-pointerdown; this file owns the form + the store
// writes.
//
// Supports the derived field types:
//   • formula — a DSL expression input (`{现价} - {买入价}`).
//   • source  — a binding to a DataSource (pick source, param field, interval).
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Popover } from "../../../components/Popover";
import { Field, TextInput, Select } from "../../../components/form";
import { useDataStore } from "../store";
import type { FieldConfig, FieldType, FieldSourceBinding } from "../types";
import { PrimaryButton, SecondaryButton } from "../ui/Dialog";

export function FieldConfigPopover({
  field,
  tableId,
  onClose,
}: {
  field: FieldConfig | null;
  tableId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const updateField = useDataStore((s) => s.updateField);
  const deleteField = useDataStore((s) => s.deleteField);
  const table = useDataStore((s) => s.tables[tableId]);
  const dataSources = table?.dataSources ?? [];
  /** All tables — relation fields pick a foreign target from these (excluding
   *  self: a table linking to itself is the rollup's job, not the demo scope). */
  const tables = useDataStore((s) => s.tables);
  const otherTables = Object.values(tables).filter((t) => t.id !== tableId);

  const open = Boolean(field);
  // Local draft so edits don't mutate the store on every keystroke.
  const [name, setName] = useState("");
  const [type, setType] = useState<FieldType>("text");
  const [options, setOptions] = useState("");
  const [formula, setFormula] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [paramFieldId, setParamFieldId] = useState("");
  const [everyMs, setEveryMs] = useState(5000);
  const [foreignTableId, setForeignTableId] = useState("");

  // Seed the draft whenever a different field is opened.
  useEffect(() => {
    if (!field) return;
    setName(field.name);
    setType(field.type);
    setOptions((field.options ?? []).join(", "));
    setFormula(field.formula ?? "");
    setSourceId(field.source?.sourceId ?? dataSources[0]?.id ?? "");
    // First param that comes from a field → grab its fieldId.
    const firstFieldParam = field.source
      ? Object.values(field.source.params).find((p) => p.from === "field")
      : undefined;
    setParamFieldId(firstFieldParam && firstFieldParam.from === "field" ? firstFieldParam.fieldId : table?.fields.find((f) => f.id !== field.id)?.id ?? "");
    setEveryMs(field.source?.everyMs ?? 5000);
    setForeignTableId(field.relation?.foreignTableId ?? otherTables[0]?.id ?? "");
  }, [field, dataSources, table, otherTables]);

  const needsOptions = type === "select" || type === "tag";
  const needsFormula = type === "formula";
  const needsSource = type === "source";
  const needsRelation = type === "relation";
  const nameChanged = field ? name.trim() !== field.name : false;
  const typeChanged = field ? type !== field.type : false;
  const optsChanged = field
    ? options.split(/[,\n]/).map((s) => s.trim()).filter(Boolean).join(", ") !==
      (field.options ?? []).join(", ")
    : false;
  const formulaChanged = field ? formula !== (field.formula ?? "") : false;
  const sourceChanged = field
    ? sourceId !== (field.source?.sourceId ?? "") ||
      paramFieldId !== (Object.values(field.source?.params ?? {}).find((p) => p.from === "field") as { fieldId?: string } | undefined)?.fieldId ||
      everyMs !== (field.source?.everyMs ?? 5000)
    : false;
  const relationChanged = field ? foreignTableId !== (field.relation?.foreignTableId ?? "") : false;
  const dirty = nameChanged || typeChanged || optsChanged || formulaChanged || sourceChanged || relationChanged;

  const apply = () => {
    if (!field || !name.trim()) return;
    const patch: Partial<Omit<FieldConfig, "id">> = {
      name: name.trim(),
      type,
      options: needsOptions
        ? options.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)
        : undefined,
      formula: needsFormula ? formula : undefined,
      source: undefined,
      relation: needsRelation && foreignTableId ? { foreignTableId } : undefined,
    };
    if (needsSource && sourceId && paramFieldId) {
      const binding: FieldSourceBinding = {
        sourceId,
        params: { ticker: { from: "field", fieldId: paramFieldId } },
        everyMs,
      };
      patch.source = binding;
    }
    updateField(tableId, field.id, patch);
    onClose();
  };

  return (
    <Popover open={open} onDismiss={onClose}>
      <span />
      {open && field && (
        <div className="fixed inset-0 z-40 flex items-start justify-center bg-[var(--color-scrim)]/40 pt-[12vh]" onClick={onClose}>
          <div
            className="w-[min(460px,94vw)] rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-5 shadow-[var(--shadow-elevated)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 text-[13px] font-medium text-[var(--color-body-strong)]">
              {t("data.colPopoverTitle")}
            </div>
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
                  ]}
                />
              </Field>
              {needsOptions && (
                <Field label={t("data.dialog.fieldOptions")} hint={t("data.dialog.fieldOptionsHint")}>
                  <TextInput value={options} onChange={setOptions} placeholder={t("data.dialog.fieldOptionsHint")} />
                </Field>
              )}
              {needsFormula && (
                <Field label={t("data.formulaLabel")} hint={t("data.formulaHint")}>
                  <TextInput value={formula} onChange={setFormula} placeholder="({现价} - {买入价}) * {持仓}" />
                </Field>
              )}
              {needsSource && (
                <>
                  <Field label={t("data.sourceLabel")}>
                    <Select
                      value={sourceId}
                      onChange={setSourceId}
                      options={dataSources.map((ds) => ({ value: ds.id, label: ds.name }))}
                    />
                  </Field>
                  <Field label={t("data.sourceParamField")} hint={t("data.sourceParamFieldHint")}>
                    <Select
                      value={paramFieldId}
                      onChange={setParamFieldId}
                      options={table?.fields.filter((f) => f.id !== field.id).map((f) => ({ value: f.id, label: f.name })) ?? []}
                    />
                  </Field>
                  <Field label={t("data.sourceIntervalLabel")} hint={t("data.sourceIntervalHint")}>
                    <TextInput
                      value={String(everyMs)}
                      onChange={(v) => setEveryMs(Number(v) || 5000)}
                    />
                  </Field>
                </>
              )}
              {needsRelation && (
                <Field label={t("data.relationTargetTable")} hint={t("data.relationTargetTableHint")}>
                  <Select
                    value={foreignTableId}
                    onChange={setForeignTableId}
                    options={otherTables.map((t2) => ({ value: t2.id, label: t2.name }))}
                  />
                </Field>
              )}
            </div>
            <div className="mt-4 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  deleteField(tableId, field.id);
                  onClose();
                }}
                className="text-[12px] text-[var(--color-error)] hover:underline"
              >
                {t("data.fieldDelete")}
              </button>
              <div className="flex gap-2">
                <SecondaryButton onClick={onClose}>{t("data.colPopoverCancel")}</SecondaryButton>
                <PrimaryButton onClick={apply} disabled={!dirty || !name.trim()}>
                  {t("data.colPopoverConfirm")}
                </PrimaryButton>
              </div>
            </div>
          </div>
        </div>
      )}
    </Popover>
  );
}
