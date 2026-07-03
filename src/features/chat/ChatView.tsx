// The conversation view is a thin shell around a react-window virtual list.
// Rows have dynamic heights (markdown, tool diffs, Mermaid), measured lazily.
//
// The react-window scroll container fills the whole main pane, so the
// scrollbar sits flush against the pane's right edge. Each row is itself
// centered with max-w-3xl so the message column stays narrow while the
// scrollbar lives in the wide gutter outside it.
//
// A tab strip above the list switches between the main conversation and any
// subagent conversations opened as tabs. Subagents are normal conversations;
// their transcript comes from the SubagentTabs context (history replay +
// live polling), rendered by the same `ChatVirtualList`.
import { Bot, X } from "lucide-react";
import { ChatVirtualList } from "./ChatVirtualList";
import { useSubagentTabs } from "./SubagentTabs";
import { useAppStore } from "../../store/app";

export function ChatView() {
  const messages = useAppStore((s) => s.messages);
  const { tabs, activeTab, setActiveTab, closeTab } = useSubagentTabs();

  const activeSubagent = activeTab
    ? tabs.find((t) => t.convId === activeTab)
    : null;
  const entries = activeSubagent ? activeSubagent.messages : messages;

  return (
    <div className="flex h-full flex-col">
      {tabs.length > 0 ? (
        <div className="flex shrink-0 items-center gap-0.5 border-b border-[var(--color-hairline)] bg-[var(--color-surface-soft)] px-2 py-1">
          <TabButton
            active={activeTab === null}
            onClick={() => setActiveTab(null)}
            label="Main"
          />
          {tabs.map((t) => (
            <TabButton
              key={t.convId}
              active={activeTab === t.convId}
              onClick={() => setActiveTab(t.convId)}
              onClose={() => closeTab(t.convId)}
              icon={<Bot size={12} className="shrink-0 text-[var(--color-accent-teal)]" />}
              label={t.agent}
              streaming={t.streaming}
            />
          ))}
        </div>
      ) : null}
      <div className="flex-1 overflow-hidden">
        <ChatVirtualList entries={entries} key={activeTab ?? "main"} />
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  onClose,
  icon,
  label,
  streaming,
}: {
  active: boolean;
  onClick: () => void;
  onClose?: () => void;
  icon?: React.ReactNode;
  label: string;
  streaming?: boolean;
}) {
  return (
    <div
      className={`group flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2 py-1 text-[12px] transition-colors ${
        active
          ? "bg-[var(--color-surface-card)] text-[var(--color-ink)]"
          : "text-[var(--color-muted-soft)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-muted)]"
      }`}
    >
      <button type="button" onClick={onClick} className="flex items-center gap-1.5">
        {icon}
        <span className="max-w-[12rem] truncate font-mono">{label}</span>
        {streaming ? (
          <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--color-accent-amber)]" />
        ) : null}
      </button>
      {onClose ? (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close tab"
          className="ml-0.5 rounded-[var(--radius-xs)] p-0.5 text-[var(--color-muted-soft)] opacity-0 transition-opacity hover:bg-[var(--color-hairline-soft)] group-hover:opacity-100"
        >
          <X size={12} />
        </button>
      ) : null}
    </div>
  );
}
