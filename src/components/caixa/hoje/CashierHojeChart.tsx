import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { computeSignedAxis, type ChartBucket, type MetricKey, type ResolvedGranularity } from './inicioAnalyticsModel';
import type { TodaySummary } from './CashierHojeFinanceiro';

export type ChartMetric = 'recebido' | 'pedidos';

const integerFmt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const moneyWholeFmt = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const moneyCentsFmt = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Round chart ceiling to a clean integer step — never ugly decimals like 218,1 / 436,1. */
export function computeCleanAxisMax(rawMax: number, metric: ChartMetric): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return metric === 'pedidos' ? 2 : 100;
  if (metric === 'pedidos') {
    if (rawMax <= 2) return 2;
    if (rawMax <= 4) return 4;
    if (rawMax <= 10) return Math.ceil(rawMax / 2) * 2;
    const step = rawMax <= 32 ? 4 : rawMax <= 100 ? 10 : 20;
    return Math.ceil(rawMax / step) * step;
  }
  if (rawMax <= 100) return Math.ceil(rawMax / 50) * 50;
  if (rawMax <= 500) return Math.ceil(rawMax / 100) * 100;
  if (rawMax <= 2000) return Math.ceil(rawMax / 200) * 200;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawMax)));
  return Math.ceil(rawMax / (magnitude / 2)) * (magnitude / 2);
}

interface Props {
  month: NonNullable<TodaySummary['mes']>;
  cutoff: string;
  initialMetric?: ChartMetric;
  onMetricChange?: (metric: ChartMetric) => void;
}

/** Glanceable, non-interactive monthly bar chart: clean integer axis, true zero dots, today highlighted. */
export function CashierHojeChart({ month, cutoff, initialMetric = 'recebido', onMetricChange }: Props) {
  const [metric, setMetric] = useState<ChartMetric>(initialMetric);
  const todayDate = cutoff.slice(0, 10);
  const days = month.dias;

  const targetTotal = metric === 'recebido' ? month.recebido : month.pedidos;

  // Never animate money through fake intermediate centavos — show exact confirmed value immediately.
  const formattedTotal = useMemo(() => {
    if (metric === 'pedidos') {
      return `${integerFmt.format(targetTotal)} ${targetTotal === 1 ? 'conta' : 'contas'}`;
    }
    return Number.isInteger(targetTotal)
      ? moneyWholeFmt.format(targetTotal)
      : moneyCentsFmt.format(targetTotal);
  }, [metric, targetTotal]);

  const { rawMax, rawMin } = useMemo(() => {
    let max = 0;
    let min = 0;
    for (const d of days) {
      const v = metric === 'recebido' ? d.total : d.quantidade_pedidos;
      if (v > max) max = v;
      if (v < min) min = v;
    }
    return { rawMax: max, rawMin: min };
  }, [days, metric]);
  const axisMax = computeCleanAxisMax(rawMax, metric);
  const axisMin = rawMin < 0 ? -computeCleanAxisMax(Math.abs(rawMin), metric) : 0;
  const hasNegative = axisMin < 0;
  const axisRange = axisMax - axisMin || 1;
  const zeroTopPct = (axisMax / axisRange) * 100;
  const axisMid = axisMax / 2;
  const fmtAxis = metric === 'recebido' ? moneyWholeFmt : integerFmt;

  const firstDay = days[0]?.data ? `${days[0].data.slice(8, 10)}/${days[0].data.slice(5, 7)}` : '';
  const hasToday = days.some((d) => d.data === todayDate);

  const handleSelect = (next: ChartMetric) => {
    setMetric(next);
    onMetricChange?.(next);
  };

  return (
    <section className="koma-hoje__surface koma-hoje__chart-panel" aria-label="Resumo do mês">
      <div className="koma-hoje__chart-top">
        <div className="koma-hoje__kpi">
          <span className="koma-hoje__kpi-label">
            {metric === 'recebido' ? 'Recebido no mês' : 'Contas no mês'}
          </span>
          <strong className="koma-hoje__kpi-value">{formattedTotal}</strong>
        </div>

        <div className="koma-hoje__segmented" role="group" aria-label="Métrica do gráfico">
          <span
            aria-hidden="true"
            className={`koma-hoje__segmented-thumb${metric === 'pedidos' ? ' is-right' : ''}`}
          />
          <button
            type="button"
            className="koma-hoje__segmented-btn"
            aria-pressed={metric === 'recebido'}
            onClick={() => handleSelect('recebido')}
          >
            Recebido
          </button>
          <button
            type="button"
            className="koma-hoje__segmented-btn"
            aria-pressed={metric === 'pedidos'}
            onClick={() => handleSelect('pedidos')}
          >
            Contas
          </button>
        </div>
      </div>

      {days.length === 0 ? (
        <div className="koma-hoje__chart-empty">Sem movimento no período</div>
      ) : (
        <div
          className="koma-hoje__chart-frame"
          role="img"
          aria-label={`Gráfico diário de ${metric === 'recebido' ? 'recebimentos' : 'contas'} no mês, máximo ${fmtAxis.format(axisMax)}`}
        >
          <div className="koma-hoje__yaxis" aria-hidden="true">
            <span>{fmtAxis.format(axisMax)}</span>
            <span>{fmtAxis.format(hasNegative ? 0 : axisMid)}</span>
            <span>{fmtAxis.format(hasNegative ? axisMin : 0)}</span>
          </div>

          <div className="koma-hoje__bars-area" aria-hidden="true">
            <div className={`koma-hoje__bars-plot${hasNegative ? ' has-negative' : ''}`}>
              <div className="koma-hoje__gridline" style={{ top: '0%' }} />
              <div className="koma-hoje__gridline" style={{ top: `${hasNegative ? zeroTopPct : 50}%` }} />
              {hasNegative && (
                <div className="koma-hoje__baseline" style={{ top: `${zeroTopPct}%` }} />
              )}

              {days.map((day, index) => {
                const value = metric === 'recebido' ? day.total : day.quantidade_pedidos;
                const isToday = day.data === todayDate;
                const delayMs = Math.min(120, index * 8);
                if (value === 0) {
                  return (
                    <div key={day.data} className="koma-hoje__bar-slot">
                      <span
                        className={`koma-hoje__zero-dot${isToday ? ' is-today' : ''}`}
                        style={hasNegative ? { position: 'absolute', top: `${zeroTopPct}%`, transform: 'translateY(-50%)' } : undefined}
                      />
                    </div>
                  );
                }
                if (value < 0) {
                  const negHeightPct = Math.max(4, Math.min(100 - zeroTopPct, (Math.abs(value) / axisRange) * 100));
                  return (
                    <div key={day.data} className="koma-hoje__bar-slot">
                      <span
                        className={`koma-hoje__bar is-negative${isToday ? ' is-today' : ''}`}
                        style={{
                          position: 'absolute',
                          top: `${zeroTopPct}%`,
                          height: `${negHeightPct}%`,
                          animationDelay: `${delayMs}ms`,
                        }}
                      />
                    </div>
                  );
                }
                const posHeightPct = Math.max(4, Math.min(zeroTopPct, (value / axisRange) * 100));
                return (
                  <div key={day.data} className="koma-hoje__bar-slot">
                    <span
                      className={`koma-hoje__bar${isToday ? ' is-today' : ''}`}
                      style={
                        hasNegative
                          ? {
                              position: 'absolute',
                              bottom: `${100 - zeroTopPct}%`,
                              height: `${posHeightPct}%`,
                              animationDelay: `${delayMs}ms`,
                            }
                          : { height: `${posHeightPct}%`, animationDelay: `${delayMs}ms` }
                      }
                    />
                  </div>
                );
              })}
            </div>

            <div className="koma-hoje__xaxis">
              <span>{firstDay}</span>
              <span className={hasToday ? 'koma-hoje__xaxis-today' : undefined}>
                {hasToday ? 'Hoje' : days.at(-1)?.data ? `${days.at(-1)!.data.slice(8, 10)}/${days.at(-1)!.data.slice(5, 7)}` : ''}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}


export type PanoramaChartMetric = MetricKey | 'pedidos';
interface PanoramaPeriodChartProps {
  buckets: readonly ChartBucket[];
  metric: PanoramaChartMetric;
  privacyHidden: boolean;
  includesToday: boolean;
  granularity: ResolvedGranularity;
}

/** The same selected observation survives metric changes; pointer previews never move the page. */
export function PanoramaPeriodChart({ buckets, metric, privacyHidden, includesToday, granularity }: PanoramaPeriodChartProps) {
  const reduceMotion = useReducedMotion();
  const svgRef = useRef<SVGSVGElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [chartWidth, setChartWidth] = useState(640);
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const resize = () => setChartWidth(Math.max(260, Math.round(frame.clientWidth)));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [buckets.length > 0]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const readoutId = React.useId();
  const value = (bucket: ChartBucket): number | null => metric === 'pedidos' ? bucket.pedidos : metric === 'valor_total' ? bucket.valor : bucket.ticket;
  const label = metric === 'pedidos' ? 'Pedidos' : metric === 'valor_total' ? 'Valor total' : 'Ticket médio';
  const format = (amount: number | null) => {
    if (amount === null || !Number.isFinite(amount)) return '—';
    if (metric === 'pedidos') return integerFmt.format(amount);
    return privacyHidden ? 'R$ •••••' : moneyCentsFmt.format(amount);
  };
  const rawAxis = computeSignedAxis(buckets.map(value), metric === 'pedidos' ? 2 : 100);
  const countMax = computeCleanAxisMax(Math.max(...buckets.map(bucket => bucket.pedidos), 0), 'pedidos');
  const axis = metric === 'pedidos' ? { ...rawAxis, max: countMax, min: 0, range: countMax, hasNegative: false, ticks: [countMax, countMax / 2, 0] } : rawAxis;
  const maxOrders = computeCleanAxisMax(Math.max(...buckets.map(bucket => bucket.pedidos), 0) * 1.15, 'pedidos');
  const chartW = chartWidth;
  const chartH = 210;
  const left = 62;
  const right = metric === 'pedidos' ? 16 : 38;
  const top = 14;
  const bottom = 26;
  const width = chartW - left - right;
  const height = chartH - top - bottom;
  const step = width / Math.max(1, buckets.length);
  const barWidth = Math.max(3, Math.min(28, step * 0.56));
  const y = (amount: number) => top + ((axis.max - amount) / axis.range) * height;
  const zero = y(0);
  const center = (index: number) => left + (index + 0.5) * step;
  const orderY = (amount: number) => top + height - amount / maxOrders * height;
  const points = buckets.map((bucket, index) => `${center(index).toFixed(1)},${orderY(bucket.pedidos).toFixed(1)}`).join(' ');
  const selected = buckets.findIndex(bucket => bucket.key === selectedKey);
  const fallback = Math.max(0, buckets.length - 1);
  const selectedIndex = selected < 0 ? fallback : selected;
  const preview = buckets.findIndex(bucket => bucket.key === previewKey);
  const activeIndex = preview < 0 ? selectedIndex : preview;
  const active = buckets[activeIndex];
  const transition = { duration: reduceMotion ? 0 : 0.22, ease: [0.23, 1, 0.32, 1] as const };
  const choose = (index: number, focus = false) => {
    const next = buckets[Math.max(0, Math.min(buckets.length - 1, index))];
    if (!next) return;
    setPreviewKey(null);
    setSelectedKey(next.key);
    if (focus) svgRef.current?.querySelector<SVGGElement>(`[data-panorama-index="${index}"]`)?.focus({ preventScroll: true });
  };
  const navigate = (event: React.KeyboardEvent<SVGGElement>, index: number) => {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: buckets.length - 1 }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      choose(Math.max(0, Math.min(buckets.length - 1, next)), true);
    } else if (event.key === 'Escape') {
      setPreviewKey(null);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose(index);
    }
  };
  return <>
    <div className="koma-hoje__chart-legend" aria-label="Legenda do gráfico">
      <span className="koma-hoje__legend-item"><span className="koma-hoje__legend-swatch koma-hoje__legend-swatch--bar" aria-hidden="true" />{metric === 'pedidos' ? 'Pedidos (un.)' : metric === 'valor_total' ? 'Vendas (R$)' : 'Ticket médio (R$)'}</span>
      {metric !== 'pedidos' && <span className="koma-hoje__legend-item"><span className="koma-hoje__legend-swatch koma-hoje__legend-swatch--line" aria-hidden="true" />Pedidos (un.)</span>}
      {includesToday && granularity === 'diario' && <span className="koma-hoje__legend-item"><span className="koma-hoje__legend-swatch koma-hoje__legend-swatch--today" aria-hidden="true" />Hoje (parcial)</span>}
    </div>
    {buckets.length ? <div ref={frameRef} className="koma-hoje__chart-wrap" onPointerLeave={() => setPreviewKey(null)} onPointerCancel={() => setPreviewKey(null)}>
      <motion.svg ref={svgRef} initial={reduceMotion ? false : { opacity: 0.4 }} animate={{ opacity: 1 }} transition={{ duration: reduceMotion ? 0 : 0.18 }} className="koma-hoje__svg-chart" viewBox={`0 0 ${chartW} ${chartH}`} role="group" aria-label={`${label} por período, ${buckets.length} pontos. Use as setas para explorar.`}>
        {axis.ticks.map((tick, index) => <g key={tick} aria-hidden="true">
          <line x1={left} x2={chartW - right} y1={y(tick)} y2={y(tick)} className={axis.hasNegative && tick === 0 ? 'koma-hoje__svg-zero-line' : 'koma-hoje__svg-grid'} />
          <text x={left - 8} y={y(tick) + 4} textAnchor="end" className="koma-hoje__svg-axis">{metric === 'pedidos' ? integerFmt.format(tick) : privacyHidden ? '•••' : moneyWholeFmt.format(Math.round(tick))}</text>
          {metric !== 'pedidos' && <text x={chartW - right + 8} y={top + height * index / 2 + 4} textAnchor="start" className="koma-hoje__svg-axis">{Math.round(maxOrders * (1 - index / 2))}</text>}
        </g>)}
        {buckets.map((bucket, index) => {
          const amount = value(bucket);
          const barHeight = amount === null || amount === 0 ? 0 : Math.max(2, Math.abs(y(amount) - zero));
          const barY = amount !== null && amount < 0 ? zero : zero - barHeight;
          const visibleLabel = buckets.length <= 10 || index === 0 || index === buckets.length - 1 || (index < buckets.length - 2 && index % Math.ceil(buckets.length / 6) === 0);
          const selected = index === selectedIndex;
          return <g key={bucket.key} data-panorama-index={index} role="button" tabIndex={selected ? 0 : -1}
            aria-pressed={selected} aria-label={`${bucket.tooltipTitle}: ${label} ${format(amount)}${metric === 'pedidos' ? '' : `; ${integerFmt.format(bucket.pedidos)} pedidos`}`}
            aria-describedby={activeIndex === index ? readoutId : undefined}
            className="koma-hoje__chart-point" onFocus={() => choose(index)} onBlur={() => setPreviewKey(null)} onClick={() => choose(index)} onKeyDown={event => navigate(event, index)}
            onPointerMove={event => { if (event.pointerType === 'mouse' && !event.buttons) setPreviewKey(bucket.key); }}>
            <rect x={left + index * step} y={top} width={step} height={height} fill="transparent" />
            <motion.rect initial={false} animate={{ x: center(index) - barWidth / 2, y: barY, width: barWidth, height: barHeight }} transition={transition} rx={4}
              className={`koma-hoje__svg-bar${amount !== null && amount < 0 ? ' is-negative' : ''}${bucket.parcial ? ' is-today' : ''}${activeIndex === index ? ' is-hover' : ''}`} />
            {amount === 0 && <circle cx={center(index)} cy={zero} r={2} className={`koma-hoje__svg-order-dot${bucket.parcial ? ' is-today' : ''}`} />}
            {visibleLabel && <text x={center(index)} y={chartH - 6} textAnchor="middle" className={`koma-hoje__svg-axis${bucket.parcial ? ' is-today' : ''}`} aria-hidden="true">{bucket.label}</text>}
          </g>;
        })}
        {metric !== 'pedidos' && <g aria-hidden="true" style={{ pointerEvents: 'none' }}>
          {buckets.length >= 2 && <motion.polyline initial={false} animate={{ points }} transition={transition} fill="none" className="koma-hoje__svg-order-line" />}
          {buckets.map((bucket, index) => <motion.circle key={bucket.key} initial={false} animate={{ cx: center(index), cy: orderY(bucket.pedidos), r: activeIndex === index ? 4 : 2.2 }} transition={transition} className="koma-hoje__svg-order-dot" />)}
        </g>}
      </motion.svg>
    </div> : <p className="koma-hoje__chart-empty">Sem movimento no período.</p>}
    <div className="koma-hoje__chart-reading">
      <div id={readoutId} className="koma-hoje__chart-readout" role="status" aria-live={preview < 0 ? 'polite' : 'off'} aria-atomic="true">
        {active ? <><strong>{active.tooltipTitle}</strong><span>{label}: <strong>{format(value(active))}</strong></span>{metric !== 'pedidos' && <span>{integerFmt.format(active.pedidos)} pedidos</span>}</> : <span>Os pontos aparecerão quando houver movimento.</span>}
      </div>
      {buckets.length > 1 && <div className="koma-hoje__chart-navigation" role="group" aria-label="Pontos do gráfico">
        <button type="button" className="koma-hoje__chart-step" style={{ minWidth: 44, minHeight: 44 }} aria-label="Ponto anterior" disabled={selectedIndex === 0} onClick={() => choose(selectedIndex - 1)}><ChevronLeft size={18} aria-hidden="true" /></button>
        <button type="button" className="koma-hoje__chart-step" style={{ minWidth: 44, minHeight: 44 }} aria-label="Próximo ponto" disabled={selectedIndex === buckets.length - 1} onClick={() => choose(selectedIndex + 1)}><ChevronRight size={18} aria-hidden="true" /></button>
      </div>}
    </div>
  </>;
}
