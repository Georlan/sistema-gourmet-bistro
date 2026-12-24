import { todayMoney } from './todayPresentation';
import React from 'react';
import { ArrowRight } from 'lucide-react';

export type ReceiptDistribution = { id: string; valor: number; percentual: number | null };
export const receiptLabels: Readonly<Record<string, string>> = {
  cardapio: 'Cardápio online', balcao: 'Balcão', salao: 'Salão', ifood: 'iFood',
  '99food': '99Food', keeta: 'Keeta', whatsapp: 'WhatsApp', api: 'API',
  desconhecida: 'Origem não identificada', dinheiro: 'Dinheiro', pix: 'Pix', cartao: 'Cartão',
};
const percent = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

function List({ title, entries, onOpen }: { title: string; entries: readonly ReceiptDistribution[]; onOpen: (id?: string) => void }) {
  const prefix = React.useId();
  const ordered = [...entries].sort((a, b) => b.valor - a.valor || a.id.localeCompare(b.id));
  const showShares = ordered.some(row => row.valor > 0) && ordered.every(row =>
    row.valor >= 0 && row.percentual !== null && row.percentual >= 0 && row.percentual <= 100);
  return <section className="min-w-0" aria-label={title}>
    <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-1">
      <h4 className="text-sm sm:text-base font-semibold text-koma-foreground">{title}</h4>
      <button type="button" onClick={() => onOpen()} className="inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-xs font-semibold text-koma-foreground hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">Ver detalhe <ArrowRight size={13} aria-hidden="true" /></button>
    </div>
    {entries.length ? <ul className="space-y-1 pb-2 tabular-nums">
      {ordered.map(entry => <li key={entry.id}>
        <button type="button" onClick={() => onOpen(entry.id)}
          aria-label={`Ver recebimentos do mês: ${receiptLabels[entry.id] ?? 'Outros'}`}
          aria-describedby={`${prefix}-${entry.id}`}
          className="grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 px-4 py-3 text-left text-sm hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--koma-focus-ring)]">
          <span className="min-w-0 break-words text-koma-foreground">{receiptLabels[entry.id] ?? 'Outros'}</span>
          <span id={`${prefix}-${entry.id}`} className="text-right font-semibold text-koma-foreground">
            {todayMoney(entry.valor)}
            {showShares && <span className="inline-block w-[4rem] text-xs font-medium text-koma-secondary">{percent.format(entry.percentual!)}%</span>}
          </span>
          {showShares && entries.length > 1 && entry.percentual !== 100 && <span aria-hidden="true" className="col-span-full h-1 overflow-hidden rounded-sm bg-koma-raised">
            <span className="block h-full rounded-sm bg-koma-secondary opacity-70" style={{width: `${entry.percentual}%`}} />
          </span>}
        </button>
      </li>)}
      {!showShares && <li className="px-3 py-2 text-xs text-koma-secondary">Participação indisponível para estes valores líquidos.</li>}
    </ul> : <p className="px-3 py-4 text-sm text-koma-secondary">Não houve recebimentos neste recorte.</p>}
  </section>;
}
export function CashierHojeDistribuicao({ origins, payments, onOpen }: { origins: readonly ReceiptDistribution[]; payments: readonly ReceiptDistribution[]; onOpen: (kind: 'origem' | 'pagamento', id?: string) => void }) {
  return <section className="min-w-0 space-y-2 xl:self-start xl:col-start-2 xl:row-start-1" aria-labelledby="hoje-distribution-title">
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-1">
      <h3 id="hoje-distribution-title" className="text-lg sm:text-xl font-bold tracking-tight text-koma-foreground">Origem e pagamento</h3>
      <span className="text-xs text-koma-secondary">Neste mês</span>
    </div>
    <div className="grid overflow-hidden rounded-lg border border-koma-border-subtle bg-koma-panel divide-y divide-koma-border md:grid-cols-2 md:divide-x md:divide-y-0 xl:grid-cols-1 xl:content-start xl:divide-x-0 xl:divide-y">
      <List title="De onde vem" entries={origins} onOpen={id => onOpen('origem', id)} />
      <List title="Como pagam" entries={payments} onOpen={id => onOpen('pagamento', id)} />
    </div>
  </section>;
}
