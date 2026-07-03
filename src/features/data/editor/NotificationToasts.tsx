// Toast notifications fired by the rule engine. Renders the store's
// `notifications` for the active table as a stack in the bottom-right; each
// auto-dismisses after a few seconds. Pure presentation — the store owns the
// list and the dismiss action.
import { useEffect } from "react";
import { Bell, X } from "lucide-react";
import { useDataStore } from "../store";

export function NotificationToasts({ tableId }: { tableId: string }) {
  // Select the raw list (stable reference between unrelated store changes) and
  // filter in render. Returning a fresh array from the selector would make
  // zustand's useSyncExternalStore think the selection changed every update.
  const allNotifications = useDataStore((s) => s.notifications);
  const dismiss = useDataStore((s) => s.dismissNotification);
  const notifications = allNotifications
    .filter((n) => n.tableId === tableId)
    .slice(0, 4);

  // Auto-dismiss each toast after 5s. Keyed on the visible ids (joined) so the
  // effect only re-subscribes when the *set* of toasts changes — not on every
  // store-driven re-render (e.g. source ticks), which would keep resetting the
  // timers and the toasts would never dismiss.
  const visibleIds = notifications.map((n) => n.id).join(",");
  useEffect(() => {
    if (notifications.length === 0) return;
    const timers = notifications.map((n) =>
      setTimeout(() => dismiss(n.id), 5000),
    );
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleIds, dismiss]);

  if (notifications.length === 0) return null;

  return (
    <div className="pointer-events-none absolute bottom-4 right-4 z-50 flex flex-col gap-2">
      {notifications.map((n) => (
        <div
          key={n.id}
          className="pointer-events-auto flex w-72 items-start gap-2 rounded-[var(--radius-lg)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] px-3 py-2.5 shadow-[var(--shadow-elevated)]"
        >
          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--color-primary)]/10 text-[var(--color-primary)]">
            <Bell size={12} />
          </span>
          <span className="min-w-0 flex-1 text-[13px] text-[var(--color-ink)]">{n.message}</span>
          <button
            type="button"
            onClick={() => dismiss(n.id)}
            className="shrink-0 rounded p-0.5 text-[var(--color-muted-soft)] hover:text-[var(--color-ink)]"
            aria-label="dismiss"
          >
            <X size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
