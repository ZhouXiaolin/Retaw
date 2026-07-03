// A minimal inline popover host: renders a relatively-positioned span and
// handles dismiss-on-outside-pointerdown + Esc. The anchor (trigger) and the
// floating panel are both passed as children; positioning is owned by the
// caller via CSS (absolute children inside this relative span).
//
// Why pointerdown (not click): a click on a sibling trigger would first
// re-open this popover before we could close it; pointerdown lets the sibling
// win the race. `onDismiss` is wrapped in useEffectEvent so the document
// listeners subscribe once per `open` instead of re-binding every render.
//
// `SlashCommandMenu` uses the same outside-click pattern but owns its own root
// element (it is itself the anchor, not a wrapper) — see useDismissOnOutside
// if you need the behaviour without the wrapper span.
import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";

export function Popover({
  open,
  onDismiss,
  children,
}: {
  open: boolean;
  onDismiss: () => void;
  children: ReactNode;
}) {
  const hostRef = useRef<HTMLSpanElement>(null);

  const onDismissEvent = useEffectEvent(onDismiss);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const host = hostRef.current;
      if (host && !host.contains(e.target as Node)) onDismissEvent();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onDismissEvent();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={hostRef} className="relative inline-flex">
      {children}
    </span>
  );
}
