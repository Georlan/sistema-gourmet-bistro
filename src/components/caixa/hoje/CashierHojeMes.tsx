import { MonthlyGoal } from '../../relatorios/MonthlyGoal';
import React, { useState } from 'react';
import type { TodaySummary } from './CashierHojeFinanceiro';
import { ArrowRight, ChartNoAxesColumn } from 'lucide-react';
import { comparableDayGroup, naturalVariation, todayMoney } from './todayPresentation';

const integer = new Intl.NumberFormat('pt-BR');
const delta = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });

type Metric = 'recebido' | 'pedidos' | 'ticket';
type Month = NonNullable<TodaySummary['mes']>;
const metricValue = (row: Month['dias'][number], metric: Metric) => metric === 'pedidos' ? row.quantidade_pedidos : metric === 'ticket' ? (row.quantidade_pedidos ? row.total / row.quantidade_pedidos : null) : row.total;
const price = (value: number | null, metric: Metric) => value === null ? '—' : metric === 'pedidos' ? integer.format(value) : todayMoney(value);
const detailedMoney = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
const detailedPrice = (value: number | null, metric: Metric) => value === null ? '—' : metric === 'pedidos' ? integer.format(value) : detailedMoney.format(value);
const dayLabel = (date: string) => date.slice(8, 10) + '/' + date.slice(5, 7);
const metricLabels = { recebido: 'Recebido', pedidos: 'Contas com recebimento', ticket: 'Ticket médio' };

export function CashierHojeMes({ month, previous, cutoff, onReports }: { month: Month; previous?: TodaySummary['mes_anterior']; cutoff: string; onReports: () => void }) {
  const [metric, setMetric] = useState<Metric>('recebido');
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const chart = React.useRef<HTMLDivElement>(null);
  const detailId = React.useId();
  const select = (date: string) => {
    setHovered(null);
    setSelected(date);
  };
  const rows = month.dias;
  const partialDate = cutoff.slice(0,10);
  const history = month.historico ?? rows;
  const opened = new Set(history.filter(row => 'aberto' in row && row.aberto).map(row => row.data));
  const confirmed = (row: Month['dias'][number]) => row.quantidade_pedidos > 0 || opened.has(row.data);
  const peak = rows.reduce<Month['dias'][number] | undefined>((best, row) => {
    if (!confirmed(row) && row.total === 0) return best;
    const value = metricValue(row, metric);
    return value !== null && (!best || value > (metricValue(best,metric) ?? -Infinity)) ? row : best;
  }, undefined);
  const active = rows.find(row => row.data === selected) ?? rows.find(row => row.data === partialDate) ?? rows.at(-1);
  const reading = rows.find(row => row.data === hovered) ?? active;
  const preview = reading !== active;
  // Scroll only this chart. The first selection can be outside a phone's viewport.
  React.useLayoutEffect(() => {
    const box = chart.current;
    const bar = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!box || !bar) return;
    const { left, right } = bar.getBoundingClientRect();
    const viewport = box.getBoundingClientRect();
    if (left < viewport.left || right > viewport.right) {
      box.scrollLeft += (left + right - viewport.left - viewport.right) / 2;
    }
  }, [active?.data, rows.length]);
  function navigate(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'Escape') {
      setHovered(null);
      return;
    }
    const next = {ArrowRight: index+1, ArrowLeft: index-1, Home: 0, End: rows.length-1}[event.key];
    if (typeof next !== 'number') return;
    event.preventDefault();
    const target = Math.max(0, Math.min(rows.length-1, next));
    select(rows[target].data);
    (chart.current?.children[target] as HTMLButtonElement | undefined)?.focus({preventScroll:true});
  }
  const natural = active && metric !== 'ticket' ? naturalVariation(history,partialDate,active.data,metric) : null;
  const limits = natural?.limits;
  const values = rows.map(row => metricValue(row,metric) ?? 0);
  // Preserve negative observed receipts; do not extend the axis merely for a theoretical negative limit.
  const visualLower = limits ? Math.max(0, limits.lower) : 0;
  const min = Math.min(0, ...values);
  const levels = limits ? [limits.upper, Math.max(min, limits.mean), visualLower] : [];
  const max = Math.max(0, ...values, limits?.upper ?? 0);
  const y = (value:number) => 100 - (value-min) / (max-min || 1) * 100;
  const zero = y(0);
  const groupLabel = natural?.group === 'weekday' ? 'dias úteis' : 'fins de semana';
  function comparableDay(row: Month['dias'][number]) {
    return row.data < partialDate && confirmed(row) && comparableDayGroup(row.data) === natural?.group;
  }
  function variationNote(row: Month['dias'][number]) {
    if (!limits || !comparableDay(row)) return '';
    const value = metricValue(row, metric);
    if (value === null || (value >= limits.lower && value <= limits.upper)) return '';
    return limits.provisional ? 'Fora da faixa provisória' : 'Fora dos limites naturais';
  }
  function status(row: Month['dias'][number]) {
    if (row.data === partialDate) return 'Hoje parcial';
    if (!row.quantidade_pedidos && row.total === 0) {
      return opened.has(row.data) ? 'Turno aberto sem recebimentos' : 'Sem recebimentos · abertura não confirmada';
    }
    if (metricValue(row,metric) === null) return 'Ticket indefinido';
    return peak?.data === row.data ? 'Maior valor da série' : '';
  }
  const inspectedVariation = reading && variationNote(reading);
  const allValues = (row: Month['dias'][number]) => [
    metric !== 'recebido' && 'Recebido ' + detailedPrice(row.total,'recebido'),
    metric !== 'pedidos' && integer.format(row.quantidade_pedidos) + (row.quantidade_pedidos === 1 ? ' conta' : ' contas'),
    metric !== 'ticket' && 'Ticket ' + detailedPrice(metricValue(row,'ticket'),'ticket'),
  ].filter(Boolean).join(' · ');
  const ticks = max === min ? [0] : [max, (max + min) / 2, min].filter(value => metric !== 'pedidos' || Number.isInteger(value));
  const scale = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 2 });
  const describe = (row: Month['dias'][number]) => `${dayLabel(row.data)}: ${detailedPrice(metricValue(row,metric),metric)}${status(row) ? ` · ${status(row)}` : ''}`;

  return <section aria-labelledby="hoje-month-title" className="min-w-0 space-y-3 xl:contents">
    <div className="min-w-0 space-y-2">
    <header className="flex items-center justify-between gap-2"><h3 id="hoje-month-title" className="text-lg font-bold text-koma-foreground">O mês</h3><button type="button" onClick={onReports} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-koma-foreground hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">Ver relatórios <ArrowRight size={15} aria-hidden="true" /></button></header>
    <div className="overflow-hidden rounded-lg border border-koma-border-subtle bg-koma-panel">
      <div className="grid grid-cols-3 divide-x divide-koma-border-subtle">
        {([{id:'recebido', label:'Recebido no mês',value:month.recebido},{id:'pedidos',label:'Contas com recebimento',value:month.pedidos},{id:'ticket',label:'Ticket médio',value:month.pedidos ? month.ticket_medio : null}] as const).map(kpi => <button key={kpi.id} type="button" aria-pressed={metric===kpi.id} onClick={() => {setMetric(kpi.id);setSelected(active?.data ?? null);setHovered(null);}} className={`relative min-w-0 min-h-20 px-2 sm:px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)] focus-visible:outline-offset-[-2px] ${metric===kpi.id?'border-b-2 border-[var(--koma-focus-ring)]':'hover:bg-koma-card border-b-2 border-transparent'}`}>
          <span className="flex items-center gap-1 text-xs text-koma-secondary"><span className="min-w-0 break-words">{kpi.label}</span><ChartNoAxesColumn size={12} aria-hidden="true" className={`hidden shrink-0 sm:block motion-safe:transition-opacity motion-safe:duration-200 ${metric===kpi.id?'opacity-100':'opacity-0'}`}/></span><span className="block break-words mt-0.5 text-sm sm:text-lg font-semibold tabular-nums text-koma-foreground">{price(kpi.value,kpi.id)}</span>
          {kpi.id==='recebido' && month.variacao_recebido_pct!=null && previous && previous.recebido>0 && <span className="block text-xs text-koma-secondary"><strong className={month.variacao_recebido_pct < 0 ? 'text-koma-danger-text' : month.variacao_recebido_pct > 0 ? 'text-koma-success-text' : 'text-koma-foreground'}>{delta.format(month.variacao_recebido_pct)}%</strong> vs. mês anterior até {dayLabel(previous.fim)} às {cutoff.slice(11,16)}</span>}
        </button>)}
      </div>
      <div className="border-t border-koma-border-subtle p-3 sm:p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2">
          <h4 className="text-sm font-semibold text-koma-foreground">{metricLabels[metric]} por dia{metric !== 'pedidos' && ' (R$)'}</h4>
        </div>
        {reading && <div id={detailId} aria-live={preview ? 'off' : 'polite'} aria-atomic="true" role={preview ? 'tooltip' : 'status'}
          className="mt-1 flex min-h-16 flex-wrap items-center justify-between gap-x-3 text-xs tabular-nums text-koma-secondary sm:min-h-12 sm:text-sm">
          <p className="min-w-0 break-words"><span key={preview ? 'preview' : 'selection'} className="motion-safe:starting:opacity-40 motion-safe:transition-opacity motion-safe:duration-200">{preview ? 'Prévia' : 'Seleção'} · </span>
            {dayLabel(reading.data)} · <strong className="text-koma-foreground">{detailedPrice(metricValue(reading,metric),metric)}</strong>
            {status(reading) && <span> · {status(reading)}</span>}
            {inspectedVariation && <strong> · {inspectedVariation}</strong>}
          </p>
          <p className="min-w-0 break-words">{allValues(reading)}</p>
        </div>}
        {rows.length ? <div className="mt-3 flex gap-2 sm:gap-3">
          <div aria-hidden="true" className="relative h-40 shrink-0 text-right text-xs tabular-nums text-koma-secondary sm:h-48 2xl:h-56">
            {ticks.map(tick => <span key={tick} className="absolute right-0 -translate-y-1/2 whitespace-nowrap" style={{top:y(tick)+'%'}}>{scale.format(tick)}</span>)}
            {ticks.map(tick => <span key={tick} className="invisible block whitespace-nowrap">{scale.format(tick)}</span>)}
          </div>
          <div ref={chart} role="group" aria-label={`${metricLabels[metric]} por dia do mês`}
          onPointerLeave={() => setHovered(null)}
          onPointerCancel={() => setHovered(null)}
          onBlur={() => setHovered(null)}
          className="flex min-w-0 flex-1 overflow-x-auto pb-1">
          {rows.map((row,index) => {
            const v = metricValue(row,metric);
            const selectedRow = active?.data === row.data;
            const partial = row.data === partialDate;
            const outside = variationNote(row);
            const inspecting = preview && hovered === row.data;
            const peakMarker = peak?.data === row.data && !partial && confirmed(row) && v !== null;
            return <button key={row.data} type="button" tabIndex={selectedRow ? 0 : -1}
              onFocus={() => select(row.data)} onClick={() => select(row.data)}
              onPointerMove={event => { if (event.pointerType === 'mouse' && event.buttons === 0) setHovered(row.data); }}
              onKeyDown={event => navigate(event,index)}
              aria-keyshortcuts="ArrowLeft ArrowRight Home End Escape"
              aria-label={`${describe(row)}${outside ? ' · ' + outside : ''}`}
              aria-describedby={reading.data === row.data ? detailId : undefined} aria-pressed={selectedRow}
              className={`relative flex min-w-6 flex-[1_0_max(28px,1.875rem)] xl:flex-[1_0_max(24px,1.5rem)] flex-col items-center justify-end rounded-sm focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--koma-focus-ring)]`}>
              <span aria-hidden="true" className="relative block h-40 sm:h-48 2xl:h-56 w-full border-b border-koma-border-subtle">
                {v === null ? <span className="absolute left-1/2 size-1.5 -translate-x-1/2 rounded-full border border-koma-secondary" style={{top:`calc(${zero}% - 6px)`}}/>
                  : v === 0 ? <span className={`absolute left-1/2 w-[60%] max-w-8 -translate-x-1/2 border-t ${selectedRow ? 'border-koma-foreground border-t-2' : 'border-koma-secondary'} ${!partial && !confirmed(row)?'border-dotted':'border-solid'}`} style={{top:`calc(${zero}% - 1px)`}}/>
                  : <span className={`absolute left-1/2 w-[60%] max-w-8 -translate-x-1/2 rounded-[2px] motion-safe:transition-[height,top] motion-safe:duration-200 motion-safe:ease-out ${partial?'border border-dashed border-koma-secondary bg-koma-raised':selectedRow?'bg-koma-foreground ring-1 ring-koma-foreground' :'bg-koma-secondary opacity-65'}`}
                    style={{height:`${Math.abs(y(v)-zero)}%`, top:`${Math.min(zero,y(v))}%`}}/>}
                {min < 0 && <span className="absolute inset-x-0 border-t border-koma-border-strong" style={{top:`${zero}%`}}/>}
                {comparableDay(row) && levels.map((level,i)=><span key={i} className={`absolute left-0 right-0 opacity-45 border-t ${i===1?'border-koma-foreground':'border-dashed border-koma-secondary'}`} style={{top:`${y(level)}%`}}/>)}
                <span className={`absolute inset-y-0 left-1/2 border-l border-dashed border-koma-foreground outline outline-1 outline-koma-panel motion-safe:transition-opacity motion-safe:duration-200 ${inspecting?'opacity-100':'opacity-0'}`}/>
                {inspecting && v !== null && <span className="absolute inset-x-0 border-t border-koma-foreground" style={{top:`${y(v)}%`}}/>}
                {peakMarker && <span className="absolute left-1/2 size-1.5 -translate-x-1/2 rotate-45 bg-koma-panel ring-1 ring-koma-foreground" style={{top:`clamp(2px, calc(${y(v)}% - 3px), 100% - 8px)`}}/>}
                {outside && <span className="absolute right-0 top-0 bg-koma-panel text-xs font-bold text-koma-foreground">{limits!.provisional?'○':'!'}</span>}
              </span><span aria-hidden="true" className={`mt-1 rounded-full px-0.5 py-0.5 text-xs tabular-nums ${selectedRow?'bg-koma-foreground font-bold text-koma-panel':inspecting?'ring-1 ring-inset ring-koma-secondary text-koma-foreground':'text-koma-secondary'}`}>{row.data.slice(-2)}{partial?'*':''}</span>
            </button>;
          })}
        </div></div>:<p className="py-4 text-sm text-koma-secondary">Nenhum recebimento registrado neste mês.</p>}
        {rows.length > 0 && <details className="mt-2 text-xs text-koma-secondary">
          <summary className="cursor-pointer py-1">Legenda</summary>
          <p>
          * Hoje parcial{peak && peak.data !== partialDate && confirmed(peak) ? ' · ◇ maior valor' : ''} · {metric === 'ticket' ? 'círculo = sem ticket' : 'traço = zero · pontos = abertura não confirmada'}
        </p></details>}
        {natural && rows.length > 0 && <div className="mt-2 text-xs text-koma-secondary">
          {limits ? <>
            <div className="flex flex-wrap gap-x-4 gap-y-2 tabular-nums">
              <strong>Faixa {limits.provisional ? 'provisória' : 'natural'} · {groupLabel} ({natural.count})</strong>
              <span>┄ {metric==='pedidos' ? 'A partir de ' + integer.format(Math.ceil(visualLower)) + ' contas' : (limits.lower < 0 ? 'Base visual ' : 'Inferior ') + price(visualLower,metric)}</span>
              <span>━ Média {metric==='pedidos'?limits.mean.toLocaleString('pt-BR',{maximumFractionDigits:1}):price(limits.mean,metric)}</span>
              <span>┄ {metric==='pedidos' ? 'Até ' + integer.format(Math.floor(limits.upper)) + ' contas' : 'Superior ' + price(limits.upper,metric)}</span>
            </div>
            <p className="sr-only">Linhas nos dias comparáveis. {limits.provisional ? '○ indica valor fora da faixa provisória.' : 'O sinal ! indica um dia fora da faixa.'}</p>
          </> : natural.count >= 15
            ? <p>Sem variação entre os {natural.count} {groupLabel} observados. Limites indisponíveis.</p>
            : <p>Aprendendo a variação dos {groupLabel} · {natural.count} de 15 dias com atividade confirmada.</p>}
        </div>}
      </div>
    </div>
    </div>
    {month.meta && month.meta.valor > 0 && (
      <div className="col-span-full min-w-0 overflow-hidden rounded-lg border border-koma-border-subtle bg-koma-panel xl:row-start-2 xl:mt-0">
        <MonthlyGoal month={month} cutoff={cutoff} previous={previous} />
      </div>
    )}
  </section>;
}
