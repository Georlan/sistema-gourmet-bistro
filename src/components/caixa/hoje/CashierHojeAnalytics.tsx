import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Calendar as CalendarIcon,
  Eye,
  EyeOff,
  Target,
} from 'lucide-react';
import {
  buildCumulativeSeries,
  formatFullDate,
  formatShortDate,
  formatVariationPct,
  presetLabelFor,
  resolveGranularityBuckets,
  resolvePresetPeriod,
  sparklineDirection,
  variationTone,
  type GranularityMode,
  type InicioPanoramaPayload,
  type MetricKey,
  type PanoramaPeriodQuery,
  type ResolvedGranularity,
} from './inicioAnalyticsModel';
import { CashierHojePeriodModal } from './CashierHojePeriodModal';
import { reportToday } from '../../../domain/reportPeriod';

const wholeBrl = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const exactBrl = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function fmtMoney(val: number, hidden: boolean, compact = false): string {
  if (hidden) return 'R$ •••••';
  if (compact && Number.isInteger(val)) return wholeBrl.format(val);
  return compact ? wholeBrl.format(Math.round(val)) : exactBrl.format(val);
}

function cleanAxisMax(rawMax: number): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 100;
  const exp = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const frac = rawMax / exp;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return nice * exp;
}

const GRANULARITY_OPTIONS: ReadonlyArray<{ id: GranularityMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'hora', label: 'Hora' },
  { id: 'diario', label: 'Diário' },
  { id: 'semanal', label: 'Semanal' },
  { id: 'mensal', label: 'Mensal' },
];

export interface FallbackMonthData {
  corte_local?: string;
  fuso?: string;
  mes?: {
    recebido: number;
    pedidos: number;
    ticket_medio: number;
    inicio?: string;
    variacao_recebido_pct?: number | null;
    meta?: { valor: number; percentual?: number } | null;
    dias?: ReadonlyArray<{ data: string; total: number; quantidade_pedidos: number; bruto?: number; estornos?: number }>;
  } | null;
}

interface Props {
  apiBaseUrl: string;
  authorization: string;
  hasAdvancedReports: boolean;
  fallbackFinance?: FallbackMonthData | null;
  onOpenReports?: () => void;
  canOpenReports?: boolean;
  /** Renderiza a seção abaixo da dobra (Composição + Origens) separada quando desejado. */
  slot?: 'top' | 'bottom' | 'all';
  /** Estado externo compartilhado quando split em top/bottom. */
  sharedState?: AnalyticsSharedState;
}

export interface AnalyticsSharedState {
  todayIso: string;
  query: PanoramaPeriodQuery;
  setQuery: (next: PanoramaPeriodQuery) => void;
  metric: MetricKey;
  setMetric: (next: MetricKey) => void;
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

function buildFallbackPayload(
  query: PanoramaPeriodQuery,
  todayIso: string,
  fb: FallbackMonthData | null | undefined,
): InicioPanoramaPayload | null {
  if (!fb?.mes) return null;
  const expectedStart = fb.mes.inicio ?? `${todayIso.slice(0, 7)}-01`;
  const matchesCurrentMonth =
    (query.preset === 'este_mes' || (query.inicio === expectedStart && query.fim === todayIso)) &&
    query.horaInicio === '00:00' &&
    query.horaFim === '23:59';
  if (!matchesCurrentMonth) return null;
  const dias = (fb.mes.dias ?? []).map((d) => ({
    data: d.data,
    bruto: d.bruto ?? d.total,
    estornos: d.estornos ?? 0,
    liquido: d.total,
    pedidos: d.quantidade_pedidos,
    parcial: d.data === todayIso,
  }));
  const net = fb.mes.recebido ?? 0;
  const orders = fb.mes.pedidos ?? 0;
  const ticket = orders > 0 ? net / orders : 0;
  return {
    periodo: {
      inicio: query.inicio,
      fim: query.fim,
      hora_inicio: query.horaInicio,
      hora_fim: query.horaFim,
      inclui_hoje: query.fim === todayIso,
      parcial_ate: query.fim === todayIso && fb.corte_local ? fb.corte_local.slice(11, 16) : null,
      corte_local: fb.corte_local ?? `${todayIso}T12:00:00-03:00`,
      fuso: fb.fuso ?? 'America/Fortaleza',
    },
    comparacao: {
      inicio: query.inicio,
      fim: query.fim,
      rotulo: 'período anterior',
      tem_base: fb.mes.variacao_recebido_pct != null,
    },
    kpis: {
      valor_total: {
        atual: net,
        anterior: 0,
        variacao_pct: fb.mes.variacao_recebido_pct ?? null,
        pedidos_atual: orders,
        pedidos_anterior: 0,
      },
      ticket_medio: {
        atual: ticket,
        anterior: 0,
        variacao_pct: null,
        pedidos_atual: orders,
        pedidos_anterior: 0,
      },
    },
    series: {
      diario: dias,
      diario_anterior: [],
      horario: Array.from({ length: 24 }, (_, h) => ({
        hora: `${String(h).padStart(2, '0')}h`,
        bruto: 0,
        estornos: 0,
        liquido: 0,
        pedidos: 0,
      })),
    },
    meta: fb.mes.meta?.valor
      ? {
          valor: fb.mes.meta.valor,
          realizada: net,
          percentual: Math.round((net / fb.mes.meta.valor) * 1000) / 10,
        }
      : null,
    composicao: [
      { id: 'vendas_brutas', label: 'Vendas brutas', kind: 'income', atual: net, anterior: 0, variacao_pct: null },
      { id: 'estornos', label: 'Estornos', kind: 'cost', atual: 0, anterior: 0, variacao_pct: null },
      { id: 'receita_liquida', label: 'Receita líquida', kind: 'income', atual: net, anterior: 0, variacao_pct: null },
    ],
    origens: [],
  };
}

const panoramaMemoryCache = new Map<string, InicioPanoramaPayload>();

export function useInicioAnalyticsState(
  apiBaseUrl: string,
  authorization: string,
  hasAdvancedReports: boolean,
  fallbackFinance?: FallbackMonthData | null,
): AnalyticsSharedState {
  const todayIso = useMemo(() => {
    const cut = fallbackFinance?.corte_local;
    return cut && /^\d{4}-\d{2}-\d{2}/.test(cut) ? cut.slice(0, 10) : reportToday();
  }, [fallbackFinance?.corte_local]);

  const [query, setQuery] = useState<PanoramaPeriodQuery>(() => resolvePresetPeriod('este_mes', todayIso));
  useEffect(() => {
    setQuery((prev) => {
      if (prev.preset !== 'este_mes' || prev.fim === todayIso) return prev;
      const synced = resolvePresetPeriod('este_mes', todayIso);
      return { ...synced, horaInicio: prev.horaInicio, horaFim: prev.horaFim };
    });
  }, [todayIso]);
  const [metric, setMetric] = useState<MetricKey>('valor_total');
  const [granularity, setGranularity] = useState<GranularityMode>('auto');
  const [privacyHidden, setPrivacyHidden] = useState(false);
  const cacheKey = `${authorization}|${apiBaseUrl}|${query.inicio}|${query.fim}|${query.horaInicio}|${query.horaFim}`;
  const [data, setData] = useState<InicioPanoramaPayload | null>(() => {
    if (!hasAdvancedReports || !apiBaseUrl || !authorization) return null;
    return panoramaMemoryCache.get(cacheKey) ?? buildFallbackPayload(query, todayIso, fallbackFinance);
  });
  const [loading, setLoading] = useState(false);
  const [showSkeleton, setShowSkeleton] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const lastAuthRef = useRef(authorization);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (lastAuthRef.current !== authorization) {
      lastAuthRef.current = authorization;
      panoramaMemoryCache.clear();
      setData(null);
    }
    if (!hasAdvancedReports || !apiBaseUrl || !authorization) {
      setData(null);
      setLoading(false);
      setShowSkeleton(false);
      return;
    }

    const cached = panoramaMemoryCache.get(cacheKey);
    if (cached) {
      setData(cached);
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
        if (!json?.kpis?.valor_total || !json?.series?.diario || !json?.periodo) {
          throw new Error('Invalid panorama payload');
        }
        return json as InicioPanoramaPayload;
      })
      .then((payload) => {
        if (controller.signal.aborted) return;
        panoramaMemoryCache.set(cacheKey, payload);
        setData(payload);
        setError(null);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        const fb = buildFallbackPayload(query, todayIso, fallbackFinance);
        if (fb) {
          setData(fb);
          setError(null);
        } else {
          setData(null);
          setError('Não foi possível carregar os gráficos deste período.');
        }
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
  }, [apiBaseUrl, authorization, hasAdvancedReports, query, todayIso, fallbackFinance, nonce]);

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

function VariationPill({
  pct,
  kind = 'income',
  comparisonLabel,
}: {
  pct: number | null;
  kind?: 'income' | 'cost';
  comparisonLabel?: string;
}) {
  const formatted = formatVariationPct(pct);
  if (!formatted) {
    return (
      <span className="koma-hoje__delta koma-hoje__delta--neutral" title="Sem base anterior para comparação">
        Sem base
      </span>
    );
  }
  const tone = variationTone(pct, kind);
  return (
    <span
      className={`koma-hoje__delta koma-hoje__delta--${tone}`}
      title={comparisonLabel ? `vs. ${comparisonLabel}` : undefined}
    >
      {formatted}
    </span>
  );
}

function SparklineSvg({ values, label }: { values: readonly number[]; label: string }) {
  const dir = sparklineDirection(values);
  if (values.length < 2) {
    return <span className="koma-hoje__spark-empty">—</span>;
  }
  const max = Math.max(...values, 1);
  const w = 88;
  const h = 24;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - 2 - (v / max) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const toneClass =
    dir === 'up'
      ? 'koma-hoje__spark--up'
      : dir === 'down'
        ? 'koma-hoje__spark--down'
        : 'koma-hoje__spark--flat';
  return (
    <svg
      className={`koma-hoje__spark ${toneClass}`}
      viewBox={`0 0 ${w} ${h}`}
      width={w}
      height={h}
      role="img"
      aria-label={`Tendência de ${label}: ${dir === 'up' ? 'alta' : dir === 'down' ? 'queda' : 'estável'}`}
    >
      <polyline fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" points={pts} />
    </svg>
  );
}

export function CashierHojeAnalytics({
  apiBaseUrl,
  authorization,
  hasAdvancedReports,
  fallbackFinance,
  onOpenReports,
  canOpenReports,
  slot = 'all',
  sharedState,
}: Props) {
  const internalState = useInicioAnalyticsState(
    sharedState ? '' : apiBaseUrl,
    sharedState ? '' : authorization,
    sharedState ? false : hasAdvancedReports,
    fallbackFinance,
  );
  const state = sharedState ?? internalState;

  const [periodModalOpen, setPeriodModalOpen] = useState(false);
  const [privacyConfirmOpen, setPrivacyConfirmOpen] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [cumHoverIdx, setCumHoverIdx] = useState<number | null>(null);

  const {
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
    showSkeleton,
    error,
    refresh,
  } = state;

  const seriesResult = useMemo(() => {
    if (!data) return null;
    return resolveGranularityBuckets(granularity, data.series.diario, data.series.horario);
  }, [data, granularity]);

  const cumulative = useMemo(() => {
    if (!data) return [];
    return buildCumulativeSeries(data.series.diario, data.series.diario_anterior);
  }, [data]);

  if (!hasAdvancedReports) return null;

  const renderTop = slot === 'all' || slot === 'top';
  const renderBottom = slot === 'all' || slot === 'bottom';

  const handlePrivacyClick = () => {
    if (privacyHidden) {
      setPrivacyHidden(false);
    } else {
      setPrivacyConfirmOpen(true);
    }
  };

  if (showSkeleton && !data && renderTop) {
    return (
      <section aria-label="Carregando painel de vendas" aria-busy="true" className="koma-hoje__analytics-skel">
        <div className="koma-hoje__skeleton-bar" style={{ width: '48%', height: 34 }} />
        <div className="koma-hoje__kpi-grid">
          <div className="koma-hoje__surface koma-hoje__kpi-skel" />
          <div className="koma-hoje__surface koma-hoje__kpi-skel" />
        </div>
        <div className="koma-hoje__surface koma-hoje__chart-skel" />
      </section>
    );
  }

  if (error && !data && renderTop) {
    return (
      <section role="alert" className="koma-hoje__surface koma-hoje__month-line">
        <span className="koma-hoje__month-line-text">{error}</span>
        <button type="button" className="koma-hoje__channel-btn" onClick={refresh}>
          Tentar novamente
        </button>
      </section>
    );
  }

  if (!data || !seriesResult) return null;

  const { buckets, resolved, aggregatedHourly, available } = seriesResult;
  const activeVal = (b: (typeof buckets)[number]) => (metric === 'valor_total' ? b.valor : b.ticket);
  const maxVal = cleanAxisMax(Math.max(...buckets.map(activeVal), 0));
  const maxOrders = Math.max(2, Math.ceil(Math.max(...buckets.map((b) => b.pedidos), 0) * 1.15));

  const chartW = 640;
  const chartH = 210;
  const padL = 56;
  const padR = 38;
  const padT = 14;
  const padB = 26;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const stepX = buckets.length > 0 ? plotW / buckets.length : plotW;
  const barW = Math.max(6, Math.min(28, stepX * 0.56));

  const orderLinePts = buckets
    .map((b, i) => {
      const cx = padL + i * stepX + stepX / 2;
      const cy = padT + plotH - (b.pedidos / maxOrders) * plotH;
      return `${cx.toFixed(1)},${cy.toFixed(1)}`;
    })
    .join(' ');

  const hoveredBucket = hoverIdx !== null && buckets[hoverIdx] ? buckets[hoverIdx] : null;

  // Acumulado SVG
  const cumW = 640;
  const cumH = 128;
  const cumPadL = 54;
  const cumPadR = 16;
  const cumPadT = 12;
  const cumPadB = 22;
  const cumPlotW = cumW - cumPadL - cumPadR;
  const cumPlotH = cumH - cumPadT - cumPadB;
  const cumMax = cleanAxisMax(
    Math.max(
      ...cumulative.map((p) => Math.max(p.currAcc, p.prevAcc)),
      data.meta?.valor ?? 0,
      100,
    ),
  );
  const cumX = (i: number) =>
    cumulative.length <= 1 ? cumPadL + cumPlotW / 2 : cumPadL + (i / (cumulative.length - 1)) * cumPlotW;
  const cumY = (v: number) => cumPadT + cumPlotH - (Math.max(0, v) / cumMax) * cumPlotH;
  const currCumPts = cumulative.map((p, i) => `${cumX(i).toFixed(1)},${cumY(p.currAcc).toFixed(1)}`).join(' ');
  const prevCumPts = cumulative.map((p, i) => `${cumX(i).toFixed(1)},${cumY(p.prevAcc).toFixed(1)}`).join(' ');
  const todayCumPoint = cumulative.find((p) => p.isToday) ?? cumulative[cumulative.length - 1];
  const hoveredCum = cumHoverIdx !== null && cumulative[cumHoverIdx] ? cumulative[cumHoverIdx] : null;
  const lastCum = cumulative[cumulative.length - 1];

  const periodRangeText =
    query.inicio === query.fim
      ? formatFullDate(query.inicio)
      : `${formatShortDate(query.inicio)} — ${formatShortDate(query.fim)}`;

  return (
    <>
      {renderTop && (
        <section aria-label="Panorama de vendas" className="koma-hoje__analytics-top">
          {/* Barra superior: Filtro de período único + Rótulo único de comparação + Olho de privacidade */}
          <div className="koma-hoje__analytics-bar">
            <div className="koma-hoje__analytics-bar-left">
              <button
                type="button"
                className="koma-hoje__period-btn"
                aria-label="Selecionar período da Início"
                onClick={() => setPeriodModalOpen(true)}
              >
                <CalendarIcon size={15} aria-hidden="true" />
                <span className="koma-hoje__period-preset">{presetLabelFor(query)}</span>
                <span className="koma-hoje__period-range">{periodRangeText}</span>
              </button>

              {data.periodo.parcial_ate && (
                <span className="koma-hoje__partial-tag" title="O dia de hoje ainda está em andamento">
                  Hoje parcial até {data.periodo.parcial_ate}
                </span>
              )}

              <span className="koma-hoje__comp-label">
                Comparação: <strong>{data.comparacao.rotulo}</strong>
              </span>
            </div>

            <div className="koma-hoje__analytics-bar-right">
              <button
                type="button"
                className="koma-hoje__privacy-btn"
                aria-pressed={privacyHidden}
                aria-label={privacyHidden ? 'Mostrar valores' : 'Ocultar valores'}
                onClick={handlePrivacyClick}
              >
                {privacyHidden ? <Eye size={15} aria-hidden="true" /> : <EyeOff size={15} aria-hidden="true" />}
                <span>{privacyHidden ? 'Mostrar valores' : 'Ocultar valores'}</span>
              </button>
            </div>
          </div>

          {/* 2 KPIs grandes clicáveis (seletores da métrica do gráfico) */}
          <div className="koma-hoje__kpi-grid" role="group" aria-label="Indicadores principais">
            {(
              [
                {
                  key: 'valor_total' as MetricKey,
                  title: 'Valor total de vendas',
                  kpi: data.kpis.valor_total,
                },
                {
                  key: 'ticket_medio' as MetricKey,
                  title: 'Ticket médio',
                  kpi: data.kpis.ticket_medio,
                },
              ] as const
            ).map(({ key, title, kpi }) => {
              const selected = metric === key;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  data-kpi={key}
                  className={`koma-hoje__surface koma-hoje__kpi-card${selected ? ' is-selected' : ''}`}
                  onClick={() => setMetric(key)}
                >
                  <div className="koma-hoje__kpi-head">
                    <span className="koma-hoje__kpi-title">{title}</span>
                    <span className="koma-hoje__kpi-hint">
                      {selected ? 'No gráfico' : 'Ver no gráfico'}
                    </span>
                  </div>
                  <div className="koma-hoje__kpi-value">
                    {fmtMoney(kpi.atual, privacyHidden)}
                  </div>
                  <div className="koma-hoje__kpi-foot">
                    <VariationPill pct={kpi.variacao_pct} comparisonLabel={data.comparacao.rotulo} />
                    <span className="koma-hoje__kpi-sub">
                      {kpi.pedidos_atual} {kpi.pedidos_atual === 1 ? 'pedido' : 'pedidos'} · vs. {data.comparacao.rotulo}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Gráfico de vendas por período: barras de valor + linha de quantidade + 2 eixos + segmentado */}
          <section aria-label="Gráfico de vendas por período" className="koma-hoje__surface koma-hoje__chart-panel">
            <div className="koma-hoje__chart-head">
              <div>
                <h3 className="koma-hoje__chart-title">
                  {metric === 'valor_total' ? 'Valor total por período' : 'Ticket médio por período'}
                </h3>
                <div className="koma-hoje__chart-sub">
                  <span>Exibindo {buckets.length} pontos</span>
                  {aggregatedHourly && <span> · Agregado por hora do período</span>}
                </div>
              </div>

              <div className="koma-hoje__granularity" role="group" aria-label="Granularidade do gráfico">
                {GRANULARITY_OPTIONS.map((opt) => {
                  const isDisabled = opt.id !== 'auto' && !available[opt.id as ResolvedGranularity];
                  const isActive = granularity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={isDisabled}
                      aria-pressed={isActive}
                      title={isDisabled ? 'Requer ao menos 2 pontos no período selecionado' : undefined}
                      className={`koma-hoje__gran-btn${isActive ? ' is-active' : ''}`}
                      onClick={() => setGranularity(opt.id)}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Legenda clara das duas séries (não interativa, sem cara de botão) */}
            <div className="koma-hoje__chart-legend" aria-label="Legenda do gráfico">
              <span className="koma-hoje__legend-item">
                <span className="koma-hoje__legend-swatch koma-hoje__legend-swatch--bar" aria-hidden="true" />
                {metric === 'valor_total' ? 'Barras: Valor (R$)' : 'Barras: Ticket médio (R$)'}
              </span>
              <span className="koma-hoje__legend-item">
                <span className="koma-hoje__legend-swatch koma-hoje__legend-swatch--line" aria-hidden="true" />
                Linha: Pedidos (un.)
              </span>
              {data.periodo.inclui_hoje && resolved === 'diario' && (
                <span className="koma-hoje__legend-item">
                  <span className="koma-hoje__legend-swatch koma-hoje__legend-swatch--today" aria-hidden="true" />
                  Hoje (parcial)
                </span>
              )}
            </div>

            <div
              className="koma-hoje__chart-wrap"
              onMouseLeave={() => setHoverIdx(null)}
            >
              <svg
                className="koma-hoje__svg-chart"
                viewBox={`0 0 ${chartW} ${chartH}`}
                role="img"
                aria-label={`${metric === 'valor_total' ? 'Valor total' : 'Ticket médio'} e quantidade de pedidos, exibindo ${buckets.length} pontos`}
              >
                {/* Linhas de grade + eixo Y esquerdo (R$) + eixo Y direito (Pedidos) */}
                {[0, 0.5, 1].map((frac) => {
                  const y = padT + plotH * (1 - frac);
                  const valTick = maxVal * frac;
                  const ordTick = Math.round(maxOrders * frac);
                  return (
                    <g key={frac}>
                      <line
                        x1={padL}
                        x2={chartW - padR}
                        y1={y}
                        y2={y}
                        className="koma-hoje__svg-grid"
                      />
                      <text x={padL - 8} y={y + 4} textAnchor="end" className="koma-hoje__svg-axis">
                        {privacyHidden ? '•••' : wholeBrl.format(Math.round(valTick))}
                      </text>
                      <text x={chartW - padR + 8} y={y + 4} textAnchor="start" className="koma-hoje__svg-axis">
                        {ordTick}
                      </text>
                    </g>
                  );
                })}

                {/* Barras de valor (zero desenhado como zero real = altura 0) */}
                {buckets.map((b, i) => {
                  const v = activeVal(b);
                  const h = v > 0 ? Math.max(2, (v / maxVal) * plotH) : 0;
                  const x = padL + i * stepX + (stepX - barW) / 2;
                  const y = padT + plotH - h;
                  const showLabel =
                    buckets.length <= 10 ||
                    i === 0 ||
                    i === buckets.length - 1 ||
                    (i < buckets.length - 2 && i % Math.ceil(buckets.length / 6) === 0);
                  return (
                    <g
                      key={b.key}
                      onMouseEnter={() => setHoverIdx(i)}
                      onClick={() => setHoverIdx(i)}
                    >
                      <rect
                        x={padL + i * stepX}
                        y={padT}
                        width={stepX}
                        height={plotH}
                        fill="transparent"
                      />
                      {h > 0 && (
                        <rect
                          x={x}
                          y={y}
                          width={barW}
                          height={h}
                          rx={3}
                          className={`koma-hoje__svg-bar${b.parcial ? ' is-today' : ''}${hoverIdx === i ? ' is-hover' : ''}`}
                        />
                      )}
                      {showLabel && (
                        <text
                          x={padL + i * stepX + stepX / 2}
                          y={chartH - 6}
                          textAnchor="middle"
                          className={`koma-hoje__svg-axis${b.parcial ? ' is-today' : ''}`}
                        >
                          {b.label}
                        </text>
                      )}
                    </g>
                  );
                })}

                {/* Linha de quantidade de pedidos */}
                {buckets.length >= 2 && (
                  <polyline
                    fill="none"
                    points={orderLinePts}
                    className="koma-hoje__svg-order-line"
                  />
                )}
                {buckets.map((b, i) => {
                  const cx = padL + i * stepX + stepX / 2;
                  const cy = padT + plotH - (b.pedidos / maxOrders) * plotH;
                  return (
                    <circle
                      key={`pt-${b.key}`}
                      cx={cx}
                      cy={cy}
                      r={hoverIdx === i ? 4 : 2.2}
                      className="koma-hoje__svg-order-dot"
                    />
                  );
                })}
              </svg>

              {hoveredBucket && (
                <div className="koma-hoje__chart-tooltip" role="status">
                  <strong>{hoveredBucket.tooltipTitle}</strong>
                  <span>
                    {metric === 'valor_total' ? 'Valor' : 'Ticket'}:{' '}
                    {fmtMoney(activeVal(hoveredBucket), privacyHidden)}
                  </span>
                  <span>
                    Pedidos: {hoveredBucket.pedidos}
                  </span>
                </div>
              )}
            </div>
          </section>

          {/* Faixa de Acumulado atual vs anterior + meta com valor em reais */}
          {cumulative.length >= 2 && (
            <section aria-label="Acumulado no período" className="koma-hoje__surface koma-hoje__cum-panel">
              <div className="koma-hoje__cum-head">
                <div>
                  <h3 className="koma-hoje__chart-title">Acumulado no período</h3>
                  <div className="koma-hoje__cum-totals">
                    <strong>{fmtMoney(lastCum?.currAcc ?? 0, privacyHidden)}</strong>
                    <span className="koma-hoje__cum-vs">
                      vs. {fmtMoney(lastCum?.prevAcc ?? 0, privacyHidden)} ({data.comparacao.rotulo})
                    </span>
                    <VariationPill pct={lastCum?.variationPct ?? null} comparisonLabel={data.comparacao.rotulo} />
                  </div>
                </div>
                {data.meta && (
                  <div className="koma-hoje__meta-badge">
                    <Target size={14} aria-hidden="true" />
                    <span>
                      <strong>{data.meta.percentual.toFixed(1).replace('.', ',')}%</strong> da meta de{' '}
                      {fmtMoney(data.meta.valor, privacyHidden, true)}
                    </span>
                  </div>
                )}
              </div>

              <div className="koma-hoje__chart-wrap" onMouseLeave={() => setCumHoverIdx(null)}>
                <svg
                  className="koma-hoje__svg-chart koma-hoje__svg-chart--cum"
                  viewBox={`0 0 ${cumW} ${cumH}`}
                  role="img"
                  aria-label="Acumulado atual comparado ao período anterior"
                >
                  {[0, 0.5, 1].map((frac) => {
                    const y = cumPadT + cumPlotH * (1 - frac);
                    return (
                      <g key={frac}>
                        <line x1={cumPadL} x2={cumW - cumPadR} y1={y} y2={y} className="koma-hoje__svg-grid" />
                        <text x={cumPadL - 6} y={y + 4} textAnchor="end" className="koma-hoje__svg-axis">
                          {privacyHidden ? '•••' : wholeBrl.format(Math.round(cumMax * frac))}
                        </text>
                      </g>
                    );
                  })}
                  {data.meta && (
                    <line
                      x1={cumPadL}
                      x2={cumW - cumPadR}
                      y1={cumY(data.meta.valor)}
                      y2={cumY(data.meta.valor)}
                      className="koma-hoje__svg-goal-line"
                    />
                  )}
                  {data.series.diario_anterior.length >= 2 && (
                    <polyline fill="none" points={prevCumPts} className="koma-hoje__svg-cum-prev" />
                  )}
                  <polyline fill="none" points={currCumPts} className="koma-hoje__svg-cum-curr" />
                  {todayCumPoint && (
                    <circle
                      cx={cumX(todayCumPoint.index)}
                      cy={cumY(todayCumPoint.currAcc)}
                      r={4}
                      className="koma-hoje__svg-cum-today"
                    />
                  )}
                  {cumulative.map((p, i) => (
                    <rect
                      key={p.currDate}
                      x={cumX(i) - cumPlotW / (cumulative.length * 2)}
                      y={cumPadT}
                      width={cumPlotW / cumulative.length}
                      height={cumPlotH}
                      fill="transparent"
                      onMouseEnter={() => setCumHoverIdx(i)}
                      onClick={() => setCumHoverIdx(i)}
                    />
                  ))}
                </svg>

                {hoveredCum && (
                  <div className="koma-hoje__chart-tooltip" role="status">
                    <strong>
                      {formatShortDate(hoveredCum.currDate)}
                      {hoveredCum.prevDate ? ` vs. ${formatShortDate(hoveredCum.prevDate)}` : ''}
                      {hoveredCum.isToday ? ' (Hoje parcial)' : ''}
                    </strong>
                    <span>Atual: {fmtMoney(hoveredCum.currAcc, privacyHidden)}</span>
                    {hoveredCum.prevDate && (
                      <span>Anterior: {fmtMoney(hoveredCum.prevAcc, privacyHidden)}</span>
                    )}
                    {hoveredCum.variationPct !== null && (
                      <span>Variação: {formatVariationPct(hoveredCum.variationPct)}</span>
                    )}
                  </div>
                )}
              </div>
            </section>
          )}
        </section>
      )}

      {renderBottom && (
        <section aria-label="Composição e origens das vendas" className="koma-hoje__analytics-bottom">
          {/* Composição do total */}
          <div className="koma-hoje__surface koma-hoje__table-card">
            <div className="koma-hoje__section-head">
              <span className="koma-hoje__section-title">Composição do total</span>
              <span className="koma-hoje__table-comp">vs. {data.comparacao.rotulo}</span>
            </div>
            <table className="koma-hoje__table">
              <thead>
                <tr>
                  <th>Componente</th>
                  <th className="is-num">Atual</th>
                  <th className="is-num">Anterior</th>
                  <th className="is-num">Variação</th>
                </tr>
              </thead>
              <tbody>
                {data.composicao.map((row) => (
                  <tr key={row.id} className={row.id === 'receita_liquida' ? 'is-total' : undefined}>
                    <td>{row.label}</td>
                    <td className="is-num">{fmtMoney(row.atual, privacyHidden)}</td>
                    <td className="is-num">{fmtMoney(row.anterior, privacyHidden)}</td>
                    <td className="is-num">
                      <VariationPill pct={row.variacao_pct} kind={row.kind} comparisonLabel={data.comparacao.rotulo} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Vendas por origem com variação e sparkline */}
          {data.origens.length > 0 && (
            <div className="koma-hoje__surface koma-hoje__table-card">
              <div className="koma-hoje__section-head">
                <span className="koma-hoje__section-title">Vendas por origem</span>
                <span className="koma-hoje__table-comp">vs. {data.comparacao.rotulo}</span>
              </div>
              <table className="koma-hoje__table">
                <thead>
                  <tr>
                    <th>Origem</th>
                    <th className="is-num">Pedidos</th>
                    <th className="is-num">Valor</th>
                    <th className="is-center">Tendência</th>
                    <th className="is-num">Variação</th>
                  </tr>
                </thead>
                <tbody>
                  {data.origens.map((row) => (
                    <tr key={row.id}>
                      <td>{row.label}</td>
                      <td className="is-num">{row.pedidos}</td>
                      <td className="is-num">{fmtMoney(row.atual, privacyHidden)}</td>
                      <td className="is-center">
                        <SparklineSvg values={row.sparkline} label={row.label} />
                      </td>
                      <td className="is-num">
                        <VariationPill pct={row.variacao_pct} comparisonLabel={data.comparacao.rotulo} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {canOpenReports && onOpenReports && (
            <div className="koma-hoje__reports-footer">
              <button type="button" className="koma-hoje__reports-link" onClick={onOpenReports}>
                <BarChart3 size={16} aria-hidden="true" />
                <span>Ver relatórios completos</span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>
          )}
        </section>
      )}

      {/* Modal de período */}
      <CashierHojePeriodModal
        open={periodModalOpen}
        todayIso={todayIso}
        current={query}
        onCancel={() => setPeriodModalOpen(false)}
        onApply={(next) => {
          setQuery(next);
          setPeriodModalOpen(false);
        }}
      />

      {/* Confirmação do olho de privacidade antes de ocultar */}
      {privacyConfirmOpen && (
        <div
          className="koma-hoje__modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPrivacyConfirmOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="privacy-confirm-title"
            className="koma-hoje__modal koma-hoje__modal--sm"
          >
            <div className="koma-hoje__modal-head">
              <h3 id="privacy-confirm-title" className="koma-hoje__modal-title">
                Ocultar valores na tela?
              </h3>
            </div>
            <p className="koma-hoje__modal-desc">
              Todos os valores em reais desta tela ficarão mascarados para você mostrar a operação a terceiros com
              privacidade. Você pode revelar os números novamente a qualquer momento clicando em{' '}
              <strong>Mostrar valores</strong> — nenhuma senha será exigida.
            </p>
            <div className="koma-hoje__modal-actions">
              <button
                type="button"
                className="koma-hoje__channel-btn"
                onClick={() => setPrivacyConfirmOpen(false)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="koma-hoje__primary koma-hoje__modal-apply"
                onClick={() => {
                  setPrivacyHidden(true);
                  setPrivacyConfirmOpen(false);
                }}
              >
                Ocultar valores
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
