import { PixReceiptsLink } from '../caixa/payments/PixReceiptsLink';
import { providers } from '../caixa/payments/pixReceiptsClient';

type PixSource = {
  provider: keyof typeof providers | null;
  count: number;
  amount: number;
  fee_count: number;
  fee_amount: number | null;
  net_amount: number | null;
};

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export function ReportPixSources({ sources, start, end }: { sources?: PixSource[]; start: string; end: string }) {
  return (
    <section className="border-t border-koma-border px-4 py-3 text-sm sm:px-5" aria-label="Composição do Pix bruto">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h4 className="font-semibold text-koma-foreground">Composição do Pix bruto</h4>
        <PixReceiptsLink start={start} end={end} />
      </div>
      <p className="text-xs leading-relaxed text-koma-secondary">
        O relatório inclui todo Pix pela data do registro no caixa. Recebimentos Pix mostra só cobranças online, incluindo Pix Direto, pela data de confirmação. Os dias podem divergir.
      </p>
      {sources?.length ? (
        <ul className="mt-2 divide-y divide-koma-border tabular-nums">
          {sources.map(row => (
            <li key={row.provider ?? 'other'} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2">
              <span className="mr-auto">{row.provider ? providers[row.provider] : 'Outros Pix sem vínculo online comprovado'} · {row.count}</span>
              {row.provider && <span className="text-xs text-koma-secondary">
                {row.fee_count && row.fee_amount != null && row.net_amount != null
                  ? `Tarifas ${currency.format(row.fee_amount)} · Líquido informado ${currency.format(row.net_amount)} (${row.fee_count} de ${row.count})`
                  : 'Tarifa e líquido sem informação do provedor'}
              </span>}
              <strong>{currency.format(row.amount)}</strong>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-koma-secondary">
          {sources ? 'Sem Pix registrado no período.' : 'Detalhamento por provedor indisponível.'}
        </p>
      )}
    </section>
  );
}
