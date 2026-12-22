import { useCallback, useEffect, useRef, useState } from 'react';
import type { CashierNotice } from '../cashierContracts';
import {
  fetchOnlineOrdersControl,
  invalidateOnlineOrdersControlCache,
} from '../online-menu/onlineOrdersControlClient';

interface UseOnlineOrderAutoAcceptPolicyArgs {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  showToast: CashierNotice;
}

export function useOnlineOrderAutoAcceptPolicy({
  apiBaseUrl,
  authHeaders,
  showToast,
}: UseOnlineOrderAutoAcceptPolicyArgs) {
  const [autoAccept, setAutoAccept] = useState<boolean | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'saving' | 'error'>('loading');
  const generation = useRef(0);
  const saving = useRef(false);
  const dirty = useRef(false);
  const selfDispatching = useRef(false);
  const authorization = authHeaders.Authorization || '';
  const load = useCallback(async (force = false) => {
    if (saving.current) { dirty.current = true; return; }
    const request = ++generation.current;
    setState('loading');
    try {
      const result = await fetchOnlineOrdersControl(apiBaseUrl, authorization, { force });
      if (request !== generation.current) return;
      if (!result.ok || typeof result.payload?.auto_accept !== 'boolean') {
        setState('error');
        return;
      }
      setAutoAccept(result.payload.auto_accept);
      setState('ready');
    } catch {
      if (request === generation.current) setState('error');
    }
  }, [apiBaseUrl, authorization]);

  useEffect(() => {
    setAutoAccept(null);
    void load();
    const handleControlUpdated = () => {
      if (selfDispatching.current) return;
      invalidateOnlineOrdersControlCache();
      // Other subscribers invalidate this same cache synchronously. Start
      // after dispatch so both controls can join the same fresh request.
      if (saving.current) { dirty.current = true; return; }
      const hint = ++generation.current;
      queueMicrotask(() => { if (hint === generation.current) void load(true); });
    };
    window.addEventListener('koma_online_order_control_updated', handleControlUpdated);
    return () => {
      ++generation.current;
      saving.current = dirty.current = false;
      window.removeEventListener('koma_online_order_control_updated', handleControlUpdated);
    };
  }, [load]);

  const updateAutoAccept = async (enabled: boolean) => {
    if (state !== 'ready' || saving.current) return;
    const request = ++generation.current;
    saving.current = true;
    setState('saving');
    invalidateOnlineOrdersControlCache();
    try {
      const response = await fetch(`${apiBaseUrl}/api/online-orders/auto-accept`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      const payload = await response.json().catch(() => null);
      if (request !== generation.current) return;
      if (!response.ok || typeof payload?.auto_accept !== 'boolean') {
        throw new Error(
          typeof payload?.detail === 'string'
            ? payload.detail
            : 'Não foi possível atualizar o autoaceite.',
        );
      }
      const persisted = Boolean(payload?.auto_accept);
      setAutoAccept(persisted);
      invalidateOnlineOrdersControlCache();
      selfDispatching.current = true;
      try {
        window.dispatchEvent(new Event('koma_online_order_control_updated'));
      } finally {
        selfDispatching.current = false;
      }
      showToast(
        persisted
          ? 'Autoaceite ativado no restaurante.'
          : 'Autoaceite desativado no restaurante.',
        'success',
      );
    } catch (error) {
      if (request !== generation.current) return;
      showToast(
        error instanceof Error
          ? error.message
          : 'Não foi possível atualizar o autoaceite.',
        'error',
      );
    } finally {
      if (request === generation.current) {
        saving.current = false;
        invalidateOnlineOrdersControlCache();
        if (dirty.current) {
          dirty.current = false;
          void load(true);
        } else setState('ready');
      }
    }
  };

  return {
    acceptanceState: state,
    retryAutoAccept: () => load(true),
    autoAccept,
    updateAutoAccept,
  };
}
