import { useCallback, useEffect, useRef, useState } from 'react';
import { ActionConfirmationDialog } from './ActionConfirmationDialog';

export type ActionDecision = (message: string, title?: string, confirmLabel?: string) => Promise<boolean>;
type Request = { id: number; message: string; title: string; confirmLabel: string; decision: boolean };
export function userMessage(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value
    : value instanceof Error && value.message ? value.message : fallback;
}

/** The initiating owner controls lifetime. Repeated clicks never queue writes. */
export function useActionDialog(scope?: unknown) {
  const [request, setRequest] = useState<Request | null>(null);
  const sequence = useRef(0);
  const pending = useRef<Request | null>(null);
  const resolve = useRef<((value: boolean) => void) | null>(null);
  const deferredNotice = useRef<Request | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      resolve.current?.(false);
      resolve.current = null;
      pending.current = null;
      deferredNotice.current = null;
    };
  }, []);
  useEffect(() => {
    resolve.current?.(false);
    resolve.current = null;
    pending.current = null;
    deferredNotice.current = null;
    setRequest(null);
  }, [scope]);
  const ask: ActionDecision = useCallback((message, title = 'Confirmar ação?', confirmLabel = 'Confirmar') => {
    if (!mounted.current || pending.current) return Promise.resolve(false);
    const next = { id: ++sequence.current, message, title, confirmLabel, decision: true };
    pending.current = next;
    setRequest(next);
    return new Promise<boolean>(done => { resolve.current = done; });
  }, []);
  const notify = useCallback((message: unknown, title = 'Aviso do KÔMA') => {
    if (!mounted.current) return;
    const next = { id: ++sequence.current, message: userMessage(message, 'Não foi possível concluir. Revise os dados e tente novamente.'), title, confirmLabel: 'Entendi', decision: false };
    if (pending.current?.decision) { deferredNotice.current = next; return; }
    pending.current = next;
    setRequest(next);
  }, []);
  const settle = (accepted: boolean) => {
    if (!pending.current) return;
    const done = resolve.current;
    resolve.current = null;
    const next = deferredNotice.current;
    deferredNotice.current = null;
    pending.current = next;
    setRequest(next);
    done?.(accepted);
  };
  return {
    ask, notify,
    dialog: request && <ActionConfirmationDialog key={request.id} title={request.title} confirmLabel={request.confirmLabel}
      cancelLabel={request.decision ? 'Cancelar' : undefined} intent={request.decision ? 'danger' : 'notice'}
      onConfirm={() => settle(true)} onCancel={() => settle(false)}>
      <p className="whitespace-pre-line">{request.message}</p>
    </ActionConfirmationDialog>,
  };
}
