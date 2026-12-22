import React, { useId } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { PAYMENT_LABELS, PAYMENT_UNAVAILABLE_MESSAGE, type PaymentMethod } from '../paymentMethods';
import type { CardapioFulfillment } from '../fulfillment';
import { KomaCardAsset, KomaCashAsset, KomaPixAsset } from '../v2/KomaVisualAssets';

interface Props {
  available: PaymentMethod[];
  selected: PaymentMethod | null;
  onSelect: (method: PaymentMethod) => void;
  fulfillment: CardapioFulfillment | null;
  unavailableReason?: string;
}

export default function CardapioPaymentOptions({ available, selected, onSelect, fulfillment, unavailableReason }: Props) {
  const optionId = useId();
  if (available.length === 0) {
    return (
      <p
        role="alert"
        className="rounded-2xl border border-[var(--km-alert-border)] bg-[var(--km-alert-soft)] p-3.5 text-xs font-semibold leading-relaxed text-[var(--km-alert-text)]"
      >
        {unavailableReason || PAYMENT_UNAVAILABLE_MESSAGE}
      </p>
    );
  }

  const inPersonTiming = fulfillment === 'delivery' ? 'Na entrega' : fulfillment === 'dine_in' ? 'No local' : fulfillment === 'pickup' ? 'Na retirada' : 'Presencial';

  return (
    <div
      role="group"
      aria-label="Formas de pagamento disponíveis"
      className={`grid gap-2.5 ${available.length === 1 ? 'grid-cols-1' : available.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}
    >
      {available.map((method) => {
        const PaymentAsset = method === 'pix' ? KomaPixAsset : method === 'dinheiro' ? KomaCashAsset : KomaCardAsset;
        const isSelected = selected === method;
        const timingId = `${optionId}-${method}`;
        return (
          <button
            key={method}
            id={`payment-option-${method}`}
            type="button"
            aria-pressed={isSelected}
            aria-label={PAYMENT_LABELS[method]}
            aria-describedby={timingId}
            onClick={() => onSelect(method)}
            className={`relative flex flex-col items-center justify-center gap-2 min-h-[82px] rounded-2xl border px-3 py-3 text-center transition active:scale-[0.98] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--km-focus)] ${
              isSelected
                ? 'border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] text-[var(--km-ink)] ring-2 ring-[var(--km-accent-soft)] shadow-sm'
                : 'border-[var(--km-line)] bg-[var(--km-card)] text-[var(--km-ink-2)] hover:border-[var(--km-accent-border)] hover:text-[var(--km-ink)]'
            }`}
          >
            {isSelected && (
              <CheckCircle2
                className="absolute right-2.5 top-2.5 h-4 w-4 text-[var(--km-accent-text)]"
                aria-hidden="true"
              />
            )}
            <PaymentAsset className="h-9 w-9 shrink-0" />
            <span className="text-xs font-bold leading-snug text-[var(--km-ink)]">
              {PAYMENT_LABELS[method]}
              <span id={timingId} className="mt-1 block font-medium text-[var(--km-muted)]">
                {method === 'pix' ? 'Pague agora' : inPersonTiming}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
