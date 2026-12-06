import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { containModalFocus } from '../../utils/modalFocus';

interface ActionConfirmationDialogProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** A scoped confirmation owned by the initiating flow; no global browser overrides. */
export function ActionConfirmationDialog({ title, children, confirmLabel, cancelLabel, onConfirm, onCancel }: ActionConfirmationDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelActionRef = useRef(onCancel);
  cancelActionRef.current = onCancel;
  useEffect(() => {
    if (!dialogRef.current || !cancelRef.current) return;
    return containModalFocus(dialogRef.current, () => cancelActionRef.current(), cancelRef.current);
  }, []);

  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} tabIndex={-1}
        className="w-full max-w-sm space-y-5 rounded-2xl border border-koma-border-subtle bg-koma-card p-5 text-koma-foreground shadow-2xl">
        <div className="space-y-2">
          <h2 id={titleId} className="text-xl font-semibold">{title}</h2>
          <div id={descriptionId} className="break-words text-sm leading-relaxed text-koma-subtle">{children}</div>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row">
          <button ref={cancelRef} type="button" onClick={onCancel}
            className="min-h-11 flex-1 rounded-xl border border-koma-border-subtle bg-koma-raised px-4 py-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
            {cancelLabel}
          </button>
          <button type="button" onClick={onConfirm}
            className="min-h-11 flex-1 rounded-xl bg-red-700 px-4 py-3 text-sm font-semibold text-white hover:bg-red-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>, document.body,
  );
}
