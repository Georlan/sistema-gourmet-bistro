import React from 'react';
import { ArrowRight } from 'lucide-react';

export type ReceiptDistribution = { id: string; valor: number; percentual: number | null };
export const receiptLabels: Readonly<Record<string, string>> = {
  cardapio: 'Cardápio online', balcao: 'Balcão', salao: 'Salão', ifood: 'iFood',
  '99food': '99Food', keeta: 'Keeta', whatsapp: 'WhatsApp', api: 'API',
  desconhecida: 'Origem não identificada', dinheiro: 'Dinheiro', pix: 'Pix', cartao: 'Cartão',
};
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const percent = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

function List({ title, entries, onOpen }: { title: string; entries: readonly ReceiptDistribution[]; onOpen: (id?: string) => void }) {
  return <section className="min-w-0" aria-label={title}>
    <div className="flex items-center justify-between gap-2 border-b border-koma-border px-3 py-2">
      <h4 className="text-sm font-semibold text-koma-foreground">{title}</h4>
      <button type="button" onClick={() => onOpen()} className="inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-xs font-semibold text-koma-foreground hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">Ver detalhe <ArrowRight size={13} aria-hidden="true" /></button>
    </div>
    {entries.length ? <ul className="divide-y divide-koma-border tabular-nums">
      {entries.map(entry => <li key={entry.id}>
        <button type="button" onClick={() => onOpen(entry.id)} aria-label={`Ver recebimentos do mês: ${receiptLabels[entry.id] ?? 'Outros'}`} className="grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 lg:grid-cols-[minmax(0,1fr)_minmax(3rem,0.65fr)_auto] xl:grid-cols-[minmax(0,1fr)_auto] px-3 py-2 text-left text-sm hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--koma-focus-ring)]">
          <span className="min-w-0 text-koma-foreground">{receiptLabels[entry.id] ?? 'Outros'}</span>
          {entry.percentual !== null && <span aria-hidden="true" className="col-span-2 row-start-2 h-1.5 rounded-sm bg-koma-raised lg:col-span-1 lg:row-start-1 xl:col-span-2 xl:row-start-2"><span className="block h-full rounded-sm bg-emerald-700 dark:bg-emerald-400" style={{ width: `${Math.min(100, Math.max(0, entry.percentual))}%` }} /></span>}
          <span className="col-start-2 row-start-1 text-right text-koma-secondary lg:col-start-3 xl:col-start-2">{money.format(entry.valor)} {entry.percentual !== null && <strong className="ml-1 text-koma-foreground">{percent.format(entry.percentual)}%</strong>}</span>
        </button>
      </li>)}
    </ul> : <p className="px-3 py-4 text-sm text-koma-secondary">Não houve recebimentos neste recorte.</p>}
  </section>;
}
export function CashierHojeDistribuicao({ origins, payments, onOpen }: { origins: readonly ReceiptDistribution[]; payments: readonly ReceiptDistribution[]; onOpen: (kind: 'origem' | 'pagamento', id?: string) => void }) {
  return <section className="min-w-0 space-y-2" aria-labelledby="hoje-distribution-title">
    <div className="flex items-baseline justify-between gap-2">
      <h3 id="hoje-distribution-title" className="text-lg font-bold text-koma-foreground">Origem e pagamento</h3>
      <span className="text-xs text-koma-secondary">Neste mês</span>
    </div>
    <div className="grid overflow-hidden rounded-lg border border-koma-border bg-koma-panel divide-y divide-koma-border md:grid-cols-2 md:divide-x md:divide-y-0 xl:grid-cols-1 xl:divide-x-0 xl:divide-y">
      <List title="De onde vem" entries={origins} onOpen={id => onOpen('origem', id)} />
      <List title="Como pagam" entries={payments} onOpen={id => onOpen('pagamento', id)} />
    </div>
  </section>;
}
