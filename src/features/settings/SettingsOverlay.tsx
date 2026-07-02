// The Settings overlay — a full-window floating panel layered above the app
// shell. The left rail lists categories (General, Model, Skills, MCP, Usage),
// the right pane renders the section's body. Closes on ESC or backdrop click.
//
// Only General and Model are interactive. The other three render a friendly
// "coming soon" notice — enough to surface them in the sidebar today.
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
// Named import of motion + AnimatePresence (both used); LazyMotion migration
// would change exit-animation behavior and isn't worth the ~30kb here.
// react-doctor-disable-next-line use-lazy-motion
import { motion, AnimatePresence } from "framer-motion";
import {
  Settings as SettingsIcon,
  Hexagon,
  Zap,
  Server,
  BarChart3,
  X,
  RefreshCw,
  Search,
  Check,
  Loader2,
} from "lucide-react";
import i18n from "../../i18n";
import { useApp } from "../../store/app";
import type {
  ApiFormat,
  CustomProvider,
  CustomProviderModel,
  UiPrefs,
} from "../../store/app";
import { api, type ConfiguredProvider, type McpServerDto, type ModelSummary, type SkillDto } from "../../lib/api";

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
                {section === "skills" && <SkillsSection />}
                {section === "mcp" && <McpSection />}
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
            aria-label={t("settings.general.showLineNumbers")}
          />
        </Row>
        <Row label={t("settings.general.wrapLongLines")}>
          <Toggle
            checked={ui.wrapLongLines}
            onChange={(v) => setUi({ wrapLongLines: v })}
            aria-label={t("settings.general.wrapLongLines")}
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
              aria-label={t("settings.general.codeFontSize")}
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
          // Static preview-code lines split by newline — the list never
          // reorders, inserts, or deletes. Key on the 1-based line number
          // (stable per render) rather than the raw array index.
          <div key={`L${i + 1}`} className="flex">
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
  // Manual entry is the primary path: prefer a custom provider for the initial
  // selection, then the default provider, then the first configured one. The
  // rail leads with the custom group to match the manual-first design.
  const [selectedId, setSelectedId] = useState<string | null>(
    state.customProviders[0]?.id ??
      defaultProviderId ??
      configured[0]?.id ??
      null,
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

  return (
    // The Model section fills the body exactly (h-full + min-h-0) so the body
    // itself never scrolls — scrolling is delegated to two independent inner
    // regions: the configured-providers list on the left rail, and the detail
    // pane (plus the selected-models sub-list) on the right. This matches the
    // "no whole-panel scrollbar" requirement: each overflowing area scrolls on
    // its own.
    <div className="flex h-full min-h-0 flex-col">
      <FieldGroup title={t("settings.model.providers")} fill>
        <div className="flex min-h-0 items-stretch gap-3">
          {/* The rail is a single natural-flow column that scrolls as a whole
              when its content overflows. The "+Add" button is position:sticky
              to the bottom: when providers are few (no overflow) it sits right
              after the configured list in normal flow — no gap; when providers
              overflow the height, the button sticks to the bottom and stays
              visible while the list scrolls behind it. This gives "hug the list
              when short, pin to bottom when tall" in one mechanism. */}
          <div className="scrollbar-inset flex w-44 shrink-0 flex-col gap-1 overflow-y-auto pr-0.5">
            {/* Custom providers — primary group, leads the rail. */}
            <p className="px-2 pb-0.5 text-[10px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
              {t("settings.model.customGroup")}
            </p>
            <div className="flex flex-col gap-1">
              {state.customProviders.map((p) => (
                <ProviderChip
                  key={p.id}
                  provider={p}
                  active={selectedId === p.id}
                  onClick={() => {
                    setSelectedId(p.id);
                    setAdding(false);
                  }}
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
            </div>

            {configured.length > 0 && (
              <>
                <hr className="my-1 border-t border-[var(--color-hairline)]" />
                {/* Configured providers — secondary, read-only group, in the same
                    natural flow as the custom group above. */}
                <p className="px-2 pb-0.5 text-[10px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
                  {t("settings.model.configuredGroup")}
                </p>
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
              </>
            )}

            {/* "+Add": sticky to the rail's bottom. Natural flow places it right
                below the last provider when the list fits; once the list
                overflows, the button pins to the bottom edge of the rail so it
                stays reachable while the providers scroll behind it. The cream
                pad fades the list out from under the button. */}
            <button
              type="button"
              onClick={() => {
                setAdding(true);
                setSelectedId(null);
              }}
              className="sticky bottom-0 mt-1 rounded-[var(--radius-md)] border border-dashed border-[var(--color-hairline)] bg-[var(--color-surface-soft)] px-2.5 py-1.5 text-left text-[13px] text-[var(--color-muted)] hover:border-[var(--color-primary)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
            >
              {t("settings.model.addProvider")}
            </button>
          </div>

          {/* Detail pane: fixed frame (no own scrollbar). Only the selected-
              models list inside scrolls when space runs short; the header,
              usage card, and fields keep their natural height. The add-provider
              form is the exception — it's an input flow, so it scrolls inside
              the pane. */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface-soft)] p-4">
            {adding ? (
              <div className="scrollbar-inset min-h-0 flex-1 overflow-y-auto pr-0.5">
                <ProviderForm
                  onCancel={() => setAdding(false)}
                  onSubmit={(provider) => {
                    dispatch({ type: "add_custom_provider", provider });
                    setAdding(false);
                  }}
                />
              </div>
            ) : selectedConfig ? (
              <ConfigProviderDetail provider={selectedConfig} />
            ) : selectedCustom ? (
              <CustomProviderDetail provider={selectedCustom} />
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
      {/* Provider id only — the API / Coding Plan tag now lives in the detail
          header, so the rail chip stays a clean name + status dot (matches the
          custom-provider chip and keeps the rail readable). */}
      <span className="min-w-0 flex-1 truncate">{provider.id}</span>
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
  // The API / Coding Plan tag is switchable: a coding plan hits the same
  // endpoint as a plain API key, it just adds server-side usage metering, so
  // the user can flip between the two. The id-derived value is the initial
  // guess; once the user toggles, the local state wins. Selecting "Coding Plan"
  // reveals the usage card (mock data — no metering endpoint exists yet).
  const [kind, setKind] = useState<"api" | "coding-plan">(() =>
    providerKindLabel(provider.id),
  );
  const apiFormatLabel = provider.apiFormat
    ? t(`settings.model.formats.${formatKey(registryApiToFormat(provider.apiFormat) ?? "anthropic")}`)
    : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      {/* Header: name + "Enabled" pill on the left, API / Coding Plan dropdown
          flush right on the same line. Fixed height — never scrolls. */}
      <header className="flex shrink-0 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <p className="font-display text-[16px] text-[var(--color-ink)]">
            {provider.id}
          </p>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-pill)] bg-[var(--color-success)]/10 px-2 py-0.5 text-[11px] font-medium text-[var(--color-success)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-success)]" />
            {t("settings.model.enabled")}
          </span>
          {isDefault && (
            <span className="shrink-0 rounded-[var(--radius-xs)] bg-[var(--color-primary)]/10 px-2 py-0.5 text-[11px] font-medium text-[var(--color-primary)]">
              {t("settings.model.default")}
            </span>
          )}
        </div>
        <div className="w-40 shrink-0">
          <Select
            value={kind}
            onChange={(v) => setKind(v as "api" | "coding-plan")}
            options={[
              { value: "api", label: t("settings.model.kinds.api") },
              { value: "coding-plan", label: t("settings.model.kinds.codingPlan") },
            ]}
          />
        </div>
      </header>

      {/* Usage card — only when the provider is switched to "Coding Plan". A
          coding plan is metered (5-hour / weekly / monthly limits), so we
          surface a compact framed card with three progress bars. Data is mock
          for now: there's no usage endpoint yet. Sits between the header and
          Base URL, matching the layout requested. Fixed height — never scrolls. */}
      {kind === "coding-plan" && (
        <div className="shrink-0">
          <CodingPlanUsage />
        </div>
      )}

      {/* Fields stack vertically (single column) — base URL, API key, API
          format each get their own row so the labels read above their values.
          Fixed height — never scrolls. */}
      <div className="flex shrink-0 flex-col gap-3">
        <ReadOnlyField label={t("settings.model.baseUrl")} value={provider.baseUrl} mono />
        <ReadOnlyField
          label={t("settings.model.apiKey")}
          value={provider.apiKeyMasked}
          mono
        />
        <ReadOnlyField
          label={t("settings.model.apiFormat")}
          value={apiFormatLabel}
        />
      </div>

      <Field
        label={t(
          isPinned ? "settings.model.selectedModels" : "settings.model.availableModels",
        )}
        fill
      >
        {/* Models stack vertically — one chip per row, full width. This is the
            ONLY region that scrolls: it takes the remaining height after the
            fixed header / usage / fields and scrolls internally, so the detail
            pane itself never shows a scrollbar. */}
        <div className="scrollbar-inset flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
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
                className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1 text-left text-[12px] font-mono ${
                  activeDefault
                    ? "bg-[var(--color-primary)]/10 text-[var(--color-primary)] ring-1 ring-inset ring-[var(--color-primary)]/20"
                    : "bg-[var(--color-surface-card)] text-[var(--color-body)]"
                }`}
              >
                <span className="truncate">{m.name || m.id}</span>
                {activeDefault && (
                  <span className="ml-auto shrink-0 text-[10px] font-medium uppercase tracking-wide text-[var(--color-primary)]">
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

// Usage card for a provider switched to "Coding Plan". Coding plans are metered
// the same way subscription coding plans are (e.g. the `-coding-plan` provider
// ids): a 5-hour rolling window, a weekly cap, and a monthly cap. Each renders
// as a labelled horizontal progress bar; the bar's fill colour steps up with
// usage pressure — coral primary under ~80%, warning amber 80–95%, error red
// above 95% — so pressure reads at a glance without inventing new colours.
//
// The values here are MOCK: there is no usage endpoint yet. The shape (three
// percentages + a "resets <when>" hint) matches what a future endpoint would
// return, so swapping in real data is a one-line change.
function CodingPlanUsage() {
  const { t } = useTranslation();
  // Mock usage — replace with a real fetch once a metering endpoint exists.
  const rows = [
    { label: t("settings.model.usageHourly"), used: 0.42, resetWhen: "2h 14m" },
    { label: t("settings.model.usageWeekly"), used: 0.68, resetWhen: "3d" },
    { label: t("settings.model.usageMonthly"), used: 0.91, resetWhen: "May 1" },
  ];
  return (
    <div className="rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-surface-soft)] p-3">
      <div className="flex items-baseline justify-between pb-2">
        <span className="text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
          {t("settings.model.usageTitle")}
        </span>
      </div>
      <ul className="flex flex-col gap-2.5">
        {rows.map((row) => {
          const pct = Math.round(row.used * 100);
          const tone = usageTone(row.used);
          return (
            <li key={row.label} className="flex flex-col gap-1">
              <div className="flex items-baseline justify-between">
                <span className="text-[12px] text-[var(--color-body-strong)]">
                  {row.label}
                </span>
                <span className="text-[11px] text-[var(--color-muted)]">
                  <span className={`font-mono ${tone.text}`}>{pct}%</span>
                  <span className="px-1 text-[var(--color-muted-soft)]">·</span>
                  {t("settings.model.usageReset", { when: row.resetWhen })}
                </span>
              </div>
              {/* Track sits on the cream-strong floor; fill carries the tone.
                  radius-pill softens the ends per the design system's pill
                  radius. */}
              <div className="h-1.5 w-full overflow-hidden rounded-[var(--radius-pill)] bg-[var(--color-surface-cream-strong)]">
                <div
                  className={`h-full rounded-[var(--radius-pill)] transition-[width] ${tone.bar}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Usage → colour tone. Stays within the design-system trinity (coral / amber
 *  / red) — no new hues. Under 80% the bar reads coral-primary (the brand
 *  accent, used as the neutral "in use" colour here), 80–95% steps to warning
 *  amber, above 95% to error red. */
function usageTone(used: number): { bar: string; text: string } {
  if (used > 0.95) {
    return {
      bar: "bg-[var(--color-error)]",
      text: "text-[var(--color-error)]",
    };
  }
  if (used > 0.8) {
    return {
      bar: "bg-[var(--color-warning)]",
      text: "text-[var(--color-warning)]",
    };
  }
  return {
    bar: "bg-[var(--color-primary)]",
    text: "text-[var(--color-primary)]",
  };
}

// Detail pane for a client-side custom provider (added through Settings →
// Model). Mirrors the add-provider form's field layout (name + enabled pill →
// base URL → API key → API format → models) but read-only, pre-filled from the
// CustomProvider. The values live in client state only. No API / Coding Plan
// dropdown here: that tag is structural (derived from the provider id for
// configured providers) and isn't part of the manual add flow, so the custom
// detail pane matches the form exactly.
function CustomProviderDetail({ provider }: { provider: CustomProvider }) {
  const { t } = useTranslation();
  const maskedKey = provider.apiKey ? maskApiKey(provider.apiKey) : null;

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <header className="flex shrink-0 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <p className="font-display text-[16px] text-[var(--color-ink)]">
            {provider.name}
          </p>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-pill)] px-2 py-0.5 text-[11px] font-medium ${
              provider.enabled
                ? "bg-[var(--color-success)]/10 text-[var(--color-success)]"
                : "bg-[var(--color-surface-card)] text-[var(--color-muted)]"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                provider.enabled ? "bg-[var(--color-success)]" : "bg-[var(--color-muted-soft)]"
              }`}
            />
            {provider.enabled
              ? t("settings.model.enabled")
              : t("settings.model.configuredReadOnly")}
          </span>
        </div>
      </header>

      {/* Fields stack vertically (single column) — base URL, API key, API
          format each get their own row, matching ConfigProviderDetail. Fixed
          height — never scrolls. */}
      <div className="flex shrink-0 flex-col gap-3">
        <ReadOnlyField label={t("settings.model.baseUrl")} value={provider.baseUrl} mono />
        <ReadOnlyField
          label={t("settings.model.apiKey")}
          value={maskedKey}
          mono
        />
        <ReadOnlyField
          label={t("settings.model.apiFormat")}
          value={t(`settings.model.formats.${formatKey(provider.apiFormat)}`)}
        />
      </div>

      <Field
        label={t("settings.model.modelsList")}
        hint={provider.models.length === 0 ? t("settings.model.noModels") : undefined}
        fill
      >
        {/* The ONLY region that scrolls: takes the remaining height after the
            fixed header + fields and scrolls internally, so the detail pane
            itself never shows a scrollbar. */}
        <div className="scrollbar-inset flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5">
          {provider.models.map((m, idx) => (
            <ModelRow key={`${m.id}-${idx}`} model={m} onRemove={() => {}} />
          ))}
        </div>
      </Field>
    </div>
  );
}

/** Mask an API key for display: first 4 + last 2 chars visible, middle hidden.
 *  Mirrors the backend's masking in routes.rs so the detail pane reads the same
 *  whether the provider is from config.json or client state. Returns null for
 *  an empty key. */
function maskApiKey(key: string): string | null {
  if (!key) return null;
  const head = key.slice(0, 4);
  const tail = key.slice(-2);
  return `${head}…${tail}`;
}

/** ApiFormat → formats.* i18n key fragment. The Select option values already
 *  map 1:1 to the translation keys, so this just narrows the union. */
function formatKey(fmt: ApiFormat): "anthropic" | "chat" | "openaiResponses" {
  switch (fmt) {
    case "anthropic":
      return "anthropic";
    case "chat":
      return "chat";
    case "openai-responses":
      return "openaiResponses";
  }
}

/** Infer the "API / Coding Plan" tag for a configured provider from its id.
 *  The backend recognises `-coding-plan` suffixed provider ids (see
 *  `routes.rs::parse_config_model_ref`) as subscription-style coding plans;
 *  everything else reads as a standard API endpoint.
 *
 *  Note: the two are functionally identical at call time — a coding plan hits
 *  the same endpoint, it just carries server-side usage metering. So the kind
 *  is *switchable* in the UI: the user can flip a configured provider between
 *  "API" and "Coding Plan" to reveal/hide the usage card. The id-derived value
 *  is only the initial guess. */
function providerKindLabel(id: string): "api" | "coding-plan" {
  return id.includes("-coding-plan") ? "coding-plan" : "api";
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
  // Outer container is a div[role=button], not a <button>: the row nests two
  // real <button> controls (toggle + remove), and interactive elements can't be
  // nested inside a <button> per the HTML spec — the browser would close the
  // outer element early. role=button + keyboard handling keeps it accessible.
  return (
    <div
      // A real <button> can't be used here: this row nests two interactive
      // <button> controls (toggle + remove), and interactive content can't be a
      // descendant of <button>. role=button + keyboard handling is the correct
      // accessible pattern for a click target that contains other controls.
      // react-doctor-disable-next-line prefer-tag-over-role
      role="button"
      tabIndex={onClick ? 0 : undefined}
      aria-label={provider.name}
      onClick={onClick}
      onKeyDown={(e) => {
        if (!onClick) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      className={`group flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-md)] px-2.5 py-1.5 text-left text-[13px] transition-colors ${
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
    </div>
  );
}

function ProviderForm({
  onCancel,
  onSubmit,
}: {
  onCancel: () => void;
  onSubmit: (provider: CustomProvider) => void;
  // react-doctor-disable-next-line prefer-useReducer
}) {
  const { t } = useTranslation();
  // Independent form fields (not a coupled state machine); useReducer would add
  // boilerplate without batching benefit. Intent is to keep simple field state.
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
  const [fetchOpen, setFetchOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = () => {
    if (!name.trim() || !baseUrl.trim()) {
      setErr(t("settings.model.name") + " & " + t("settings.model.baseUrl"));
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

  // Merge fetched models into the list, deduping by id. When the form's base
  // URL / API format are still empty/default, pre-fill them from the first
  // fetched model's registry data — this is the "get info from the json"
  // affordance, triggered as a consequence of the explicit fetch rather than
  // by surprising auto-behavior.
  const applyFetched = (picked: ModelSummary[]) => {
    const byId = new Map(models.map((m) => [m.id, m]));
    for (const s of picked) {
      byId.set(s.id, {
        id: s.id,
        name: s.name,
        contextWindow: s.contextWindow,
        maxTokens: s.maxTokens,
        reasoning: s.reasoning,
        apiFormat: registryApiToFormat(s.api),
        thinkingLevels: s.thinkingLevels,
      });
    }
    setModels(Array.from(byId.values()));

    const lead = picked[0];
    if (lead) {
      // ModelSummary carries no base URL, so we only pre-fill the API format
      // (derived from the model's registry `api` field). The user can still
      // type a base URL by hand.
      const mapped = registryApiToFormat(lead.api);
      if (mapped) setApiFormat(mapped);
    }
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

      <Field
        label={t("settings.model.modelsList")}
        hint={models.length === 0 ? t("settings.model.addModelHint") : undefined}
      >
        <div className="space-y-2">
          {models.map((m, idx) => (
            <ModelRow
              key={`${m.id}-${idx}`}
              model={m}
              onRemove={() => setModels((s) => s.filter((_, i) => i !== idx))}
            />
          ))}

          {fetchOpen ? (
            <FetchModelsPanel
              existingIds={new Set(models.map((m) => m.id))}
              onCancel={() => setFetchOpen(false)}
              onApply={(picked) => {
                applyFetched(picked);
                setFetchOpen(false);
              }}
            />
          ) : modelDraft.open ? (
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
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setModelDraft({ open: true, id: "", ctx: "200000" });
                  setFetchOpen(false);
                }}
                className="rounded-[var(--radius-sm)] border border-dashed border-[var(--color-hairline)] px-2 py-1.5 text-left text-[12px] text-[var(--color-muted)] hover:border-[var(--color-primary)] hover:text-[var(--color-ink)]"
              >
                {t("settings.model.addModel")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFetchOpen(true);
                  setModelDraft({ open: false, id: "", ctx: "200000" });
                }}
                className="flex items-center justify-center gap-1.5 rounded-[var(--radius-sm)] border border-dashed border-[var(--color-hairline)] px-2 py-1.5 text-[12px] text-[var(--color-muted)] hover:border-[var(--color-primary)] hover:text-[var(--color-ink)]"
              >
                <Search size={12} />
                {t("settings.model.fetchFromRegistry")}
              </button>
            </div>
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

// Map a flown-ai registry `api` string (e.g. "anthropic-messages",
// "openai-completions", "openai-responses") to the ApiFormat union the form
// uses. Returns undefined for formats with no clean analogue (bedrock, google,
// mistral, azure) so the form leaves its selection untouched instead of guessing.
function registryApiToFormat(api: string): ApiFormat | undefined {
  switch (api) {
    case "anthropic-messages":
      return "anthropic";
    case "openai-completions":
      return "chat";
    case "openai-responses":
    case "openai-codex-responses":
    case "azure-openai-responses":
      return "openai-responses";
    default:
      return undefined;
  }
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

// A richer model row than the old inline `id · ctx N`: fetched models carry a
// name + optional reasoning/thinking badges so they read at a glance and stay
// distinguishable from hand-typed entries. Manually-added models (no name /
// reasoning) render as just `id · ctx N`, same as before. `onRemove` is
// optional: the read-only CustomProviderDetail view omits it so no remove
// affordance is shown, while the editing ProviderForm supplies it.
function ModelRow({
  model,
  onRemove,
}: {
  model: CustomProviderModel;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  const hasName = !!model.name && model.name !== model.id;
  return (
    <div className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2 py-1.5 text-[12px]">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="truncate font-mono text-[var(--color-ink)]">{model.id}</span>
        {hasName && <span className="truncate text-[var(--color-muted)]">{model.name}</span>}
        <span className="text-[var(--color-muted-soft)]">·</span>
        <span className="text-[var(--color-muted)]">ctx {model.contextWindow.toLocaleString()}</span>
        {model.reasoning && (
          <span className="rounded-[var(--radius-pill)] bg-[var(--color-primary)]/10 px-1.5 py-px text-[10px] font-medium text-[var(--color-primary)]">
            {t("settings.model.reasoning")}
          </span>
        )}
        {model.thinkingLevels && model.thinkingLevels.length > 0 && (
          <span className="text-[10px] text-[var(--color-muted-soft)]">
            {t("settings.model.thinkingLevels", { count: model.thinkingLevels.length })}
          </span>
        )}
      </div>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="shrink-0 text-[var(--color-muted-soft)] hover:text-[var(--color-error)]"
          aria-label="Remove model"
        >
          <X size={12} />
        </button>
      )}
    </div>
  );
}

// The flown-ai registry lookup affordance. Takes a registry provider id, calls
// /api/models?provider=X, and lets the user multi-select models to add to the
// provider's model list. This is the "fetch model → choose → add to list" path
// that runs alongside manual AddModelForm ("两不误"). Models already in the
// list are marked but can be re-toggled (re-adding just refreshes metadata).
// react-doctor-disable-next-line prefer-useReducer
function FetchModelsPanel({
  existingIds,
  onCancel,
  onApply,
}: {
  existingIds: Set<string>;
  onCancel: () => void;
  onApply: (picked: ModelSummary[]) => void;
  // react-doctor-disable-next-line prefer-useReducer
}) {
  const { t } = useTranslation();
  // Independent fetch-panel state (provider list, selection, results, loading,
  // error, selected set); useReducer would add boilerplate without benefit.
  const [providers, setProviders] = useState<string[] | null>(null);
  const [providerId, setProviderId] = useState("");
  const seededRef = useRef(false);
  const [results, setResults] = useState<ModelSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // Load the registry provider list once on mount so the provider field can be
  // a datalist-backed free text input (the registry has 35+ provider ids; a
  // plain select would be unwieldy, but autocomplete keeps typo risk low).
  useEffect(() => {
    let cancelled = false;
    api
      .providers()
      .then((list) => {
        if (!cancelled) {
          setProviders(list);
          // Auto-select the first registry provider only on the initial load —
          // never overwrite a user's later manual choice. seededRef makes this
          // a once-only side effect so the effect can stay mount-only.
          if (!seededRef.current && list.length > 0) {
            seededRef.current = true;
            setProviderId((current) => (current ? current : list[0]));
          }
        }
      })
      .catch(() => {
        if (!cancelled) setProviders([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const fetchModels = useCallback(async () => {
    const id = providerId.trim();
    if (!id) return;
    setLoading(true);
    setError(false);
    setResults(null);
    setSelected(new Set());
    try {
      const list = await api.models(id);
      setResults(list);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [providerId]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (!results) return;
    const allSelected = results.every((m) => selected.has(m.id));
    setSelected(allSelected ? new Set() : new Set(results.map((m) => m.id)));
  };

  const apply = () => {
    if (!results) return;
    const picked = results.filter((m) => selected.has(m.id));
    if (picked.length > 0) onApply(picked);
    else onCancel();
  };

  return (
    <div className="space-y-2.5 rounded-[var(--radius-sm)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-2.5">
      <div className="flex items-center gap-2">
        <Search size={12} className="shrink-0 text-[var(--color-muted-soft)]" />
        <p className="text-[12px] font-medium text-[var(--color-ink)]">
          {t("settings.model.fetchFromRegistry")}
        </p>
      </div>

      {/* Provider id: free text with a datalist for autocomplete. Keeps the
          full 35+ provider registry reachable without a giant dropdown. */}
      <div className="flex items-end gap-2">
        <label className="block flex-1 space-y-0.5">
          <span className="block text-[11px] font-medium text-[var(--color-body-strong)]">
            {t("settings.model.fetchProvider")}
          </span>
          <input
            list="flown-registry-providers"
            value={providerId}
            onChange={(e) => setProviderId(e.target.value)}
            placeholder={t("settings.model.fetchProviderHint")}
            className="block w-full rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-2.5 py-1.5 text-[13px] text-[var(--color-ink)] outline-none focus:border-[var(--color-primary)]"
          />
          <datalist id="flown-registry-providers">
            {(providers ?? []).map((p) => {
              // datalist options don't take labels; the associated input is
              // already wrapped in a <label> above.
              // react-doctor-disable-next-line control-has-associated-label
              return <option key={p} value={p} />;
            })}
          </datalist>
        </label>
        <button
          type="button"
          onClick={fetchModels}
          disabled={loading || !providerId.trim()}
          className="inline-flex h-[34px] items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--color-primary)] px-2.5 text-[12px] font-medium text-[var(--color-on-primary)] hover:bg-[var(--color-primary-active)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          {loading ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <Search size={12} />
          )}
          {loading ? t("settings.model.fetching") : t("settings.model.fetch")}
        </button>
      </div>

      {/* Results: a scrollable checkbox list. Existing models are dimmed but
          still toggleable (re-selecting refreshes their metadata on apply). */}
      {error ? (
        <p className="px-1 py-1 text-[12px] text-[var(--color-error)]">
          {t("settings.model.fetchError")}
        </p>
      ) : results && results.length === 0 ? (
        <p className="px-1 py-1 text-[12px] text-[var(--color-muted)]">
          {t("settings.model.fetchEmpty")}
        </p>
      ) : results && results.length > 0 ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
              {t("settings.model.selectModels")}
            </span>
            <button
              type="button"
              onClick={toggleAll}
              className="text-[11px] text-[var(--color-primary)] hover:underline"
            >
              {t("settings.model.selectAll")}
            </button>
          </div>
          <ul className="flex max-h-52 flex-col gap-1 overflow-y-auto scrollbar-inset pr-0.5">
            {results.map((m) => {
              const checked = selected.has(m.id);
              const exists = existingIds.has(m.id);
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => toggle(m.id)}
                    className={`flex w-full items-center gap-2 rounded-[var(--radius-sm)] border px-2 py-1.5 text-left text-[12px] transition-colors ${
                      checked
                        ? "border-[var(--color-primary)]/30 bg-[var(--color-primary)]/5"
                        : "border-[var(--color-hairline)] bg-[var(--color-canvas)] hover:bg-[var(--color-surface-card)]"
                    }`}
                  >
                    <span
                      className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border ${
                        checked
                          ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-on-primary)]"
                          : "border-[var(--color-hairline)]"
                      }`}
                    >
                      {checked && <Check size={10} strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-[var(--color-ink)]">
                          {m.id}
                        </span>
                        {m.name && m.name !== m.id && (
                          <span className="truncate text-[var(--color-muted)]">
                            {m.name}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] text-[var(--color-muted-soft)]">
                        <span>ctx {m.contextWindow.toLocaleString()}</span>
                        {m.reasoning && (
                          <span className="text-[var(--color-primary)]">
                            {t("settings.model.reasoning")}
                          </span>
                        )}
                        {exists && (
                          <span className="italic text-[var(--color-muted-soft)]">
                            ✓
                          </span>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <span className="text-[11px] text-[var(--color-muted-soft)]">
          {selected.size > 0
            ? t("settings.model.applySelected", { count: selected.size })
            : ""}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-[var(--radius-sm)] px-2.5 py-1 text-[12px] text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
          >
            {t("settings.model.cancel")}
          </button>
          <button
            type="button"
            onClick={apply}
            disabled={selected.size === 0}
            className="rounded-[var(--radius-sm)] bg-[var(--color-primary)] px-2.5 py-1 text-[12px] font-medium text-[var(--color-on-primary)] hover:bg-[var(--color-primary-active)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            {t("settings.model.save")}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Skills ──────────────────────────────────────────────────────────────

function SkillsSection() {
  const { t } = useTranslation();
  const [skills, setSkills] = useState<SkillDto[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    setLoading(true);
    try {
      const result = await api.skills();
      setSkills(result);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Optimistic toggle: flip the local row immediately so the switch feels
  // instant, then PATCH the backend. On failure we roll back and surface the
  // error text. The backend evicts cached harnesses, so the new state applies
  // to the next turn's system prompt.
  const toggle = useCallback(
    async (skill: SkillDto, enabled: boolean) => {
      setSkills((prev) =>
        (prev ?? []).map((s) => (s.name === skill.name ? { ...s, enabled } : s)),
      );
      try {
        await api.setSkillEnabled(skill.name, enabled);
      } catch {
        // Roll back on failure.
        setSkills((prev) =>
          (prev ?? []).map((s) =>
            s.name === skill.name ? { ...s, enabled: skill.enabled } : s,
          ),
        );
      }
    },
    [],
  );

  const enabledCount = skills?.filter((s) => s.enabled).length ?? 0;

  const title =
    skills && !loading
      ? skills.length === 1
        ? t("settings.skills.summarySingle", {
            total: skills.length,
            enabled: enabledCount,
          })
        : t("settings.skills.summary", {
            total: skills.length,
            enabled: enabledCount,
          })
      : t("settings.skills.title");

  return (
    <FieldGroup title={title}>
      {loading ? (
        <p className="px-1 py-6 text-center text-[13px] text-[var(--color-muted)]">
          {t("settings.skills.loading")}
        </p>
      ) : error ? (
        <p className="px-1 py-6 text-center text-[13px] text-[var(--color-error)]">
          {t("settings.skills.loadError")}
        </p>
      ) : !skills || skills.length === 0 ? (
        <p className="px-1 py-6 text-center text-[13px] text-[var(--color-muted)]">
          {t("settings.skills.empty")}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {skills.map((skill) => (
            <SkillCard key={skill.name} skill={skill} onToggle={toggle} />
          ))}
        </div>
      )}
    </FieldGroup>
  );
}

function SkillCard({
  skill,
  onToggle,
}: {
  skill: SkillDto;
  onToggle: (skill: SkillDto, enabled: boolean) => void;
}) {
  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {/* Title row: skill name as a monospace label — skills are referenced
              by name (slash command / available_skills), so the raw id reads
              better than a prettified label. */}
          <p className="truncate font-mono text-[13px] font-medium text-[var(--color-ink)]">
            {skill.name}
          </p>
          {/* Description on its own line; muted body tone per the design system
              (body-sm for secondary text inside a card). */}
          <p className="mt-1 break-words text-[12px] leading-relaxed text-[var(--color-muted)]">
            {skill.description}
          </p>
          {!skill.enabled && (
            <p className="mt-1.5 text-[11px] text-[var(--color-muted-soft)]">
              {/* No translation here: this is a system-level hint about how the
                  toggle interacts with the slash menu. */}
              Hidden from the model
            </p>
          )}
        </div>
        {/* Toggle pinned top-right so the enable/disable state is the primary
            affordance, matching the Row+Toggle pattern used in General. */}
        <div className="shrink-0 pt-0.5">
          <Toggle
            checked={skill.enabled}
            onChange={(v) => onToggle(skill, v)}
            aria-label={skill.name}
          />
        </div>
      </div>
    </div>
  );
}

// ── MCP Servers ────────────────────────────────────────────────────────

function McpSection() {
  const { t } = useTranslation();
  const [servers, setServers] = useState<McpServerDto[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    setLoading(true);
    try {
      const result = await api.mcpServers();
      setServers(result);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The list endpoint lazily triggers the (heavy) MCP connect on the server
  // side, so the first load can take a moment — reflected by `loading`. A
  // manual refresh re-fetches to pick up a server that reconnected after a
  // failed first attempt.
  const onRefresh = () => {
    setRefreshing(true);
    void load();
  };

  // Optimistic enable/disable toggle: flip the local row so the switch feels
  // instant, then PATCH the backend (which tears down / connects the live MCP
  // client and evicts cached harnesses). On failure we roll back. Re-enabling
  // a server needs a real reconnect round-trip on the server, so a manual
  // refresh after enabling surfaces the now-connected tools.
  const toggle = useCallback(
    async (name: string, enabled: boolean) => {
      setServers((prev) =>
        (prev ?? []).map((s) =>
          s.name === name ? { ...s, disabled: !enabled } : s,
        ),
      );
      try {
        await api.setMcpServerDisabled(name, enabled);
        // The enable path reconnects asynchronously; refetch to pick up tools.
        if (enabled) void load();
      } catch {
        setServers((prev) =>
          (prev ?? []).map((s) =>
            s.name === name ? { ...s, disabled: enabled } : s,
          ),
        );
      }
    },
    [load],
  );

  const connectedCount = servers?.filter((s) => s.status === "connected").length ?? 0;

  return (
    <FieldGroup
      title={
        servers && !loading
          ? t("settings.mcp.summary", { total: servers.length, connected: connectedCount })
          : t("settings.mcp.servers")
      }
    >
      <div className="flex justify-end pb-1">
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading || refreshing}
          className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1 text-[12px] text-[var(--color-muted)] transition-colors hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
          {t("settings.mcp.refresh")}
        </button>
      </div>

      {loading ? (
        <p className="px-1 py-6 text-center text-[13px] text-[var(--color-muted)]">
          {t("settings.mcp.loading")}
        </p>
      ) : error ? (
        <p className="px-1 py-6 text-center text-[13px] text-[var(--color-error)]">
          {t("settings.mcp.loadError")}
        </p>
      ) : !servers || servers.length === 0 ? (
        <p className="px-1 py-6 text-center text-[13px] text-[var(--color-muted)]">
          {t("settings.mcp.empty")}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {servers.map((server) => (
            <McpServerCard
              key={server.name}
              server={server}
              onToggle={toggle}
            />
          ))}
        </div>
      )}
    </FieldGroup>
  );
}

function McpServerCard({
  server,
  onToggle,
}: {
  server: McpServerDto;
  onToggle: (name: string, enabled: boolean) => void;
}) {
  const { t } = useTranslation();

  const statusDot = dotForStatus(server.status);
  // A disabled server reads as "Disconnected" on the wire (its client is torn
  // down); surface the intentional "Disabled" label so the row's state matches
  // the toggle rather than looking like a failed connect.
  const statusLabel = t(
    server.disabled ? "settings.mcp.disabled" : `settings.mcp.${server.status}`,
  );
  const fullCommand = server.args.length
    ? `${server.command} ${server.args.join(" ")}`
    : server.command;

  return (
    <div className="rounded-[var(--radius-md)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] p-3">
      <header className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`h-2 w-2 shrink-0 rounded-full ${statusDot}`} />
          <span className="truncate text-[13px] font-medium text-[var(--color-ink)]">
            {server.name}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-[11px] uppercase tracking-wide text-[var(--color-muted-soft)]">
            {statusLabel}
          </span>
          {/* Enable/disable lives on the MCP card — this is the management
              surface for the synthetic mcp-* skill each server produces, so it
              does not duplicate the Settings → Skills toggle. */}
          <Toggle
            checked={!server.disabled}
            onChange={(v) => onToggle(server.name, v)}
            aria-label={server.name}
          />
        </div>
      </header>

      <p
        className="mt-1.5 truncate font-mono text-[12px] text-[var(--color-muted)]"
        title={fullCommand}
      >
        {fullCommand}
      </p>

      {server.status === "error" && server.error ? (
        <p className="mt-1.5 break-words text-[12px] text-[var(--color-error)]">
          {server.error}
        </p>
      ) : null}

      <div className="mt-2 border-t border-[var(--color-hairline-soft)] pt-2">
        <p className="pb-1 text-[11px] font-medium uppercase tracking-[1.5px] text-[var(--color-muted-soft)]">
          {t("settings.mcp.toolsCount", { count: server.toolCount })}
        </p>
        {server.tools.length > 0 ? (
          <ul className="space-y-1">
            {server.tools.map((tool) => (
              <li key={tool.name} className="flex min-w-0 flex-col gap-0.5">
                <span className="font-mono text-[12px] text-[var(--color-body-strong)]">
                  {tool.name}
                </span>
                {tool.description ? (
                  <span className="text-[12px] leading-relaxed text-[var(--color-muted)]">
                    {tool.description}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[12px] text-[var(--color-muted-soft)]">
            {t("settings.mcp.noTools")}
          </p>
        )}
      </div>
    </div>
  );
}

// Status → status-dot token. Connected reads as success-green, error as the
// warm error-red, and disconnected/connecting fall to the muted scale so a
// non-green dot clearly signals "not ready" without inventing new colors. The
// toggle (not the dot) is the source of truth for the disabled/"off" state —
// the dot only reflects live connection state, so we don't need a special
// color for disabled.
function dotForStatus(status: string): string {
  switch (status) {
    case "connected":
      return "bg-[var(--color-success)]";
    case "error":
      return "bg-[var(--color-error)]";
    default:
      return "bg-[var(--color-muted-soft)]";
  }
}

// ── Shared primitives ───────────────────────────────────────────────────
//
// (MCP section defined above; shared field/control primitives below.)

function FieldGroup({
  title,
  children,
  fill,
}: {
  title: string;
  children: React.ReactNode;
  /** When true, the group fills its parent's available height (flex-1 +
   *  min-h-0) and stretches its body to match — used by the Model section so its
   *  inner rail + detail panes own their own scroll instead of the body. Other
   *  sections stay content-height. */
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
  fill,
  children,
}: {
  label: string;
  hint?: string;
  compact?: boolean;
  /** When true, the field fills its parent's remaining height (flex-1 + min-h-0)
   *  as a column — used for the selected-models list so it, not the whole
   *  detail pane, is what scrolls when space is short. */
  fill?: boolean;
  children: React.ReactNode;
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

function Select<T extends string>({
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
