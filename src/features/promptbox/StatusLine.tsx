// The mono status line straddling the arc's top border: model · thinking · cwd ·
// git branch · context usage. Interactive chips expose lightweight popovers for
// model and thinking selection.
import { ChevronRight, Folder, GitBranch, Hexagon, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { BrandMark } from "../../components/BrandMark";
import { Popover } from "../../components/Popover";
import { useAppStore } from "../../store/app";
import type { ModelRef, ModelSummary } from "../../lib/api";

interface StatusLineProps {
  cwd?: string;
  gitBranch?: string;
  contextPct?: number;
  contextWindow?: number;
  onPickDirectory?: () => void;
  popoverPlacement?: "above" | "below";
}

export function StatusLine({
  cwd,
  gitBranch,
  contextPct,
  contextWindow,
  onPickDirectory,
  popoverPlacement = "below",
}: StatusLineProps) {
  const {
    models,
    model,
    activeCwd: storeCwd,
    conversationId,
    branchesOpen,
    branchFromEntryId,
    setModel,
    setThinkingLevel,
    toggleBranches,
  } = useAppStore(
    useShallow((s) => ({
      models: s.models,
      model: s.model,
      activeCwd: s.activeCwd,
      conversationId: s.conversationId,
      branchesOpen: s.branchesOpen,
      branchFromEntryId: s.branchFromEntryId,
      setModel: s.setModel,
      setThinkingLevel: s.setThinkingLevel,
      toggleBranches: s.toggleBranches,
    })),
  );
  const { t } = useTranslation();
  const [modelOpen, setModelOpen] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [query, setQuery] = useState("");
  // A conversation is bound to its working directory: once we're viewing (or
  // streaming into) a real conversation, switching cwd mid-chat makes no sense,
  // so the folder chip becomes a static label instead of a button. New task /
  // empty state keep it interactive.
  const dirLocked = conversationId !== null;

  const currentModel = useMemo(
    () => findModel(models, model.model),
    [models, model.model],
  );
  const modelLabel = currentModel?.name ?? model.model?.modelId ?? "model";
  const thinkingLevels = currentModel?.thinkingLevels.length
    ? currentModel.thinkingLevels
    : ["off", "minimal", "low", "medium", "high", "xhigh"];
  const visibleCwd = cwd ?? storeCwd;

  const groupedModels = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? models.filter((m) =>
          `${m.name} ${m.id} ${m.provider}`.toLowerCase().includes(needle),
        )
      : models;

    return filtered.reduce<Record<string, ModelSummary[]>>((groups, m) => {
      (groups[m.provider] ??= []).push(m);
      return groups;
    }, {});
  }, [query, models]);
  const ctx = fmtCtx(contextPct, contextWindow);

  return (
    <div className="prompt-legend prompt-legend-top flex items-center overflow-visible px-3 py-1 font-mono text-[12px] text-[var(--color-muted)] select-none whitespace-nowrap">
      <BrandMark size={14} />
      <Rail />
      <Popover open={modelOpen} onDismiss={() => setModelOpen(false)}>
        <StatusButton
          icon={<Hexagon size={12} />}
          label={modelLabel}
          strong
          onClick={() => {
            setModelOpen((open) => !open);
            setThinkingOpen(false);
          }}
        />
        {modelOpen && (
          <ModelPicker
            groups={groupedModels}
            providers={Object.keys(groupedModels).sort()}
            query={query}
            onQuery={setQuery}
            current={model.model}
            placement={popoverPlacement}
            onPick={(picked) => {
              setModel({ provider: picked.provider, modelId: picked.id });
              setModelOpen(false);
            }}
          />
        )}
      </Popover>
      <Rail />
      <Popover open={thinkingOpen} onDismiss={() => setThinkingOpen(false)}>
        <StatusButton
          label={`◕ ${model.thinkingLevel}`}
          tone="teal"
          onClick={() => {
            setThinkingOpen((open) => !open);
            setModelOpen(false);
          }}
        />
        {thinkingOpen && (
          <ThinkingPicker
            levels={thinkingLevels}
            current={model.thinkingLevel}
            placement={popoverPlacement}
            onPick={(level) => {
              setThinkingLevel(level);
              setThinkingOpen(false);
            }}
          />
        )}
      </Popover>
      <Rail />
      {dirLocked ? (
        <Chip
          icon={<Folder size={12} />}
          label={folderName(visibleCwd)}
          title={t("status.cwdLocked")}
        />
      ) : (
        <StatusButton
          icon={<Folder size={12} />}
          label={folderName(visibleCwd)}
          ariaLabel={visibleCwd ? t("status.cwdChange") : t("status.cwdChoose")}
          onClick={onPickDirectory}
        />
      )}
      {gitBranch && (
        <>
          <Rail />
          <Chip icon={<GitBranch size={12} />} label={gitBranch} />
        </>
      )}
      {ctx && (
        <>
          <Rail />
          <Chip label={`◫ ${ctx}`} />
        </>
      )}
      {/* Toggle the branch/fork tree panel. Only relevant once a conversation
          is active (the tree is per-project). */}
      {conversationId && (
        <>
          <Rail />
          <StatusButton
            icon={<GitBranch size={12} />}
            tone={branchesOpen ? "teal" : undefined}
            ariaLabel={t("branches.open")}
            onClick={() => toggleBranches()}
          />
        </>
      )}
      {/* Pure indicator (not clickable) shown while a branch preview is in
          flight: the chat is temporarily cropped to the branch point and the
          PromptBox is waiting for the message that will name + commit the
          branch. Esc cancels it (handled in the store). */}
      {branchFromEntryId && (
        <>
          <Rail />
          <Chip
            icon={<GitBranch size={12} />}
            label={t("branches.preview")}
            tone="teal"
            title={t("branches.previewHint")}
          />
        </>
      )}
    </div>
  );
}

function ModelPicker({
  groups,
  providers,
  query,
  current,
  placement,
  onQuery,
  onPick,
}: {
  groups: Record<string, ModelSummary[]>;
  providers: string[];
  query: string;
  current?: ModelRef;
  placement: "above" | "below";
  onQuery: (query: string) => void;
  onPick: (model: ModelSummary) => void;
}) {
  // Focus the search field when the popover opens (equivalent to the old
  // `autoFocus`, but explicit so it doesn't trip the no-autofocus rule, which
  // guards against focus-stealing on full page load — this only mounts with
  // the popover).
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    searchRef.current?.focus();
  }, []);
  return (
    <div className={`status-popover status-popover-${placement} w-[360px]`}>
      <label className="flex h-10 items-center gap-2 border-b border-[var(--color-hairline)] px-3 text-[var(--color-muted-soft)]">
        <Search size={13} />
        <input
          ref={searchRef}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          placeholder="Search models"
          className="min-w-0 flex-1 bg-transparent text-[14px] leading-[1.55] text-[var(--color-ink)] outline-none placeholder:text-[var(--color-muted-soft)]"
        />
      </label>
      <div className="max-h-[320px] overflow-y-auto p-2">
        {providers.map((provider) => (
          <section key={provider} className="not-first:mt-3">
            <p className="px-2 pb-1 text-[11px] font-medium tracking-[1.5px] text-[var(--color-muted-soft)] uppercase">
              {provider}
            </p>
            <div className="space-y-0.5">
              {groups[provider].map((model) => {
                const active = current?.provider === model.provider && current.modelId === model.id;
                return (
                  <button
                    type="button"
                    key={`${model.provider}/${model.id}`}
                    onClick={() => onPick(model)}
                    className={`flex w-full items-center justify-between gap-3 rounded-[var(--radius-md)] px-3 py-2 text-left text-[14px] leading-[1.55] ${
                      active
                        ? "bg-[var(--color-surface-card)] text-[var(--color-ink)]"
                        : "text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{model.name}</span>
                      <span className="block truncate text-[12px] text-[var(--color-muted-soft)]">
                        {model.id}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-[var(--color-surface-card)] px-2 py-0.5 text-[12px] font-medium text-[var(--color-muted)]">
                      {fmtCtx(0, model.contextWindow)?.slice(4) ?? ""}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {providers.length === 0 && (
          <p className="px-2 py-6 text-center text-[14px] text-[var(--color-muted-soft)]">
            No models found.
          </p>
        )}
      </div>
    </div>
  );
}

function ThinkingPicker({
  levels,
  current,
  placement,
  onPick,
}: {
  levels: string[];
  current: string;
  placement: "above" | "below";
  onPick: (level: string) => void;
}) {
  return (
    <div className={`status-popover status-popover-${placement} w-40 p-2`}>
      {levels.map((level) => (
        <button
          type="button"
          key={level}
          onClick={() => onPick(level)}
          className={`block w-full rounded-[var(--radius-md)] px-3 py-2 text-left text-[14px] leading-[1.55] ${
            current === level
              ? "bg-[var(--color-surface-card)] text-[var(--color-ink)]"
              : "text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
          }`}
        >
          {level}
        </button>
      ))}
    </div>
  );
}

function Rail() {
  return (
    <ChevronRight
      size={12}
      className="status-rail shrink-0 text-[var(--color-muted-soft)]"
      aria-hidden="true"
    />
  );
}

function StatusButton({
  icon,
  label,
  strong,
  tone,
  onClick,
  ariaLabel,
}: {
  icon?: React.ReactNode;
  label?: string;
  strong?: boolean;
  tone?: "teal";
  onClick?: () => void;
  ariaLabel?: string;
}) {
  const color = tone === "teal" ? "var(--color-accent-teal)" : undefined;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel ?? label}
      className={`inline-flex max-w-[220px] items-center gap-1 truncate rounded-[var(--radius-sm)] px-1 py-0.5 hover:bg-[var(--color-surface-card)] ${strong ? "text-[var(--color-ink)]" : ""}`}
      style={color ? { color } : undefined}
    >
      {icon}
      {label && <span className="truncate">{label}</span>}
    </button>
  );
}

function Chip({
  icon,
  label,
  title,
  tone,
}: {
  icon?: React.ReactNode;
  label?: string;
  title?: string;
  tone?: "teal";
}) {
  const color = tone === "teal" ? "var(--color-accent-teal)" : undefined;
  return (
    <span
      title={title}
      className="inline-flex max-w-[220px] items-center gap-1 truncate px-1 py-0.5"
      style={color ? { color } : undefined}
    >
      {icon}
      {label && <span className="truncate">{label}</span>}
    </span>
  );
}

function findModel(models: ModelSummary[], ref?: ModelRef) {
  if (!ref) return undefined;
  return models.find((m) => m.provider === ref.provider && m.id === ref.modelId);
}

function fmtCtx(contextPct?: number, contextWindow?: number) {
  if (contextPct == null) return null;
  const windowStr =
    contextWindow != null
      ? contextWindow >= 1_000_000
        ? `${(contextWindow / 1_000_000).toFixed(0)}M`
        : `${Math.round(contextWindow / 1000)}K`
      : "";
  return `${contextPct.toFixed(1)}%${windowStr ? `/${windowStr}` : ""}`;
}

/** Show just the directory's own name (basename), not its full path. Returns
 *  undefined when no cwd is set, so the status chip renders as an affordance to
 *  pick a directory. */
function folderName(cwd?: string | null): string | undefined {
  if (!cwd) return undefined;
  if (cwd === "/" || cwd === "") return "/";
  const trimmed = cwd.replace(/\/+$/, "");
  const idx = trimmed.lastIndexOf("/");
  if (idx < 0) return trimmed;
  const base = trimmed.slice(idx + 1);
  return base || trimmed;
}
