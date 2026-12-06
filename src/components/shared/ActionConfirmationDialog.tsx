import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { containModalFocus } from '../../utils/modalFocus';

interface ActionConfirmationDialogProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  intent?: 'danger' | 'notice';
  onConfirm: () => void;
  onCancel: () => void;
}

/** A scoped confirmation owned by the initiating flow; no global browser overrides. */
export function ActionConfirmationDialog({ title, children, confirmLabel, cancelLabel, onConfirm, onCancel, intent = 'danger' }: ActionConfirmationDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelActionRef = useRef(onCancel);
  cancelActionRef.current = onCancel;
  useEffect(() => {
    const initial = cancelRef.current || confirmRef.current;
    const layer = layerRef.current;
    if (!dialogRef.current || !initial || !layer) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Native top-layer ownership is necessary above an already modal editor.
    layer.showModal();
    const release = containModalFocus(dialogRef.current, () => cancelActionRef.current(), initial);
    return () => {
      release();
      layer.close();
      if (opener?.isConnected && !opener.closest('[inert]')) opener.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <dialog ref={layerRef} role="presentation"
      style={{ margin: 0, padding: 0, border: 0, width: '100vw', height: '100dvh', maxWidth: 'none', maxHeight: 'none', background: 'transparent' }}
      onCancel={event => { event.preventDefault(); cancelActionRef.current(); }}>
    <div className="fixed inset-0 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} tabIndex={-1}
        className="w-full max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto space-y-5 rounded-2xl border border-koma-border-subtle bg-koma-card p-5 text-koma-foreground shadow-2xl">
        <div className="space-y-2">
          <h2 id={titleId} className="text-xl font-semibold">{title}</h2>
          <div id={descriptionId} className="break-words text-sm leading-relaxed text-koma-subtle">{children}</div>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row">
          {cancelLabel && <button ref={cancelRef} type="button" style={{ minHeight: 44, minWidth: 44 }} onClick={onCancel}
            className="min-h-11 flex-1 rounded-xl border border-koma-border-subtle bg-koma-raised px-4 py-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
            {cancelLabel}
          </button>}
          <button ref={confirmRef} type="button" style={{ minHeight: 44, minWidth: 44 }} onClick={onConfirm}
            className={`min-h-11 flex-1 rounded-xl px-4 py-3 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 ${intent === 'danger' ? 'bg-red-700 text-white hover:bg-red-800' : 'bg-koma-raised text-koma-foreground border border-koma-border-subtle'}`}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
    </dialog>, document.body,
  );
}
