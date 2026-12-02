import React, { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";

interface SuperAdminDialogProps {
  title: string;
  subtitle?: string;
  open?: boolean;
  onClose: () => void;
  busy?: boolean;
  size?: "sm" | "md" | "lg" | "xl";
  testId?: string;
  closeLabel?: string;
  dismissOnOutsideClick?: boolean;
  headerExtra?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

export function SuperAdminDialog({
  title,
  subtitle,
  open = true,
  onClose,
  busy = false,
  size = "md",
  testId,
  closeLabel = "Fechar diálogo",
  dismissOnOutsideClick = false,
  headerExtra,
  footer,
  children,
}: SuperAdminDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const pointerStartedOutsideRef = useRef(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (typeof dialog.showModal === "function") {
        if (!dialog.open) {
          try {
            dialog.showModal();
          } catch {
            dialog.setAttribute("open", "");
          }
        }
      } else {
        dialog.setAttribute("open", "");
      }
    } else if (dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
  }, [open]);

  if (!open) return null;

  const isOutsideDialog = (event: React.PointerEvent<HTMLDialogElement>, dialog: HTMLDialogElement) => {
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left
      || event.clientX > rect.right
      || event.clientY < rect.top
      || event.clientY > rect.bottom
    );
  };

  return (
    <dialog
      ref={dialogRef}
      data-size={size}
      data-testid={testId}
      aria-labelledby={titleId}
      className="sa-dialog"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onPointerDown={(event) => {
        const dialog = dialogRef.current;
        if (!dialog || !dismissOnOutsideClick || busy) {
          pointerStartedOutsideRef.current = false;
          return;
        }
        pointerStartedOutsideRef.current = isOutsideDialog(event, dialog);
      }}
      onPointerUp={(event) => {
        const dialog = dialogRef.current;
        if (!dialog || !dismissOnOutsideClick || busy) return;
        const endedOutside = isOutsideDialog(event, dialog);
        const shouldClose = pointerStartedOutsideRef.current && endedOutside;
        pointerStartedOutsideRef.current = false;
        if (shouldClose) onClose();
      }}
    >
      <header className="flex items-start justify-between gap-4 border-b border-koma-border px-5 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="font-display text-base font-bold tracking-tight text-koma-foreground sm:text-lg">
            {title}
          </h2>
          {subtitle && (
            <p className="mt-0.5 text-xs text-koma-muted">{subtitle}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {headerExtra}
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={closeLabel}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-koma-border bg-koma-raised text-koma-secondary transition-colors hover:border-koma-border-strong hover:text-koma-foreground disabled:opacity-50"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        {children}
      </div>

      {footer && (
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-koma-border px-5 py-3.5">
          {footer}
        </footer>
      )}
    </dialog>
  );
}
