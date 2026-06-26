// The Settings overlay — a full-window floating panel layered above the app
// shell. The left rail lists categories (General, Model, Skills, MCP, Usage),
// the right pane renders the section's body. Closes on ESC or backdrop click.
//
// Only General and Model are interactive. The other three render a friendly
// "coming soon" notice — enough to surface them in the sidebar today.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { motion, AnimatePresence } from "framer-motion";
import {
  Settings as SettingsIcon,
  Hexagon,
  Zap,
  Server,
  BarChart3,
  X,
} from "lucide-react";
import i18n from "../../i18n";
import { useApp } from "../../store/app";
import type {
  ApiFormat,
  CustomProvider,
  CustomProviderModel,
  UiPrefs,
} from "../../store/app";
import type { ConfiguredProvider } from "../../lib/api";

type SectionId = "general" | "model" | "skills" | "mcp" | "usage";

const SECTIONS: { id: SectionId; icon: React.ReactNode }[] = [
  { id: "general", icon: <SettingsIcon size={14} /> },
  { id: "model", icon: <Hexagon size={14} /> },
  { id: "skills", icon: <Zap size={14} /> },
  { id: "mcp", icon: <Server size={14} /> },
  { id: "usage", icon: <BarChart3 size={14} /> },
];

export function SettingsOverlay() {
  const { t } = useTranslation();
  const { state, dispatch } = useApp();
  const [section, setSection] = useState<SectionId>("general");

  // ESC closes the overlay.
  useEffect(() => {
    if (!state.settingsOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") dispatch({ type: "close_settings" });
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [state.settingsOpen, dispatch]);

  return (
    <AnimatePresence>
      {state.settingsOpen && (
        <motion.div
          key="settings"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          className="fixed inset-0 z-40 flex items-center justify-center bg-[var(--color-scrim)] p-6"
          onClick={() => dispatch({ type: "close_settings" })}
        >
          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.99 }}
            transition={{ type: "spring", stiffness: 340, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className="flex h-[min(720px,92vh)] w-[min(960px,94vw)] overflow-hidden rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] shadow-[var(--shadow-elevated)]"
          >
            <SettingsRail current={section} onPick={setSection} />
            <div className="flex min-w-0 flex-1 flex-col">
              <header className="flex items-center justify-between border-b border-[var(--color-hairline)] px-6 py-3">
                <h2 className="font-display text-[20px] text-[var(--color-ink)]">
                  {t(`settings.sections.${section}`)}
                </h2>
                <button
                  type="button"
                  onClick={() => dispatch({ type: "close_settings" })}
                  aria-label={t("settings.close")}
                  className="rounded-[var(--radius-sm)] p-1 text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
                >
                  <X size={16} />
                </button>
              </header>
              <div className="flex-1 overflow-y-auto px-6 py-5">
                {section === "general" && <GeneralSection />}
                {section === "model" && <ModelSection />}
                {section === "skills" && (
                  <Placeholder text={t("settings.placeholder.skills")} />
                )}
                {section === "mcp" && (
                  <Placeholder text={t("settings.placeholder.mcp")} />
                )}
                {section === "usage" && (
                  <Placeholder text={t("settings.placeholder.usage")} />
                )}
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function SettingsRail({
  current,
  onPick,
}: {
  current: SectionId;
  onPick: (id: SectionId) => void;
}) {
  const { t } = useTranslation();
  return (
    <aside className="flex w-56 shrink-0 flex-col gap-0.5 border-r border-[var(--color-hairline)] bg-[var(--color-surface-soft)] p-3">
      <p className="px-2 pb-2 text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
        {t("settings.title")}
      </p>
      {SECTIONS.map(({ id, icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => onPick(id)}
          className={`group flex items-center gap-2 rounded-[var(--radius-md)] px-2.5 py-1.5 text-left text-[13px] transition-colors ${
            current === id
              ? "bg-[var(--color-surface-card)] text-[var(--color-ink)]"
              : "text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
          }`}
        >
          <span
            className={`shrink-0 ${current === id ? "text-[var(--color-primary)]" : ""}`}
          >
            {icon}
          </span>
          <span className="truncate">{t(`settings.sections.${id}`)}</span>
        </button>
      ))}
    </aside>
  );
}

// ── General ─────────────────────────────────────────────────────────────

function GeneralSection() {
  const { t } = useTranslation();
  const { state, dispatch } = useApp();
  const ui = state.ui;

  const setUi = (patch: Partial<UiPrefs>) => {
    dispatch({ type: "set_ui_prefs", patch });
    if (patch.language && patch.language !== ui.language) {
      void i18n.changeLanguage(patch.language);
    }
  };

  return (
    <div className="space-y-5">
      <FieldGroup title={t("settings.general.appearance")}>
        <Row label={t("settings.general.theme")}>
          <SegmentedControl
            value={ui.theme}
            onChange={(v) => setUi({ theme: v as UiPrefs["theme"] })}
            options={[
              { value: "light", label: t("settings.general.themeLight") },
              { value: "dark", label: t("settings.general.themeDark") },
              { value: "auto", label: t("settings.general.themeAuto") },
            ]}
          />
        </Row>
        <Row label={t("settings.general.language")}>
          <SegmentedControl
            value={ui.language}
            onChange={(v) => setUi({ language: v as UiPrefs["language"] })}
            options={[
              { value: "zh", label: "中文" },
              { value: "en", label: "English" },
            ]}
          />
        </Row>
      </FieldGroup>

      <FieldGroup title={t("settings.general.editor")}>
        <Row label={t("settings.general.codeThemeLight")}>
          <Select
            value={ui.codeThemeLight}
            onChange={(v) => setUi({ codeThemeLight: v })}
            options={CODE_THEMES_LIGHT}
          />
        </Row>
        <Row label={t("settings.general.codeThemeDark")}>
          <Select
            value={ui.codeThemeDark}
            onChange={(v) => setUi({ codeThemeDark: v })}
            options={CODE_THEMES_DARK}
          />
        </Row>
        <Row label={t("settings.general.showLineNumbers")}>
          <Toggle
            checked={ui.showLineNumbers}
            onChange={(v) => setUi({ showLineNumbers: v })}
          />
        </Row>
        <Row label={t("settings.general.wrapLongLines")}>
          <Toggle
            checked={ui.wrapLongLines}
            onChange={(v) => setUi({ wrapLongLines: v })}
          />
        </Row>
        <Row label={t("settings.general.codeFontSize")}>
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={11}
              max={18}
              step={1}
              value={ui.codeFontSize}
              onChange={(e) =>
                setUi({ codeFontSize: Number(e.target.value) })
              }
              className="w-40 accent-[var(--color-primary)]"
            />
            <span className="w-8 text-right font-mono text-[12px] text-[var(--color-muted)]">
              {ui.codeFontSize}
            </span>
          </div>
        </Row>
        <div className="pt-1">
          <p className="pb-2 text-[12px] text-[var(--color-muted)]">
            {t("settings.general.preview")}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <CodePreview
              variant="light"
              label={t("settings.general.previewLight")}
              fontSize={ui.codeFontSize}
              showLineNumbers={ui.showLineNumbers}
              wrap={ui.wrapLongLines}
            />
            <CodePreview
              variant="dark"
              label={t("settings.general.previewDark")}
              fontSize={ui.codeFontSize}
              showLineNumbers={ui.showLineNumbers}
              wrap={ui.wrapLongLines}
            />
          </div>
        </div>
      </FieldGroup>
    </div>
  );
}

const CODE_THEMES_LIGHT = [
  { value: "github", label: "GitHub Light" },
  { value: "atom-one-light", label: "Atom One Light" },
  { value: "solarized-light", label: "Solarized Light" },
];
const CODE_THEMES_DARK = [
  { value: "github-dark", label: "GitHub Dark" },
  { value: "atom-one-dark", label: "Atom One Dark" },
  { value: "monokai", label: "Monokai" },
];

const PREVIEW_CODE = `fn greet(name: &str) -> String {
    format!("Hello, {}!", name)
}`;

function CodePreview({
  variant,
  label,
  fontSize,
  showLineNumbers,
  wrap,
}: {
  variant: "light" | "dark";
  label: string;
  fontSize: number;
  showLineNumbers: boolean;
  wrap: boolean;
}) {
  const dark = variant === "dark";
  const lines = PREVIEW_CODE.split("\n");
  // Force each preview tile into its own theme island so the comparison stays
  // honest no matter which theme is currently active app-wide. The tokens
  // resolve against the nearest [data-theme] ancestor.
  return (
    <figure
      data-theme={variant}
      className={`overflow-hidden rounded-[var(--radius-md)] border ${
        dark
          ? "border-transparent bg-[var(--color-surface-dark)] text-[var(--color-on-dark)]"
          : "border-[var(--color-hairline)] bg-[var(--color-surface-soft)] text-[var(--color-ink)]"
      }`}
    >
      <figcaption
        className={`border-b px-3 py-1 text-[11px] uppercase tracking-[1.5px] ${
          dark
            ? "border-white/10 text-[var(--color-on-dark-soft)]"
            : "border-[var(--color-hairline)] text-[var(--color-muted-soft)]"
        }`}
      >
        {label}
      </figcaption>
      <pre
        className={`m-0 px-3 py-2 font-mono leading-[1.55] ${
          wrap ? "whitespace-pre-wrap break-words" : "overflow-x-auto"
        }`}
        style={{ fontSize: `${fontSize}px` }}
      >
        {lines.map((line, i) => (
          <div key={i} className="flex">
            {showLineNumbers && (
              <span
                className={`mr-3 select-none ${
                  dark ? "text-[var(--color-on-dark-soft)]" : "text-[var(--color-muted-soft)]"
                }`}
              >
                {String(i + 1).padStart(2, " ")}
              </span>
            )}
            <span>{line}</span>
          </div>
        ))}
      </pre>
    </figure>
  );
}

// ── Model ───────────────────────────────────────────────────────────────

function ModelSection() {
  const { t } = useTranslation();
  const { state, dispatch } = useApp();
  const [adding, setAdding] = useState(false);
  const defaultProviderId = state.config?.defaultModel?.provider;
  const configured = state.config?.providers ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(
    defaultProviderId ?? configured[0]?.id ?? null,
  );

  const sorted = configured
    .slice()
    .sort((a, b) =>
      a.id === defaultProviderId ? -1 : b.id === defaultProviderId ? 1 : a.id.localeCompare(b.id),
    );

  const selectedConfig = selectedId ? configured.find((p) => p.id === selectedId) : null;
  const selectedCustom = selectedId
    ? state.customProviders.find((p) => p.id === selectedId)
    : null;

  const hasAny = sorted.length > 0 || state.customProviders.length > 0;

  return (
    <div className="space-y-4">
      <FieldGroup title={t("settings.model.providers")}>
        <div className="flex items-start gap-3">
          <div className="flex w-44 shrink-0 flex-col gap-1">
            {configured.length > 0 && (
              <div className="flex flex-col gap-1">
                {sorted.map((p) => (
                  <ConfigProviderChip
                    key={p.id}
                    provider={p}
                    active={selectedId === p.id}
                    onClick={() => {
                      setSelectedId(p.id);
                      setAdding(false);
                    }}
                  />
                ))}
              </div>
            )}

            {hasAny && <hr className="border-t border-[var(--color-hairline)]" />}

            <div className="flex flex-col gap-1">
              {state.customProviders.map((p) => (
                <ProviderChip
                  key={p.id}
                  provider={p}
                  active={selectedId === p.id}
                  onClick={() => setSelectedId(p.id)}
                  onToggle={(enabled) =>
                    dispatch({ type: "set_provider_enabled", id: p.id, enabled })
                  }
                  onRemove={() =>
                    dispatch({
                      type: "remove_custom_provider",
                      id: p.id,
                    })
                  }
                />
              ))}
              <button
                type="button"
                onClick={() => {
                  setAdding(true);
                  setSelectedId(null);
                }}
                className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-hairline)] px-2.5 py-1.5 text-left text-[13px] text-[var(--color-muted)] hover:border-[var(--color-primary)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
              >
                {t("settings.model.addProvider")}
              </button>
            </div>
          </div>

          <div className="min-w-0 flex-1 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface-soft)] p-4">
            {adding ? (
              <ProviderForm
                onCancel={() => setAdding(false)}
                onSubmit={(provider) => {
                  dispatch({ type: "add_custom_provider", provider });
                  setAdding(false);
                }}
              />
            ) : selectedConfig ? (
              <ConfigProviderDetail provider={selectedConfig} />
            ) : selectedCustom ? (
              <p className="text-[13px] text-[var(--color-muted)]">
                {selectedCustom.name}
              </p>
            ) : (
              <p className="text-[13px] text-[var(--color-muted)]">
                {t("settings.model.addProviderHint")}
              </p>
            )}
          </div>
        </div>
      </FieldGroup>
    </div>
  );
}

function ConfigProviderChip({
  provider,
  active,
  onClick,
}: {
  provider: ConfiguredProvider;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-[var(--radius-md)] px-2.5 py-1.5 text-left text-[13px] transition-colors ${
        active
          ? "bg-[var(--color-surface-card)] text-[var(--color-ink)]"
          : "bg-transparent text-[var(--color-ink)] hover:bg-[var(--color-surface-card)]"
      }`}
    >
      <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-success)]" />
      <span className="min-w-0 flex-1 truncate">{provider.id}</span>
      <span className="shrink-0 rounded-[var(--radius-xs)] bg-[var(--color-surface-cream-strong)] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-[var(--color-muted)]">
        {provider.type ?? "config"}
      </span>
    </button>
  );
}

function ConfigProviderDetail({ provider }: { provider: ConfiguredProvider }) {
  const { t } = useTranslation();
  const { state } = useApp();
  // The model list comes back from the backend already filtered by
  // `providers.<id>.models` in config.json — so this is the user's *selected*
  // subset for the provider (e.g. just `openrouter/free` rather than the full
  // openrouter registry). When no `models` array is configured, the backend
  // surfaces every registered model and we label it "available" instead.
  const models = state.models.filter((m) => m.provider === provider.id);
  const isPinned = !!provider.models;
  const isDefault = state.config?.defaultModel?.provider === provider.id;

  return (
    <div className="space-y-4">
      <header className="flex items-center justify-between">
        <div>
          <p className="font-display text-[16px] text-[var(--color-ink)]">
            {provider.id}
          </p>
          <p className="text-[12px] text-[var(--color-muted)]">
            {provider.type ?? "unknown"} ·{" "}
            {isDefault
              ? t("settings.model.defaultProvider")
              : t("settings.model.configuredProvider")}
          </p>
        </div>
        {isDefault && (
          <span className="rounded-[var(--radius-xs)] bg-[var(--color-primary)]/10 px-2 py-0.5 text-[11px] font-medium text-[var(--color-primary)]">
            {t("settings.model.default")}
          </span>
        )}
      </header>

      <div className="grid grid-cols-2 gap-3">
        {/* Base URL spans the full row — URLs are long. */}
        <div className="col-span-2">
          <ReadOnlyField label="Base URL" value={provider.baseUrl} mono />
        </div>
        <ReadOnlyField
          label={t("settings.model.apiFormat")}
          value={provider.apiFormat}
        />
        <ReadOnlyField
          label={t("settings.model.apiKey")}
          value={provider.apiKeyMasked}
          mono
        />
      </div>

      <Field
        label={t(
          isPinned ? "settings.model.selectedModels" : "settings.model.availableModels",
        )}
      >
        <div className="flex flex-wrap gap-1.5">
          {models.length === 0 && (
            <span className="text-[12px] text-[var(--color-muted-soft)]">
              {t("settings.model.noModels")}
            </span>
          )}
          {models.map((m) => {
            const activeDefault =
              state.config?.defaultModel?.modelId === m.id && isDefault;
            return (
              <span
                key={m.id}
                className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1 text-[12px] font-mono ${
                  activeDefault
                    ? "bg-[var(--color-primary)]/10 text-[var(--color-primary)] ring-1 ring-inset ring-[var(--color-primary)]/20"
                    : "bg-[var(--color-surface-card)] text-[var(--color-body)]"
                }`}
              >
                {m.name || m.id}
                {activeDefault && (
                  <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--color-primary)]">
                    {t("settings.model.default")}
                  </span>
                )}
              </span>
            );
          })}
        </div>
      </Field>
    </div>
  );
}

// A title + read-only inputbox. Mirrors the `text-input` design token (cream
// canvas, hairline border, radius-md, ~40px tall) but non-interactive: the
// values originate from ~/.flown/config.json and are surfaced for inspection,
// not editing. The title runs caption-uppercase to sit a tone above the value.
function ReadOnlyField({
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

function ProviderChip({
  provider,
  active,
  onClick,
  onToggle,
  onRemove,
}: {
  provider: CustomProvider;
  active?: boolean;
  onClick?: () => void;
  onToggle: (enabled: boolean) => void;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-[var(--radius-md)] px-2.5 py-1.5 text-left text-[13px] transition-colors ${
        active
          ? "bg-[var(--color-surface-card)] text-[var(--color-ink)]"
          : "bg-transparent text-[var(--color-ink)] hover:bg-[var(--color-surface-card)]"
      }`}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggle(!provider.enabled);
        }}
        aria-label="Toggle provider"
        className="flex shrink-0 items-center"
      >
        <span
          className={`h-2 w-2 rounded-full ${
            provider.enabled
              ? "bg-[var(--color-success)]"
              : "bg-[var(--color-muted-soft)]"
          }`}
        />
      </button>
      <span className="min-w-0 flex-1 truncate">{provider.name}</span>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        aria-label="Remove provider"
        className="shrink-0 opacity-0 transition-opacity hover:text-[var(--color-error)] group-hover:opacity-100"
      >
        <X size={12} />
      </button>
    </button>
  );
}

function ProviderForm({
  onCancel,
  onSubmit,
}: {
  onCancel: () => void;
  onSubmit: (provider: CustomProvider) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiFormat, setApiFormat] = useState<ApiFormat>("anthropic");
  const [models, setModels] = useState<CustomProviderModel[]>([]);
  const [modelDraft, setModelDraft] = useState<{ open: boolean; id: string; ctx: string }>({
    open: false,
    id: "",
    ctx: "200000",
  });
  const [err, setErr] = useState<string | null>(null);

  const submit = () => {
    if (!name.trim() || !baseUrl.trim()) {
      setErr("Name and base URL are required.");
      return;
    }
    onSubmit({
      id: cryptoRandomId(),
      name: name.trim(),
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      apiFormat,
      enabled: true,
      models,
    });
  };

  return (
    <div className="space-y-3">
      <header>
        <p className="font-display text-[16px] text-[var(--color-ink)]">
          {t("settings.model.addProviderTitle")}
        </p>
        <p className="text-[12px] text-[var(--color-muted)]">
          {t("settings.model.addProviderHint")}
        </p>
      </header>

      <Field label={t("settings.model.name")}>
        <TextInput value={name} onChange={setName} placeholder="My provider" />
      </Field>
      <Field label={t("settings.model.baseUrl")}>
        <TextInput value={baseUrl} onChange={setBaseUrl} placeholder="https://api.example.com/v1" />
      </Field>
      <Field label={t("settings.model.apiKey")}>
        <TextInput value={apiKey} onChange={setApiKey} type="password" placeholder="sk-…" />
      </Field>
      <Field label={t("settings.model.apiFormat")}>
        <Select
          value={apiFormat}
          onChange={(v) => setApiFormat(v as ApiFormat)}
          options={[
            { value: "anthropic", label: t("settings.model.formats.anthropic") },
            { value: "chat", label: t("settings.model.formats.chat") },
            { value: "openai-responses", label: t("settings.model.formats.openaiResponses") },
          ]}
        />
      </Field>

      <Field label={t("settings.model.modelsList")}>
        <div className="space-y-2">
          {models.map((m, idx) => (
            <div
              key={`${m.id}-${idx}`}
              className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2 py-1.5 text-[12px]"
            >
              <span className="font-mono text-[var(--color-ink)]">{m.id}</span>
              <span className="text-[var(--color-muted-soft)]">·</span>
              <span className="text-[var(--color-muted)]">
                ctx {m.contextWindow.toLocaleString()}
              </span>
              <button
                type="button"
                onClick={() => setModels((s) => s.filter((_, i) => i !== idx))}
                className="ml-auto text-[var(--color-muted-soft)] hover:text-[var(--color-error)]"
                aria-label="Remove model"
              >
                <X size={12} />
              </button>
            </div>
          ))}

          {modelDraft.open ? (
            <AddModelForm
              initialId={modelDraft.id}
              initialCtx={modelDraft.ctx}
              onCancel={() => setModelDraft({ open: false, id: "", ctx: "200000" })}
              onSave={(m) => {
                setModels((s) => [...s, m]);
                setModelDraft({ open: false, id: "", ctx: "200000" });
              }}
            />
          ) : (
            <button
              type="button"
              onClick={() => setModelDraft({ open: true, id: "", ctx: "200000" })}
              className="w-full rounded-[var(--radius-sm)] border border-dashed border-[var(--color-hairline)] px-2 py-1.5 text-left text-[12px] text-[var(--color-muted)] hover:border-[var(--color-primary)] hover:text-[var(--color-ink)]"
            >
              {t("settings.model.addModel")}
            </button>
          )}
        </div>
      </Field>

      {err && <p className="text-[12px] text-[var(--color-error)]">{err}</p>}

      <footer className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-[var(--radius-sm)] px-3 py-1.5 text-[13px] text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
        >
          {t("settings.model.cancel")}
        </button>
        <button
          type="button"
          onClick={submit}
          className="rounded-[var(--radius-sm)] bg-[var(--color-primary)] px-3 py-1.5 text-[13px] font-medium text-[var(--color-on-primary)] hover:bg-[var(--color-primary-active)]"
        >
          {t("settings.model.add")}
        </button>
      </footer>
    </div>
  );
}

function AddModelForm({
  initialId,
  initialCtx,
  onCancel,
  onSave,
}: {
  initialId: string;
  initialCtx: string;
  onCancel: () => void;
  onSave: (model: CustomProviderModel) => void;
}) {
  const { t } = useTranslation();
  const [id, setId] = useState(initialId);
  const [ctx, setCtx] = useState(initialCtx);

  const save = () => {
    const trimmed = id.trim();
    const parsed = Number.parseInt(ctx, 10);
    if (!trimmed) return;
    onSave({
      id: trimmed,
      contextWindow: Number.isFinite(parsed) && parsed > 0 ? parsed : 200000,
    });
  };

  return (
    <div className="space-y-2 rounded-[var(--radius-sm)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-2.5">
      <p className="text-[12px] font-medium text-[var(--color-ink)]">
        {t("settings.model.addModelTitle")}
      </p>
      <Field label={t("settings.model.modelId")} compact>
        <TextInput value={id} onChange={setId} placeholder="model-id" />
      </Field>
      <Field
        label={t("settings.model.contextWindow")}
        hint={t("settings.model.contextWindowHint")}
        compact
      >
        <TextInput value={ctx} onChange={setCtx} placeholder="200000" />
      </Field>
      <div className="flex justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-[var(--radius-sm)] px-2.5 py-1 text-[12px] text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
        >
          {t("settings.model.cancel")}
        </button>
        <button
          type="button"
          onClick={save}
          className="rounded-[var(--radius-sm)] bg-[var(--color-primary)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-on-primary)] hover:bg-[var(--color-primary-active)]"
        >
          {t("settings.model.save")}
        </button>
      </div>
    </div>
  );
}

// ── Shared primitives ───────────────────────────────────────────────────

function FieldGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-4">
      <p className="pb-3 text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
        {title}
      </p>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function Row({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[13px] text-[var(--color-body)]">{label}</span>
      <div className="flex items-center">{children}</div>
    </div>
  );
}

function Field({
  label,
  hint,
  compact,
  children,
}: {
  label: string;
  hint?: string;
  compact?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className={`block ${compact ? "space-y-0.5" : "space-y-1"}`}>
      <span className="block text-[12px] font-medium text-[var(--color-body-strong)]">
        {label}
      </span>
      {children}
      {hint && (
        <span className="block text-[11px] text-[var(--color-muted-soft)]">
          {hint}
        </span>
      )}
    </label>
  );
}

function TextInput({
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
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="block w-full rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2.5 py-1.5 text-[13px] text-[var(--color-ink)] outline-none focus:border-[var(--color-primary)]"
    />
  );
}

function Select<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
      className="block w-full rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2.5 py-1.5 text-[13px] text-[var(--color-ink)] outline-none focus:border-[var(--color-primary)]"
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

function SegmentedControl<T extends string>({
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

function Toggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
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

function Placeholder({ text }: { text: string }) {
  return (
    <div className="flex h-full min-h-[280px] items-center justify-center rounded-[var(--radius-lg)] border border-dashed border-[var(--color-hairline)] bg-[var(--color-surface-soft)] text-[14px] text-[var(--color-muted)]">
      {text}
    </div>
  );
}

function cryptoRandomId() {
  const bytes = new Uint8Array(8);
  (globalThis.crypto ?? window.crypto).getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
