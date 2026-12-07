import { MessageCircle } from 'lucide-react';
import { manualPixReceiptUrl } from '../manualPixReceiptUrl';

export function ManualPixReceiptContact({ order, phone, restaurantId }: { order: Parameters<typeof manualPixReceiptUrl>[0]['order']; phone?: string | null; restaurantId?: string | number | null }) {
  const url = manualPixReceiptUrl({ order, phone, restaurantId });
  if (!url) return null;
  return <div className="mt-4">
    <a href={url} target="_blank" rel="noopener noreferrer" className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-[var(--km-accent-border,var(--koma-border-strong))] bg-[var(--km-accent-soft,var(--koma-accent-soft))] px-3 py-2 text-sm font-semibold text-[var(--km-accent-text,var(--koma-accent-text))] hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--km-focus,var(--koma-focus-ring))]">
      <MessageCircle size={17} aria-hidden="true" /> Enviar comprovante no WhatsApp
    </a>
    <p className="mt-1.5 text-xs leading-relaxed text-[var(--km-muted,var(--koma-text-muted))]">Anexe o comprovante na conversa. O pagamento só é confirmado após conferência no banco.</p>
  </div>;
}
