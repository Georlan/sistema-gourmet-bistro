import React, { useState } from 'react';
import type { TodaySummary } from './CashierHojeFinanceiro';
import { ArrowRight } from 'lucide-react';

const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const integer = new Intl.NumberFormat('pt-BR');
const delta = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });
type Metric = 'recebido' | 'pedidos' | 'ticket';
type Month = NonNullable<TodaySummary['mes']>;
const metricValue = (row: Month['dias'][number], metric: Metric) => metric === 'pedidos' ? row.quantidade_pedidos : metric === 'ticket' ? (row.quantidade_pedidos ? row.total / row.quantidade_pedidos : null) : row.total;
const price = (value: number | null, metric: Metric) => value === null ? '—' : metric === 'pedidos' ? integer.format(value) : moeda.format(value);
const dayLabel = (date: string) => date.slice(8, 10) + '/' + date.slice(5, 7);

export function CashierHojeMes({ month, previous, onReports }: { month: Month; previous?: TodaySummary['mes_anterior']; onReports: () => void }) {
  const [metric, setMetric] = useState<Metric>('recebido');
  const [selected, setSelected] = useState<string | null>(null);
  const rows = month.dias;
  const peak = rows.reduce<Month['dias'][number] | undefined>((best, row) => !best || (metricValue(row, metric) ?? -Infinity) > (metricValue(best, metric) ?? -Infinity) ? row : best, undefined);
  const active = rows.find(row => row.data === selected) ?? peak;
  const max = Math.max(1, ...rows.map(row => Math.abs(metricValue(row, metric) ?? 0)));
  const hasNegative = rows.some(row => (metricValue(row, metric) ?? 0) < 0);
  const metricLabels = { recebido: 'Recebido', pedidos: 'Contas com recebimento', ticket: 'Ticket médio' };
  const recent = rows.slice(-14);
  const sparkValues = recent.map(row => row.total);
  const minSpark = Math.min(0, ...sparkValues);
  const maxSpark = Math.max(0, ...sparkValues);
  const spark = recent.length === 14 && maxSpark > minSpark ? sparkValues.map((value, index) => `${index * 100 / 13},${28 - (value - minSpark) / (maxSpark - minSpark) * 26}`).join(' ') : null;

  return (
    <section aria-labelledby="hoje-month-title" className="min-w-0 space-y-2">
      <header className="flex items-center justify-between gap-2">
        <h3 id="hoje-month-title" className="text-lg font-bold text-koma-foreground">O mês</h3>
        <button type="button" onClick={onReports} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-koma-foreground hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">Ver relatórios <ArrowRight size={15} aria-hidden="true" /></button>
      </header>
      <div className="overflow-hidden rounded-lg border border-koma-border bg-koma-panel">
        <div className="grid grid-cols-2 lg:grid-cols-3">
          {([{ id: 'recebido', label: 'Recebido no mês', value: month.recebido }, { id: 'pedidos', label: 'Contas com recebimento', value: month.pedidos }, { id: 'ticket', label: 'Ticket médio', value: month.pedidos ? month.ticket_medio : null }] as const).map((kpi, index) => (
            <button key={kpi.id} type="button" aria-pressed={metric === kpi.id} onClick={() => { setMetric(kpi.id); setSelected(active?.data ?? null); }}
              className={`min-w-0 min-h-16 px-3 py-2.5 text-left motion-safe:transition-colors motion-safe:duration-150 focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)] focus-visible:outline-offset-[-2px] ${index === 0 ? 'col-span-2 lg:col-span-1' : 'border-t border-koma-border lg:border-t-0'} ${index === 2 ? 'border-l' : ''} ${index === 1 ? 'lg:border-l' : ''} ${metric === kpi.id ? 'bg-koma-raised' : 'hover:bg-koma-card'}`}>
              <span className="block text-xs text-koma-secondary">{kpi.label}</span>
              <span className="mt-0.5 block text-xl font-semibold tabular-nums text-koma-foreground">{price(kpi.value, kpi.id)}</span>
              {kpi.id === 'recebido' && spark && <svg aria-label="Recebimentos dos últimos 14 dias" role="img" width="100" height="28" viewBox="0 0 100 30" className="mt-1 text-koma-secondary"><polyline points={spark} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /></svg>}
              {kpi.id === 'recebido' && month.variacao_recebido_pct !== null && previous && <span className="block text-xs text-koma-secondary"><strong className="text-koma-foreground">{delta.format(month.variacao_recebido_pct)}%</strong> vs. mês anterior até {dayLabel(previous.fim)}</span>}
            </button>
          ))}
        </div>
        {month.meta && <div className="border-t border-koma-border px-3 py-2.5">
          <div className="flex justify-between gap-2 text-xs text-koma-secondary"><span>Meta do mês · {moeda.format(month.meta.valor)}</span><strong className="text-koma-foreground tabular-nums">{month.meta.percentual.toLocaleString('pt-BR')}%</strong></div>
          <div role="progressbar" aria-label="Meta do mês" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0, Math.min(100, month.meta.percentual))} className="mt-2 h-1.5 overflow-hidden rounded bg-koma-raised"><div className="h-full bg-emerald-600 dark:bg-emerald-400" style={{ width: `${Math.max(0, Math.min(100, month.meta.percentual))}%` }} /></div>
        </div>}
        <div className="border-t border-koma-border px-3 py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-1">
            <h4 className="text-sm font-semibold text-koma-foreground">{metricLabels[metric]} por dia</h4>
            {active && <p aria-live="polite" className="text-xs tabular-nums text-koma-secondary">{dayLabel(active.data)} · <strong className="text-koma-foreground">{price(metricValue(active, metric), metric)}</strong></p>}
          </div>
          {rows.length ? <div role="group" aria-label={`${metricLabels[metric]} por dia do mês`} className="mt-3 flex gap-1.5 overflow-x-auto pb-1">
            {rows.map(row => {
              const v = metricValue(row, metric);
              const amount = v ?? 0;
              return <button key={row.data} type="button" onFocus={() => setSelected(row.data)} onClick={() => setSelected(row.data)} title={`${dayLabel(row.data)} · ${price(v, metric)}`} aria-label={`${dayLabel(row.data)}: ${price(v, metric)}`} aria-pressed={active?.data === row.data} className="flex min-w-7 max-w-12 flex-1 flex-col items-center justify-end focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">
                <span aria-hidden="true" className="relative block h-24 w-full border-b border-koma-border">
                  <span className={`absolute left-0.5 right-0.5 rounded-[2px] ${amount < 0 ? 'bg-rose-500' : peak?.data === row.data ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-emerald-800 dark:bg-emerald-700'}`} style={{ height: `${Math.abs(amount) / max * (hasNegative ? 48 : 100)}%`, ...(amount < 0 ? { top: '50%' } : { bottom: hasNegative ? '50%' : 0 }) }} />
                  {hasNegative && <span className="absolute left-0 right-0 top-1/2 border-t border-koma-border" />}
                </span>
                <span aria-hidden="true" className="mt-1 text-[11px] tabular-nums text-koma-secondary">{row.data.slice(-2)}</span>
              </button>;
            })}
          </div> : <p className="py-4 text-sm text-koma-secondary">Nenhum recebimento registrado neste mês.</p>}
        </div>
      </div>
    </section>
  );
}
