import { useCallback, useEffect, useRef, useState } from 'react';
import { snapshotFetch } from '../../../utils/snapshotFetch';
import type { TodaySummary, TodayOperation } from './CashierHojeFinanceiro';

export type TodayResponse = TodaySummary | (TodayOperation & { financeiro_disponivel: false });

export function hasTodayFinance(value: TodayResponse | null): value is TodaySummary {
  return Boolean(value && 'hoje' in value && value.financeiro_disponivel !== false);
}

function isSummary(value: unknown): value is TodayResponse {
  if (!value || typeof value !== 'object') return false;
  const data = value as TodaySummary;
  if (data.ativacao != null && (typeof data.ativacao.catalogo !== 'boolean' || typeof data.ativacao.horarios !== 'boolean' || typeof data.ativacao.pagamento !== 'boolean')) return false;
  if (data.alertas !== undefined && (!Array.isArray(data.alertas) || !data.alertas.every(row => row && typeof row.id === 'string' && typeof row.quantidade === 'number' && row.quantidade > 0))) return false;
  if (data.financeiro_disponivel === false) return !('hoje' in data) && !('mes' in data);
  const valid = (row: TodaySummary['hoje'] | undefined) => Boolean(row && Number.isFinite(row.recebido) && Number.isInteger(row.pedidos) && row.pedidos >= 0 && Number.isFinite(row.ticket_medio));
  if (data.ritmo !== undefined && (!Number.isInteger(data.ritmo.amostras) || data.ritmo.amostras < 0 || ![data.ritmo.mediana,data.ritmo.p25,data.ritmo.p75].every(value => value === null || Number.isFinite(value)))) return false;
  if (typeof data.corte_local !== 'string' || !Number.isFinite(Date.parse(data.corte_local))) return false;
  const cut = Number(data.corte_local?.slice(11,13)) * 60 + Number(data.corte_local?.slice(14,16));
  for (const curve of [data.ritmo?.curva, data.ritmo?.curva_horaria]) {
    if (curve === undefined) continue;
    if (!Array.isArray(curve) || curve.length > 26 || !curve.every((row, index) =>
      row && Number.isInteger(row.minuto) && row.minuto >= 0 && row.minuto <= 1440
      && (!index || row.minuto > curve[index-1].minuto)
      && [row.p25, row.mediana, row.p75].every(Number.isFinite)
      && row.p25 <= row.mediana && row.mediana <= row.p75
      && (row.minuto > cut ? row.recebido === null : Number.isFinite(row.recebido)))) return false;
  }
  if (data.mes !== undefined && (!valid(data.mes) || typeof data.mes.inicio !== 'string'
    || !Array.isArray(data.mes.dias) || !data.mes.dias.every(row => typeof row?.data === 'string' && Number.isFinite(row.total) && Number.isInteger(row.quantidade_pedidos))
    || (data.mes.meta !== null && (!data.mes.meta || !Number.isFinite(data.mes.meta.valor) || !Number.isFinite(data.mes.meta.percentual))))) return false;
  const history = data.mes?.historico;
  if (history !== undefined && (!Array.isArray(history) || history.length > 56 || !history.every(row =>
    typeof row?.data === 'string' && Number.isFinite(row.total) && Number.isInteger(row.quantidade_pedidos)
    && row.quantidade_pedidos >= 0 && (row.aberto === undefined || typeof row.aberto === 'boolean')))) return false;
  const validDistribution = (values: unknown) => Array.isArray(values) && values.every(row => row && typeof row.id === 'string' && Number.isFinite(row.valor) && (row.percentual === null || Number.isFinite(row.percentual)));
  if (data.mes?.origens !== undefined && !validDistribution(data.mes.origens)) return false;
  if (data.mes?.pagamentos !== undefined && !validDistribution(data.mes.pagamentos)) return false;
  return valid(data.hoje) && typeof data.corte_local === 'string' && typeof data.fuso === 'string';
}

/** A single cancellable read per screen; reconcile on payment updates/focus, no polling. */
export type TodaySnapshotCache = { data?: TodayResponse; readAt?: number };
export function useTodaySummary(apiBaseUrl: string, authorization: string, cache?: TodaySnapshotCache) {
  const [data, setData] = useState<TodayResponse | null>(cache?.data ?? null);
  const [state, setState] = useState<'loading' | 'loaded' | 'error'>(cache?.data?'loaded':'loading');
  const [readAt, setReadAt] = useState<number|undefined>(cache?.readAt);
  const request = useRef<AbortController | null>(null);
  const lastRead = useRef(0);
  const activationPending = useRef(false);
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
        activationPending.current = Boolean(value.ativacao);
        const stamp = Date.now();
        if (cache) {cache.data=value;cache.readAt=stamp;}
        setReadAt(stamp);
        setData(value);
        setState('loaded');
      }
    } catch {
      if (!controller.signal.aborted) setState('error');
    }
  }, [apiBaseUrl, authorization, cache]);
  useEffect(() => {
    void refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reconcile = () => {
      if (document.hidden) return;
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 250);
    };
    const offline = () => {
      clearTimeout(timer);
      request.current?.abort();
      setState('error');
    };
    const onFocus = () => { if (Date.now() - lastRead.current >= 1500) reconcile(); };
    const onOrders = () => { if (activationPending.current) reconcile(); };
    window.addEventListener('koma_cash_updated', reconcile);
    window.addEventListener('koma_orders_updated', onOrders);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    window.addEventListener('online', reconcile);
    window.addEventListener('offline', offline);
    return () => {
      clearTimeout(timer);
      request.current?.abort();
      window.removeEventListener('koma_cash_updated', reconcile);
      window.removeEventListener('koma_orders_updated', onOrders);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      window.removeEventListener('online', reconcile);
      window.removeEventListener('offline', offline);
    };
  }, [refresh]);
  return { data, state, refresh, readAt };
}
