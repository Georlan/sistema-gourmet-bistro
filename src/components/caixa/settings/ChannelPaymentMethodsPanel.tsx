import { ArrowRight, CreditCard, Loader2, Store } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  getAvailablePaymentMethods,
  getCheckoutPaymentMethods,
  PAYMENT_LABELS,
  type PaymentMethod,
} from '../../../cardapio/paymentMethods';
import {
  CARDAPIO_DIGITAL_CONFIG_UPDATED_EVENT,
  fetchCardapioDigitalConfig,
} from '../online-menu/cardapioDigitalConfigClient';

export const ONLINE_PAYMENT_METHOD_OPTIONS = [
  { id: 'Pix', label: 'Pix', helper: 'Pagamento pelo cardápio com recebimento Pix ativo.' },
  { id: 'Dinheiro', label: 'Dinheiro', helper: 'Pagamento em espécie na entrega ou na retirada.' },
  { id: 'Cartão de crédito', label: 'Crédito', helper: 'Maquininha de crédito na entrega ou na retirada.' },
  { id: 'Cartão de débito', label: 'Débito', helper: 'Maquininha de débito na entrega ou na retirada.' },
] as const;

export const IN_PERSON_PAYMENT_METHODS = [
  { id: 'Pix', label: 'Pix' },
  { id: 'Dinheiro', label: 'Dinheiro' },
  { id: 'Cartão de crédito', label: 'Crédito' },
  { id: 'Cartão de débito', label: 'Débito' },
] as const;

function parseStructuredValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function normalizeAcceptedPaymentMethods(value: unknown): string[] {
  const parsed = parseStructuredValue(value);
  if (!Array.isArray(parsed)) return [];
  const methods = new Set<string>();
  for (const item of parsed) {
    if (typeof item !== 'string' || !item.trim()) continue;
    // O editor precisa desmarcar também códigos legados. Preserve rótulos
    // desconhecidos ao salvar sem habilitá-los no checkout.
    const [method] = getAvailablePaymentMethods([{ type: item, accepted: [] }]);
    methods.add(method ? PAYMENT_LABELS[method] : item);
  }
  return [...methods];
}

const CHECKOUT_METHOD_SHORT_LABELS: Record<PaymentMethod, string> = {
  pix: 'Pix',
  dinheiro: 'Dinheiro',
  cartao_credito: 'Crédito',
  cartao_debito: 'Débito',
};

export interface OnlineChannelPaymentSummary {
  activeCheckoutMethods: PaymentMethod[];
  pixPendingProvider: boolean;
}

export function resolveOnlineChannelPaymentSummary(
  rawAcceptedMethods: unknown,
  onlinePaymentEnabled: boolean,
): OnlineChannelPaymentSummary {
  const normalized = normalizeAcceptedPaymentMethods(rawAcceptedMethods);
  const groups = normalized.map((type) => ({ type, accepted: [] as string[] }));
  const configured = getAvailablePaymentMethods(groups);
  const activeCheckoutMethods = getCheckoutPaymentMethods(groups, onlinePaymentEnabled);
  return {
    activeCheckoutMethods,
    pixPendingProvider: configured.includes('pix') && !onlinePaymentEnabled,
  };
}

export function formatPaymentMethodLabel(methodId: string): string {
  if (methodId in CHECKOUT_METHOD_SHORT_LABELS) {
    return CHECKOUT_METHOD_SHORT_LABELS[methodId as PaymentMethod];
  }
  const match = ONLINE_PAYMENT_METHOD_OPTIONS.find((option) => option.id === methodId);
  return match ? match.label : methodId;
}

/**
 * Explicit read-only presentation of in-person (counter & table) payment scope
 * inside Recebimento, keeping online checkout and in-person cashier scope clear.
 */
export function InPersonPaymentChannelSection() {
  return (
    <section
      className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5"
      aria-labelledby="in-person-payment-channel-title"
    >
      <div className="mb-4 flex items-start gap-3">
        <div
          className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border"
          style={{
            background: 'var(--koma-surface-raised)',
            borderColor: 'var(--koma-border-default)',
            color: 'var(--koma-text-primary)',
          }}
        >
          <Store size={18} aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3
              id="in-person-payment-channel-title"
              className="text-sm font-bold text-koma-foreground"
              style={{ fontFamily: 'var(--koma-font-display)' }}
            >
              Balcão e mesa
            </h3>
            <span
              className="rounded-full border px-2.5 py-0.5 text-xs font-semibold"
              style={{
                background: 'var(--koma-surface-card)',
                borderColor: 'var(--koma-border-default)',
                color: 'var(--koma-text-muted)',
              }}
            >
              Fechamento presencial
            </span>
          </div>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
            No PDV e no salão, o caixa aceita as formas padrão abaixo e permite pagamento misto no fechamento. Alterar o cardápio online não bloqueia o atendimento presencial.
          </p>
        </div>
      </div>

      <ul className="flex flex-wrap gap-2" aria-label="Formas ativas no balcão e mesa">
        {IN_PERSON_PAYMENT_METHODS.map((method) => (
          <li
            key={method.id}
            className="inline-flex items-center rounded-xl border px-3 py-1.5 text-xs font-semibold text-koma-foreground"
            style={{
              background: 'var(--koma-surface-card)',
              borderColor: 'var(--koma-border-default)',
            }}
          >
            {method.label}
          </li>
        ))}
      </ul>
    </section>
  );
}

interface SummaryProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onManagePaymentMethods: () => void;
}

/**
 * Read-only summary of payment methods by channel displayed in Configurações -> Atendimento.
 * Keeps Recebimento (cardapio_pagamentos) as the single editable source of truth.
 */
export function ChannelPaymentMethodsSummary({
  apiBaseUrl,
  authHeaders,
  onManagePaymentMethods,
}: SummaryProps) {
  const [onlineSummary, setOnlineSummary] = useState<OnlineChannelPaymentSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const loadSummary = useCallback(async () => {
    try {
      const authorization = authHeaders.Authorization || authHeaders.authorization || '';
      const data = await fetchCardapioDigitalConfig<Record<string, unknown>>(apiBaseUrl, authorization);
      setOnlineSummary(
        resolveOnlineChannelPaymentSummary(
          data.formas_pagamento_aceitas,
          data.pagamento_online_ativo === true,
        ),
      );
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, [apiBaseUrl, authHeaders]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  useEffect(() => {
    const handleUpdate = () => {
      void loadSummary();
    };
    window.addEventListener(CARDAPIO_DIGITAL_CONFIG_UPDATED_EVENT, handleUpdate);
    return () => window.removeEventListener(CARDAPIO_DIGITAL_CONFIG_UPDATED_EVENT, handleUpdate);
  }, [loadSummary]);

  return (
    <section
      className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5"
      aria-labelledby="attendance-payment-methods-summary-title"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <div
            className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border"
            style={{
              background: 'var(--koma-surface-raised)',
              borderColor: 'var(--koma-border-default)',
              color: 'var(--koma-text-primary)',
            }}
          >
            <CreditCard size={18} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3
              id="attendance-payment-methods-summary-title"
              className="text-sm font-bold text-koma-foreground"
              style={{ fontFamily: 'var(--koma-font-display)' }}
            >
              Formas de pagamento por canal
            </h3>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
              Resumo somente leitura. A edição centralizada fica em Cardápio online → Recebimento.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onManagePaymentMethods}
          className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card"
        >
          <span>Gerenciar em Recebimento</span>
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div
          className="rounded-xl border p-3.5"
          style={{
            background: 'var(--koma-surface-card)',
            borderColor: 'var(--koma-border-default)',
          }}
        >
          <p className="text-xs font-bold text-koma-foreground">Balcão e mesa</p>
          <p className="mt-0.5 text-xs text-koma-muted">Ativas no fechamento presencial do caixa e do salão.</p>
          <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Formas de pagamento no balcão e mesa">
            {IN_PERSON_PAYMENT_METHODS.map((method) => (
              <li
                key={method.id}
                className="rounded-lg border px-2.5 py-1 text-xs font-semibold text-koma-foreground"
                style={{
                  background: 'var(--koma-surface-raised)',
                  borderColor: 'var(--koma-border-default)',
                }}
              >
                {method.label}
              </li>
            ))}
          </ul>
        </div>

        <div
          className="rounded-xl border p-3.5"
          style={{
            background: 'var(--koma-surface-card)',
            borderColor: 'var(--koma-border-default)',
          }}
        >
          <p className="text-xs font-bold text-koma-foreground">Cardápio online</p>
          <p className="mt-0.5 text-xs text-koma-muted">Exibidas no checkout de delivery e retirada.</p>
          <div className="mt-2.5">
            {isLoading ? (
              <span className="inline-flex items-center gap-1.5 text-xs text-koma-muted">
                <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                Carregando…
              </span>
            ) : loadFailed ? (
              <span className="text-xs text-koma-muted">
                Não foi possível carregar o resumo online agora.
              </span>
            ) : onlineSummary && onlineSummary.activeCheckoutMethods.length > 0 ? (
              <div className="space-y-2">
                <ul className="flex flex-wrap gap-1.5" aria-label="Formas de pagamento no cardápio online">
                  {onlineSummary.activeCheckoutMethods.map((methodId) => (
                    <li
                      key={methodId}
                      className="rounded-lg border px-2.5 py-1 text-xs font-semibold"
                      style={{
                        background: 'var(--koma-success-bg)',
                        borderColor: 'var(--koma-success-border)',
                        color: 'var(--koma-success-text)',
                      }}
                    >
                      {formatPaymentMethodLabel(methodId)}
                    </li>
                  ))}
                </ul>
                {onlineSummary.pixPendingProvider && (
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--koma-warning-text)' }}>
                    Pix marcado, mas oculto no checkout até ativar o recebimento online em Integrações.
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <span
                  className="inline-block rounded-lg border px-2.5 py-1 text-xs font-semibold"
                  style={{
                    background: 'var(--koma-warning-bg)',
                    borderColor: 'var(--koma-warning-border)',
                    color: 'var(--koma-warning-text)',
                  }}
                >
                  Nenhuma forma ativa no checkout online
                </span>
                {onlineSummary?.pixPendingProvider && (
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--koma-warning-text)' }}>
                    Pix está marcado, mas exige ativar o recebimento online em Integrações para aparecer no checkout.
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
