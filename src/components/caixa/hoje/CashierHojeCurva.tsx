import React, { useState } from 'react';
import { todayMoney } from './todayPresentation';

export type PacingPoint = { minuto: number; recebido: number | null; mediana: number; p25: number; p75: number };
const hour = (minute: number) => String(Math.floor(minute / 60)).padStart(2,'0') + ':' + String(minute % 60).padStart(2,'0');
const position = (point: PacingPoint) => point.minuto / 1440 * 100 + '%';

/** Inspect only observed or historical points. The current cut stays pinned while exploring. */
export function CashierHojeCurva({ points, sampleCount }: {points: readonly PacingPoint[]; sampleCount: number}) {
  const [selection, setSelection] = useState<number | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const plot = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const el = plot.current;
    if (el && el.getBoundingClientRect().bottom > window.innerHeight - 88) {
      el.scrollIntoView({block:'center', behavior:'instant'});
    }
  }, []);
  const lastActual = points.reduce((last, p, i) => p.recebido === null ? last : i, -1);
  if (points.length < 2 || sampleCount < 4 || lastActual < 0) return null;

  const index = preview ?? (selection === null ? lastActual : nearest(selection));
  const active = points[index] ?? points[lastActual];
  const now = points[lastActual];
  const low = Math.min(0, ...points.flatMap(p => [p.p25, p.recebido ?? 0]));
  const high = Math.max(0, ...points.flatMap(p => [p.p75, p.recebido ?? 0]));
  if (low === high) return <p className="text-xs text-koma-secondary">Sem movimento nos horários comparáveis.</p>;
  const y = (n: number) => (high - n) / (high - low) * 100;
  const poly = (key: 'p25'|'p75'|'mediana'|'recebido', reverse = false) =>
    (reverse ? [...points].reverse() : points).filter(p => p[key] !== null)
      .map(p => [p.minuto, y(p[key]!)].join(',')).join(' ');

  function nearest(minute: number) {
    return points.reduce((best, p, i) =>
      Math.abs(p.minuto - minute) < Math.abs(points[best].minuto - minute) ? i : best, 0);
  }
  function pointerIndex(e: React.PointerEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    return nearest((e.clientX - rect.left) / rect.width * 1440);
  }
  function select(i: number) {
    setPreview(null);
    setSelection(points[Math.max(0, Math.min(points.length - 1, i))].minuto);
  }
  const reading = 'Hoje ' + (active.recebido === null ? '—' : todayMoney(active.recebido));
  return <div ref={plot} className="pb-2 text-xs tabular-nums text-koma-secondary">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <span>━ Hoje até {hour(now.minuto)} · ┄ Mediana de {sampleCount} dias comparáveis</span>
      <span><strong className="text-koma-foreground">{reading}</strong> · típico {todayMoney(active.mediana)} · faixa {todayMoney(active.p25)} a {todayMoney(active.p75)}</span>
    </div>
    <div className="relative mx-1 mt-7 mb-7 h-32 sm:h-40">
      <svg role="img" aria-label="Curva de recebimentos acumulados, mediana e faixa central histórica"
        className="block h-full w-full" viewBox="0 0 1440 100" preserveAspectRatio="none">
        <line x1="0" x2="1440" y1={y(0)} y2={y(0)} stroke="currentColor" opacity=".5" vectorEffect="non-scaling-stroke"/>
        <polygon points={poly('p75') + ' ' + poly('p25',true)} fill="currentColor" opacity=".15"/>
        <polyline points={poly('mediana')} stroke="currentColor" strokeDasharray="5 4" strokeWidth="1.5" fill="none" vectorEffect="non-scaling-stroke"/>
        <polyline points={poly('recebido')} stroke="currentColor" className="text-koma-foreground" strokeWidth="2" fill="none" vectorEffect="non-scaling-stroke"/>
      </svg>
      <span aria-hidden="true" className="absolute inset-y-0 border-l border-koma-foreground" style={{left:position(now)}}/>
      <span className="absolute -top-6 whitespace-nowrap text-[11px] font-semibold text-koma-foreground" style={{left:'clamp(0px, calc(' + position(now) + ' - 34px), 100% - 68px)'}}>Agora {hour(now.minuto)}</span>
      <span aria-hidden="true" className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-koma-foreground" style={{left:position(now), top:y(now.recebido!) + '%'}}/>
      <div role="slider" aria-label="Inspecionar horário" tabIndex={0} aria-valuemin={0} aria-valuemax={1440}
        aria-valuenow={active.minuto} aria-valuetext={hour(active.minuto)}
        className="absolute inset-0 cursor-crosshair touch-pan-y focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]"
        onPointerMove={e => {
          if (e.pointerType === 'mouse' && !e.buttons) setPreview(pointerIndex(e));
          else if (e.buttons) select(pointerIndex(e));
        }}
        onPointerLeave={() => setPreview(null)}
        onPointerDown={e => { e.currentTarget.focus({preventScroll:true}); select(pointerIndex(e)); }}
        onKeyDown={e => {
          const next = { ArrowLeft:index-1, ArrowDown:index-1, ArrowRight:index+1, ArrowUp:index+1,
            Home:0, End:points.length-1, Escape:lastActual }[e.key];
          if (typeof next !== 'number') return;
          e.preventDefault();
          select(next);
        }}>
        <span aria-hidden="true" className="absolute inset-y-0 border-l border-dashed border-koma-secondary" style={{left:position(active)}}/>
        <span aria-hidden="true" className="absolute inset-x-0 border-t border-dotted border-koma-secondary" style={{top:y(active.recebido ?? active.mediana) + '%'}}/>
        <span aria-hidden="true" className="absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-koma-foreground bg-koma-panel" style={{left:position(active), top:y(active.recebido ?? active.mediana) + '%'}}/>
        {[0,480,960,1440].map(m => Math.abs(m-active.minuto) > 240 && <span key={m} className="absolute -bottom-6 text-[11px]"
          style={{left:m/1440*100+'%',transform:'translateX(-'+m/1440*100+'%)'}}>{hour(m)}</span>)}
        <span className="absolute -bottom-6 rounded-full bg-koma-foreground px-2 py-0.5 text-[11px] font-bold text-koma-panel"
          style={{left:'clamp(0px, calc(' + position(active) + ' - 23px), 100% - 46px)'}}>{hour(active.minuto)}</span>
      </div>
    </div>
    <p className="text-[11px]">Escala de {todayMoney(low)} a {todayMoney(high)} · faixa central do mesmo dia da semana. Use ← → para navegar e Esc para voltar.</p>
  </div>;
}
