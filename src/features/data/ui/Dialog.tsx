// Hand-built modal — mirrors the SettingsOverlay scrim+motion pattern.
// No dialog primitive library exists in Retaw; this is the convention.
// scrim (`--color-scrim`) + cream motion card (`--radius-xl` + hairline +
// `--shadow-elevated`), closes on ESC or backdrop click. `stopPropagation` on
// the card keeps inner clicks from dismissing.
import { useEffect, type ReactNode } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X } from "lucide-react";

export function Dialog({
  open,
  onClose,
  title,
  children,
  width = "min(560px,94vw)",
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  /** Tailwind width class/expr for the card. */
  width?: string;
  footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="dialog"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-scrim)] p-6"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.99 }}
            transition={{ type: "spring", stiffness: 340, damping: 30 }}
            onClick={(e) => e.stopPropagation()}
            className={`flex max-h-[88vh] w-[${width}] flex-col overflow-hidden rounded-[var(--radius-xl)] border border-[var(--color-hairline)] bg-[var(--color-canvas)] shadow-[var(--shadow-elevated)]`}
            // width is also set via style to guarantee Tailwind picks up the
            // arbitrary value (dynamic class names aren't seen by the compiler).
            style={{ width: "min(560px,94vw)" }}
          >
            {title && (
              <header className="flex shrink-0 items-center justify-between border-b border-[var(--color-hairline)] px-5 py-3">
                <h2 className="font-display text-[18px] text-[var(--color-ink)]">{title}</h2>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close"
                  className="rounded-[var(--radius-sm)] p-1 text-[var(--color-muted)] hover:bg-[var(--color-surface-card)] hover:text-[var(--color-ink)]"
                >
                  <X size={16} />
                </button>
              </header>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && (
              <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--color-hairline)] px-5 py-3">
                {footer}
              </footer>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Standard coral primary button — `button-primary` token. */
export function PrimaryButton({
  children,
  onClick,
  disabled,
  type = "button",
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className="rounded-[var(--radius-md)] bg-[var(--color-primary)] px-3.5 py-2 text-[14px] font-medium text-[var(--color-on-primary)] transition-colors hover:bg-[var(--color-primary-active)] disabled:cursor-not-allowed disabled:bg-[var(--color-primary-disabled)] disabled:text-[var(--color-muted)]"
    >
      {children}
    </button>
  );
}

/** Cream secondary button — `button-secondary` token. */
export function SecondaryButton({
  children,
  onClick,
  disabled,
  active,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center gap-1.5 rounded-[var(--radius-md)] border px-2.5 py-1.5 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        active
          ? "border-[var(--color-primary)]/30 bg-[var(--color-primary)]/5 text-[var(--color-primary)]"
          : "border-[var(--color-hairline)] bg-[var(--color-canvas)] text-[var(--color-ink)] hover:bg-[var(--color-surface-card)]"
      }`}
    >
      {children}
    </button>
  );
}
