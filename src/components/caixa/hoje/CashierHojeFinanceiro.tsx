import React from 'react';
import { ArrowRight } from 'lucide-react';

export type TodaySummary = {
  hoje: { recebido: number; pedidos: number; ticket_medio: number };
  ontem: { recebido: number; pedidos: number; ticket_medio: number };
  variacao_recebido_pct: number | null;
  corte_local: string;
  fuso: string;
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
        <div role="alert" className="min-h-28 rounded-xl border border-koma-border bg-koma-panel p-4">
          <p className="text-sm font-semibold">Não foi possível consultar os recebimentos.</p>
          <button type="button" onClick={onRetry} className="mt-2 min-h-11 rounded-lg border border-koma-border px-3 text-sm font-semibold">Tentar novamente</button>
        </div>
      ) : !data ? (
        <div role="status" className="min-h-28 rounded-xl border border-koma-border bg-koma-panel p-4 text-sm text-koma-secondary">Carregando recebimentos…</div>
      ) : (
        <article className="rounded-xl border border-koma-border bg-koma-panel px-3 py-3 sm:p-5">
          <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
            <div className="min-w-0">
              <p className="text-xs font-medium text-koma-secondary">Recebido hoje</p>
              <p className="mt-1 font-bold tabular-nums text-2xl leading-tight text-koma-foreground sm:text-3xl">{currency.format(data.hoje.recebido)}</p>
              {data.variacao_recebido_pct !== null && <p className="mt-1 text-xs text-koma-secondary"><strong className="text-koma-foreground">{variation.format(data.variacao_recebido_pct)}%</strong> vs. ontem até {time}</p>}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:contents">
              <div className="min-w-0 border-t border-koma-border pt-2 sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
                <p className="text-xs text-koma-secondary">Pedidos com recebimento</p>
                <p className="mt-1 text-lg font-bold tabular-nums text-koma-foreground">{data.hoje.pedidos}</p>
              </div>
              <div className="min-w-0 border-t border-koma-border pt-2 sm:border-l sm:border-t-0 sm:pl-4 sm:pt-0">
                <p className="text-xs text-koma-secondary">Ticket médio</p>
                <p className="mt-1 text-lg font-bold tabular-nums text-koma-foreground">{currency.format(data.hoje.ticket_medio)}</p>
              </div>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-koma-border pt-2">
            <p className="text-xs text-koma-secondary">{state === 'error' ? 'Última leitura disponível' : 'Recebimentos descontados os estornos.'}</p>
            {state === 'error' && <button type="button" onClick={onRetry} className="min-h-11 rounded-lg border border-koma-border px-3 text-sm">Tentar novamente</button>}
            <button type="button" onClick={onReports} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-koma-foreground hover:bg-koma-card focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">Ver relatórios <ArrowRight size={15} aria-hidden="true" /></button>
          </div>
        </article>
      )}
    </section>
  );
}
