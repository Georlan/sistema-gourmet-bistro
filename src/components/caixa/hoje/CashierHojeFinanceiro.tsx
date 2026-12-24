import React from 'react';
import { ArrowRight } from 'lucide-react';

export type TodaySummary = {
  hoje: { recebido: number; pedidos: number; ticket_medio: number };
  ontem: { recebido: number; pedidos: number; ticket_medio: number };
  variacao_recebido_pct: number | null;
  corte_local: string;
  fuso: string;
  mes?: {
    recebido: number; pedidos: number; ticket_medio: number;
    inicio: string; variacao_recebido_pct: number | null;
    dias: { data: string; total: number; quantidade_pedidos: number }[];
    meta: { valor: number; percentual: number } | null;
  };
  mes_anterior?: { recebido: number; pedidos: number; ticket_medio: number; fim: string };
};
interface Props {
  state: 'loading' | 'loaded' | 'error';
  data: TodaySummary | null;
  onRetry: () => void;
  onReports: () => void;
}
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const variation = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });

export function CashierHojeFinanceiro({ state, data, onRetry, onReports }: Props) {
  const time = data?.corte_local.slice(11, 16);
  return (
    <section aria-labelledby="hoje-financeiro-title" className="min-w-0 space-y-2">
      <header className="flex items-center justify-between gap-2">
        <h3 id="hoje-financeiro-title" className="text-lg font-bold text-koma-foreground">Hoje</h3>
        {data && <span className="text-xs text-koma-secondary">Até {time}</span>}
      </header>
      {state === 'error' && !data ? (
        <div role="alert" className="min-h-28 rounded-lg border border-koma-border bg-koma-panel p-4">
          <p className="text-sm font-semibold">Não foi possível consultar os recebimentos.</p>
          <button type="button" onClick={onRetry} className="mt-2 min-h-11 rounded-lg border border-koma-border px-3 text-sm font-semibold">Tentar novamente</button>
        </div>
      ) : !data ? (
        <div role="status" className="min-h-28 rounded-lg border border-koma-border bg-koma-panel p-4 text-sm text-koma-secondary">Carregando recebimentos…</div>
      ) : (
        <article className="rounded-lg border border-koma-border bg-koma-panel p-0">
          <div className="grid min-w-0 grid-cols-2 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <div className="col-span-2 min-w-0 px-3 py-2.5 lg:col-span-1">
              <p className="text-xs font-medium text-koma-secondary">Recebido hoje</p>
              <p className="mt-0.5 font-bold tabular-nums text-2xl leading-tight text-koma-foreground sm:text-3xl">{currency.format(data.hoje.recebido)}</p>
              {data.variacao_recebido_pct !== null && <p className="mt-1 text-xs text-koma-secondary"><strong className={data.variacao_recebido_pct < 0 ? 'text-rose-700 dark:text-rose-300' : data.variacao_recebido_pct > 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-koma-foreground'}>{variation.format(data.variacao_recebido_pct)}%</strong> vs. ontem até {time}</p>}
            </div>
            <div className="min-w-0 border-t border-koma-border px-3 py-2.5 lg:border-l lg:border-t-0">
              <p className="text-xs text-koma-secondary">Pedidos com recebimento</p>
              <p className="mt-0.5 text-xl font-semibold tabular-nums text-koma-foreground">{data.hoje.pedidos}</p>
            </div>
            <div className="min-w-0 border-l border-t border-koma-border px-3 py-2.5 lg:border-t-0">
              <p className="text-xs text-koma-secondary">Ticket médio</p>
              <p className="mt-0.5 text-xl font-semibold tabular-nums text-koma-foreground">{currency.format(data.hoje.ticket_medio)}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-koma-border px-3">
            <p className="text-xs text-koma-secondary">{state === 'error' ? 'Última leitura disponível' : 'Recebimentos descontados os estornos.'}</p>
            {state === 'error' && <button type="button" onClick={onRetry} className="min-h-11 rounded-lg border border-koma-border px-3 text-sm">Tentar novamente</button>}
            <button type="button" onClick={onReports} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-koma-foreground hover:bg-koma-card focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">Ver relatórios <ArrowRight size={15} aria-hidden="true" /></button>
          </div>
        </article>
      )}
    </section>
  );
}
