import { useCallback, useEffect, useRef, useState } from 'react';
import { snapshotFetch } from '../../../utils/snapshotFetch';
import type { TodaySummary } from './CashierHojeFinanceiro';

function isSummary(value: unknown): value is TodaySummary {
  if (!value || typeof value !== 'object') return false;
  const data = value as TodaySummary;
  const valid = (row: TodaySummary['hoje'] | undefined) => Boolean(row && Number.isFinite(row.recebido) && Number.isInteger(row.pedidos) && row.pedidos >= 0 && Number.isFinite(row.ticket_medio));
  if (data.mes !== undefined && (!valid(data.mes) || typeof data.mes.inicio !== 'string'
    || !Array.isArray(data.mes.dias) || !data.mes.dias.every(row => typeof row?.data === 'string' && Number.isFinite(row.total) && Number.isInteger(row.quantidade_pedidos))
    || (data.mes.meta !== null && (!data.mes.meta || !Number.isFinite(data.mes.meta.valor) || !Number.isFinite(data.mes.meta.percentual))))) return false;
  return valid(data.hoje) && valid(data.ontem) && (data.variacao_recebido_pct === null || Number.isFinite(data.variacao_recebido_pct)) && typeof data.corte_local === 'string' && typeof data.fuso === 'string';
}

/** A single cancellable read per screen; reconcile on payment updates/focus, no polling. */
export function useTodaySummary(apiBaseUrl: string, authorization: string) {
  const [data, setData] = useState<TodaySummary | null>(null);
  const [state, setState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const request = useRef<AbortController | null>(null);
  const lastRead = useRef(0);
  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    lastRead.current = Date.now();
    setState(previous => previous === 'loaded' ? previous : 'loading');
    try {
      const response = await snapshotFetch(`${apiBaseUrl}/relatorios/hoje`, {
        headers: { Authorization: authorization },
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('HOJE_UNAVAILABLE');
      const value: unknown = await response.json();
      if (!isSummary(value)) throw new Error('HOJE_INVALID');
      if (!controller.signal.aborted) {
        setData(value);
        setState('loaded');
      }
    } catch {
      if (!controller.signal.aborted) setState('error');
    }
  }, [apiBaseUrl, authorization]);
  useEffect(() => {
    void refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reconcile = () => {
      if (document.hidden) return;
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 250);
    };
    const onFocus = () => { if (Date.now() - lastRead.current >= 1500) reconcile(); };
    window.addEventListener('koma_cash_updated', reconcile);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      clearTimeout(timer);
      request.current?.abort();
      window.removeEventListener('koma_cash_updated', reconcile);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('online', onFocus);
    };
  }, [refresh]);
  return { data, state, refresh };
}
