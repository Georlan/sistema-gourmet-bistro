import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ExternalLink, FileText, RefreshCw, ShieldAlert } from 'lucide-react';
import { API_BASE_URL } from '../../config/api';
import { getOperatorAccessToken } from '../../utils/authSession';
import { FeatureErrorBoundary } from '../shared/FeatureErrorBoundary';
import { ContractFormLoading, SubscriptionLoading, contractReviewRequested } from './ContractLoading';
import type { PendingContractOfferData } from './PendingContractOfferForm';

const PendingContractOfferForm = React.lazy(() => import('./PendingContractOfferForm'));

type CurrentInvoice = {
  id: string;
  period: string;
  commercialPeriod?: string | null;
  commercialDueAt?: string | null;
  status: string;
  provider?: string | null;
  providerStatus?: string | null;
  hostedInvoiceUrl?: string | null;
  externalReference?: string | null;
  paymentMethodType?: string | null;
  amount: string;
  grossAmount?: string | null;
  providerFeeAmount?: string | null;
  netAmount?: string | null;
  dueAt?: string | null;
  paidAt?: string | null;
  operatorStatus?: string | null;
  operatorNextStep?: string | null;
  refundState?: string | null;
  hasConflict?: boolean;
  conflictReason?: string | null;
  refundedTotal?: string | null;
};

type Subscription = {
  status: string;
  provider?: string | null;
  billingCycle?: 'monthly' | 'annual' | 'mensal' | 'anual' | null;
  paymentMethodType?: 'credit_card' | 'pix' | 'account_money' | 'pix_automatic' | 'boleto' | 'hosted_invoice' | null;
  paidUntil: string | null;
  trialStartedAt?: string | null;
  trialEndsAt: string | null;
  lastFreeDay?: string | null;
  onboardingCompletedAt?: string | null;
  firstChargeEligibleAt?: string | null;
  billingDueDay?: number | null;
  paymentTermDays?: number | null;
  nextEmissionAt?: string | null;
  graceDays?: number | null;
  nextDueAt?: string | null;
  nextCycleStartAt?: string | null;
  graceUntil?: string | null;
  trialStartsAfterSetup?: boolean;
  trialPolicy?: 'acceptance_anchored_v1';
  trialAnchorAt?: string;
  trialAnchorEndsAt?: string;
  trialMaterializationPending?: boolean;
  canCancel: boolean;
  planLabel?: string | null;
  expectedAmount?: string | null;
  isFounder?: boolean;
  hasPayerTaxId?: boolean;
  priceConflict?: string | null;
  paymentState?: string | null;
  currentInvoice?: CurrentInvoice | null;
  cycleRealignment?: {
    commercialPeriod: string;
    dueAt: string;
    graceUntil: string | null;
    nextCycleDueAt: string;
    amount: string;
    status: 'pending_emission' | 'authorized_pending_emission' | 'open' | 'paid' | 'review';
  } | null;
};

type PendingContractOffer = PendingContractOfferData;

type ChargePayload = {
  invoiceId?: string;
  status: string;
  provider?: string;
  providerStatus?: string;
  paymentId?: string | null;
  externalReference?: string | null;
  hostedInvoiceUrl?: string | null;
  amount?: string;
  dueAt?: string | null;
  paidAt?: string | null;
  qrCode?: string | null;
  qrCodeBase64?: string | null;
  ticketUrl?: string | null;
  expiresAt?: string | null;
  paidUntil?: string | null;
  planLabel?: string | null;
  isFounder?: boolean;
  message?: string;
  temporaryReleaseGranted?: boolean;
  temporaryReleaseUntil?: string | null;
};

type AccessPolicy = {
  delinquency?: {
    restricted: boolean;
    restricted_scopes: string[];
    preserved_scopes: string[];
  };
};

const brl = (raw?: string | null) => {
  if (!raw) return '';
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : '';
};

const brtDate = (raw?: string | null) =>
  raw ? new Date(raw).toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' }) : '';

const brtDateTime = (raw: string) => new Date(raw).toLocaleString('pt-BR', {
  timeZone: 'America/Fortaleza', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

const brtIsoDay = (day?: string | null) => {
  if (!day) return '';
  const [y, m, d] = day.split('-');
  return y && m && d ? `${d}/${m}/${y}` : day;
};

export const PENDING_BILLING_POLL_INTERVAL_MS = 8000;

export function shouldPollPendingBilling(
  subscription: Pick<Subscription, 'status' | 'paymentState' | 'currentInvoice'> | null | undefined,
  charge: Pick<ChargePayload, 'status'> | null | undefined,
): boolean {
  if (subscription?.status === 'canceled') return false;
  if (charge?.status === 'approved') return false;
  const hasOpenInvoice = subscription?.currentInvoice?.status === 'open';
  const hasPendingPaymentState = subscription?.paymentState === 'pending';
  const hasPendingLocalCharge = Boolean(charge && charge.status !== 'approved' && charge.status !== 'not_due');
  return hasOpenInvoice || hasPendingPaymentState || hasPendingLocalCharge;
}

export type SubscriptionPrimaryAction =
  | { kind: 'pay_or_view' }
  | { kind: 'view_receipt'; url: string }
  | { kind: 'next_billing_info'; nextDateLabel: string };

export function resolveSubscriptionPrimaryAction(
  subscription: Pick<Subscription, 'status' | 'paymentState' | 'currentInvoice' | 'nextDueAt' | 'paidUntil' | 'cycleRealignment'> | null | undefined,
  charge: Pick<ChargePayload, 'status' | 'hostedInvoiceUrl' | 'ticketUrl'> | null | undefined,
  isRestricted = false,
): SubscriptionPrimaryAction {
  if (subscription?.cycleRealignment?.status === 'pending_emission') {
    return { kind: 'next_billing_info', nextDateLabel: 'Cobrança ainda não emitida' };
  }
  if (subscription?.cycleRealignment?.status === 'authorized_pending_emission') {
    return { kind: 'pay_or_view' };
  }
  if (subscription?.cycleRealignment?.status === 'review') {
    return { kind: 'next_billing_info', nextDateLabel: 'Situação da mensalidade exige conferência' };
  }
  const invoiceStatus = subscription?.currentInvoice?.status ?? null;
  const paymentState = subscription?.paymentState ?? null;
  const hasOpenOrOverdueInvoice =
    invoiceStatus === 'open' || invoiceStatus === 'overdue' || invoiceStatus === 'past_due';
  const hasPendingOrOverdueState =
    paymentState === 'pending' || paymentState === 'overdue';
  const hasPendingLocalCharge = Boolean(
    charge && charge.status !== 'approved' && charge.status !== 'not_due',
  );
  const isPaidUp =
    subscription?.status === 'active'
    && !isRestricted
    && !hasOpenOrOverdueInvoice
    && !hasPendingOrOverdueState
    && !hasPendingLocalCharge;

  if (!isPaidUp) {
    return { kind: 'pay_or_view' };
  }

  const receiptUrl =
    charge?.hostedInvoiceUrl || charge?.ticketUrl || subscription?.currentInvoice?.hostedInvoiceUrl || '';
  if (receiptUrl) {
    return { kind: 'view_receipt', url: receiptUrl };
  }

  const nextDate = subscription?.nextDueAt
    ? brtDate(subscription.nextDueAt)
    : subscription?.paidUntil
      ? brtDate(subscription.paidUntil)
      : '';
  return {
    kind: 'next_billing_info',
    nextDateLabel: nextDate ? `Próxima cobrança: ${nextDate}` : 'Próxima cobrança em dia',
  };
}

export function SubscriptionControl({ accessToken }: { accessToken?: string }) {
  const token = accessToken || getOperatorAccessToken();
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [pendingOffer, setPendingOffer] = useState<PendingContractOffer | null>(null);
  const [contractAccepted, setContractAccepted] = useState(false);
  const [offerOpen, setOfferOpen] = useState(contractReviewRequested);
  useEffect(() => {
    if (offerOpen) void import('./PendingContractOfferForm').catch(() => {});
  }, [offerOpen]);
  useEffect(() => {
    const openOffer = () => {
      try {
        window.sessionStorage.removeItem('koma_open_contract_offer');
      } catch {
        /* Ignore storage errors. */
      }
      setOfferOpen(true);
    };
    try {
      if (window.sessionStorage.getItem('koma_open_contract_offer') === '1') {
        openOffer();
      }
    } catch {
      /* Ignore storage errors. */
    }
    window.addEventListener('koma:open-contract-offer', openOffer);
    return () => window.removeEventListener('koma:open-contract-offer', openOffer);
  }, []);
  const [accessPolicy, setAccessPolicy] = useState<AccessPolicy | null>(null);
  const [policyUnavailable, setPolicyUnavailable] = useState(false);
  const [initialLoading, setInitialLoading] = useState(Boolean(token));
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [charge, setCharge] = useState<ChargePayload | null>(null);
  const [chargeBusy, setChargeBusy] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [pixCopied, setPixCopied] = useState(false);
  const [cpfCnpj, setCpfCnpj] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const hasLoadedRef = useRef(false);
  const policyAbortRef = useRef<AbortController | null>(null);
  const [policyLoading, setPolicyLoading] = useState(Boolean(token));
  const chargeInFlightRef = useRef(false);
  const statusInFlightRef = useRef(false);
  const cancelInFlightRef = useRef(false);
  const selfDispatchRef = useRef(false);
  const pollInFlightRef = useRef(false);
  const wasPendingBillingRef = useRef(false);

  const emitBillingUpdated = useCallback(() => {
    selfDispatchRef.current = true;
    window.dispatchEvent(new CustomEvent('koma:billing-updated'));
    window.setTimeout(() => {
      selfDispatchRef.current = false;
    }, 0);
  }, []);

  // This endpoint describes sales restrictions. It does not grant contract
  // permissions: those come from pendingContractOffer.canAccept.
  const loadPolicy = useCallback(async () => {
    // Polls can be faster than this endpoint. Only session cleanup cancels it.
    if (!token || policyAbortRef.current) return;
    const controller = new AbortController();
    policyAbortRef.current = controller;
    setPolicyLoading(true);
    try {
      const response = await fetch(`${API_BASE_URL}/api/subscription/access-policy`, {
        headers: { Authorization: `Bearer ${token}` }, signal: controller.signal,
      });
      if (!response.ok) throw new Error('POLICY_UNAVAILABLE');
      const data = await response.json() as AccessPolicy;
      if (controller.signal.aborted) return;
      if (typeof data?.delinquency?.restricted !== 'boolean') throw new Error('POLICY_INVALID');
      setAccessPolicy(data);
      setPolicyUnavailable(false);
    } catch {
      if (!controller.signal.aborted) setPolicyUnavailable(true);
    } finally {
      if (policyAbortRef.current === controller) {
        policyAbortRef.current = null;
        setPolicyLoading(false);
      }
    }
  }, [token]);

  const realignmentStatusRef = useRef<NonNullable<Subscription['cycleRealignment']>['status'] | null>(null);
  const loadSubscription = useCallback(async (options?: { background?: boolean; silent?: boolean }) => {
    if (!token) {
      setInitialLoading(false);
      return false;
    }
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;

    if (options?.silent) {
      // Background polling keeps UI steady without flickering the refreshing badge.
    } else if (hasLoadedRef.current || options?.background) {
      setRefreshing(true);
    } else {
      setInitialLoading(true);
    }

    void loadPolicy();
    try {
      const response = await fetch(`${API_BASE_URL}/api/subscription`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      if (seq !== loadSeqRef.current || controller.signal.aborted) return false;
      if (response.ok) {
        const data = await response.json();
        if (seq !== loadSeqRef.current || controller.signal.aborted) return false;
        const nextSub = (data?.subscription as Subscription | null) ?? null;
        setSubscription(nextSub);
        realignmentStatusRef.current = nextSub?.cycleRealignment?.status ?? null;
        if (nextSub?.currentInvoice?.status === 'paid') {
          setCharge(prev => (
            prev && prev.status !== 'approved' && prev.invoiceId && nextSub.currentInvoice?.id === prev.invoiceId
              ? {
                  ...prev,
                  status: 'approved',
                  paidAt: nextSub.currentInvoice?.paidAt ?? prev.paidAt,
                  paidUntil: nextSub.paidUntil ?? prev.paidUntil,
                  hostedInvoiceUrl: nextSub.currentInvoice?.hostedInvoiceUrl ?? prev.hostedInvoiceUrl,
                }
              : prev
          ));
        }
        const nowPending = shouldPollPendingBilling(nextSub, null);
        if (wasPendingBillingRef.current && !nowPending && nextSub?.status === 'active') {
          emitBillingUpdated();
        }
        wasPendingBillingRef.current = nowPending;
        const offer = (data?.pendingContractOffer as PendingContractOffer | null) ?? null;
        setPendingOffer(offer);
        if (data?.contractAccepted === true) setContractAccepted(true);
        setLoadError('');
        setErrorMsg(current => current === 'Não foi possível atualizar os dados agora. Mantendo último estado confirmado.' ? '' : current);
        hasLoadedRef.current = true;
        return true;
      } else if (!hasLoadedRef.current) {
        setLoadError('Não foi possível consultar os dados da assinatura no momento.');
      } else if (!options?.silent) {
        setErrorMsg('Não foi possível atualizar os dados agora. Mantendo último estado confirmado.');
      }
    } catch {
      if (seq !== loadSeqRef.current || controller.signal.aborted) return false;
      if (!hasLoadedRef.current) {
        setLoadError('Não foi possível consultar os dados da assinatura no momento.');
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setInitialLoading(false);
        setRefreshing(false);
      }
    }
    return false;
  }, [token, emitBillingUpdated, loadPolicy]);

  // Nunca criar cobrança automaticamente ao montar a aba.
  useEffect(() => {
    hasLoadedRef.current = false;
    realignmentStatusRef.current = null;
    setSubscription(null);
    setPendingOffer(null);
    setContractAccepted(false);
    setAccessPolicy(null);
    setPolicyUnavailable(false);
    void loadSubscription();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void loadSubscription({ background: true });
      }
    };
    const handleBillingUpdated = () => {
      if (selfDispatchRef.current) return;
      void loadSubscription({ background: true });
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('koma:billing-updated', handleBillingUpdated);
    return () => {
      loadSeqRef.current += 1;
      policyAbortRef.current?.abort();
      policyAbortRef.current = null;
      loadAbortRef.current?.abort();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('koma:billing-updated', handleBillingUpdated);
    };
  }, [loadSubscription]);

  // Activation is performed by an administrator in another session. Poll only
  // while a published notice is still waiting, without counting a display.
  useEffect(() => {
    if (!token) return;
    let active = true;
    let timer: number | undefined;
    let current: AbortController | null = null;
    let retryDelay = 30000;
    const retry = () => {
      if (!active) return;
      timer = window.setTimeout(check, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 120000);
    };
    const check = async () => {
      if (!active) return;
      if (document.hidden) { timer = window.setTimeout(check, 30000); return; }
      current = new AbortController();
      try {
        const response = await fetch(`${API_BASE_URL}/api/subscription/cycle-realignment/notice`, {
          headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: current.signal,
        });
        if (!active) return;
        if (!response.ok) {
          if (response.status !== 401 && response.status !== 403) retry();
          return;
        }
        const body = await response.json() as { notice?: {activated_at?: string | null} | null };
        if (!active || !body.notice) return;
        if (body.notice.activated_at) {
          if (!await loadSubscription({ background: true })) retry();
          else if (realignmentStatusRef.current === 'pending_emission' || realignmentStatusRef.current === 'authorized_pending_emission') {
            retryDelay=30000;
            timer=window.setTimeout(check,30000);
          }
        } else {
          retryDelay = 30000;
          timer = window.setTimeout(check, 30000);
        }
      } catch {
        if (active && !current?.signal.aborted) retry();
      }
    };
    void check();
    return () => { active = false; current?.abort(); window.clearTimeout(timer); };
  }, [token, loadSubscription]);

  const requiresAcceptance = pendingOffer?.required === true;
  const shouldPollPending = Boolean(token && (requiresAcceptance || shouldPollPendingBilling(subscription, charge)));

  useEffect(() => {
    if (!token || !shouldPollPending) return;
    let active = true;
    let pollController: AbortController | null = null;
    const pollStatus = async () => {
      if (!active || document.hidden || pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      pollController?.abort();
      pollController = new AbortController();
      try {
        if (requiresAcceptance) {
          // An open contract may be accepted from another session. Only read the
          // account here; do not create or reconcile a payment before acceptance.
          await loadSubscription({ background: true, silent: true });
          return;
        }
        const invoiceParam = charge ? charge.invoiceId : subscription?.currentInvoice?.status === 'open' ? subscription.currentInvoice.id : undefined;
        const shouldCheckAsaasStatus = Boolean(
          invoiceParam && (subscription?.provider === 'asaas' || subscription?.currentInvoice?.provider === 'asaas' || charge?.invoiceId),
        );
        if (shouldCheckAsaasStatus) {
          const query = `?invoice_id=${encodeURIComponent(invoiceParam!)}`;
          const response = await fetch(`${API_BASE_URL}/api/subscription/asaas/status${query}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: pollController.signal,
          });
          if (response.ok && active && !pollController.signal.aborted) {
            const data = await response.json().catch(() => null);
            if (data?.status === 'approved' && active) {
              setCharge(prev => (prev ? { ...prev, ...data, status: 'approved' } : prev));
              setNotice('Pagamento confirmado pelo Asaas.');
              await loadSubscription({ background: true, silent: true });
              emitBillingUpdated();
              return;
            }
            if (data?.paymentId && data?.status && data.status !== 'verifying' && active) {
              setCharge(prev => (prev ? { ...prev, ...data } : data));
            }
          }
        }
        if (active && !pollController.signal.aborted) {
          await loadSubscription({ background: true, silent: true });
        }
      } catch {
        /* ignore transient polling errors */
      } finally {
        pollInFlightRef.current = false;
      }
    };
    const timer = window.setInterval(() => {
      void pollStatus();
    }, PENDING_BILLING_POLL_INTERVAL_MS);
    return () => {
      active = false;
      pollInFlightRef.current = false;
      pollController?.abort();
      window.clearInterval(timer);
    };
  }, [
    token,
    shouldPollPending,
    requiresAcceptance,
    charge?.invoiceId,
    subscription?.provider,
    subscription?.currentInvoice?.id,
    subscription?.currentInvoice?.provider,
    loadSubscription,
    emitBillingUpdated,
  ]);

  const requestCharge = async (allowEarly = true) => {
    if (!token || chargeInFlightRef.current) return;
    chargeInFlightRef.current = true;
    setChargeBusy(true);
    setErrorMsg('');
    setNotice('');
    try {
      const useAsaas = subscription?.provider === 'asaas';
      const endpoint = useAsaas ? '/api/subscription/asaas/charge' : '/api/subscription/pix';
      const init: RequestInit = useAsaas
        ? {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              billing_type: 'PIX',
              allow_early: allowEarly,
              ...(cpfCnpj.trim() ? { payer_cpf_cnpj: cpfCnpj.trim() } : {}),
            }),
          }
        : {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
          };

      const response = await fetch(`${API_BASE_URL}${endpoint}`, init);
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(typeof data?.detail === 'string' ? data.detail : 'Não foi possível obter a cobrança.');
      }
      setCharge(data);
      if (data?.status === 'approved') {
        setNotice('Pagamento confirmado pelo provedor. Seu período contratado já foi atualizado.');
        await loadSubscription({ background: true });
        emitBillingUpdated();
      } else if (data?.temporaryReleaseUntil) {
        emitBillingUpdated();
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Não foi possível obter a cobrança.');
    } finally {
      chargeInFlightRef.current = false;
      setChargeBusy(false);
    }
  };

  const verifyPaymentStatus = async () => {
    if (!token || statusInFlightRef.current) return;
    statusInFlightRef.current = true;
    setStatusBusy(true);
    setErrorMsg('');
    try {
      const invoiceParam = charge ? charge.invoiceId : subscription?.currentInvoice?.status === 'open' ? subscription.currentInvoice.id : undefined;
      if (charge && !invoiceParam) throw new Error('Não foi possível identificar esta cobrança. Atualize os dados antes de conferir.');
      const query = invoiceParam ? `?invoice_id=${encodeURIComponent(invoiceParam)}` : '';
      const response = await fetch(`${API_BASE_URL}/api/subscription/asaas/status${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(typeof data?.detail === 'string' ? data.detail : 'Não foi possível consultar o status agora.');
      }
      if (data?.status === 'approved') {
        setCharge(prev => (prev ? { ...prev, ...data, status: 'approved' } : data));
        setNotice('Pagamento confirmado pelo Asaas.');
        await loadSubscription({ background: true });
        emitBillingUpdated();
      } else if (data?.paymentId && data?.status && data.status !== 'verifying') {
        setCharge(prev => (prev ? { ...prev, ...data } : data));
        setNotice('Cobrança localizada no provedor. Confira o Pix abaixo.');
        await loadSubscription({ background: true, silent: true });
      } else if (data?.status === 'verifying') {
        setCharge(prev => (prev ? { ...prev, ...data } : data));
        setNotice('Verificando cobrança no provedor. Aguarde a confirmação.');
      } else {
        setNotice('Pagamento ainda não compensado no provedor. Assim que o webhook ou a consulta confirmar, o acesso será atualizado.');
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Erro ao consultar confirmação.');
    } finally {
      statusInFlightRef.current = false;
      setStatusBusy(false);
    }
  };

  const copyPix = async () => {
    if (!charge?.qrCode) return;
    try {
      await navigator.clipboard.writeText(charge.qrCode);
      setPixCopied(true);
      window.setTimeout(() => setPixCopied(false), 1500);
    } catch {
      setNotice('Não foi possível copiar automaticamente. Selecione o código Pix e copie manualmente.');
    }
  };

  const cancel = async () => {
    if (!token || cancelInFlightRef.current) return;
    cancelInFlightRef.current = true;
    setBusy(true);
    setErrorMsg('');
    try {
      const response = await fetch(`${API_BASE_URL}/api/subscription/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(typeof data.detail === 'string' ? data.detail : 'Não foi possível cancelar. Tente novamente.');
      }
      setSubscription(previous => (previous ? { ...previous, status: 'canceled', canCancel: false } : null));
      setCharge(null);
      setConfirm(false);
      setNotice(data.message);
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Não foi possível cancelar.');
    } finally {
      cancelInFlightRef.current = false;
      setBusy(false);
    }
  };

  if (initialLoading && !subscription && !pendingOffer) {
    return <SubscriptionLoading review={offerOpen} />;
  }

  if (!subscription && !pendingOffer && !contractAccepted) {
    if (loadError) {
      return (
        <section
          data-testid="subscription-control-unavailable"
          role="alert"
          className="my-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-koma-border bg-koma-panel p-5 text-xs text-koma-foreground"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void loadSubscription()}
            className="min-h-10 rounded-xl border border-koma-border bg-koma-raised px-3 text-xs font-semibold cursor-pointer"
          >
            Tentar novamente
          </button>
        </section>
      );
    }
    return null;
  }

  const setupPending = Boolean(subscription?.trialStartsAfterSetup);
  const acceptanceTrialPending = Boolean(subscription?.trialMaterializationPending && subscription?.trialAnchorEndsAt);
  const isAnnual = ['annual', 'anual'].includes(String(subscription?.billingCycle || pendingOffer?.billingCycle || '').toLowerCase());
  const isPix = (subscription?.paymentMethodType || 'pix') === 'pix';
  const isAnnualPix = isPix && isAnnual;
  const pixPeriodLabel = isAnnualPix ? 'anuidade' : 'mensalidade';
  const isCanceled = subscription?.status === 'canceled';
  const isRestricted = Boolean(accessPolicy?.delinquency?.restricted);
  const reviewing = offerOpen && pendingOffer?.required && pendingOffer.canAccept;
  const currentInv = subscription?.currentInvoice;
  const realignment = subscription?.cycleRealignment;
  const hostedUrl = charge?.hostedInvoiceUrl || charge?.ticketUrl || currentInv?.hostedInvoiceUrl;
  const primaryAction = resolveSubscriptionPrimaryAction(subscription, charge, isRestricted);
  const isVerifyingCharge = Boolean(
    charge?.status === 'verifying'
    || currentInv?.operatorStatus === 'verificando'
    || currentInv?.providerStatus === 'UNCERTAIN'
    || currentInv?.providerStatus === 'CREATING',
  );

  return (
    <section
      data-testid="subscription-control-panel"
      className="my-4 rounded-2xl border border-koma-border bg-koma-panel p-5 text-sm text-koma-foreground space-y-4"
    >
      {contractAccepted && (
        <p role="status" className="flex items-center gap-2 rounded-xl border border-koma-border bg-koma-page px-3 py-2 text-xs font-semibold">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Termos aceitos</span>
        </p>
      )}
      {pendingOffer?.required && !contractAccepted && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3" data-testid="pending-contract-offer-card">
          <div className="flex min-h-32 flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <FileText className="h-4 w-4 text-amber-500" />
                <strong className="text-sm">
                  {pendingOffer.trialEnded ? 'Regularize sua assinatura' : 'Seu contrato está disponível.'}
                </strong>
                {pendingOffer.isFounder && (
                  <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
                    KÔMA Founders
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-koma-muted">
                {pendingOffer.trialEnded
                  ? 'Seu período gratuito terminou. Revise e aceite o contrato para continuar. '
                  : 'Revise suas condições comerciais e aceite para começar a operar. '}
                {pendingOffer.planLabel}
                {brl(pendingOffer.expectedAmount) ? ` · ${brl(pendingOffer.expectedAmount)} / ${pendingOffer.billingCycle === 'anual' ? 'ano' : 'mês'}` : ''}
                {pendingOffer.trialDays && !pendingOffer.trialEnded ? (import.meta.env?.VITE_KOMA_LEGAL_PF_381_ENABLED==='true' ? ' · Período grátis conforme calendário' : ` · ${pendingOffer.trialDays} dias grátis`) : ''}
                {pendingOffer.billingDueDay ? ` · Todo dia ${pendingOffer.billingDueDay}` : ''}
                {pendingOffer.nextDueAt ? ` · Próximo vencimento: ${brtDate(pendingOffer.nextDueAt)}` : ''}
              </p>
              {!pendingOffer.canAccept && pendingOffer.blockedReason && (
                <p className="mt-1 text-xs font-semibold text-amber-700 dark:text-amber-300">{pendingOffer.blockedReason}</p>
              )}
            </div>
            {pendingOffer.canAccept && (
              <button
                type="button"
                onClick={() => setOfferOpen(prev => !prev)}
                className="min-h-10 rounded-xl koma-btn-success px-4 text-xs font-bold uppercase tracking-wider cursor-pointer"
              >
                {offerOpen ? 'Fechar revisão' : pendingOffer.trialEnded ? 'Revisar e aceitar contrato' : 'Revisar contrato'}
              </button>
            )}
          </div>

          {offerOpen && pendingOffer.canAccept && token && (
            <FeatureErrorBoundary label="Revisão de contrato">
              <Suspense fallback={<ContractFormLoading />}>
                <PendingContractOfferForm
                  token={token}
                  pendingOffer={pendingOffer}
                  onAccepted={async message => {
                    setContractAccepted(true);
                    setOfferOpen(false);
                    setNotice(message);
                    await loadSubscription({ background: true });
                    emitBillingUpdated();
                  }}
                />
              </Suspense>
            </FeatureErrorBoundary>
          )}
        </div>
      )}

      {(reviewing || policyUnavailable || (subscription && !accessPolicy && policyLoading)) && (
        <div role="status" className="flex min-h-11 items-center justify-between gap-2 text-xs text-koma-muted">
          {policyUnavailable ? (
            <>
              <span>
                <span className="sr-only">Política de restrição de vendas indisponível no momento. </span>
                {accessPolicy ? 'Exibindo a última consulta de restrições.' : 'Não foi possível verificar restrições.'}
              </span>
              <button type="button" disabled={policyLoading} onClick={() => void loadPolicy()}
                aria-label="Tentar consultar a política novamente"
                className="min-h-11 shrink-0 rounded-xl border border-koma-border bg-koma-raised px-3 font-semibold text-koma-foreground disabled:opacity-50">
                {policyLoading ? 'Consultando…' : 'Tentar novamente'}
              </button>
            </>
          ) : !accessPolicy ? (
            <span data-testid="subscription-policy-loading">Consultando restrições de venda…</span>
          ) : (
            <span>{isRestricted ? 'Há restrições para novas vendas.' : 'Sem bloqueio de vendas por atraso.'}</span>
          )}
        </div>
      )}

      {subscription && (<>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-serif text-base font-bold">Sua assinatura e cobranças</h3>
            {refreshing && (
              <span className="inline-flex items-center gap-1 rounded-full border border-koma-border bg-koma-page px-2 py-0.5 text-[10px] font-semibold text-koma-muted" role="status">
                <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
                Atualizando…
              </span>
            )}
            {subscription.isFounder && (
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                KÔMA Founders
              </span>
            )}
            {subscription.status === 'trialing'
              && subscription.trialEndsAt
              && !pendingOffer?.trialEnded
              && new Date(subscription.trialEndsAt).getTime() > Date.now() && (
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                {import.meta.env?.VITE_KOMA_LEGAL_PF_381_ENABLED==='true' || subscription.trialPolicy==='acceptance_anchored_v1' ? 'Período gratuito em andamento' : 'Você tem 7 dias grátis'}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-koma-muted">
            {subscription.planLabel ? `${subscription.planLabel} · ` : ''}
            {brl(subscription.expectedAmount) ? `${brl(subscription.expectedAmount)} / ${isAnnual ? 'ano' : 'mês'}${realignment && !isCanceled ? '' : ' · '}` : ''}
            {isCanceled
              ? 'Renovação cancelada.'
              : setupPending
                ? acceptanceTrialPending ? `Período grátis contado desde o primeiro aceite comercial, até ${brtDateTime(subscription.trialAnchorEndsAt)}. Aguardando liberação operacional, sem reiniciar a contagem.` : 'Aguardando implantação. Confira o calendário aplicável ao contrato.'
                : subscription.paidUntil
                  ? realignment ? '' : `Período vigente até ${brtDate(subscription.paidUntil)}.`
                  : ''}
            {!realignment && subscription.graceUntil && subscription.status === 'past_due'
              ? ` Tolerância até ${brtDate(subscription.graceUntil)}.`
              : ''}
          </p>
        </div>

        {!requiresAcceptance && !isCanceled && !setupPending && !subscription.priceConflict && (!accessPolicy && policyLoading ? (
          <div className="min-h-11 w-48 rounded-xl bg-koma-raised" aria-hidden="true" />
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {primaryAction.kind === 'pay_or_view' ? (
              <button
                type="button"
                disabled={chargeBusy || isVerifyingCharge}
                onClick={() => void requestCharge(true)}
                data-testid="subscription-pay-or-view-btn"
                className="min-h-11 rounded-xl koma-btn-success px-4 text-xs font-bold uppercase tracking-wider cursor-pointer disabled:opacity-50"
              >
                {chargeBusy ? 'Gerando cobrança…' : isVerifyingCharge ? 'Verificando cobrança' : 'Ver ou pagar cobrança'}
              </button>
            ) : primaryAction.kind === 'view_receipt' ? (
              <a
                href={primaryAction.url}
                target="_blank"
                rel="noreferrer"
                data-testid="subscription-view-receipt"
                className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300"
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                Ver comprovante
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            ) : (
              <span
                role="status"
                data-testid="subscription-next-billing-info"
                className={`min-h-11 inline-flex items-center gap-1.5 rounded-xl border px-4 text-xs font-semibold ${realignment && realignment.status !== 'paid' ? 'border-koma-border bg-koma-raised text-koma-foreground' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'}`}
              >
                {(!realignment || realignment.status === 'paid') && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                {primaryAction.nextDateLabel}
              </span>
            )}
            {primaryAction.kind === 'pay_or_view' && (charge?.invoiceId || currentInv?.provider === 'asaas') && currentInv?.status !== 'paid' && (
              <button
                type="button"
                disabled={statusBusy}
                onClick={() => void verifyPaymentStatus()}
                className="min-h-11 inline-flex items-center gap-1.5 rounded-xl border border-koma-border bg-koma-raised px-3 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${statusBusy ? 'animate-spin' : ''}`} />
                Verificar confirmação
              </button>
            )}
          </div>
        ))}
      </div>

      {realignment && realignment.status !== 'paid' && (
        <section data-testid="subscription-realignment-open" className="rounded-lg border border-koma-border bg-koma-panel p-3 text-sm" aria-label="Mensalidade em aberto">
          <strong>{realignment.status === 'review' ? 'Situação da mensalidade exige conferência' : `Mensalidade ${realignment.commercialPeriod} em aberto`} · {brl(realignment.amount)}</strong>
          <p className="mt-1 text-koma-secondary">Vencimento {brtDate(realignment.dueAt)}.
            {realignment.graceUntil ? ` Tolerância até ${brtDateTime(realignment.graceUntil)}.` : ''}
            {` Próximo ciclo em ${brtDate(realignment.nextCycleDueAt)}.`}
          </p>
          {realignment.status === 'pending_emission' && <p className="mt-1 text-xs text-koma-secondary">Cobrança ainda não emitida. Aguardando autorização de emissão; o histórico de pagamento anterior permanece preservado.</p>}
          {realignment.status === 'authorized_pending_emission' && <p className="mt-1 text-xs text-koma-secondary">Emissão autorizada. Use Ver ou pagar cobrança para acessar o Pix, se ainda não estiver disponível.</p>}
        </section>
      )}

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 rounded-xl border border-koma-border bg-koma-page p-3 text-xs tabular-nums">
        <div>
          <span className="block text-koma-muted">{realignment ? "Período grátis (histórico)" : "Período grátis"}</span>
          <strong>
            {setupPending
              ? acceptanceTrialPending ? `Até ${brtDateTime(subscription.trialAnchorEndsAt)}` : 'Aguardando implantação'
              : subscription.lastFreeDay
                ? realignment && subscription.trialStartedAt ? `${brtDate(subscription.trialStartedAt)} a ${brtIsoDay(subscription.lastFreeDay)}` : `Até ${brtIsoDay(subscription.lastFreeDay)}`
                : subscription.trialEndsAt
                  ? `Até ${brtDate(subscription.trialEndsAt)}`
                  : 'Não aplicável'}
          </strong>
        </div>
        <div>
          <span className="block text-koma-muted">{realignment ? "Elegibilidade inicial (histórico)" : "Cobrança elegível a partir de"}</span>
          <strong>
            {subscription.firstChargeEligibleAt
              ? brtDate(subscription.firstChargeEligibleAt)
              : subscription.trialEndsAt
                ? brtDate(subscription.trialEndsAt)
                : acceptanceTrialPending ? brtDateTime(subscription.trialAnchorEndsAt) : 'Conforme calendário'}
          </strong>
        </div>
        <div>
          <span className="block text-koma-muted">{realignment ? 'Próximo ciclo' : 'Próximo vencimento'}</span>
          <strong>{realignment ? brtDate(realignment.nextCycleDueAt) : subscription.nextDueAt ? brtDate(subscription.nextDueAt) : subscription.paidUntil ? brtDate(subscription.paidUntil) : '—'}</strong>
        </div>
        <div>
          <span className="block text-koma-muted">Forma e tolerância</span>
          <strong>
            {isPix ? 'Pix' : String(subscription.paymentMethodType || 'Pix')} · carência {subscription.graceDays ?? 5} dia(s)
          </strong>
        </div>
      </div>

      {isPix && !isCanceled && (
        <p className="text-xs text-koma-muted">
          {isAnnualPix
            ? 'No plano anual, um único Pix no vencimento do valor anual quita os próximos 12 meses.'
            : 'No plano mensal, cada vencimento gera um novo QR Code/Pix Copia e Cola.'}
        </p>
      )}

      {currentInv && (currentInv.operatorStatus === 'divergência' || currentInv.operatorStatus === 'estorno em andamento') && (
        <div
          role={currentInv.operatorStatus === 'divergência' ? 'alert' : 'status'}
          data-testid="subscription-invoice-operator-state"
          className={`rounded-xl border p-3 text-xs ${
            currentInv.operatorStatus === 'divergência'
              ? 'border-rose-500/40 bg-rose-500/10'
              : 'border-amber-500/40 bg-amber-500/10'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="uppercase tracking-wider">{currentInv.operatorStatus}</strong>
            <span className="text-[11px] text-koma-muted">{currentInv.commercialPeriod ? `Referência comercial ${currentInv.commercialPeriod}` : `Competência ${currentInv.period}`}</span>
          </div>
          {currentInv.operatorNextStep && <p className="mt-1">{currentInv.operatorNextStep}</p>}
        </div>
      )}

      {currentInv && currentInv.status === 'open' && !charge && !realignment && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
          <span>
            <strong className="uppercase mr-1.5">{currentInv.operatorStatus || 'pendente'}</strong>
            Fatura {currentInv.commercialPeriod || currentInv.period} em aberto ({brl(currentInv.amount)})
            {(currentInv.commercialDueAt || currentInv.dueAt) ? ` com vencimento em ${brtDate(currentInv.commercialDueAt || currentInv.dueAt)}` : ''}.
            {' '}{requiresAcceptance
              ? 'Aceite os termos para continuar para o pagamento.'
              : currentInv.operatorNextStep || 'Clique em Ver ou pagar cobrança para exibir o QR Code / Pix Copia e Cola.'}
          </span>
          {!requiresAcceptance && currentInv.hostedInvoiceUrl && (
            <a href={currentInv.hostedInvoiceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold underline">
              Abrir fatura <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}

      {subscription.priceConflict && (
        <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs">
          <strong>Emissão automática pausada:</strong> {subscription.priceConflict}
        </div>
      )}

      {isRestricted && (
        <div role="status" className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs">
          <ShieldAlert className="h-4 w-4 shrink-0 text-rose-500 mt-0.5" />
          <div>
            <strong>Recursos restringidos por atraso além da carência:</strong> novas vendas, campanhas de cupons e metas estão temporariamente bloqueadas até a quitação. Pedidos já recebidos, fechamento de caixa, histórico e esta tela continuam funcionando normalmente.
          </div>
        </div>
      )}

      {currentInv && currentInv.status === 'paid' && !charge && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            <span className="uppercase">{currentInv.operatorStatus || 'pago'}</span>
            {' · '}{currentInv.commercialPeriod ? `Referência comercial ${currentInv.commercialPeriod} quitada` : 'Pagamento registrado'} ({brl(currentInv.amount)})
            {currentInv.paidAt ? ` em ${brtDate(currentInv.paidAt)}` : ''}.
            {currentInv.commercialDueAt ? ` Vencimento de referência: ${brtDate(currentInv.commercialDueAt)}.` : ''}
            {currentInv.operatorNextStep ? ` ${currentInv.operatorNextStep}` : ''}
          </span>
          {currentInv.hostedInvoiceUrl && (
            <a href={currentInv.hostedInvoiceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
              Ver comprovante <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}

      {!requiresAcceptance && subscription.provider === 'asaas' && !isCanceled && !setupPending && !charge && !subscription.hasPayerTaxId && (!realignment || primaryAction.kind === 'pay_or_view') && (
        <div className="flex flex-wrap items-end gap-2 text-xs">
          <label className="block">
            <span className="block text-koma-muted mb-1">CPF ou CNPJ do pagador (caso seja a primeira cobrança no Asaas)</span>
            <input
              type="text"
              inputMode="numeric"
              value={cpfCnpj}
              onChange={e => setCpfCnpj(e.target.value)}
              placeholder="Somente números"
              className="min-h-10 rounded-lg border border-koma-border bg-koma-page px-3 py-1.5 text-xs"
            />
          </label>
        </div>
      )}

      {!isCanceled && charge && (
        <div className="rounded-xl border border-koma-border bg-koma-page p-4 space-y-3">
          {charge.status === 'not_due' ? (
            <p className="text-xs">
              {charge.message || 'Ainda não há cobrança disponível.'}
              {charge.dueAt ? ` Próximo vencimento em ${brtDate(charge.dueAt)}.` : ''}
            </p>
          ) : charge.status === 'approved' ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-4 w-4" />
                Pagamento confirmado. Período atualizado{charge.paidUntil ? ` até ${brtDate(charge.paidUntil)}` : ''}.
              </span>
              {hostedUrl && (
                <a href={hostedUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
                  Abrir comprovante <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
          ) : charge.status === 'verifying' ? (
            <div role="status" data-testid="subscription-verifying-charge" className="flex items-center gap-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
              <RefreshCw className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
              <span>Verificando cobrança no provedor. Aguarde a confirmação antes de tentar novamente.</span>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong>Pix da {pixPeriodLabel}</strong>
                  {charge.amount && <p className="text-sm font-bold mt-0.5">{brl(charge.amount)}</p>}
                  {charge.dueAt && <p className="text-xs text-koma-muted">Vencimento: {brtDate(charge.dueAt)}. Pagamento antecipado preserva integralmente os dias grátis restantes.</p>}
                </div>
                {hostedUrl && (
                  <a
                    href={hostedUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="min-h-10 inline-flex items-center gap-1.5 rounded-lg border border-koma-border bg-koma-raised px-3 text-xs font-semibold"
                  >
                    Abrir fatura hospedada <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
              {charge.temporaryReleaseUntil && (
                <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-xs text-emerald-700 dark:text-emerald-300">
                  Liberação operacional temporária ativa até {brtDate(charge.temporaryReleaseUntil)}. A cobrança permanece pendente até a confirmação do Asaas.
                </div>
              )}
              {charge.qrCodeBase64 && (
                <img
                  src={`data:image/png;base64,${charge.qrCodeBase64}`}
                  alt="QR Code Pix da assinatura KÔMA"
                  className="h-48 w-48 rounded-lg bg-white p-2"
                />
              )}
              {charge.qrCode && (
                <div>
                  <textarea
                    readOnly
                    value={charge.qrCode}
                    aria-label="Pix Copia e Cola"
                    className="min-h-20 w-full rounded border border-koma-border bg-koma-panel p-2 text-xs font-mono"
                  />
                  <button type="button" className="mt-2 text-xs underline cursor-pointer" onClick={() => void copyPix()}>
                    {pixCopied ? 'Código Pix copiado' : 'Copiar Pix Copia e Cola'}
                  </button>
                </div>
              )}
              {charge.expiresAt && (
                <p className="text-xs text-koma-muted">Expiração do QR: {new Date(charge.expiresAt).toLocaleString('pt-BR')}.</p>
              )}
            </div>
          )}
        </div>
      )}

      {subscription.canCancel && (!confirm ? (
        <button type="button" className="text-xs underline text-koma-muted hover:text-koma-foreground cursor-pointer" onClick={() => setConfirm(true)}>
          Cancelar renovação
        </button>
      ) : (
        <div className="rounded-xl border border-koma-border bg-koma-page p-3 space-y-2 text-xs">
          <p>
            Confirme para interromper as próximas cobranças.
            {setupPending
              ? acceptanceTrialPending ? ' O período grátis já é contado desde o aceite.' : ' O calendário contratual existente permanece registrado.'
              : ' O acesso permanece até o fim do período vigente.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="rounded-lg border border-koma-border px-3 py-1.5 font-semibold cursor-pointer"
              disabled={busy}
              onClick={() => void cancel()}
            >
              {busy ? 'Cancelando…' : 'Confirmar cancelamento'}
            </button>
            <button type="button" className="px-3 py-1.5 cursor-pointer" disabled={busy} onClick={() => setConfirm(false)}>
              Manter assinatura
            </button>
          </div>
        </div>
      ))}

      </>)}
      {errorMsg && <p role="alert" className="text-xs text-rose-500">{errorMsg}</p>}
      {notice && <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">{notice}</p>}
    </section>
  );
}
