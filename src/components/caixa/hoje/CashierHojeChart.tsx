import React, { useMemo, useState } from 'react';
import type { TodaySummary } from './CashierHojeFinanceiro';
import { useAnimatedNumber } from './useAnimatedNumber';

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
  const animatedTotal = useAnimatedNumber(targetTotal, 240);

  const formattedTotal = useMemo(() => {
    if (metric === 'pedidos') return integerFmt.format(Math.round(animatedTotal));
    return Number.isInteger(targetTotal) && Math.abs(animatedTotal - targetTotal) < 0.01
      ? moneyWholeFmt.format(targetTotal)
      : moneyCentsFmt.format(animatedTotal);
  }, [animatedTotal, metric, targetTotal]);

  const rawMax = useMemo(
    () => days.reduce((best, d) => Math.max(best, metric === 'recebido' ? d.total : d.quantidade_pedidos), 0),
    [days, metric],
  );
  const axisMax = computeCleanAxisMax(rawMax, metric);
  const axisMid = Math.round(axisMax / 2);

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
          aria-label={`Gráfico diário de ${metric === 'recebido' ? 'recebimentos' : 'contas'} no mês, máximo ${integerFmt.format(axisMax)}`}
        >
          <div className="koma-hoje__yaxis" aria-hidden="true">
            <span>{integerFmt.format(axisMax)}</span>
            <span>{integerFmt.format(axisMid)}</span>
            <span>0</span>
          </div>

          <div className="koma-hoje__bars-area" aria-hidden="true">
            <div className="koma-hoje__bars-plot">
              <div className="koma-hoje__gridline" style={{ top: '0%' }} />
              <div className="koma-hoje__gridline" style={{ top: '50%' }} />

              {days.map((day, index) => {
                const value = metric === 'recebido' ? day.total : day.quantidade_pedidos;
                const isToday = day.data === todayDate;
                if (value <= 0) {
                  return (
                    <div key={day.data} className="koma-hoje__bar-slot">
                      <span className={`koma-hoje__zero-dot${isToday ? ' is-today' : ''}`} />
                    </div>
                  );
                }
                const heightPct = Math.max(4, Math.min(100, (value / axisMax) * 100));
                const delayMs = Math.min(120, index * 8);
                return (
                  <div key={day.data} className="koma-hoje__bar-slot">
                    <span
                      className={`koma-hoje__bar${isToday ? ' is-today' : ''}`}
                      style={{ height: `${heightPct}%`, animationDelay: `${delayMs}ms` }}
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
