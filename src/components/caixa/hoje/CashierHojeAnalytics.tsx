import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  Calendar as CalendarIcon,
  ChevronDown,
  Eye,
  EyeOff,
  Target,
} from 'lucide-react';
import {
  buildCumulativeSeries,
  computeSignedAxis,
  formatFullDate,
  formatShortDate,
  formatVariationPct,
  resolveGranularityBuckets,
  resolvePresetPeriod,
  sparklineDirection,
  variationTone,
  type GranularityMode,
  type PanoramaPeriodQuery,
  type ResolvedGranularity,
} from './inicioAnalyticsModel';
import { CashierHojePeriodModal } from './CashierHojePeriodModal';
import { useInicioAnalyticsState, type AnalyticsSharedState } from './useInicioAnalyticsState';
export { useInicioAnalyticsState } from './useInicioAnalyticsState';
export type { AnalyticsSharedState } from './useInicioAnalyticsState';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import { PanoramaPeriodChart, type PanoramaChartMetric } from './CashierInicioPeriodChart';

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

function fmtMoney(val: number | null, hidden: boolean, compact = false): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (hidden) return 'R$ •••••';
  if (compact && Number.isInteger(val)) return wholeBrl.format(val);
  return compact ? wholeBrl.format(Math.round(val)) : exactBrl.format(val);
}

const GRANULARITY_OPTIONS: ReadonlyArray<{ id: GranularityMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'hora', label: 'Hora' },
  { id: 'diario', label: 'Diário' },
  { id: 'semanal', label: 'Semanal' },
  { id: 'mensal', label: 'Mensal' },
];

interface Props {
  apiBaseUrl: string;
  authorization: string;
  hasAdvancedReports: boolean;
  summaryCutoff?: string;
  summaryRevision?: number;
  onOpenReports?: () => void;
  canOpenReports?: boolean;
  /** Renderiza a seção abaixo da dobra (Composição + Origens) separada quando desejado. */
  slot?: 'top' | 'bottom' | 'all';
  /** Estado externo compartilhado quando split em top/bottom. */
  sharedState?: AnalyticsSharedState;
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

function PanoramaQuickPeriods({ query, todayIso, historyStart, onChange, onCustom }: {
  query: PanoramaPeriodQuery;
  todayIso: string;
  historyStart?: string;
  onChange: (next: PanoramaPeriodQuery) => void;
  onCustom: () => void;
}) {
  const id = React.useId();
  const reduced = useReducedMotion();
  const simple = ['hoje', 'este_mes', 'todo_periodo'].includes(query.preset);
  return <LayoutGroup id={id}><div className="koma-hoje__quick-periods" role="group" aria-label="Filtros rápidos do panorama">
    {([{ preset: 'hoje', label: 'Dia' }, { preset: 'este_mes', label: 'Mês' }, { preset: 'todo_periodo', label: 'Todo o período' }] as const).map(({ preset, label }) => {
      const active = query.preset === preset;
      const disabled = preset === 'todo_periodo' && !historyStart;
      return <button type="button" key={preset} className="koma-hoje__quick-period-btn" aria-pressed={active} disabled={disabled}
        title={disabled ? 'Aguardando o início confirmado do histórico' : 'Selecionar período com horário completo, de 00:00 a 23:59'}
        onClick={() => onChange(resolvePresetPeriod(preset, todayIso, historyStart))}>
        {active && <motion.span className="koma-hoje__quick-period-active" layoutId="active-period" aria-hidden="true" transition={{ duration: reduced ? 0 : 0.2 }} />}
        <span>{label}</span>
      </button>;
    })}
    <button type="button" className="koma-hoje__quick-period-btn" aria-pressed={!simple} onClick={onCustom}>
      {!simple && <motion.span className="koma-hoje__quick-period-active" layoutId="active-period" aria-hidden="true" transition={{ duration: reduced ? 0 : 0.2 }} />}<span>Personalizar</span>
    </button>
  </div></LayoutGroup>;
}

function PanoramaToolbar({ query, todayIso, historyStart, privacyHidden, disabled = false, comparison, cutoff, stale, onRetry, onQuery, onCustom, onPrivacy }: {
  query: PanoramaPeriodQuery;
  todayIso: string;
  historyStart?: string;
  privacyHidden: boolean;
  disabled?: boolean;
  comparison?: string;
  cutoff?: string | null;
  stale?: boolean;
  onRetry?: () => void;
  onQuery: (next: PanoramaPeriodQuery) => void;
  onCustom: () => void;
  onPrivacy: () => void;
}) {
  const range = query.inicio === query.fim ? formatFullDate(query.inicio) : `${formatShortDate(query.inicio)} — ${formatShortDate(query.fim)}`;
  return <>
    <div className="koma-inicio__toolbar">
      <PanoramaQuickPeriods query={query} todayIso={todayIso} historyStart={historyStart} onChange={onQuery} onCustom={onCustom} />
      <button type="button" className="koma-hoje__period-btn" aria-label="Selecionar período da Início" onClick={onCustom}>
        <CalendarIcon size={15} aria-hidden="true" />
        <span className="koma-hoje__period-range">{range}</span>
      </button>
      <button type="button" className="koma-hoje__privacy-btn" disabled={disabled} aria-pressed={privacyHidden}
        aria-label={privacyHidden ? 'Mostrar valores' : 'Ocultar valores'} title={privacyHidden ? 'Mostrar valores' : 'Ocultar valores'} onClick={onPrivacy}>
        {privacyHidden ? <Eye size={16} aria-hidden="true" /> : <EyeOff size={16} aria-hidden="true" />}
      </button>
    </div>
    <div className="koma-inicio__period-meta" aria-live="polite">
      {comparison ? <span className="koma-inicio__comparison">Comparação: <strong>{comparison}</strong></span> : <span aria-hidden="true"> </span>}
      {cutoff && <span className="koma-inicio__cutoff">Hoje parcial até {cutoff}</span>}
      {stale && <span className="koma-inicio__stale-text" role="status">Dados anteriores · <button type="button" onClick={onRetry}>Tentar atualizar</button></span>}
    </div>
  </>;
}

function PanoramaSkeleton({ show }: { show: boolean }) {
  return <section aria-label="Carregando painel de vendas" aria-busy="true" className={`koma-inicio__analytics-skeleton${show ? ' is-loading' : ''}`}>
    <div className="koma-hoje__kpi-grid koma-hoje__kpi-grid--three" aria-hidden="true">
      {['Valor total de vendas', 'Pedidos', 'Ticket médio'].map(title => <div key={title} className="koma-hoje__surface koma-hoje__kpi-card">
        <div className="koma-hoje__kpi-head"><span className="koma-hoje__kpi-title">{title}</span></div>
        <div className="koma-hoje__kpi-value">—</div>
        <div className="koma-hoje__kpi-foot"><span className="koma-hoje__kpi-sub"> </span></div>
      </div>)}
    </div>
    <div className="koma-hoje__surface koma-hoje__chart-panel koma-inicio__chart-skeleton" aria-hidden="true">
      <div className="koma-hoje__chart-head">
        <div><h3 className="koma-hoje__chart-title">Valor total por período</h3><div className="koma-hoje__chart-sub"> </div></div>
        <div className="koma-hoje__granularity">{GRANULARITY_OPTIONS.map(option => <button type="button" key={option.id} className="koma-hoje__gran-btn" disabled tabIndex={-1}>{option.label}</button>)}</div>
      </div>
      <div className="koma-hoje__chart-legend"> </div>
      <div className="koma-hoje__chart-wrap"><div className="koma-hoje__svg-chart" /></div>
      <div className="koma-hoje__chart-readout"> </div>
    </div>
  </section>;
}

export function CashierHojeAnalytics({
  apiBaseUrl,
  authorization,
  hasAdvancedReports,
  summaryCutoff,
  summaryRevision,
  onOpenReports,
  canOpenReports,
  slot = 'all',
  sharedState,
}: Props) {
  const internalState = useInicioAnalyticsState(
    sharedState ? '' : apiBaseUrl,
    sharedState ? '' : authorization,
    sharedState ? false : hasAdvancedReports,
    summaryCutoff,
    summaryRevision,
  );
  const state = sharedState ?? internalState;

  const [periodModalOpen, setPeriodModalOpen] = useState(false);
  const [privacyConfirmOpen, setPrivacyConfirmOpen] = useState(false);
  const reduceMotion = useReducedMotion();
  const kpiLayoutId = React.useId();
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
    return resolveGranularityBuckets(granularity, data.series.diario ?? [], data.series.horario ?? []);
  }, [data, granularity]);

  const cumulative = useMemo(() => {
    if (!data) return [];
    return buildCumulativeSeries(data.series.diario ?? [], data.series.diario_anterior ?? []);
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

  if (!data || !seriesResult) {
    if (!renderTop) return null;
    return (
      <>
      <section className="koma-hoje__analytics-top">
        <PanoramaToolbar query={query} todayIso={todayIso} historyStart={data?.periodo.inicio_historico} privacyHidden={privacyHidden} disabled
          onQuery={setQuery} onCustom={() => setPeriodModalOpen(true)} onPrivacy={handlePrivacyClick} />
        {error ? <section role="alert" className="koma-hoje__surface koma-hoje__month-line">
          <span className="koma-hoje__month-line-text">{error}</span>
          <button type="button" className="koma-hoje__channel-btn" onClick={refresh}>Tentar novamente</button>
        </section> : <PanoramaSkeleton show={showSkeleton} />}
      </section>
        <CashierHojePeriodModal key="inicio-period-modal" open={periodModalOpen} todayIso={todayIso} current={query} historyStart={data?.periodo.inicio_historico}
          onCancel={() => setPeriodModalOpen(false)}
          onApply={(next) => { setQuery(next); setPeriodModalOpen(false); }} />
      </>
    );
  }

  const { buckets, resolved, aggregatedHourly, available } = seriesResult;
  // Acumulado SVG (com escala assinada real quando há valores negativos)
  const cumW = 640;
  const cumH = 128;
  const cumPadL = 60;
  const cumPadR = 16;
  const cumPadT = 12;
  const cumPadB = 22;
  const cumPlotW = cumW - cumPadL - cumPadR;
  const cumPlotH = cumH - cumPadT - cumPadB;
  const cumValues: number[] = cumulative.flatMap((p) => [p.currAcc, p.prevAcc]);
  if (data.meta) cumValues.push(data.meta.valor);
  const cumAxis = computeSignedAxis(cumValues, 100);
  const cumX = (i: number) =>
    cumulative.length <= 1 ? cumPadL + cumPlotW / 2 : cumPadL + (i / (cumulative.length - 1)) * cumPlotW;
  const cumY = (v: number) => cumPadT + ((cumAxis.max - v) / cumAxis.range) * cumPlotH;
  const cumZeroY = cumY(0);
  const currCumPts = cumulative.map((p, i) => `${cumX(i).toFixed(1)},${cumY(p.currAcc).toFixed(1)}`).join(' ');
  const prevCumPts = cumulative.map((p, i) => `${cumX(i).toFixed(1)},${cumY(p.prevAcc).toFixed(1)}`).join(' ');
  const todayCumPoint = cumulative.find((p) => p.isToday) ?? cumulative[cumulative.length - 1];
  const hoveredCum = cumHoverIdx !== null && cumulative[cumHoverIdx] ? cumulative[cumHoverIdx] : null;
  const lastCum = cumulative[cumulative.length - 1];

  const reportedOrders = data.kpis.valor_total.pedidos_atual;
  const reportedPreviousOrders = data.kpis.valor_total.pedidos_anterior;
  const orders = Number.isFinite(reportedOrders) ? reportedOrders : (data.series.diario ?? []).reduce((sum, row) => sum + (Number.isFinite(row.pedidos) ? row.pedidos : 0), 0);
  const previousOrders = Number.isFinite(reportedPreviousOrders) ? reportedPreviousOrders : (data.series.diario_anterior ?? []).reduce((sum, row) => sum + (Number.isFinite(row.pedidos) ? row.pedidos : 0), 0);
  const orderKpi = { atual: orders, anterior: previousOrders, variacao_pct: previousOrders > 0 ? (orders - previousOrders) / previousOrders * 100 : null, pedidos_atual: orders, pedidos_anterior: previousOrders };

  return (
    <>
      {renderTop && (
        <section aria-label="Panorama de vendas" className="koma-hoje__analytics-top">
          <PanoramaToolbar query={query} todayIso={todayIso} historyStart={data.periodo.inicio_historico} privacyHidden={privacyHidden}
            comparison={data.comparacao.rotulo} cutoff={data.periodo.parcial_ate} stale={Boolean(error)} onRetry={refresh} onQuery={setQuery} onCustom={() => setPeriodModalOpen(true)} onPrivacy={handlePrivacyClick} />

          {/* Indicadores confirmados selecionam a métrica sem reordenar o panorama. */}
          <LayoutGroup id={kpiLayoutId}>
          <div className="koma-hoje__kpi-grid koma-hoje__kpi-grid--three" role="group" aria-label="Indicadores principais">
            {(
              [
                {
                  key: 'valor_total' as PanoramaChartMetric,
                  title: 'Valor total de vendas',
                  kpi: data.kpis.valor_total,
                },
                { key: 'pedidos' as PanoramaChartMetric, title: 'Pedidos', kpi: orderKpi },
                {
                  key: 'ticket_medio' as PanoramaChartMetric,
                  title: 'Ticket médio',
                  kpi: data.kpis.ticket_medio ?? { atual: null, anterior: null, variacao_pct: null, pedidos_atual: orders, pedidos_anterior: previousOrders },
                },
              ] as const
            ).map(({ key, title, kpi }) => {
              const selected = metric === key;
              const isUndefinedTicket = key === 'ticket_medio' && (kpi.pedidos_atual === 0 || kpi.atual === null);
              const displayValue = isUndefinedTicket ? null : kpi.atual;
              const displayVariation = isUndefinedTicket ? null : kpi.variacao_pct;
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={selected}
                  data-kpi={key}
                  className={`koma-hoje__surface koma-hoje__kpi-card${selected ? ' is-selected' : ''}`}
                  onClick={() => setMetric(key)}
                >
                  {selected && <motion.span aria-hidden="true" className="koma-hoje__kpi-selection" layoutId="panorama-selected-kpi" transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 500, damping: 38 }} />}
                  <div className="koma-hoje__kpi-head">
                    <span className="koma-hoje__kpi-title">{title}</span>

                  </div>
                  <div className="koma-hoje__kpi-value">
                    {key === 'pedidos' ? new Intl.NumberFormat('pt-BR').format(orders) : fmtMoney(displayValue, privacyHidden)}
                  </div>
                  <div className="koma-hoje__kpi-foot">
                    <VariationPill pct={displayVariation} comparisonLabel={data.comparacao.rotulo} />

                  </div>
                </button>
              );
            })}
          </div>

          </LayoutGroup>

          {/* Um gráfico principal; comparações aprofundadas ficam sob demanda. */}
          <section aria-label="Gráfico de vendas por período" className="koma-hoje__surface koma-hoje__chart-panel">
            <div className="koma-hoje__chart-head">
              <div>
                <h3 className="koma-hoje__chart-title">
                  {metric === 'pedidos' ? 'Pedidos por período' : metric === 'valor_total' ? 'Valor total por período' : 'Ticket médio por período'}
                </h3>
                {aggregatedHourly && <div className="koma-hoje__chart-sub">Por hora · período inteiro</div>}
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

            <PanoramaPeriodChart buckets={buckets} metric={metric} privacyHidden={privacyHidden} includesToday={data.periodo.inclui_hoje} granularity={resolved} />
          </section>
        </section>
      )}


      <details className="koma-hoje__period-details">
        <summary className="koma-hoje__period-details-summary"><span>Detalhar período</span><ChevronDown size={16} aria-hidden="true" /></summary>
        <div className="koma-hoje__period-details-body">
          {renderTop && <>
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
                  {cumAxis.ticks.map((tickVal) => {
                    const y = cumY(tickVal);
                    return (
                      <g key={tickVal}>
                        <line
                          x1={cumPadL}
                          x2={cumW - cumPadR}
                          y1={y}
                          y2={y}
                          className={cumAxis.hasNegative && tickVal === 0 ? 'koma-hoje__svg-zero-line' : 'koma-hoje__svg-grid'}
                        />
                        <text x={cumPadL - 6} y={y + 4} textAnchor="end" className="koma-hoje__svg-axis">
                          {privacyHidden ? '•••' : wholeBrl.format(Math.round(tickVal))}
                        </text>
                      </g>
                    );
                  })}
                  {cumAxis.hasNegative && !cumAxis.ticks.includes(0) && (
                    <line x1={cumPadL} x2={cumW - cumPadR} y1={cumZeroY} y2={cumZeroY} className="koma-hoje__svg-zero-line" />
                  )}
                  {data.meta && (
                    <line
                      x1={cumPadL}
                      x2={cumW - cumPadR}
                      y1={cumY(data.meta.valor)}
                      y2={cumY(data.meta.valor)}
                      className="koma-hoje__svg-goal-line"
                    />
                  )}
                  {(data.series.diario_anterior?.length ?? 0) >= 2 && (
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
          </>}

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
                {(data.composicao ?? []).map((row) => (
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
          {(data.origens?.length ?? 0) > 0 && (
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
                  {(data.origens ?? []).map((row) => (
                    <tr key={row.id}>
                      <td>{row.label}</td>
                      <td className="is-num">{row.pedidos}</td>
                      <td className="is-num">{fmtMoney(row.atual, privacyHidden)}</td>
                      <td className="is-center">
                        <SparklineSvg values={row.sparkline ?? []} label={row.label} />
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


        </section>
      )}

        </div>
      </details>

          {canOpenReports && onOpenReports && (
            <div className="koma-hoje__reports-footer">
              <button type="button" className="koma-hoje__reports-link" onClick={onOpenReports}>
                <BarChart3 size={16} aria-hidden="true" />
                <span>Ver relatórios completos</span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>
          )}

      {/* Modal de período */}
      <CashierHojePeriodModal
        key="inicio-period-modal"
        open={periodModalOpen}
        todayIso={todayIso}
        historyStart={data?.periodo.inicio_historico}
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
