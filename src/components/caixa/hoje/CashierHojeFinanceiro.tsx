import React from 'react';
import { FeatureErrorBoundary } from '../../shared/FeatureErrorBoundary';
import { ArrowRight } from 'lucide-react';
import { todayMoney } from './todayPresentation';
import type { PacingPoint } from './CashierHojeCurva';
import type { Activation } from './CashierHojeAtivacao';
import type { OperationAlert } from './CashierHojeAlertas';
import type { ReceiptDistribution } from './CashierHojeDistribuicao';

export type TodayOperation = {
  financeiro_disponivel?: boolean;
  ativacao?: Activation | null;
  alertas?: OperationAlert[];
};
export type TodaySummary = TodayOperation & {
  hoje: { recebido: number; pedidos: number; ticket_medio: number };
  corte_local: string;
  fuso: string;
  ritmo?: { amostras: number; mediana: number | null; p25: number | null; p75: number | null; metodo: string; curva?: PacingPoint[]; curva_horaria?: PacingPoint[] };
  mes?: {
    recebido: number; pedidos: number; ticket_medio: number;
    inicio: string; variacao_recebido_pct: number | null;
    historico?: { data: string; total: number; quantidade_pedidos: number; aberto?: boolean }[];
    dias: { data: string; total: number; quantidade_pedidos: number }[];
    meta: { valor: number; percentual: number } | null;
    origens?: ReceiptDistribution[];
    pagamentos?: ReceiptDistribution[];
  };
  mes_anterior?: { recebido: number; pedidos: number; ticket_medio: number; fim: string };
};
interface Props {
  state: 'loading' | 'loaded' | 'error';
  data: TodaySummary | null;
  readAt?: number;
  onRetry: () => void;
  onReports: () => void;
}
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const variation = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });

function Rhythm({ data, time }: { data: TodaySummary; time: string | undefined }) {
  const ritmo = data.ritmo;
  if (!ritmo || ritmo.mediana === null || ritmo.p25 === null || ritmo.p75 === null || ritmo.amostras < 4) {
    return <p className="mt-1 text-xs text-koma-secondary">Aprendendo seu ritmo. Ainda não há quatro dias comparáveis.</p>;
  }
  const current = data.hoje.recebido;
  if (data.hoje.pedidos === 0 && current === 0 && ritmo.p75 === 0 && ritmo.mediana === 0) {
    return <p className="text-xs text-koma-secondary">A mediana dos dias comparáveis também é zero até {time}.</p>;
  }
  const weekday = ['domingos','segundas','terças','quartas','quintas','sextas','sábados'][new Date(`${data.corte_local.slice(0,10)}T12:00:00Z`).getUTCDay()] ?? 'datas comparáveis';
  const baseline = ritmo.mediana;
  const delta = baseline > 0 ? 100 * (current - baseline) / baseline : null;
  const measurable = current >= 0 && ritmo.p25 >= 0 && ritmo.p75 > 0 && baseline > 0;
  const max = measurable ? Math.max(current, ritmo.p75, baseline) : 1;
  return <div className="space-y-1 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(100px,0.75fr)_auto] lg:items-center lg:gap-3 lg:space-y-0">
    <p className="text-xs text-koma-secondary">Típico <strong className="text-koma-foreground">{todayMoney(baseline)}</strong> até {time} · {ritmo.amostras} {weekday}</p>
    {measurable && <div role="img" aria-label={`Recebido ${currency.format(current)}; mediana das últimas ${ritmo.amostras} ${weekday} com atividade confirmada ${currency.format(baseline)}; faixa central de ${currency.format(ritmo.p25)} a ${currency.format(ritmo.p75)}`} title={`Faixa típica de ${todayMoney(ritmo.p25)} a ${todayMoney(ritmo.p75)} nas datas com atividade confirmada`} className="relative h-3 overflow-hidden rounded-sm bg-koma-raised">
      <span className="absolute inset-y-0 bg-koma-border" style={{ left: `${ritmo.p25 / max * 100}%`, width: `${(ritmo.p75 - ritmo.p25) / max * 100}%` }} />
      <span className="absolute left-0 top-[4px] h-[5px] bg-koma-foreground" style={{ width: `${current / max * 100}%` }} />
      <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-koma-foreground" style={{ left: `${baseline / max * 100}%` }} />
    </div>}
    {delta !== null && <p className="text-xs tabular-nums text-koma-secondary">{variation.format(delta)}% vs. mediana</p>}
  </div>;
}

const Curve = React.lazy(() => import('./CashierHojeCurva').then(m => ({default:m.CashierHojeCurva})));

function Pacing({ data }: {data: TodaySummary}) {
  const [open, setOpen] = React.useState(false);
  const rhythm = data.ritmo;
  const points = rhythm?.curva_horaria ?? rhythm?.curva;
  if (!rhythm || rhythm.amostras < 4 || !points || points.length < 2) return null;
  return <details open={open} onToggle={e => setOpen(e.currentTarget.open)} className="group px-3">
    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-xs font-semibold text-koma-foreground">
      <span>Ritmo do dia · ver curva acumulada</span>
      <span className="text-koma-secondary">{open?'Recolher':'Abrir'}</span>
    </summary>
    {open && <React.Suspense fallback={<p className="min-h-48 text-xs text-koma-secondary" role="status">Carregando curva…</p>}>
      <Curve points={points} sampleCount={rhythm.amostras} />
    </React.Suspense>}
  </details>;
}

export function CashierHojeFinanceiro({ state, data, readAt, onRetry, onReports }: Props) {
  const time = data?.corte_local.slice(11, 16);
  const lastRead = readAt ? new Date(readAt) : null;
  const quiet = data?.hoje.pedidos === 0 && data.hoje.recebido === 0;
  return (
    <section aria-labelledby="hoje-financeiro-title" className="min-w-0 space-y-2">
      <header className="flex items-center justify-between gap-2">
        <h3 id="hoje-financeiro-title" className="text-lg font-bold text-koma-foreground">Hoje</h3>
        <div className="flex items-center gap-1 sm:gap-3">
          {data && <div className="flex flex-col items-end text-[11px] tabular-nums text-koma-secondary sm:flex-row sm:gap-3">
            <time dateTime={data.corte_local} title={data.fuso}>Corte {data.corte_local.slice(8,10)}/{data.corte_local.slice(5,7)} às {time}</time>
            {lastRead && <time dateTime={lastRead.toISOString()} title={lastRead.toLocaleString('pt-BR') + ' · hora do dispositivo'}>Leitura às {lastRead.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})}</time>}
          </div>}
          <button type="button" onClick={onReports} className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-xs font-semibold text-koma-foreground hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">Ver relatórios <ArrowRight size={13} aria-hidden="true" /></button>
        </div>
      </header>
      {state === 'error' && !data ? (
        <div role="alert" className="min-h-28 rounded-lg border border-koma-border-subtle bg-koma-panel p-4">
          <p className="text-sm font-semibold">Não foi possível consultar os recebimentos.</p>
          <button type="button" onClick={onRetry} className="mt-2 min-h-11 rounded-lg border border-koma-border-subtle px-3 text-sm font-semibold">Tentar novamente</button>
        </div>
      ) : !data ? (
        <div role="status" aria-busy="true" aria-label="Carregando recebimentos" className="grid grid-cols-2 lg:grid-cols-3 divide-x divide-koma-border rounded-lg border border-koma-border-subtle bg-koma-panel"><span className="sr-only">Carregando recebimentos…</span>{[0,1,2].map(key => <div key={key} aria-hidden="true" className={`space-y-2 p-3 ${key===0?'col-span-2 lg:col-span-1':''}`}><div className="h-3 w-2/3 rounded bg-koma-raised"/><div className="h-6 w-full max-w-32 rounded bg-koma-raised"/></div>)}</div>
      ) : (
        <article className="rounded-lg border border-koma-border-subtle bg-koma-panel p-0">
          <div className="grid min-w-0 grid-cols-2 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <div className="col-span-2 min-w-0 px-3 py-2.5 lg:col-span-1">
              <p className="text-xs font-medium text-koma-secondary">Recebido hoje, após estornos</p>
              <p className={`mt-0.5 font-bold tabular-nums leading-tight text-koma-foreground ${quiet?'text-base':'text-2xl sm:text-3xl'}`}>{quiet ? 'Sem recebimentos' : todayMoney(data.hoje.recebido)}</p>
            </div>
            <div className="min-w-0 border-t border-koma-border-subtle px-3 py-2.5 lg:border-l lg:border-t-0">
              <p className="text-xs text-koma-secondary">Pedidos com recebimento</p>
              <p className="mt-0.5 text-xl font-semibold tabular-nums text-koma-foreground">{data.hoje.pedidos}</p>
            </div>
            <div className="min-w-0 border-l border-t border-koma-border-subtle px-3 py-2.5 lg:border-t-0">
              <p className="text-xs text-koma-secondary">Ticket médio</p>
              <p className="mt-0.5 text-xl font-semibold tabular-nums text-koma-foreground">{data.hoje.pedidos ? todayMoney(data.hoje.ticket_medio) : '—'}</p>
            </div>
          </div>
          <div className="border-t border-koma-border-subtle px-3 py-1.5"><Rhythm data={data} time={time} /></div>
          <FeatureErrorBoundary label="Ritmo do dia"><Pacing data={data} /></FeatureErrorBoundary>
          {state === 'error' && <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-t border-koma-border-subtle px-3">
            <p className="text-xs text-koma-secondary">Falha ao atualizar. Exibindo a última leitura.</p>
            <button type="button" onClick={onRetry} className="min-h-11 rounded-md border border-koma-border-subtle px-3 text-sm">Tentar novamente</button>
          </div>}
        </article>
      )}
    </section>
  );
}
