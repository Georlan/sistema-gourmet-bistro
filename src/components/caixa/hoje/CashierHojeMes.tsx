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
  const rows = month.dias;
  const partialDate = cutoff.slice(0,10);
  const peak = rows.reduce<Month['dias'][number] | undefined>((best, row) => {
    const value = metricValue(row, metric);
    return value !== null && (!best || value > (metricValue(best,metric) ?? -Infinity)) ? row : best;
  }, undefined);
  const active = rows.find(row => row.data === selected) ?? peak ?? rows.at(-1);
  const reading = rows.find(row => row.data === hovered) ?? active;
  const natural = active && metric !== 'ticket' ? naturalVariation(rows,partialDate,active.data,metric) : null;
  const limits = natural?.limits;
  // Numerical limits can be negative (not clamped); align scale with the displayed data.
  const max = Math.max(1, ...rows.map(row => Math.abs(metricValue(row, metric) ?? 0)), Math.abs(limits?.lower ?? 0), Math.abs(limits?.upper ?? 0));
  const hasNegative = rows.some(row => (metricValue(row,metric) ?? 0) < 0) || (limits?.lower ?? 0) < 0;
  const y = (value:number)=>hasNegative ? 50 - value/max*48 : 100 - value/max*100;
  const status = (row: Month['dias'][number]) => row.data === partialDate ? 'Hoje parcial' : metricValue(row,metric) === null ? 'Ticket indefinido: sem conta recebida' : row.quantidade_pedidos === 0 && row.total === 0 ? 'Sem recebimentos registrados; abertura não confirmada' : peak?.data === row.data ? 'Maior valor da série' : '';
  const allValues = (row: Month['dias'][number]) => `Recebido ${detailedPrice(row.total,'recebido')} · ${integer.format(row.quantidade_pedidos)} contas · Ticket ${detailedPrice(metricValue(row,'ticket'),'ticket')}`;
  const describe = (row: Month['dias'][number]) => `${dayLabel(row.data)}: ${detailedPrice(metricValue(row,metric),metric)}${status(row) ? ` · ${status(row)}` : ''}`;

  return <section aria-labelledby="hoje-month-title" className="min-w-0 space-y-2">
    <header className="flex items-center justify-between gap-2"><h3 id="hoje-month-title" className="text-lg font-bold text-koma-foreground">O mês</h3><button type="button" onClick={onReports} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-koma-foreground hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">Ver relatórios <ArrowRight size={15} aria-hidden="true" /></button></header>
    <div className="overflow-hidden rounded-lg border border-koma-border bg-koma-panel">
      <div className="grid grid-cols-3 divide-x divide-koma-border">
        {([{id:'recebido', label:'Recebido no mês',value:month.recebido},{id:'pedidos',label:'Contas com recebimento',value:month.pedidos},{id:'ticket',label:'Ticket médio',value:month.pedidos ? month.ticket_medio : null}] as const).map(kpi => <button key={kpi.id} type="button" aria-pressed={metric===kpi.id} onClick={() => {setMetric(kpi.id);setSelected(active?.data ?? null);setHovered(null);}} className={`relative min-w-0 min-h-20 px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)] focus-visible:outline-offset-[-2px] ${metric===kpi.id?'bg-koma-raised border-b-2 border-koma-foreground':'hover:bg-koma-card border-b-2 border-transparent'}`}>
          <span className="flex items-center gap-1 text-[11px] text-koma-secondary"><span>{kpi.label}</span>{metric===kpi.id && <ChartNoAxesColumn size={12} aria-hidden="true" className="shrink-0"/>}</span><span className="block break-words mt-0.5 text-sm sm:text-lg font-semibold tabular-nums text-koma-foreground">{price(kpi.value,kpi.id)}</span>
          {kpi.id==='recebido' && month.variacao_recebido_pct!=null && previous && previous.recebido>0 && <span className="block text-[10px] text-koma-secondary"><strong className={month.variacao_recebido_pct < 0 ? 'text-koma-danger-text' : month.variacao_recebido_pct > 0 ? 'text-koma-success-text' : 'text-koma-foreground'}>{delta.format(month.variacao_recebido_pct)}%</strong> vs. mês anterior até {dayLabel(previous.fim)} às {cutoff.slice(11,16)}</span>}
        </button>)}
      </div>
      <div className="border-b border-koma-border px-3 py-1.5 text-[11px] text-koma-secondary">Selecione um indicador acima para mudar o gráfico.</div>
      <div className="border-t border-koma-border px-3 py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-1"><h4 className="text-sm font-semibold text-koma-foreground">{metricLabels[metric]} por dia</h4>{reading && <p aria-live={hovered ? 'off' : 'polite'} className="text-xs tabular-nums text-koma-secondary" role={hovered ? 'tooltip' : undefined}>{dayLabel(reading.data)} · <strong className="text-koma-foreground">{detailedPrice(metricValue(reading,metric),metric)}</strong>{status(reading) && <span className="ml-1">· {status(reading)}</span>}</p>}</div>
        {reading && <p className="mt-0.5 text-[11px] tabular-nums text-koma-secondary">{allValues(reading)}</p>}
        {rows.length ? <div role="group" aria-label={`${metricLabels[metric]} por dia do mês`} onMouseLeave={() => setHovered(null)} className="mt-2 flex gap-1 overflow-x-auto pb-1">
          {rows.map((row,index) => {const v = metricValue(row,metric); const selectedRow = active?.data===row.data; const partial = row.data===partialDate; const comparable = !partial && row.quantidade_pedidos>0 && comparableDayGroup(row.data)===natural?.group; const outside = comparable && limits && v!==null && (v<limits.lower || v>limits.upper);
            return <button key={row.data} type="button" tabIndex={selectedRow?0:-1} onFocus={()=>setSelected(row.data)} onClick={()=>setSelected(row.data)} onMouseEnter={()=>setHovered(row.data)} onKeyDown={event=>{const next=event.key==='ArrowRight'?index+1:event.key==='ArrowLeft'?index-1:event.key==='Home'?0:event.key==='End'?rows.length-1:null;if(next===null)return;event.preventDefault();const target=Math.max(0,Math.min(rows.length-1,next));setSelected(rows[target].data);(event.currentTarget.parentElement?.children[target] as HTMLButtonElement|undefined)?.focus();}} aria-label={`${describe(row)}${outside ? limits!.provisional ? ' · fora da faixa provisória' : ' · fora dos limites naturais' : ''}`} aria-pressed={selectedRow} title={`${describe(row)} · ${allValues(row)}`} className={`relative flex min-w-6 max-w-12 flex-1 flex-col items-center justify-end rounded-sm focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)] ${selectedRow?'bg-koma-raised ring-1 ring-inset ring-koma-border-strong':''}`}>
              <span aria-hidden="true" className="relative block h-24 w-full border-b border-koma-border">
                {v===null ? <span className="absolute bottom-0 left-1/2 size-1.5 -translate-x-1/2 rounded-full border border-koma-muted"/> : v===0 ? <span className="absolute left-1 right-1 h-px bg-koma-secondary" style={{bottom:hasNegative?'50%':0}}/> : <span className={`absolute left-1 right-1 rounded-t-[2px] ${partial?'border border-dashed border-koma-secondary bg-koma-raised':selectedRow?'bg-koma-foreground':'bg-koma-secondary'}`} style={{height:`${Math.abs(v)/max*(hasNegative?48:100)}%`,...(v<0?{top:'50%'}:{bottom:hasNegative?'50%':0})}}/>}
                {hasNegative&&<span className="absolute left-0 right-0 top-1/2 border-t border-koma-border"/>}
                {comparable && limits && [limits.upper,limits.mean,limits.lower].map((level,i)=><span key={i} className={`absolute left-0 right-0 border-t ${i===1?'border-koma-secondary':'border-dashed border-koma-border-strong'}`} style={{top:`${y(level)}%`}}/>)}
                {outside && <span className="absolute top-0 right-0 text-[9px] font-bold text-koma-secondary">{limits!.provisional?'○':'!'}</span>}
              </span><span aria-hidden="true" className={`mt-1 text-[10px] tabular-nums ${selectedRow?'font-bold text-koma-foreground':'text-koma-secondary'}`}>{row.data.slice(-2)}{partial?'*':''}</span>
            </button>;
          })}
        </div>:<p className="py-4 text-sm text-koma-secondary">Nenhum recebimento registrado neste mês.</p>}
        {rows.length>0&&<p className="mt-1 text-[10px] text-koma-secondary">* Hoje parcial · traço = zero registrado · círculo vazio = ticket indefinido. Use ← → para inspecionar dias.</p>}
        {natural && <p className="mt-2 text-[11px] text-koma-secondary">{limits ? `Faixa ${limits.provisional?'provisória':'natural'} (${natural.group==='weekday'?'dias úteis':'fins de semana'} com recebimentos, n=${natural.count}): ${price(limits.lower,metric)} a ${price(limits.upper,metric)}; média ${price(limits.mean,metric)}. Linhas só nos dias comparáveis. ${limits.provisional?'Não é alerta.':'Fora da faixa pede investigação.'}` : `Aprendendo a variação dos ${natural.group==='weekday'?'dias úteis':'fins de semana'}: ${natural.count} observações completas com recebimentos. Mínimo 15 para faixa provisória e 24 para firme.`}</p>}
      </div>
      {metric === 'recebido' && <MonthlyGoal month={month} cutoff={cutoff} previous={previous} />}
    </div>
  </section>;
}
