import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { reportToday } from '../../../domain/reportPeriod';
import { resolvePresetPeriod, type GranularityMode, type InicioPanoramaPayload, type PanoramaPeriodQuery } from './inicioAnalyticsModel';
import type { PanoramaChartMetric } from './CashierInicioPeriodChart';

export interface AnalyticsSharedState {
  todayIso: string;
  query: PanoramaPeriodQuery;
  setQuery: (next: PanoramaPeriodQuery) => void;
  metric: PanoramaChartMetric;
  setMetric: (next: PanoramaChartMetric) => void;
  granularity: GranularityMode;
  setGranularity: (next: GranularityMode) => void;
  privacyHidden: boolean;
  setPrivacyHidden: (next: boolean) => void;
  data: InicioPanoramaPayload | null;
  loading: boolean;
  showSkeleton: boolean;
  error: string | null;
  refresh: () => void;
}

const panoramaMemoryCache = new Map<string, InicioPanoramaPayload>();

export function useInicioAnalyticsState(
  apiBaseUrl: string,
  authorization: string,
  hasAdvancedReports: boolean,
  summaryCutoff?: string,
  summaryRevision?: number,
): AnalyticsSharedState {
  const todayIso = useMemo(() => {
    const cut = summaryCutoff;
    return cut && /^\d{4}-\d{2}-\d{2}/.test(cut) ? cut.slice(0, 10) : reportToday();
  }, [summaryCutoff]);

  const [query, setQuery] = useState<PanoramaPeriodQuery>(() => resolvePresetPeriod('este_mes', todayIso));
  useEffect(() => {
    setQuery((prev) => {
      if (prev.preset !== 'este_mes' || prev.fim === todayIso) return prev;
      const synced = resolvePresetPeriod('este_mes', todayIso);
      return { ...synced, horaInicio: prev.horaInicio, horaFim: prev.horaFim };
    });
  }, [todayIso]);
  const [metric, setMetric] = useState<PanoramaChartMetric>('valor_total');
  const [granularity, setGranularity] = useState<GranularityMode>('auto');
  const [privacyHidden, setPrivacyHidden] = useState(false);
  const cacheKey = `${authorization}|${apiBaseUrl}|${query.inicio}|${query.fim}|${query.horaInicio}|${query.horaFim}`;
  const [snapshot, setSnapshot] = useState<{ key: string; payload: InicioPanoramaPayload } | null>(() => {
    if (!hasAdvancedReports || !apiBaseUrl || !authorization) return null;
    const cached = panoramaMemoryCache.get(cacheKey);
    return cached ? { key: cacheKey, payload: cached } : null;
  });
  // A render can occur before the effect for a new period/session. Never
  // label a previous snapshot with a different period or tenant context.
  const data = hasAdvancedReports && apiBaseUrl && authorization && snapshot?.key === cacheKey
    ? snapshot.payload : null;
  const [loading, setLoading] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const lastAuthRef = useRef(authorization);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  // Every accepted summary read reconciles the panorama, including
  // same-day updates that preserve the displayed cutoff.
  useEffect(() => {
    if (lastAuthRef.current !== authorization) {
      lastAuthRef.current = authorization;
      panoramaMemoryCache.clear();
      setSnapshot(null);
    }
    if (!hasAdvancedReports || !apiBaseUrl || !authorization) {
      setSnapshot(null);
      setLoading(false);
      setShowSkeleton(false);
      return;
    }

    const cached = panoramaMemoryCache.get(cacheKey);
    if (cached) {
      setSnapshot({ key: cacheKey, payload: cached });
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    const skeletonTimer = window.setTimeout(() => {
      if (!controller.signal.aborted) setShowSkeleton(true);
    }, 180);

    const params = new URLSearchParams({
      data_inicio: query.inicio,
      data_fim: query.fim,
      hora_inicio: query.horaInicio,
      hora_fim: query.horaFim,
    });

    fetch(`${apiBaseUrl}/relatorios/inicio-panorama?${params.toString()}`, {
      headers: authorization ? { Authorization: authorization } : undefined,
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as Partial<InicioPanoramaPayload>;
        if (!json?.kpis?.valor_total || !json?.series?.diario || !json?.periodo
          || json.periodo.inicio !== query.inicio || json.periodo.fim !== query.fim
          || json.periodo.hora_inicio !== query.horaInicio || json.periodo.hora_fim !== query.horaFim) {
          throw new Error('Invalid panorama payload');
        }
        return json as InicioPanoramaPayload;
      })
      .then((payload) => {
        if (controller.signal.aborted) return;
        panoramaMemoryCache.set(cacheKey, payload);
        setSnapshot({ key: cacheKey, payload });
        setError(null);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        // The legacy Today summary has no complete comparison or hourly
        // series. It must never be upgraded to an apparently real panorama.
        setSnapshot((previous) => previous?.key === cacheKey ? previous : null);
        setError('Não foi possível carregar os gráficos deste período.');
      })
      .finally(() => {
        window.clearTimeout(skeletonTimer);
        if (!controller.signal.aborted) {
          setLoading(false);
          setShowSkeleton(false);
        }
      });

    return () => {
      window.clearTimeout(skeletonTimer);
      controller.abort();
    };
  }, [apiBaseUrl, authorization, hasAdvancedReports, query, nonce, summaryRevision]);

  return {
    todayIso,
    query,
    setQuery,
    metric,
    setMetric,
    granularity,
    setGranularity,
    privacyHidden,
    setPrivacyHidden,
    data,
    loading,
    showSkeleton,
    error,
    refresh,
  };
}

