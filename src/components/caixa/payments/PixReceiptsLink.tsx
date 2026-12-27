import { ArrowRight } from 'lucide-react';
import { openPixReceipts } from './pixNavigation';

type Props = { shift?: boolean; start?: string; end?: string; label?: string };

export function PixReceiptsLink({ shift, start, end, label = 'Recebimentos Pix' }: Props) {
  if (start && end && Date.parse(end) - Date.parse(start) > 365 * 86400000) {
    return <span className="text-xs text-koma-secondary">Escolha até 366 dias para consultar Recebimentos Pix.</span>;
  }
  return (
    <button type="button" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-koma-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
      onClick={() => openPixReceipts(shift ? { period: 'shift' } : start && end ? { start, end } : {})}>
      {label} <ArrowRight size={15} aria-hidden />
    </button>
  );
}
