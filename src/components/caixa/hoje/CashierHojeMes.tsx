import React, { useState } from 'react';
import type { TodaySummary } from './CashierHojeFinanceiro';
import { ArrowRight } from 'lucide-react';
import { calendarGoalPace, todayMoney } from './todayPresentation';

const moeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const integer = new Intl.NumberFormat('pt-BR');
const delta = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });
type Metric = 'recebido' | 'pedidos' | 'ticket';
type Month = NonNullable<TodaySummary['mes']>;
const pct = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const metricValue = (row: Month['dias'][number], metric: Metric) => metric === 'pedidos' ? row.quantidade_pedidos : metric === 'ticket' ? (row.quantidade_pedidos ? row.total / row.quantidade_pedidos : null) : row.total;
const price = (value: number | null, metric: Metric) => value === null ? '—' : metric === 'pedidos' ? integer.format(value) : moeda.format(value);
const dayLabel = (date: string) => date.slice(8, 10) + '/' + date.slice(5, 7);

function MonthGoal({ month, cutoff }: {month: Month; cutoff: string}) {
  const target = month.meta?.valor;
  const pace = target ? calendarGoalPace(cutoff, month.recebido, target) : null;
  if (!target || !pace) return null;
  const scale = Math.max(target, month.recebido, 1);
  const position = (value:number) => Math.max(0,Math.min(100,value/scale*100));
  const threshold = Math.max(0,pace.expected-pace.oneDayTarget);
  return <section aria-label="Ritmo da meta mensal" className="border-t border-koma-border px-3 py-3 space-y-2">
    <div className="flex flex-wrap items-baseline justify-between gap-1 text-xs"><strong className="text-koma-foreground">Meta · {todayMoney(target)}</strong><span className="tabular-nums text-koma-secondary">{pct.format(month.meta!.percentual)}% realizado · {pct.format(pace.expectedPct)}% esperado</span></div>
    <div role="img" aria-label={`Realizado ${todayMoney(month.recebido)}, ritmo esperado ${todayMoney(pace.expected)}, meta ${todayMoney(target)}`} className="relative h-5 overflow-hidden rounded-sm border border-koma-border bg-koma-panel">
      <span aria-hidden="true" className="absolute inset-y-0 left-0 bg-koma-raised" style={{width:`${position(threshold)}%`}}/>
      <span aria-hidden="true" className="absolute inset-y-0 bg-koma-input" style={{left:`${position(threshold)}%`,width:`${position(pace.expected)-position(threshold)}%`}}/>
      <span aria-hidden="true" className="absolute inset-y-0 border-r border-koma-border bg-koma-panel" style={{left:`${position(pace.expected)}%`,width:`${position(target)-position(pace.expected)}%`}}/>
      <span aria-hidden="true" className="absolute left-0 top-[7px] h-[5px] bg-koma-foreground motion-safe:transition-[width] motion-safe:duration-200" style={{width:`${position(month.recebido)}%`}}/>
      <span aria-hidden="true" className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-koma-warning-text" style={{left:`${position(pace.expected)}%`}}/>
      <span aria-hidden="true" className="absolute inset-y-0 w-0.5 -translate-x-full border-l-2 border-koma-foreground" style={{left:`${position(target)}%`}}/>
    </div>
    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-koma-secondary"><span>━ Realizado</span><span><span className="text-koma-warning-text">│</span> Esperado até agora</span><span>│ Meta final</span></div>
    <p className="text-sm font-semibold tabular-nums"><span className={pace.deviation < 0 ? 'text-koma-danger-text' : 'text-emerald-700 dark:text-emerald-300'}>{Math.abs(pace.deviation)<0.005 ? 'No ritmo esperado' : `${todayMoney(Math.abs(pace.deviation))} ${pace.deviation < 0 ? 'abaixo' : 'acima'} do ritmo esperado`}</span></p>
    <div className="grid grid-cols-2 gap-3 text-xs tabular-nums"><div><p className="text-koma-secondary">Projeção linear</p><strong className="text-koma-foreground">{pace.projection === null ? '—' : todayMoney(pace.projection)}</strong></div><div><p className="text-koma-secondary">Necessário por dia restante</p><strong className="text-koma-foreground">{pace.neededDaily === null ? '—' : todayMoney(pace.neededDaily)}</strong></div></div>
    <p className="text-[11px] leading-snug text-koma-secondary">Referência por dias corridos, incluindo a hora de hoje. Faixas: mais de um dia abaixo, até um dia abaixo, no ritmo ou acima. Projeção linear não é previsão de vendas.</p>
  </section>;
}

export function CashierHojeMes({ month, previous, cutoff, onReports }: { month: Month; previous?: TodaySummary['mes_anterior']; cutoff: string; onReports: () => void }) {
  const [metric, setMetric] = useState<Metric>('recebido');
  const [selected, setSelected] = useState<string | null>(null);
  const rows = month.dias;
  const peak = rows.reduce<Month['dias'][number] | undefined>((best, row) => !best || (metricValue(row, metric) ?? -Infinity) > (metricValue(best, metric) ?? -Infinity) ? row : best, undefined);
  const active = rows.find(row => row.data === selected) ?? peak;
  const max = Math.max(1, ...rows.map(row => Math.abs(metricValue(row, metric) ?? 0)));
  const hasNegative = rows.some(row => (metricValue(row, metric) ?? 0) < 0);
  const metricLabels = { recebido: 'Recebido', pedidos: 'Contas com recebimento', ticket: 'Ticket médio' };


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
              {kpi.id === 'recebido' && month.variacao_recebido_pct !== null && previous && <span className="block text-xs text-koma-secondary"><strong className={month.variacao_recebido_pct < 0 ? 'text-koma-danger-text' : month.variacao_recebido_pct > 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-koma-foreground'}>{delta.format(month.variacao_recebido_pct)}%</strong> vs. mês anterior até {dayLabel(previous.fim)}</span>}
            </button>
          ))}
        </div>
        <MonthGoal month={month} cutoff={cutoff} />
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
                  <span className={`absolute left-0.5 right-0.5 rounded-[2px] ${amount < 0 ? 'bg-rose-500' : active?.data === row.data ? 'bg-koma-foreground' : 'bg-koma-secondary'}`} style={{ height: `${Math.abs(amount) / max * (hasNegative ? 48 : 100)}%`, ...(amount < 0 ? { top: '50%' } : { bottom: hasNegative ? '50%' : 0 }) }} />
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
