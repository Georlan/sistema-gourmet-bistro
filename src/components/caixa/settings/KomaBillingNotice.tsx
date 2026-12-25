import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react';
import {
  AlertTriangle,
  ChevronDown,
  Clock,
  CreditCard,
  FileText,
  Lock,
  ShieldAlert,
  X,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import { authFetch } from '../../../utils/authRequest';
import './komaBillingNotice.css';

export type Billing = {
  status: string;
  open_total: string | null;
  due_at: string | null;
  grace_until?: string | null;
  due_today?: boolean;
  last_trial_day?: boolean;
  new_sales_allowed: boolean;
  restriction_reason?: string | null;
  invoice_id: string | null;
  can_manage_billing?: boolean;
  plan_label?: string | null;
  expected_amount?: string | null;
  is_founder?: boolean;
  price_conflict?: string | null;
  payment_provider?: string | null;
  payment_state?: 'none' | 'pending' | 'processing' | 'confirmed' | 'overdue' | 'gateway_error' | string;
  hosted_invoice_url?: string | null;
  recently_confirmed?: boolean;
  gateway_error?: boolean;
  delinquency_block_suppressed?: boolean;
  contract_acceptance_pending?: boolean;
};

const dateLabel = (value?: string | null) =>
  value ? new Date(value).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '';

const currencyLabel = (value?: string | null) => {
  if (!value) return '';
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return '';
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
};

function refundedPaidCycleRestrictsSales(billing: Billing): boolean {
  return billing.status === 'restricted' && billing.restriction_reason === 'asaas_paid_period_refunded';
}

function hasSalesBanner(billing: Billing) {
  return billing.status === 'restricted' && billing.new_sales_allowed === false
    && !billing.delinquency_block_suppressed && !refundedPaidCycleRestrictsSales(billing);
}

export function billingNoticeTitle(billing: Billing): string {
  if (billing.can_manage_billing !== false && refundedPaidCycleRestrictsSales(billing)) {
    return 'Pagamento do período atual estornado';
  }
  if (billing.gateway_error || billing.payment_state === 'gateway_error') {
    return 'Falha temporária ao consultar o provedor de cobrança';
  }
  if (billing.status === 'restricted') {
    if (billing.contract_acceptance_pending && billing.can_manage_billing !== false) {
      return 'Regularize sua assinatura';
    }
    return billing.can_manage_billing === false
      ? 'Novas vendas temporariamente restringidas'
      : 'Regularize a fatura para liberar novas vendas';
  }
  if (billing.payment_state === 'processing') {
    return 'Pagamento da assinatura em processamento';
  }
  if (billing.payment_state === 'confirmed' && billing.recently_confirmed) {
    return 'Pagamento da assinatura confirmado';
  }
  if (billing.status === 'overdue') {
    return billing.due_today ? 'Sua fatura KÔMA vence hoje' : 'Sua fatura KÔMA venceu';
  }
  if (billing.last_trial_day) {
    return 'Hoje é o último dia do seu período grátis';
  }
  if (billing.due_today) {
    return 'Sua fatura KÔMA vence hoje';
  }
  if (billing.payment_state === 'pending' && billing.invoice_id) {
    return 'Cobrança da assinatura aguardando pagamento';
  }
  if (billing.contract_acceptance_pending) {
    return 'Seu contrato está disponível.';
  }
  return 'Sua fatura KÔMA está próxima do vencimento';
}

export function billingNoticeDescription(billing: Billing): string {
  if (billing.can_manage_billing === false) {
    return 'Solicite ao administrador do restaurante que verifique Meu Plano para regularizar a assinatura. Pedidos em andamento e fechamento de caixa continuam normais.';
  }
  if (refundedPaidCycleRestrictsSales(billing)) {
    return 'Novas vendas estão restringidas. Consulte Meu Plano ou o suporte. Pedidos já recebidos, fechamento de caixa e histórico continuam disponíveis.';
  }
  if (billing.gateway_error || billing.payment_state === 'gateway_error') {
    return 'Não foi possível atualizar os dados com o gateway agora. Seu histórico e a página Meu Plano continuam acessíveis.';
  }
  if (billing.payment_state === 'confirmed' && billing.recently_confirmed) {
    return 'Recebimento confirmado e permissões operacionais mantidas. O comprovante permanece disponível em Meu Plano.';
  }
  if (billing.payment_state === 'processing') {
    return 'O provedor financeiro acusou o envio e está finalizando a compensação. Nenhuma nova cobrança duplicada será gerada.';
  }

  const planPrefix = billing.plan_label
    ? `${billing.plan_label}${billing.expected_amount ? ` — ${currencyLabel(billing.expected_amount)}` : ''}. `
    : '';

  if (billing.contract_acceptance_pending && (billing.status === 'overdue' || billing.status === 'restricted')) {
    const openAmount = currencyLabel(billing.open_total || billing.expected_amount);
    const invoiceSummary = openAmount
      ? `Fatura de ${openAmount} ${billing.status === 'restricted' ? 'pendente com novas vendas bloqueadas' : 'em aberto'}${billing.due_at ? ` (vencimento ${dateLabel(billing.due_at)})` : ''}. `
      : '';
    return `${planPrefix}Seu período gratuito terminou. ${invoiceSummary}Regularize o pagamento e revise e aceite o contrato para continuar.`;
  }
  if (billing.contract_acceptance_pending && !['due_soon', 'overdue', 'restricted'].includes(billing.status)) {
    return `${planPrefix}Revise suas condições comerciais e aceite para começar a operar.`;
  }

  if (billing.last_trial_day && billing.status !== 'restricted') {
    return `${planPrefix}Consulte sua próxima cobrança em Meu Plano.`;
  }

  const amountPart =
    billing.invoice_id && billing.open_total
      ? `${currencyLabel(billing.open_total)} em aberto. `
      : billing.expected_amount
        ? `Valor previsto ${currencyLabel(billing.expected_amount)}. `
        : '';
  const duePart = billing.due_at ? `Vencimento ${dateLabel(billing.due_at)}. ` : '';
  const gracePart =
    billing.status === 'overdue' && billing.grace_until && !billing.delinquency_block_suppressed
      ? `Tolerância contratual até ${dateLabel(billing.grace_until)}. `
      : billing.status === 'overdue' && billing.delinquency_block_suppressed
        ? 'Lembrete mensal de pagamento sem bloqueio automático ativo. '
        : '';
  const suffix =
    billing.status === 'restricted'
      ? 'Pedidos já recebidos, fechamento de caixa, histórico e assinatura continuam disponíveis.'
      : 'Consulte sua próxima cobrança e faturas em Meu Plano.';

  return `${planPrefix}${amountPart}${duePart}${gracePart}${suffix}`;
}

export const BILLING_NOTICE_ACTIVE_POLL_INTERVAL_MS = 8_000;
export const BILLING_NOTICE_IDLE_POLL_INTERVAL_MS = 15 * 60 * 1000;

export function shouldPollPendingBillingNotice(billing: Billing | null): boolean {
  if (!billing) return false;
  return Boolean(
    billing.payment_state === 'pending' ||
      billing.payment_state === 'processing' ||
      billing.status === 'overdue' ||
      billing.status === 'restricted' ||
      billing.status === 'due_soon' ||
      billing.due_today ||
      billing.contract_acceptance_pending,
  );
}

export function shouldRenderBillingNotice(billing: Billing | null): boolean {
  if (!billing) return false;
  if (billing.can_manage_billing === false) {
    return billing.status === 'restricted';
  }
  return Boolean(
    ['due_soon', 'overdue', 'restricted'].includes(billing.status) ||
      billing.last_trial_day ||
      billing.due_today ||
      billing.gateway_error ||
      billing.payment_state === 'pending' ||
      billing.payment_state === 'processing' ||
      billing.contract_acceptance_pending,
  );
}

export function shouldDisplayBillingNoticeInChrome(
  billing: Billing | null,
  options: { visible?: boolean; isDesktop?: boolean; salesBannerVisible?: boolean } = {},
): boolean {
  const { visible = true, isDesktop = false, salesBannerVisible = false } = options;
  if (!visible || !billing || !shouldRenderBillingNotice(billing)) return false;
  if (isDesktop && salesBannerVisible && hasSalesBanner(billing) && !billing.contract_acceptance_pending) {
    return false;
  }
  return true;
}

export function computeBillingPopoverStyle(
  rect: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>,
  viewport: { width: number; height: number; offsetTop?: number },
): CSSProperties {
  const offsetTop = viewport.offsetTop ?? 0;
  const isDesktop = viewport.width >= 1024;
  const margin = isDesktop ? 12 : 8;
  const gap = 8;
  const width = isDesktop
    ? Math.min(368, Math.max(260, viewport.width - margin * 2))
    : Math.min(384, Math.max(240, viewport.width - margin * 2));

  const belowTop = rect.bottom + gap;
  const availableBelow = offsetTop + viewport.height - belowTop - margin;
  const availableAbove = rect.top - gap - offsetTop - margin;
  const placeAbove = availableBelow < 180 && availableAbove > availableBelow;

  const left = isDesktop
    ? Math.max(margin, Math.min(rect.right - width, viewport.width - width - margin))
    : Math.max(margin, Math.round((viewport.width - width) / 2));

  if (placeAbove) {
    return {
      top: 'auto',
      bottom: `${Math.max(margin, Math.round(window.innerHeight - rect.top + gap))}px`,
      left: `${Math.round(left)}px`,
      width: `${Math.round(width)}px`,
      maxHeight: `${Math.max(160, Math.min(460, Math.floor(availableAbove)))}px`,
    };
  }

  return {
    top: `${Math.max(offsetTop + margin, Math.round(belowTop))}px`,
    bottom: 'auto',
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    maxHeight: `${Math.max(160, Math.min(460, Math.floor(availableBelow)))}px`,
  };
}

export function KomaBillingNotice({
  apiBaseUrl,
  authHeaders,
  onOpenBilling,
  desktopSlotRef,
  startNoticeSlot,
  onSalesRestriction,
  visible = true,
  salesBannerVisible = false,
}: {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onOpenBilling: (consolidated: boolean, focusContent: boolean) => void;
  desktopSlotRef: RefObject<HTMLDivElement | null>;
  startNoticeSlot?: HTMLDivElement | null;
  onSalesRestriction: (restriction: { canManageBilling: boolean } | null) => void;
  visible?: boolean;
  salesBannerVisible?: boolean;
}) {
  const [billing, setBilling] = useState<Billing | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [popoverStyle, setPopoverStyle] = useState<CSSProperties | undefined>(undefined);
  const detailsId = useId();
  const titleId = useId();
  const disclosureRef = useRef<HTMLButtonElement>(null);
  const noticeRef = useRef<HTMLElement>(null);
  const detailsRef = useRef<HTMLDivElement>(null);
  const [desktopSlot, setDesktopSlot] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1024px)');
    const sync = () => setDesktopSlot(desktop.matches ? desktopSlotRef.current : null);
    sync();
    desktop.addEventListener('change', sync);
    return () => desktop.removeEventListener('change', sync);
  }, [desktopSlotRef]);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;
    inFlightRef.current = true;

    try {
      const response = await authFetch(`${apiBaseUrl}/payments/direct-pix/billing-status`, {
        headers: authHeaders,
        signal: controller.signal,
      });
      if (seq !== requestSeqRef.current || controller.signal.aborted) return;
      if (response.ok) {
        const data = (await response.json()) as Billing;
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        setBilling(data);
        if (!data.gateway_error && data.payment_state !== 'gateway_error') {
          // Billing restriction and contract acceptance are independent. An
          // outstanding contract cannot hide a confirmed end of payment grace.
          const isPaymentBlock = hasSalesBanner(data);
          onSalesRestriction(isPaymentBlock ? { canManageBilling: data.can_manage_billing === true } : null);
        }
      } else if (response.status >= 500) {
        setBilling(prev =>
          prev
            ? { ...prev, gateway_error: true, payment_state: 'gateway_error' }
            : {
                status: 'current',
                open_total: null,
                due_at: null,
                new_sales_allowed: false,
                invoice_id: null,
                can_manage_billing: true,
                gateway_error: true,
                payment_state: 'gateway_error',
              },
        );
      }
    } catch {
      /* Preserve existing confirmed state without fabricating success. */
    } finally {
      if (seq === requestSeqRef.current) {
        inFlightRef.current = false;
      }
    }
  }, [apiBaseUrl, authHeaders, onSalesRestriction]);

  const pollingActive = shouldPollPendingBillingNotice(billing);

  useEffect(() => {
    void load();
    const refresh = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const handleBillingUpdated = () => {
      void load();
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('koma:billing-updated', handleBillingUpdated);
    return () => {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      inFlightRef.current = false;
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('koma:billing-updated', handleBillingUpdated);
    };
  }, [load]);

  useEffect(() => {
    const intervalMs = pollingActive
      ? BILLING_NOTICE_ACTIVE_POLL_INTERVAL_MS
      : BILLING_NOTICE_IDLE_POLL_INTERVAL_MS;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !inFlightRef.current) {
        void load();
      }
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
    };
  }, [pollingActive, load]);

  const showNotice = shouldDisplayBillingNoticeInChrome(billing, {
    visible,
    isDesktop: Boolean(desktopSlot),
    salesBannerVisible,
  });
  useEffect(() => {
    if (!showNotice) setExpanded(false);
  }, [showNotice]);

  const isRestricted = billing?.status === 'restricted';
  // Mandatory restrictions and pending contracts remain persistent in the chrome.
  const inlineStart = startNoticeSlot && billing && !isRestricted && billing.new_sales_allowed && !billing.contract_acceptance_pending;
  const noticeSlot = inlineStart ? startNoticeSlot : desktopSlot;
  const isError = Boolean(billing && (billing.gateway_error || billing.payment_state === 'gateway_error'));

  const contractOnly = Boolean(
    billing &&
      billing.can_manage_billing !== false &&
      billing.contract_acceptance_pending &&
      billing.new_sales_allowed &&
      !['due_soon', 'overdue', 'restricted'].includes(billing.status) &&
      !billing.last_trial_day &&
      !billing.due_today &&
      (!billing.hosted_invoice_url || billing.payment_state === 'confirmed') &&
      !isError &&
      (!billing.payment_state || ['none', 'confirmed'].includes(billing.payment_state)),
  );

  const detailsOpen = Boolean(showNotice && expanded && !contractOnly);

  const closeDetails = useCallback(() => {
    setExpanded(false);
    disclosureRef.current?.focus();
  }, []);

  const updatePosition = useCallback(() => {
    const trigger = disclosureRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vv = window.visualViewport;
    setPopoverStyle(
      computeBillingPopoverStyle(rect, {
        width: vv?.width ?? window.innerWidth,
        height: vv?.height ?? window.innerHeight,
        offsetTop: vv?.offsetTop ?? 0,
      }),
    );
  }, []);

  useLayoutEffect(() => {
    if (!detailsOpen) return;
    updatePosition();
    const trigger = disclosureRef.current;
    const observer = typeof ResizeObserver !== 'undefined' && trigger
      ? new ResizeObserver(() => updatePosition())
      : null;
    if (observer && trigger) observer.observe(trigger);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', updatePosition);
    vv?.addEventListener('scroll', updatePosition);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      vv?.removeEventListener('resize', updatePosition);
      vv?.removeEventListener('scroll', updatePosition);
    };
  }, [detailsOpen, noticeSlot, updatePosition]);

  useEffect(() => {
    if (!detailsOpen) return;
    detailsRef.current?.focus({ preventScroll: true });

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (!noticeRef.current?.contains(target) && !detailsRef.current?.contains(target)) {
        setExpanded(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeDetails();
      }
    };
    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (!noticeRef.current?.contains(target) && !detailsRef.current?.contains(target)) {
        setExpanded(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('focusin', handleFocusIn);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, [detailsOpen, closeDetails]);

  const needsPayment = Boolean(billing && billing.can_manage_billing !== false
    && !billing.gateway_error && !refundedPaidCycleRestrictsSales(billing)
    && !['processing', 'confirmed', 'refunded', 'gateway_error'].includes(billing.payment_state ?? 'none')
    && (['pending', 'overdue'].includes(billing.payment_state ?? 'none')
      || ['due_soon', 'overdue', 'restricted'].includes(billing.status)
      || billing.due_today));

  const iconRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!needsPayment || expanded) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let hop: Animation | undefined;
    const stop = () => { hop?.cancel(); hop = undefined; };
    const run = () => {
      const button = disclosureRef.current;
      // No ongoing compositor work while idle, on inactive tabs, or during interaction.
      if (reduced.matches || document.hidden || !button || button.matches(':focus-visible, :hover')) return;
      stop();
      hop = iconRef.current?.animate([
        { transform: 'translateY(0)', offset: 0, easing: 'ease-out' },
        { transform: 'translateY(-5px)', offset: .37, easing: 'ease-in' },
        { transform: 'translateY(0)', offset: .62, easing: 'ease-out' },
        { transform: 'translateY(-2px)', offset: .75, easing: 'ease-in' },
        { transform: 'translateY(0)', offset: 1 },
      ], { duration: 680, id: 'koma-billing-hop' });
    };
    run();
    const timer = window.setInterval(run, 9000);
    const pauseIfNeeded = () => { if (reduced.matches || document.hidden) stop(); };
    reduced.addEventListener('change', pauseIfNeeded);
    document.addEventListener('visibilitychange', pauseIfNeeded);
    return () => {
      stop();
      window.clearInterval(timer);
      reduced.removeEventListener('change', pauseIfNeeded);
      document.removeEventListener('visibilitychange', pauseIfNeeded);
    };
  }, [needsPayment, expanded, noticeSlot]);

  if (!billing) return null;
  const paymentConfirmed = billing.can_manage_billing !== false
    && billing.payment_state === 'confirmed' && billing.recently_confirmed;
  const confirmation = paymentConfirmed
    ? <span role="status" className="sr-only" data-testid="koma-billing-payment-confirmed">Pagamento da assinatura confirmado</span>
    : null;
  if (!showNotice) return confirmation;

  const openBilling = (focusContent = false, openContractOffer = false) => {
    setExpanded(false);
    try {
      if (openContractOffer) {
        window.sessionStorage.setItem('koma_open_contract_offer', '1');
      } else {
        window.sessionStorage.removeItem('koma_open_contract_offer');
      }
    } catch {
      /* Ignore storage errors in restricted contexts. */
    }
    if (openContractOffer) {
      window.dispatchEvent(new CustomEvent('koma:open-contract-offer'));
    }
    onOpenBilling(Boolean(billing.invoice_id), focusContent);
  };

  const borderClass = isRestricted
    ? 'border-rose-500/50'
    : isError ? 'border-koma-border-strong' : 'border-amber-500/40';
  const Icon = isRestricted
    ? (billing.can_manage_billing === false ? Lock : ShieldAlert)
    : billing.payment_state === 'processing' ? Clock : isError ? AlertTriangle : CreditCard;

  const hasDualPending = Boolean(
    billing.can_manage_billing !== false &&
      billing.contract_acceptance_pending &&
      (billing.status === 'overdue' || isRestricted) &&
      !refundedPaidCycleRestrictsSales(billing) &&
      !isError,
  );
  const pendingMonthlyPayment = Boolean(
    billing.can_manage_billing !== false &&
      (billing.status === 'overdue' || isRestricted) &&
      !refundedPaidCycleRestrictsSales(billing) &&
      !isError,
  );
  const amount = currencyLabel(billing.open_total || billing.expected_amount);
  // If there is another actionable warning, do not headline a past payment.
  const activeBilling = billing.payment_state === 'confirmed' ? { ...billing, recently_confirmed: false } : billing;
  const title = pendingMonthlyPayment && !hasDualPending
    ? 'Mensalidade pendente'
    : billingNoticeTitle(activeBilling);

  const noticeLabel = (() => {
    if (contractOnly) return 'Contrato disponível';
    if (isRestricted) {
      // Only desktop also shows the persistent banner explaining the restriction.
      if (desktopSlot && !billing.contract_acceptance_pending && hasSalesBanner(billing)) {
        return billing.can_manage_billing === true ? 'Ver pagamento' : 'Avise o administrador';
      }
      if (billing.can_manage_billing === false) return 'Novas vendas bloqueadas · Avise o admin';
      if (refundedPaidCycleRestrictsSales(billing)) return 'Novas vendas bloqueadas · Ver suporte';
      return 'Novas vendas bloqueadas · Ver pagamento';
    }
    if (isError) return 'Cobrança indisponível';
    if (billing.payment_state === 'processing') return 'Pagamento em processamento';
    if (hasDualPending) return 'Fatura vencida e contrato';
    if (billing.contract_acceptance_pending) return 'Contrato e mensalidade';
    if (billing.last_trial_day) return 'Último dia do período grátis';
    if (billing.due_today) return 'Mensalidade vence hoje';
    if (billing.status === 'overdue') return 'Mensalidade pendente';
    if (billing.payment_state === 'pending') return 'Mensalidade aguardando pagamento';
    return 'Mensalidade perto do vencimento';
  })();

  const mobileCue = (() => {
    if (contractOnly) return 'Revisar';
    if (isRestricted) return '';
    if (hasDualPending) return 'Ver ações';
    if (billing.status === 'overdue' || billing.due_today || billing.payment_state === 'pending') return 'Ver pagamento';
    return '';
  })();

  const hasHostedInvoice = Boolean(
    billing.hosted_invoice_url && !['confirmed', 'refunded'].includes(billing.payment_state ?? 'none'),
  );

  const notice = (
    <section
      ref={noticeRef}
      aria-label="Cobrança KÔMA"
      data-testid="koma-billing-notice"
      className="cashier-billing-notice text-koma-foreground"
    >
      <button
        ref={disclosureRef}
        type="button"
        aria-label={contractOnly ? 'Revisar contrato' : noticeLabel}
        title={noticeLabel}
        aria-expanded={contractOnly ? undefined : detailsOpen}
        aria-controls={contractOnly ? undefined : detailsId}
        data-testid={contractOnly ? 'koma-contract-trigger' : 'koma-billing-trigger'}
        className={`cashier-billing-notice__chip ${borderClass}`}
        data-restricted={isRestricted || undefined}
        data-payment-due={needsPayment || undefined}
        onClick={() => contractOnly ? openBilling(true, true) : setExpanded(value => !value)}
      >
        <span ref={iconRef} className="cashier-billing-notice__icon" aria-hidden="true">
          {contractOnly ? <FileText size={16} /> : <Icon size={16} />}
        </span>
        <span className="cashier-billing-notice__label" role="status">{noticeLabel}</span>
        {mobileCue && (
          <span className="cashier-billing-notice__mobile-cue lg:hidden" aria-hidden="true">
            {mobileCue}
          </span>
        )}
        {!contractOnly && <ChevronDown className="cashier-billing-notice__chevron" size={14} aria-hidden="true" />}
      </button>
    </section>
  );

  const detailsPortal = detailsOpen && typeof document !== 'undefined'
    ? createPortal(
        <div
          ref={detailsRef}
          id={detailsId}
          role="region"
          aria-labelledby={titleId}
          tabIndex={-1}
          data-testid="koma-billing-details"
          data-restricted={isRestricted || undefined}
          className="cashier-billing-notice__details"
          style={popoverStyle}
        >
          <button
            type="button"
            className="cashier-billing-notice__close"
            aria-label="Fechar aviso"
            onClick={closeDetails}
          >
            <X size={18} aria-hidden="true" />
          </button>
          <div className="cashier-billing-notice__details-body">
            <Icon className="cashier-billing-notice__details-icon h-5 w-5" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <span className="cashier-billing-notice__eyebrow">Conta e assinatura</span>
              <strong id={titleId} className="cashier-billing-notice__title" role="status">
                {title}
              </strong>
              {pendingMonthlyPayment && amount && (
                <span className="cashier-billing-notice__amount">{amount}</span>
              )}
              <p className="cashier-billing-notice__description">
                {hasDualPending
                  ? `${billing.plan_label ? `${billing.plan_label}. ` : ''}Seu período gratuito terminou. Resolva as duas pendências abaixo:`
                  : `${pendingMonthlyPayment ? 'Escolha como pagar. ' : ''}${billingNoticeDescription(activeBilling)}`}
              </p>
              {hasDualPending && (
                <ul className="cashier-billing-notice__items" aria-label="Pendências da conta">
                  <li className="cashier-billing-notice__item">
                    <strong>{isRestricted ? 'Novas vendas bloqueadas por fatura em atraso' : 'Fatura em atraso'}</strong>
                    <span>
                      {amount ? `${amount} em aberto` : 'Cobrança pendente'}
                      {billing.due_at ? ` · Vencimento ${dateLabel(billing.due_at)}` : ''}
                      {billing.grace_until && !billing.delinquency_block_suppressed && !isRestricted
                        ? ` · Tolerância até ${dateLabel(billing.grace_until)}`
                        : ''}
                    </span>
                  </li>
                  <li className="cashier-billing-notice__item">
                    <strong>Aceite do contrato pendente</strong>
                    <span>Revise os termos comerciais e confirme o aceite em Meu Plano.</span>
                  </li>
                </ul>
              )}
            </div>
          </div>
          {billing.can_manage_billing !== false && (
            <div className="cashier-billing-notice__actions">
              {hasHostedInvoice && (
                <a
                  href={billing.hosted_invoice_url!}
                  target="_blank"
                  rel="noreferrer"
                  className="cashier-billing-notice__secondary-action"
                >
                  Abrir fatura
                </a>
              )}
              {hasDualPending ? (
                <>
                  <button
                    type="button"
                    onClick={() => openBilling(true, false)}
                    className="cashier-billing-notice__secondary-action"
                  >
                    Ver pagamento
                  </button>
                  <button
                    type="button"
                    onClick={() => openBilling(true, true)}
                    className="cashier-billing-notice__action"
                  >
                    Revisar e aceitar contrato
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => openBilling(true, Boolean(billing.contract_acceptance_pending))}
                  className="cashier-billing-notice__action"
                >
                  {billing.status === 'overdue' || isRestricted
                    ? 'Ver pagamento'
                    : billing.contract_acceptance_pending
                      ? 'Revisar contrato'
                      : 'Ir para Meu Plano'}
                </button>
              )}
            </div>
          )}
        </div>,
        document.body,
      )
    : null;

  return <>{confirmation}{noticeSlot ? createPortal(notice, noticeSlot) : notice}{detailsPortal}</>;
}
