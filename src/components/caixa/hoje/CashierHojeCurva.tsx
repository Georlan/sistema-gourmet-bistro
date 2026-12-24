import { useState } from 'react';
import { todayMoney } from './todayPresentation';
export type PacingPoint = { minuto:number; recebido:number|null; mediana:number; p25:number; p75:number };
const hour = (minute:number) => `${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`;

/** The historic IQR is descriptive, not a control limit. No future actuals. */
export function CashierHojeCurva({ points, sampleCount }: {points: readonly PacingPoint[]; sampleCount:number}) {
  const lastActual = points.reduce((last,p,i)=>p.recebido!==null?i:last,0);
  const [selection,setSelection] = useState<number|null>(null);
  if (points.length < 2 || sampleCount < 4) return null;
  const index = Math.min(points.length-1, Math.max(0,selection ?? lastActual));
  const active = points[index];
  const minimum = Math.min(0,...points.flatMap(p=>[p.p25,p.mediana,p.p75,p.recebido ?? 0]));
  const maximum = Math.max(minimum+1,...points.flatMap(p=>[p.p25,p.mediana,p.p75,p.recebido ?? 0]));
  const plotX = (minute:number)=>28+minute/1440*284;
  const plotY = (value:number)=>102-(value-minimum)/(maximum-minimum)*88;
  const poly = (field: 'mediana'|'p25'|'p75'|'recebido', reverse=false) => (reverse?[...points].reverse():points).filter(p=>p[field]!==null).map(p=>`${plotX(p.minuto)},${plotY(p[field]!)}`).join(' ');
  const markerX=plotX(active.minuto);
  const typicalColor='var(--koma-text-muted)';
  return <details className="group border-t border-koma-border px-3 py-2">
    <summary className="cursor-pointer list-none flex items-center justify-between gap-2 text-xs font-semibold text-koma-foreground min-h-9"><span>Ritmo do dia · ver curva acumulada</span><span className="text-koma-secondary group-open:hidden">Abrir</span><span className="text-koma-secondary hidden group-open:inline">Recolher</span></summary>
    <p className="text-[11px] text-koma-secondary">Comparação com {sampleCount} dias da mesma semana com recebimentos registrados. Faixa central histórica, não previsão.</p>
    <svg role="img" aria-label="Curva de recebimentos acumulados: realizado até agora, mediana e faixa central histórica por horário" className="mt-2 w-full max-w-[640px] h-auto" viewBox="0 0 326 126"
      onPointerMove={event=>{if(event.pointerType==='touch')return;const box=event.currentTarget.getBoundingClientRect();const minute=((event.clientX-box.left)/box.width*326-28)/284*1440;const next=points.reduce((best,p,i)=>Math.abs(p.minuto-minute)<Math.abs(points[best].minuto-minute)?i:best,0);setSelection(next);}}
      onPointerDown={event=>{const box=event.currentTarget.getBoundingClientRect();const minute=((event.clientX-box.left)/box.width*326-28)/284*1440;setSelection(points.reduce((best,p,i)=>Math.abs(p.minuto-minute)<Math.abs(points[best].minuto-minute)?i:best,0));}}>
      <line x1={28} x2={312} y1={plotY(0)} y2={plotY(0)} stroke="var(--koma-border-default)" vectorEffect="non-scaling-stroke"/>
      <polygon points={`${poly('p75')} ${poly('p25',true)}`} fill="currentColor" className="text-koma-secondary" opacity={0.18}/>
      <polyline points={poly('mediana')} stroke={typicalColor} strokeDasharray="3 3" strokeWidth={1.5} fill="none" vectorEffect="non-scaling-stroke"/>
      <polyline points={poly('recebido')} stroke="currentColor" className="text-koma-foreground" strokeWidth={2} fill="none" vectorEffect="non-scaling-stroke"/>
      {points[lastActual].recebido!==null&&<circle cx={plotX(points[lastActual].minuto)} cy={plotY(points[lastActual].recebido!)} r={3} fill="currentColor" className="text-koma-foreground"/>}
      <line x1={markerX} x2={markerX} y1={10} y2={104} stroke="currentColor" opacity={0.6} strokeDasharray="2 2" className="text-koma-secondary"/>
      {[0,480,960,1440].map(m=><text key={m} x={plotX(m)} y={118} fill={typicalColor} fontSize={9} textAnchor="middle">{hour(m)}</text>)}
      <text x={28} y={8} fill={typicalColor} fontSize={9}>{todayMoney(maximum)}</text><text x={23} y={plotY(minimum)} fill={typicalColor} textAnchor="end" fontSize={8}>{todayMoney(minimum)}</text>
    </svg>
    <div className="flex flex-wrap gap-x-3 text-[11px] text-koma-secondary"><span>━ Hoje (até agora)</span><span>┄ Mediana</span><span>▒ Faixa central</span></div>
    <label className="mt-2 block text-xs font-medium text-koma-foreground" htmlFor="hoje-curve-point">Inspecionar horário: {hour(active.minuto)}</label>
    <input id="hoje-curve-point" type="range" min={0} max={points.length-1} step={1} value={index} onChange={e=>setSelection(Number(e.target.value))} aria-valuetext={hour(active.minuto)} className="w-full max-w-[640px] accent-current"/>
    <p className="text-xs tabular-nums text-koma-secondary"><strong className="text-koma-foreground">Hoje {active.recebido===null?'—':todayMoney(active.recebido)}</strong> · típico {todayMoney(active.mediana)} · faixa {todayMoney(active.p25)} a {todayMoney(active.p75)}</p>
  </details>;
}
