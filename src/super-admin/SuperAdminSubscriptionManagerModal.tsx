import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ExternalLink,
  FileText,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { formatCurrency } from '../config/subscriptionPlans';
import { superAdminErrorMessage, superAdminFetch } from './superAdminApi';
import { SuperAdminDialog } from './SuperAdminDialog';
import { SuperAdminCycleRealignment } from './SuperAdminCycleRealignment';

type DatePair = {
  utc: string | null;
  fortalezaDate: string | null;
};

type SubscriptionDetailResponse = {
  timezone: string;
  restaurant: {
    id: number;
    name: string;
    plan: string;
    billingMode: string;
    saasStatus: string;
  };
  payerReadiness: {
    hasEmail: boolean;
    emailPreview?: string | null;
    name: string;
    hasTaxId: boolean;
    taxIdMasked?: string | null;
  };
  contract: {
    protocol: string;
    plan: string;
    billingCycle: string;
    fixedMonthlyPrice: string;
    billingAmount: string;
    legalVersion?: string | null;
    acceptedAt: DatePair;
  } | null;
  founders: {
    cohortCode: string;
    monthlyPrice: string;
    isBeneficiary: boolean;
    usedHistoricalSlots: number;
    activeSlots: number;
    maxSlots: number;
    tenantInHistory: boolean;
  };
  resolvedPrice: {
    amount: string;
    monthlyEquivalent: string;
    billingCycle: string;
    source: string;
    planCode: string;
    planLabel: string;
    isFounder: boolean;
    contractProtocol?: string | null;
  } | null;
  pricingBreakdown?: {
    method: string;
    baseAmount: string;
    grossAmount: string;
    surchargeAmount: string;
    absorbedFee: string | null;
    effectiveFee: string | null;
    estimatedNet: string | null;
    appliedPolicy: string;
  } | null;
  origin?: 'landing' | 'administrativa';
  priceConflict?: string | null;
  operationalStates?: Array<{ key: string; label: string; tone: string }>;
  nextAction?: string | null;
  adminReleaseBanner?: string | null;
  subscription: {
    status: string;
    provider: string;
    billingCycle: string;
    paymentMethodType?: string | null;
    providerCustomerId?: string | null;
    providerSubscriptionId?: string | null;
    onboardingCompletedAt: DatePair;
    trialStartedAt: DatePair;
    trialEndsAt: DatePair;
    lastFreeDay?: string | null;
    firstChargeEligibleAt: DatePair;
    nextEmissionAt: DatePair;
    nextDueAt: DatePair;
    currentPeriodStart: DatePair;
    currentPeriodEnd: DatePair;
    billingDueDay?: number | null;
    paymentTermDays: number;
    graceDays: number;
    graceUntil: DatePair;
    delinquencyBlockEnabled?: boolean;
    delinquencyBlockAfterAt?: DatePair;
    refundedPeriodStart: DatePair;
    refundedPeriodEnd: DatePair;
    lastPaidAt?: DatePair;
  } | null;
  workerReadiness: {
    eligible: boolean;
    reason: string;
    meta?: Record<string, string>;
  };
  invoices: Array<{
    externalReference?: string | null;
    nfsePreview?: {
      provider: string | null;
      customer: string | null;
      gross: string | null;
      cycleMonth: string | null;
      issues: string[];
    } | null;
    id: string;
    period: string;
    commercialPeriod?: string | null;
    commercialDueAt?: string | null;
    status: string;
    provider?: string | null;
    providerStatus?: string | null;
    providerPaymentId?: string | null;
    canPrepareAsaas?: boolean;
    hostedInvoiceUrl?: string | null;
    paymentMethodType?: string | null;
    fees: string;
    subscriptionAmount: string;
    totalAmount: string;
    dueAt: DatePair;
    paidAt: DatePair;
    operatorStatus?: string | null;
    operatorNextStep?: string | null;
    refundState?: string | null;
    hasConflict?: boolean;
    refundedTotal?: string | null;
  }>;
  auditLogs: Array<{
    id: number;
    actor: string;
    action: string;
    reason: string;
    createdAt: DatePair;
  }>;
};

type PreviewResult = {
  mode: string;
  applied: boolean;
  canApply: boolean;
  divergences: string[];
  warnings: string[];
  after: {
    expectedAmount: string;
    dueDateChanged: boolean;
    invoiceSyncActions: Array<{
      invoiceId: string;
      providerPaymentId: string;
      oldDueDate: string;
      newDueDate: string;
    }>;
    subscription: {
      status: string;
      provider: string;
      billingCycle: string;
      paymentMethodType: string;
      lastFreeDay?: string | null;
      firstChargeEligibleAt: DatePair;
      nextEmissionAt: DatePair;
      nextDueAt: DatePair;
      graceDays: number;
    };
  };
};

type Props = {
  restaurantId: number | string;
  restaurantName?: string;
  onClose: () => void;
  onUpdated?: () => void;
};

const fmtDate = (pair?: DatePair | null, fallback = '—') => {
  if (!pair?.fortalezaDate) return fallback;
  const [y, m, d] = pair.fortalezaDate.split('-');
  return y && m && d ? `${d}/${m}/${y}` : pair.fortalezaDate;
};

const fmtIsoDay = (day?: string | null, fallback = '—') => {
  if (!day) return fallback;
  const [y, m, d] = day.split('-');
  return y && m && d ? `${d}/${m}/${y}` : day;
};

const fmtMoney = (raw?: string | number | null, allowZero = false): string => {
  if (raw == null || raw === '') return '—';
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return '—';
  if (!allowZero && parsed <= 0) return '—';
  return formatCurrency(parsed);
};

export function SuperAdminSubscriptionManagerModal({
  restaurantId,
  restaurantName,
  onClose,
  onUpdated,
}: Props) {
  const [detail, setDetail] = useState<SubscriptionDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [confirmPastDueOpen, setConfirmPastDueOpen] = useState(false);
  const [pendingDestructiveAction, setPendingDestructiveAction] = useState<
    | { kind: 'suspend' }
    | { kind: 'cancel_subscription' }
    | { kind: 'cancel_invoice'; invoiceId: string }
    | { kind: 'prepare_asaas'; invoiceId: string }
    | { kind: 'replace_asaas_subscription' }
    | null
  >(null);
  const [preservedDraftNotice, setPreservedDraftNotice] = useState(false);

  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const hasDetailRef = useRef(false);
  const actionBusyRef = useRef(false);
  const formDirtyRef = useRef(false);
  const payerDirtyRef = useRef(false);

  // Formulário controlado para pré-visualização e aplicação.
  const [plan, setPlan] = useState<'pocket' | 'pro' | 'premium'>('pocket');
  const [isFounder, setIsFounder] = useState(false);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
  const [provider, setProvider] = useState<'asaas' | 'mercado_pago' | 'manual_pix'>('asaas');
  const [paymentMethod, setPaymentMethod] = useState<'pix' | 'boleto' | 'credit_card' | 'pix_automatic' | 'hosted_invoice'>('pix');
  const [status, setStatus] = useState<'onboarding' | 'trialing' | 'active' | 'past_due' | 'suspended' | 'canceled'>('trialing');
  const [onboardingDate, setOnboardingDate] = useState('');
  const [trialStartedDate, setTrialStartedDate] = useState('');
  const [lastFreeDay, setLastFreeDay] = useState('');
  const [extendFreeDays, setExtendFreeDays] = useState('0');
  const [firstChargeEligibleDate, setFirstChargeEligibleDate] = useState('');
  const [nextDueDate, setNextDueDate] = useState('');
  const [billingDueDay, setBillingDueDay] = useState('');
  const [paymentTermDays, setPaymentTermDays] = useState('0');
  const [nextEmissionDate, setNextEmissionDate] = useState('');
  const [graceDays, setGraceDays] = useState('5');
  const [delinquencyBlockEnabled, setDelinquencyBlockEnabled] = useState(true);
  const [delinquencyBlockAfterDate, setDelinquencyBlockAfterDate] = useState('');
  const [clearDelinquencyBlockAfter, setClearDelinquencyBlockAfter] = useState(false);
  const [syncOpenInvoiceDueDate, setSyncOpenInvoiceDueDate] = useState(true);
  const [forceEarlyEmit, setForceEarlyEmit] = useState(false);
  const [allowReissueEmit, setAllowReissueEmit] = useState(false);
  const [externalPayAmount, setExternalPayAmount] = useState('');
  const [externalPayRef, setExternalPayRef] = useState('');
  const [externalPayDate, setExternalPayDate] = useState('');
  const [payerName, setPayerName] = useState('');
  const [payerEmail, setPayerEmail] = useState('');
  const [payerCpfCnpj, setPayerCpfCnpj] = useState('');
  const [reason, setReason] = useState('');

  const hydrateForm = useCallback((data: SubscriptionDetailResponse, options?: { force?: boolean; preservePayer?: boolean }) => {
    const force = Boolean(options?.force);
    if (force || !formDirtyRef.current) {
      const rawPlan = String(data.restaurant.plan || 'pocket').toLowerCase();
      setPlan(rawPlan === 'pro' || rawPlan === 'premium' ? rawPlan : 'pocket');
      setIsFounder(Boolean(data.founders.isBeneficiary));
      const sub = data.subscription;
      const rawCycle = String(sub?.billingCycle || data.contract?.billingCycle || 'monthly').toLowerCase();
      setBillingCycle(rawCycle === 'annual' || rawCycle === 'anual' ? 'annual' : 'monthly');
      const rawProv = String(sub?.provider || 'asaas').toLowerCase();
      setProvider(rawProv === 'mercado_pago' || rawProv === 'manual_pix' ? rawProv : 'asaas');
      const rawMethod = String(sub?.paymentMethodType || 'pix').toLowerCase();
      setPaymentMethod(
        rawMethod === 'boleto' || rawMethod === 'credit_card' || rawMethod === 'pix_automatic' || rawMethod === 'hosted_invoice'
          ? rawMethod
          : 'pix',
      );
      const rawStatus = String(sub?.status || 'trialing').toLowerCase();
      setStatus(
        rawStatus === 'onboarding' || rawStatus === 'active' || rawStatus === 'past_due' || rawStatus === 'suspended' || rawStatus === 'canceled'
          ? rawStatus
          : 'trialing',
      );
      setOnboardingDate(sub?.onboardingCompletedAt?.fortalezaDate || '');
      setTrialStartedDate(sub?.trialStartedAt?.fortalezaDate || '');
      setLastFreeDay(sub?.lastFreeDay || '');
      setExtendFreeDays('0');
      setFirstChargeEligibleDate(sub?.firstChargeEligibleAt?.fortalezaDate || '');
      setNextDueDate(sub?.nextDueAt?.fortalezaDate || '');
      setBillingDueDay(sub?.billingDueDay != null ? String(sub.billingDueDay) : '');
      setPaymentTermDays(String(sub?.paymentTermDays ?? 0));
      setNextEmissionDate(sub?.nextEmissionAt?.fortalezaDate || '');
      setGraceDays(String(sub?.graceDays ?? 5));
      setDelinquencyBlockEnabled(sub?.delinquencyBlockEnabled !== false);
      setDelinquencyBlockAfterDate(sub?.delinquencyBlockAfterAt?.fortalezaDate || '');
      setClearDelinquencyBlockAfter(false);
      setExternalPayAmount(data.resolvedPrice?.amount || '');
      setPreview(null);
      formDirtyRef.current = false;
      setPreservedDraftNotice(false);
    } else {
      setPreservedDraftNotice(true);
    }

    if (force || (!options?.preservePayer && !payerDirtyRef.current)) {
      setPayerName(data.payerReadiness?.name || data.restaurant.name || '');
      setPayerEmail(data.payerReadiness?.emailPreview || '');
      setPayerCpfCnpj('');
      payerDirtyRef.current = false;
    }
  }, []);

  const loadDetail = useCallback(async (options?: { background?: boolean; forceHydrate?: boolean }) => {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const seq = ++loadSeqRef.current;

    if (hasDetailRef.current || options?.background) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    if (!options?.background) setError('');

    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/subscription`,
        { signal: controller.signal },
      );
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      const data = await res.json().catch(() => null);
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      if (!res.ok || !data) throw new Error(data?.detail || 'Falha ao carregar dados da assinatura.');
      hasDetailRef.current = true;
      setDetail(data);
      setError('');
      hydrateForm(data, { force: options?.forceHydrate });
    } catch (err) {
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setError(superAdminErrorMessage(err));
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [hydrateForm, restaurantId]);

  useEffect(() => {
    loadAbortRef.current?.abort();
    loadSeqRef.current += 1;
    hasDetailRef.current = false;
    formDirtyRef.current = false;
    payerDirtyRef.current = false;
    setDetail(null);
    setPreview(null);
    setError('');
    setFeedback('');
    setPreservedDraftNotice(false);
    void loadDetail({ forceHydrate: true });

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !actionBusyRef.current) {
        void loadDetail({ background: true });
      }
    };
    const handleCentralSync = (event: Event) => {
      if (actionBusyRef.current) return;
      const detail = (event as CustomEvent<{ scopes?: string[]; scope?: string }>).detail;
      const scopes = Array.isArray(detail?.scopes) ? detail.scopes : detail?.scope ? [detail.scope] : ['all'];
      if (scopes.some(s => s === 'all' || s === 'billing' || s === 'tenants')) {
        void loadDetail({ background: true });
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('koma:super-admin-sync', handleCentralSync);
    return () => {
      loadSeqRef.current += 1;
      loadAbortRef.current?.abort();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('koma:super-admin-sync', handleCentralSync);
    };
  }, [loadDetail]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const buildPayload = () => ({
    plan,
    is_founder: isFounder,
    billing_cycle: billingCycle,
    provider,
    payment_method_type: paymentMethod,
    status,
    onboarding_completed_date: onboardingDate || null,
    trial_started_date: trialStartedDate || null,
    last_free_day: lastFreeDay || null,
    extend_free_days: Number(extendFreeDays) || 0,
    first_charge_eligible_date: firstChargeEligibleDate || null,
    next_due_date: nextDueDate || null,
    billing_due_day: billingDueDay ? Number(billingDueDay) : null,
    payment_term_days: Number(paymentTermDays) || 0,
    next_emission_date: nextEmissionDate || null,
    grace_days: Number(graceDays) || 0,
    delinquency_block_enabled: delinquencyBlockEnabled,
    delinquency_block_after_date: clearDelinquencyBlockAfter ? null : (delinquencyBlockAfterDate || null),
    clear_delinquency_block_after: clearDelinquencyBlockAfter,
    sync_open_invoice_due_date: syncOpenInvoiceDueDate,
    reason: reason.trim(),
  });

  const invalidatePreview = () => {
    formDirtyRef.current = true;
    setPreview(null);
  };

  const runPreview = async () => {
    if (actionBusyRef.current) return;
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/subscription/preview`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildPayload()),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.detail || 'Falha ao pré-visualizar impacto.');
      setPreview(data);
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const applyConfig = async () => {
    if (actionBusyRef.current) return;
    if (!preview) {
      setError('Execute a pré-visualização antes de aplicar alterações.');
      return;
    }
    if (reason.trim().length < 5) {
      setError('Informe um motivo auditável com pelo menos 5 caracteres.');
      return;
    }
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/subscription`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildPayload()),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) throw new Error(data?.detail || 'Não foi possível salvar a assinatura.');
      formDirtyRef.current = false;
      if (data.detail) {
        setDetail(data.detail);
        hydrateForm(data.detail, { force: true });
      } else {
        await loadDetail({ forceHydrate: true });
      }
      setReason('');
      setFeedback('Assinatura atualizada e registrada na auditoria.');
      onUpdated?.();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const emitInvoice = async () => {
    if (actionBusyRef.current) return;
    if (reason.trim().length < 5) {
      setError('Informe um motivo auditável (mín. 5 caracteres) para emitir cobrança.');
      return;
    }
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/subscription/emit-invoice`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            force_early: forceEarlyEmit,
            allow_reissue: allowReissueEmit,
            reason: reason.trim(),
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Falha ao emitir cobrança elegível.');
      setFeedback(`Cobrança processada (${data?.status || 'emitida'}).`);
      setReason('');
      await loadDetail({ background: true });
      onUpdated?.();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const prepareAsaasInvoice = async (invoiceId: string) => {
    if (actionBusyRef.current) return;
    if (reason.trim().length < 5) {
      setError('Informe no campo Motivo como verificou que a fatura não foi paga.');
      return;
    }
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/invoices/${encodeURIComponent(invoiceId)}/prepare-asaas`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: reason.trim(), external_unpaid_verified: true }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Não foi possível preparar a fatura para o Asaas.');
      setFeedback('Fatura preparada para o Asaas. Nenhuma cobrança foi emitida e o acesso não mudou.');
      setReason('');
      await loadDetail({ background: true });
      onUpdated?.();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const cancelInvoice = async (invoiceId: string) => {
    if (actionBusyRef.current) return;
    if (reason.trim().length < 5) {
      setError('Preencha o campo de motivo (mín. 5 caracteres) antes de cancelar a fatura.');
      return;
    }
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/invoices/${encodeURIComponent(invoiceId)}/cancel`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: reason.trim() }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Não foi possível cancelar a fatura.');
      setFeedback(
        data?.providerDeleted
          ? `Fatura ${invoiceId} cancelada e removida no Asaas.`
          : `Fatura ${invoiceId} cancelada localmente.`,
      );
      setReason('');
      await loadDetail({ background: true });
      onUpdated?.();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const reconcileInvoice = async (invoiceId: string) => {
    if (actionBusyRef.current) return;
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/invoices/${encodeURIComponent(String(restaurantId))}/${encodeURIComponent(invoiceId)}/reconcile`,
        { method: 'POST' },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Falha ao conciliar cobrança.');
      setFeedback(`Conciliação concluída (${data?.status || 'ok'}).`);
      await loadDetail({ background: true });
      onUpdated?.();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const transitionLifecycle = async (action: 'suspend' | 'reactivate' | 'mark_past_due' | 'cancel') => {
    if (actionBusyRef.current) return;
    if (reason.trim().length < 5) {
      setError('Informe um motivo auditável (mín. 5 caracteres) para alterar o ciclo de vida.');
      return;
    }
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/subscription/lifecycle`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            grace_days: Number(graceDays) || 5,
            reason: reason.trim(),
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Falha ao atualizar ciclo de vida.');
      formDirtyRef.current = false;
      if (data?.detail) {
        setDetail(data.detail);
        hydrateForm(data.detail, { force: true });
      } else {
        await loadDetail({ forceHydrate: true });
      }
      setReason('');
      setFeedback(`Ação '${action}' aplicada com trilha de auditoria.`);
      onUpdated?.();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const confirmExternalPayment = async () => {
    if (actionBusyRef.current) return;
    if (reason.trim().length < 5) {
      setError('Informe um motivo auditável (mín. 5 caracteres) para registrar recebimento externo.');
      return;
    }
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const parsedAmount = externalPayAmount.trim() ? externalPayAmount.trim().replace(',', '.') : null;
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/subscription/confirm-external-payment`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: parsedAmount,
            payment_reference: externalPayRef.trim(),
            paid_date: externalPayDate || null,
            reason: reason.trim(),
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Não foi possível registrar o recebimento externo.');
      if (data?.detail) {
        setDetail(data.detail);
        hydrateForm(data.detail);
      } else {
        await loadDetail({ background: true });
      }
      setExternalPayRef('');
      setExternalPayDate('');
      setReason('');
      setFeedback('Recebimento externo confirmado e ciclo avançado preservando o vencimento âncora.');
      onUpdated?.();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const savePayer = async () => {
    if (actionBusyRef.current) return;
    const effectiveReason = reason.trim().length >= 5 ? reason.trim() : 'Atualização de pagador para cobrança Asaas via Central';
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/payer`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            payer_name: payerName.trim(),
            payer_email: payerEmail.trim(),
            payer_cpf_cnpj: payerCpfCnpj.trim() ? payerCpfCnpj.trim() : null,
            reason: effectiveReason,
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Não foi possível salvar os dados do pagador.');
      payerDirtyRef.current = false;
      if (data?.detail) {
        setDetail(data.detail);
        hydrateForm(data.detail);
      } else {
        await loadDetail({ background: true });
      }
      setFeedback('Dados do pagador atualizados com criptografia e auditoria.');
      onUpdated?.();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const pullFromAsaas = async () => {
    if (actionBusyRef.current) return;
    const effectiveReason = reason.trim().length >= 5
      ? reason.trim()
      : 'Sincronização bidirecional Asaas -> SuperAdmin';
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/subscription/pull-asaas`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reason: effectiveReason,
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Falha ao puxar estado do Asaas.');
      if (data?.detail) {
        setDetail(data.detail);
        hydrateForm(data.detail);
      } else {
        await loadDetail({ background: true });
      }
      setFeedback(
        data?.foundSubscription
          ? `Assinatura puxada do Asaas (${data?.providerSubscriptionId || 'inativa'}) com sucesso.`
          : `Cliente puxado do Asaas (${data?.providerCustomerId || 'vinculado'}).`,
      );
      onUpdated?.();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const syncAsaas = async (createRecurring: boolean, replaceExisting = false) => {
    if (actionBusyRef.current) return;
    if (createRecurring && !replaceExisting && detail?.subscription?.providerSubscriptionId) return;
    const effectiveReason = reason.trim().length >= 5
      ? reason.trim()
      : createRecurring
        ? replaceExisting
          ? 'Atualização/substituição de assinatura recorrente Asaas via Central'
          : 'Criação/sincronização de assinatura recorrente Asaas via Central'
        : 'Sincronização de cliente Asaas via Central';
    actionBusyRef.current = true;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/restaurants/${encodeURIComponent(String(restaurantId))}/subscription/sync-asaas`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            create_recurring_subscription: createRecurring,
            replace_existing_subscription: replaceExisting,
            reason: effectiveReason,
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Falha ao sincronizar com o Asaas.');
      if (data?.detail) {
        setDetail(data.detail);
        hydrateForm(data.detail);
      } else {
        await loadDetail({ background: true });
      }
      setFeedback(
        createRecurring
          ? `Asaas sincronizado: cliente ${data?.providerCustomerId || 'OK'} · assinatura ${data?.providerSubscriptionId || 'OK'}.`
          : `Cliente Asaas sincronizado (${data?.providerCustomerId || 'OK'}).`,
      );
      onUpdated?.();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      actionBusyRef.current = false;
      setBusy(false);
    }
  };

  const sub = detail?.subscription;

  return (
    <SuperAdminDialog
      title={`Assinatura #${restaurantId} · ${detail?.restaurant.name || restaurantName || 'Restaurante'}`}
      subtitle="Gestão Financeira · Fuso America/Fortaleza"
      onClose={onClose}
      busy={busy}
      size="xl"
      closeLabel="Fechar gerenciador de assinatura"
      testId="super-admin-subscription-manager-modal"
      headerExtra={(
        <button
          type="button"
          disabled={loading || refreshing || busy}
          onClick={() => void loadDetail({ background: Boolean(detail) })}
          className="sa-btn-secondary min-h-10 px-3 text-xs"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading || refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          {refreshing ? 'Atualizando…' : 'Recarregar'}
        </button>
      )}
    >
      <div className="space-y-5 text-koma-foreground">

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-500">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        {preservedDraftNotice && detail && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
            <span>Alterações não salvas foram preservadas durante a atualização.</span>
            <button
              type="button"
              onClick={() => hydrateForm(detail, { force: true })}
              className="rounded-lg border border-amber-500/40 px-2.5 py-1 text-[11px] font-semibold hover:bg-amber-500/15 cursor-pointer"
            >
              Descartar rascunho e sincronizar
            </button>
          </div>
        )}
        {feedback && (
          <div role="status" className="flex items-start gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-600 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{feedback}</span>
          </div>
        )}

        {loading && !detail ? (
          <div role="status" className="py-10 text-center text-xs text-koma-muted">Carregando estado da assinatura…</div>
        ) : !detail ? (
          <div role="status" className="flex flex-col items-center gap-3 py-10 text-center text-xs text-koma-muted">
            <span>Dados da assinatura indisponíveis no momento.</span>
            <button
              type="button"
              onClick={() => void loadDetail({ forceHydrate: true })}
              className="sa-btn-secondary min-h-9 px-3 text-xs"
            >
              Tentar novamente
            </button>
          </div>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
              <div className="rounded-xl border border-koma-border bg-koma-page p-3">
                <span className="block text-koma-muted">Condição Comercial</span>
                <strong className="mt-1 block text-sm tabular-nums">
                  {detail.resolvedPrice && fmtMoney(detail.resolvedPrice.amount) !== '—'
                    ? `${detail.resolvedPrice.planLabel} · ${fmtMoney(detail.resolvedPrice.amount)}`
                    : `${detail.restaurant.plan.toUpperCase()} (sem preço resolvido)`}
                </strong>
                <span className="mt-0.5 block text-[11px] text-koma-muted">
                  Modo: {detail.restaurant.billingMode} · SaaS: {detail.restaurant.saasStatus} · Origem: {detail.origin === 'landing' ? 'Landing' : 'Administrativa'}
                </span>
              </div>
              <div className="rounded-xl border border-koma-border bg-koma-page p-3">
                <span className="block text-koma-muted">Contrato Vinculado</span>
                <strong className="mt-1 block font-mono text-xs">
                  {detail.contract ? detail.contract.protocol : 'Sem aceite vinculado'}
                </strong>
                <span className="mt-0.5 block text-[11px] text-koma-muted">
                  {detail.contract
                    ? `${detail.contract.billingCycle} · ${fmtMoney(detail.contract.billingAmount)}`
                    : 'Emissão Asaas bloqueada sem contrato'}
                </span>
              </div>
              <div className="rounded-xl border border-koma-border bg-koma-page p-3">
                <span className="block text-koma-muted">Founders (Histórico)</span>
                <strong className="mt-1 block text-sm tabular-nums">
                  {detail.founders.isBeneficiary ? 'Beneficiário ativo' : 'Padrão'} · {detail.founders.usedHistoricalSlots}/{detail.founders.maxSlots} vagas
                </strong>
                <span className="mt-0.5 block text-[11px] text-koma-muted">
                  Ativos: {detail.founders.activeSlots} · Mensalidade {fmtMoney(detail.founders.monthlyPrice)}
                </span>
              </div>
              <div className="rounded-xl border border-koma-border bg-koma-page p-3">
                <span className="block text-koma-muted">Worker Automático</span>
                <strong className="mt-1 block text-sm">
                  {detail.workerReadiness?.eligible ? 'Elegível agora' : 'Aguardando / Bloqueado'}
                </strong>
                <span className="mt-0.5 block text-[11px] text-koma-muted break-all">
                  {detail.workerReadiness?.reason || 'Não informado'}
                </span>
              </div>
            </div>

            {String(detail.restaurant.id)===String(restaurantId) && <SuperAdminCycleRealignment
              key={detail.restaurant.id}
              restaurantId={detail.restaurant.id}
              invoices={detail.invoices}
              disabled={busy||refreshing}
              onChanged={()=>{void loadDetail({background:true});onUpdated?.();}}
            />}

            {detail.operationalStates && detail.operationalStates.length > 0 && (
              <div className="rounded-xl border border-koma-border bg-koma-page p-3 space-y-2 text-xs">
                <div className="flex flex-wrap gap-1.5">
                  {detail.operationalStates.map(st => (
                    <span
                      key={`${st.key}-${st.label}`}
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                        st.tone === 'emerald'
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                          : st.tone === 'rose'
                            ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-300'
                            : st.tone === 'amber'
                              ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                              : 'border-koma-border bg-koma-card text-koma-muted'
                      }`}
                    >
                      {st.label}
                    </span>
                  ))}
                </div>
                {detail.adminReleaseBanner && (
                  <p role="status" className="font-semibold text-amber-700 dark:text-amber-300">
                    {detail.adminReleaseBanner}
                  </p>
                )}
                {detail.nextAction && (
                  <p className="text-koma-muted">
                    <strong>Próxima ação:</strong> {detail.nextAction}
                  </p>
                )}
              </div>
            )}

            {detail.pricingBreakdown && (
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 rounded-xl border border-koma-border bg-koma-page p-3 text-xs">
                <div>
                  <span className="block text-[11px] text-koma-muted">Valor-base</span>
                  <strong className="tabular-nums">{formatCurrency(Number(detail.pricingBreakdown.baseAmount))}</strong>
                </div>
                <div>
                  <span className="block text-[11px] text-koma-muted">Valor bruto</span>
                  <strong className="tabular-nums">{formatCurrency(Number(detail.pricingBreakdown.grossAmount))}</strong>
                </div>
                <div>
                  <span className="block text-[11px] text-koma-muted">Acréscimo</span>
                  <strong className="tabular-nums">{formatCurrency(Number(detail.pricingBreakdown.surchargeAmount))}</strong>
                </div>
                <div>
                  <span className="block text-[11px] text-koma-muted">Tarifa absorvida</span>
                  <strong className="tabular-nums">{detail.pricingBreakdown.absorbedFee !== null ? formatCurrency(Number(detail.pricingBreakdown.absorbedFee)) : '—'}</strong>
                </div>
                <div>
                  <span className="block text-[11px] text-koma-muted">Tarifa efetiva</span>
                  <strong className="tabular-nums">{detail.pricingBreakdown.effectiveFee !== null ? formatCurrency(Number(detail.pricingBreakdown.effectiveFee)) : '—'}</strong>
                </div>
                <div>
                  <span className="block text-[11px] text-koma-muted">Líquido estimado</span>
                  <strong className="tabular-nums text-emerald-500">{detail.pricingBreakdown.estimatedNet !== null ? formatCurrency(Number(detail.pricingBreakdown.estimatedNet)) : '—'}</strong>
                </div>
              </div>
            )}

            {detail.priceConflict && (
              <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-500">
                <strong>Conflito de preço:</strong> {detail.priceConflict}
              </div>
            )}

            {sub && (
              <div className="rounded-xl border border-koma-border bg-koma-page p-3.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-koma-muted mb-2.5">
                  Linha do tempo financeira (America/Fortaleza)
                </h3>
                <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5 text-xs tabular-nums">
                  <div><span className="text-koma-muted block">Onboarding concluído</span><strong>{fmtDate(sub.onboardingCompletedAt)}</strong></div>
                  <div><span className="text-koma-muted block">Início do trial</span><strong>{fmtDate(sub.trialStartedAt)}</strong></div>
                  <div><span className="text-koma-muted block">Último dia grátis</span><strong>{fmtIsoDay(sub.lastFreeDay)}</strong></div>
                  <div><span className="text-koma-muted block">1ª cobrança elegível</span><strong>{fmtDate(sub.firstChargeEligibleAt)}</strong></div>
                  <div><span className="text-koma-muted block">Próxima emissão</span><strong>{fmtDate(sub.nextEmissionAt)}</strong></div>
                  <div><span className="text-koma-muted block">Próximo vencimento</span><strong>{fmtDate(sub.nextDueAt)}</strong></div>
                  <div><span className="text-koma-muted block">Ciclo atual</span><strong>{fmtDate(sub.currentPeriodStart)} – {fmtDate(sub.currentPeriodEnd)}</strong></div>
                  <div><span className="text-koma-muted block">Dia âncora / Prazo</span><strong>Dia {sub.billingDueDay ?? '—'} · {sub.paymentTermDays}d</strong></div>
                  <div><span className="text-koma-muted block">Carência / Tolerância</span><strong>{sub.graceDays}d · {fmtDate(sub.graceUntil)}</strong></div>
                  <div><span className="text-koma-muted block">Último pagamento</span><strong>{fmtDate(sub.lastPaidAt)}</strong></div>
                </div>
              </div>
            )}

            <div className="rounded-xl border border-koma-border bg-koma-page p-4 space-y-3" data-testid="asaas-payer-readiness">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold">Pagador e Prontidão Asaas</h3>
                  <p className="text-[11px] text-koma-muted">
                    O Asaas exige nome, e-mail e CPF/CNPJ para criar o cliente e emitir cobranças ou assinatura recorrente.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2 text-[11px] font-semibold">
                  <span className={`rounded-md border px-2 py-0.5 ${detail.payerReadiness.hasEmail ? 'border-koma-success-border bg-koma-success-bg text-koma-success-text' : 'border-koma-warning-border bg-koma-warning-bg text-koma-warning-text'}`}>
                    {detail.payerReadiness.hasEmail ? 'E-mail OK' : 'Sem e-mail'}
                  </span>
                  <span className={`rounded-md border px-2 py-0.5 ${detail.payerReadiness.hasTaxId ? 'border-koma-success-border bg-koma-success-bg text-koma-success-text' : 'border-koma-warning-border bg-koma-warning-bg text-koma-warning-text'}`}>
                    {detail.payerReadiness.hasTaxId ? `CPF/CNPJ OK (${detail.payerReadiness.taxIdMasked || '***'})` : 'Sem CPF/CNPJ'}
                  </span>
                  <span className="rounded-md border border-koma-border bg-koma-card px-2 py-0.5 font-mono text-koma-secondary">
                    Cliente Asaas: {sub?.providerCustomerId || 'não vinculado'}
                  </span>
                  <span className="rounded-md border border-koma-border bg-koma-card px-2 py-0.5 font-mono text-koma-secondary">
                    Assinatura Asaas: {sub?.providerSubscriptionId || 'por fatura/ciclo'}
                  </span>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-4 items-end text-xs">
                <label className="block">
                  <span className="block text-koma-muted mb-1">Nome / Razão social do pagador</span>
                  <input
                    type="text"
                    value={payerName}
                    onChange={e => { payerDirtyRef.current = true; setPayerName(e.target.value); }}
                    placeholder="Nome completo ou empresa"
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>
                <label className="block">
                  <span className="block text-koma-muted mb-1">E-mail de cobrança</span>
                  <input
                    type="email"
                    value={payerEmail}
                    onChange={e => { payerDirtyRef.current = true; setPayerEmail(e.target.value); }}
                    placeholder="financeiro@restaurante.com"
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>
                <label className="block">
                  <span className="block text-koma-muted mb-1">CPF ou CNPJ</span>
                  <input
                    type="text"
                    value={payerCpfCnpj}
                    onChange={e => { payerDirtyRef.current = true; setPayerCpfCnpj(e.target.value); }}
                    placeholder={detail.payerReadiness.hasTaxId ? `Salvo (${detail.payerReadiness.taxIdMasked || '***'}) — digite para trocar` : '000.000.000-00 ou CNPJ'}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || !payerName.trim() || !payerEmail.trim()}
                  onClick={() => void savePayer()}
                  className="sa-btn-secondary min-h-10 px-3 text-xs cursor-pointer"
                >
                  Salvar pagador
                </button>
              </div>

              {provider === 'asaas' && (
                <div className="flex flex-wrap items-center gap-2 border-t border-koma-border pt-3 text-xs">
                  <button
                    type="button"
                    disabled={busy || !detail.payerReadiness.hasEmail || !detail.payerReadiness.hasTaxId}
                    onClick={() => void syncAsaas(false)}
                    className="sa-btn-secondary min-h-9 px-3 text-xs cursor-pointer"
                  >
                    Sincronizar cliente no Asaas
                  </button>
                  {sub?.providerSubscriptionId ? (
                    <button
                      type="button"
                      disabled
                      aria-disabled="true"
                      data-testid="asaas-recurring-subscription-linked"
                      title={`Assinatura recorrente já vinculada no Asaas (${sub.providerSubscriptionId}). Use "Recriar assinatura no Asaas" se precisar substituir.`}
                      className="min-h-9 inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 text-xs font-semibold text-emerald-700 dark:text-emerald-300 cursor-default opacity-80"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Assinatura recorrente Asaas vinculada
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy || !detail.payerReadiness.hasEmail || !detail.payerReadiness.hasTaxId}
                      onClick={() => void syncAsaas(true, false)}
                      data-testid="asaas-recurring-subscription-activate"
                      className="sa-btn-primary min-h-9 px-3 text-xs cursor-pointer"
                    >
                      Ativar assinatura recorrente no Asaas
                    </button>
                  )}
                  {sub?.providerSubscriptionId && (
                    <button
                      type="button"
                      disabled={busy || !detail.payerReadiness.hasEmail || !detail.payerReadiness.hasTaxId}
                      onClick={() => setPendingDestructiveAction({ kind: 'replace_asaas_subscription' })}
                      className="sa-btn-secondary min-h-9 px-3 text-xs cursor-pointer disabled:opacity-50"
                    >
                      Recriar assinatura no Asaas
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void pullFromAsaas()}
                    className="sa-btn-secondary min-h-9 px-3 text-xs cursor-pointer"
                  >
                    Puxar estado do Asaas
                  </button>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-koma-border bg-koma-page p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold">Configurar plano, datas, provedor e vencimento</h3>
                <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isFounder}
                    onChange={e => { setIsFounder(e.target.checked); invalidatePreview(); }}
                  />
                  Benefício KÔMA Founders (R$ 79,90 + adicionais)
                </label>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
                <label className="block">
                  <span className="block text-koma-muted mb-1">Plano base</span>
                  <select
                    value={plan}
                    onChange={e => { setPlan(e.target.value as 'pocket' | 'pro' | 'premium'); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  >
                    <option value="pocket">Pocket</option>
                    <option value="pro">Pro</option>
                    <option value="premium">Premium</option>
                  </select>
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Ciclo</span>
                  <select
                    value={billingCycle}
                    onChange={e => { setBillingCycle(e.target.value as 'monthly' | 'annual'); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  >
                    <option value="monthly">Mensal</option>
                    <option value="annual">Anual (10% desc.)</option>
                  </select>
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Provedor</span>
                  <select
                    value={provider}
                    onChange={e => { setProvider(e.target.value as 'asaas' | 'mercado_pago' | 'manual_pix'); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  >
                    <option value="asaas">Asaas</option>
                    <option value="manual_pix">Pix manual</option>
                    <option value="mercado_pago">Mercado Pago (legado)</option>
                  </select>
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Forma de pagamento</span>
                  <select
                    value={paymentMethod}
                    onChange={e => { setPaymentMethod(e.target.value as typeof paymentMethod); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  >
                    <option value="pix">Pix</option>
                    <option value="pix_automatic">Pix Automático</option>
                    <option value="credit_card">Cartão de crédito</option>
                    <option value="boleto">Boleto</option>
                    <option value="hosted_invoice">Fatura hospedada</option>
                  </select>
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Status da assinatura</span>
                  <select
                    value={status}
                    onChange={e => { setStatus(e.target.value as typeof status); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  >
                    <option value="onboarding">Onboarding (implantação)</option>
                    <option value="trialing">Período grátis (trialing)</option>
                    <option value="active">Ativa (active)</option>
                    <option value="past_due">Inadimplente (past_due)</option>
                    <option value="suspended">Suspensa (suspended)</option>
                    <option value="canceled">Cancelada (canceled)</option>
                  </select>
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Onboarding concluído</span>
                  <input
                    type="date"
                    value={onboardingDate}
                    onChange={e => { setOnboardingDate(e.target.value); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Início do trial</span>
                  <input
                    type="date"
                    value={trialStartedDate}
                    onChange={e => { setTrialStartedDate(e.target.value); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Último dia grátis (inclusivo)</span>
                  <input
                    type="date"
                    value={lastFreeDay}
                    onChange={e => { setLastFreeDay(e.target.value); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Estender dias grátis (+dias)</span>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    value={extendFreeDays}
                    onChange={e => { setExtendFreeDays(e.target.value); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">1ª cobrança elegível em</span>
                  <input
                    type="date"
                    value={firstChargeEligibleDate}
                    onChange={e => { setFirstChargeEligibleDate(e.target.value); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Próximo vencimento</span>
                  <input
                    type="date"
                    value={nextDueDate}
                    onChange={e => { setNextDueDate(e.target.value); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Dia âncora de vencimento (1-31)</span>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    placeholder="Auto"
                    value={billingDueDay}
                    onChange={e => { setBillingDueDay(e.target.value); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Prazo antes do venc. (dias)</span>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={paymentTermDays}
                    onChange={e => { setPaymentTermDays(e.target.value); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Próxima emissão automática</span>
                  <input
                    type="date"
                    value={nextEmissionDate}
                    onChange={e => { setNextEmissionDate(e.target.value); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Carência após vencimento (dias)</span>
                  <input
                    type="number"
                    min={0}
                    max={60}
                    value={graceDays}
                    onChange={e => { setGraceDays(e.target.value); invalidatePreview(); }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5"
                  />
                </label>

                <label className="block">
                  <span className="block text-koma-muted mb-1">Só bloquear após (Fortaleza)</span>
                  <input
                    type="date"
                    disabled={!delinquencyBlockEnabled}
                    value={clearDelinquencyBlockAfter ? '' : delinquencyBlockAfterDate}
                    onChange={e => {
                      setClearDelinquencyBlockAfter(false);
                      setDelinquencyBlockAfterDate(e.target.value);
                      invalidatePreview();
                    }}
                    className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-2.5 disabled:opacity-50"
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={delinquencyBlockEnabled}
                    onChange={e => { setDelinquencyBlockEnabled(e.target.checked); invalidatePreview(); }}
                  />
                  Permitir bloqueio automático por inadimplência
                </label>
                {delinquencyBlockAfterDate && delinquencyBlockEnabled && (
                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={clearDelinquencyBlockAfter}
                      onChange={e => { setClearDelinquencyBlockAfter(e.target.checked); invalidatePreview(); }}
                    />
                    Limpar data mínima de bloqueio
                  </label>
                )}
                <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncOpenInvoiceDueDate}
                    onChange={e => { setSyncOpenInvoiceDueDate(e.target.checked); invalidatePreview(); }}
                  />
                  Sincronizar vencimento da fatura Asaas em aberto via API (PUT /payments)
                </label>
              </div>

              <label className="block text-xs">
                <span className="block text-koma-muted mb-1">Motivo auditável (obrigatório para salvar, emitir, cancelar ou suspender)</span>
                <input
                  type="text"
                  minLength={5}
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  placeholder="Ex.: Ajuste de vencimento acordado com o restaurante"
                  className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-card px-3"
                />
              </label>

              {preview && (
                <div
                  data-testid="subscription-preview-box"
                  className="rounded-xl border border-koma-border bg-koma-card p-3.5 text-xs space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong>Pré-visualização do impacto</strong>
                    <span className="font-semibold tabular-nums">
                      Valor previsto: {fmtMoney(preview.after.expectedAmount)} · Vencimento {fmtDate(preview.after.subscription.nextDueAt)}
                    </span>
                  </div>
                  {preview.warnings.length > 0 && (
                    <ul className="list-disc pl-5 text-amber-600 dark:text-amber-300 space-y-0.5">
                      {preview.warnings.map((w, i) => <li key={i}>{w}</li>)}
                    </ul>
                  )}
                  {preview.divergences.length > 0 && (
                    <ul className="list-disc pl-5 text-rose-500 font-semibold space-y-0.5">
                      {preview.divergences.map((d, i) => <li key={i}>{d}</li>)}
                    </ul>
                  )}
                  {preview.after.invoiceSyncActions.length > 0 && (
                    <p className="text-koma-muted">
                      Sincronizará no Asaas:{' '}
                      {preview.after.invoiceSyncActions
                        .map(s => `${s.providerPaymentId} (${fmtIsoDay(s.oldDueDate)} -> ${fmtIsoDay(s.newDueDate)})`)
                        .join(', ')}
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void runPreview()}
                  className="min-h-10 rounded-lg border border-koma-border bg-koma-card px-4 text-xs font-semibold hover:bg-koma-raised cursor-pointer"
                >
                  Pré-visualizar impacto
                </button>
                <button
                  type="button"
                  disabled={busy || !preview || !preview.canApply}
                  onClick={() => void applyConfig()}
                  className="min-h-10 rounded-lg px-4 text-xs font-bold cursor-pointer disabled:opacity-50"
                  style={{ background: 'var(--koma-action-bg, #05c49d)', color: 'var(--koma-action-text, #071c17)' }}
                >
                  Aplicar alterações
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-koma-border bg-koma-page p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="flex items-center gap-1.5 text-sm font-bold">
                    <FileText className="h-4 w-4" /> Faturas e emissão manual segura
                  </h3>
                  <p className="text-[11px] text-koma-muted">
                    A emissão manual respeita dias grátis e elegibilidade; cancelamento sincroniza DELETE no Asaas apenas para cobranças não pagas.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={forceEarlyEmit}
                      onChange={e => setForceEarlyEmit(e.target.checked)}
                    />
                    Antecipar pós-trial
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowReissueEmit}
                      onChange={e => setAllowReissueEmit(e.target.checked)}
                    />
                    Reemitir cancelada
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void emitInvoice()}
                    className="min-h-10 rounded-lg border border-koma-border bg-koma-card px-3 font-semibold hover:bg-koma-raised cursor-pointer"
                  >
                    Emitir cobrança elegível
                  </button>
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-4 items-end rounded-lg border border-koma-border bg-koma-card p-3 text-xs">
                <label className="block">
                  <span className="block text-koma-muted mb-1">Valor recebido por fora (R$)</span>
                  <input
                    type="text"
                    value={externalPayAmount}
                    onChange={e => setExternalPayAmount(e.target.value)}
                    placeholder="79.90"
                    className="min-h-9 w-full rounded border border-koma-border bg-koma-page px-2.5"
                  />
                </label>
                <label className="block">
                  <span className="block text-koma-muted mb-1">Referência / comprovante</span>
                  <input
                    type="text"
                    value={externalPayRef}
                    onChange={e => setExternalPayRef(e.target.value)}
                    placeholder="Pix direto / WhatsApp"
                    className="min-h-9 w-full rounded border border-koma-border bg-koma-page px-2.5"
                  />
                </label>
                <label className="block">
                  <span className="block text-koma-muted mb-1">Data do pagamento</span>
                  <input
                    type="date"
                    value={externalPayDate}
                    onChange={e => setExternalPayDate(e.target.value)}
                    className="min-h-9 w-full rounded border border-koma-border bg-koma-page px-2.5"
                  />
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void confirmExternalPayment()}
                  className="min-h-9 rounded-lg border border-emerald-500/40 px-3 font-semibold text-emerald-600 dark:text-emerald-300 hover:bg-emerald-500/10 cursor-pointer"
                >
                  Confirmar pagamento por fora
                </button>
              </div>

              {detail.invoices.length === 0 ? (
                <p className="text-xs text-koma-muted">Nenhuma fatura registrada para este restaurante.</p>
              ) : (
                <div className="overflow-auto rounded-lg border border-koma-border bg-koma-card">
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead className="bg-koma-page text-koma-muted">
                      <tr>
                        <th className="p-2">Período / Ref.</th>
                        <th className="p-2">Status</th>
                        <th className="p-2">Vencimento</th>
                        <th className="p-2 text-right">Valor</th>
                        <th className="p-2">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-koma-border">
                      {detail.invoices.map(inv => (
                        <tr key={inv.id}>
                          <td className="p-2">
                            <span className="font-semibold">{inv.commercialPeriod || inv.period}{inv.commercialPeriod && ` (chave interna ${inv.period})`}</span>
                            {inv.nfsePreview && (
                              <details className="max-w-xs whitespace-normal break-words text-xs">
                                <summary className="cursor-pointer">Prévia NFS-e · sem emissão</summary>
                                <p>Referência · {inv.externalReference || inv.id}</p>
                                <p>Competência a validar · início do ciclo {inv.nfsePreview.cycleMonth || 'desconhecido'}</p>
                                <p>Prestador do aceite · {inv.nfsePreview.provider || 'não confirmado'}</p>
                                <p>Tomador do aceite · {inv.nfsePreview.customer || 'não confirmado'}</p>
                                <p>Mensalidade bruta · {inv.nfsePreview.gross ? formatCurrency(Number(inv.nfsePreview.gross)) : 'não confirmada'}</p>
                                <ul className="list-disc pl-4">
                                  {inv.nfsePreview.issues.map(issue => <li key={issue}>{issue}</li>)}
                                </ul>
                              </details>
                            )}
                            <span className="block font-mono text-[11px] text-koma-muted">
                              {inv.provider || 'local'} {inv.providerPaymentId ? `· ${inv.providerPaymentId}` : ''}
                            </span>
                          </td>
                          <td className="p-2">
                            <span className="font-semibold">
                              {inv.operatorStatus || inv.status}
                            </span>
                            <span className="block text-[11px] text-koma-muted">
                              {inv.status}
                              {inv.providerStatus ? ` (${inv.providerStatus})` : ''}
                            </span>
                            {inv.operatorNextStep && (
                              <span className="block text-[11px] text-koma-muted max-w-xs">
                                {inv.operatorNextStep}
                              </span>
                            )}
                          </td>
                          <td className="p-2">{inv.commercialDueAt ? (
                            <><span>{new Date(inv.commercialDueAt).toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' })}</span><span className="block text-[11px] text-koma-muted">Original registrado: {fmtDate(inv.dueAt)}</span></>
                          ) : fmtDate(inv.dueAt)}</td>
                          <td className="p-2 text-right font-semibold">{formatCurrency(Number(inv.totalAmount))}</td>
                          <td className="p-2 space-x-2 whitespace-nowrap">
                            {inv.hostedInvoiceUrl && (
                              <a
                                href={inv.hostedInvoiceUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-koma-border px-2 py-1 hover:bg-koma-raised"
                              >
                                Fatura <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                            {inv.provider === 'asaas' && inv.status !== 'paid' && inv.status !== 'canceled' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void reconcileInvoice(inv.id)}
                                className="rounded border border-koma-border px-2 py-1 hover:bg-koma-raised cursor-pointer"
                              >
                                Conciliar
                              </button>
                            )}
                            {inv.canPrepareAsaas && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setPendingDestructiveAction({ kind: 'prepare_asaas', invoiceId: inv.id })}
                                className="rounded border border-koma-border px-2 py-1 hover:bg-koma-raised cursor-pointer"
                              >
                                Preparar para Asaas
                              </button>
                            )}
                            {inv.status === 'open' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => setPendingDestructiveAction({ kind: 'cancel_invoice', invoiceId: inv.id })}
                                className="rounded border border-rose-500/40 px-2 py-1 text-rose-500 hover:bg-rose-500/10 cursor-pointer disabled:opacity-50"
                              >
                                Cancelar não paga
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-koma-border bg-koma-page p-3.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-koma-muted mr-1">Ciclo de vida:</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void transitionLifecycle('reactivate')}
                  className="min-h-9 inline-flex items-center gap-1 rounded-lg border border-koma-border bg-koma-card px-2.5 font-semibold cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5" /> Reativar
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPendingDestructiveAction({ kind: 'suspend' })}
                  className="min-h-9 inline-flex items-center gap-1 rounded-lg border border-amber-500/40 px-2.5 font-semibold text-amber-600 dark:text-amber-300 cursor-pointer disabled:opacity-50"
                >
                  <Pause className="h-3.5 w-3.5" /> Suspender
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmPastDueOpen(prev => !prev)}
                  className="min-h-9 inline-flex items-center gap-1 rounded-lg border border-amber-500/40 px-2.5 font-semibold text-amber-600 dark:text-amber-300 cursor-pointer disabled:opacity-50"
                >
                  <ShieldAlert className="h-3.5 w-3.5" /> Marcar como atrasada
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPendingDestructiveAction({ kind: 'cancel_subscription' })}
                  className="min-h-9 inline-flex items-center gap-1 rounded-lg border border-rose-500/40 px-2.5 font-semibold text-rose-500 cursor-pointer disabled:opacity-50"
                >
                  <Ban className="h-3.5 w-3.5" /> Cancelar assinatura
                </button>
              </div>
              <span className="text-[11px] text-koma-muted">
                Auditoria recente: {detail.auditLogs.length} registro(s)
              </span>
            </div>

            {pendingDestructiveAction && (
              <div
                role="alert"
                data-testid="subscription-destructive-confirm"
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 text-xs space-y-2"
              >
                <strong className="block text-sm text-rose-600 dark:text-rose-300">
                  {pendingDestructiveAction.kind === 'cancel_subscription'
                    ? 'Confirmar cancelamento da assinatura'
                    : pendingDestructiveAction.kind === 'suspend'
                      ? 'Confirmar suspensão da assinatura'
                      : pendingDestructiveAction.kind === 'cancel_invoice'
                        ? `Confirmar cancelamento da fatura ${pendingDestructiveAction.invoiceId}`
                        : pendingDestructiveAction.kind === 'prepare_asaas'
                          ? 'Preparar fatura para o Asaas'
                          : 'Confirmar recriação da assinatura recorrente no Asaas'}
                </strong>
                <p className="text-koma-muted">
                  {pendingDestructiveAction.kind === 'cancel_subscription'
                    ? 'Esta ação interrompe a assinatura e registra trilha auditável. Verifique o motivo preenchido antes de confirmar.'
                    : pendingDestructiveAction.kind === 'suspend'
                      ? 'Esta ação suspende a assinatura do restaurante e registra trilha auditável.'
                      : pendingDestructiveAction.kind === 'cancel_invoice'
                        ? 'Esta ação cancela a fatura em aberto (e envia DELETE no Asaas se aplicável).'
                        : pendingDestructiveAction.kind === 'prepare_asaas'
                          ? 'Só confirme após verificar no extrato que não houve pagamento por fora. Mantém o valor e o ciclo; não emite cobrança nem libera vendas.'
                          : 'Esta ação substitui a assinatura recorrente atual vinculada no Asaas.'}
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      const action = pendingDestructiveAction;
                      setPendingDestructiveAction(null);
                      if (action.kind === 'cancel_subscription') void transitionLifecycle('cancel');
                      else if (action.kind === 'suspend') void transitionLifecycle('suspend');
                      else if (action.kind === 'cancel_invoice') void cancelInvoice(action.invoiceId);
                      else if (action.kind === 'prepare_asaas') void prepareAsaasInvoice(action.invoiceId);
                      else if (action.kind === 'replace_asaas_subscription') void syncAsaas(true, true);
                    }}
                    className="sa-btn-danger min-h-9 px-3 text-xs cursor-pointer disabled:opacity-50"
                  >
                    {pendingDestructiveAction.kind === 'prepare_asaas' ? 'Confirmei no extrato: não houve pagamento' : 'Confirmar ação'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setPendingDestructiveAction(null)}
                    className="sa-btn-secondary min-h-9 px-3 text-xs cursor-pointer disabled:opacity-50"
                  >
                    Voltar
                  </button>
                </div>
              </div>
            )}

            {confirmPastDueOpen && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs space-y-2">
                <strong className="block text-sm">Pré-visualização — Marcar mensalidade como atrasada</strong>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <div><span className="text-koma-muted block">Restaurante</span><strong>{detail.restaurant.name} (#{detail.restaurant.id})</strong></div>
                  <div><span className="text-koma-muted block">Plano / Benefício</span><strong>{detail.resolvedPrice?.planLabel || detail.restaurant.plan}</strong></div>
                  <div><span className="text-koma-muted block">Valor devido</span><strong>{detail.resolvedPrice ? fmtMoney(detail.resolvedPrice.amount) : '—'}</strong></div>
                  <div><span className="text-koma-muted block">Vencimento / Carência</span><strong>{detail.subscription?.nextDueAt?.fortalezaDate || '—'} · {graceDays} dia(s)</strong></div>
                  <div><span className="text-koma-muted block">Meio / Fatura anterior</span><strong>{paymentMethod} · {detail.invoices.length ? `${detail.invoices[0].commercialPeriod || detail.invoices[0].period} (${detail.invoices[0].status})` : 'Nenhuma'}</strong></div>
                  <div><span className="text-koma-muted block">Impacto operacional</span><strong>{delinquencyBlockEnabled ? 'Exibe aviso e aplica carência' : 'Exibe aviso sem bloqueio'}</strong></div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirmPastDueOpen(false);
                      void transitionLifecycle('mark_past_due');
                    }}
                    className="sa-btn-primary min-h-9 px-3 text-xs cursor-pointer"
                  >
                    Confirmar atraso e emitir/vincular cobrança
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmPastDueOpen(false)}
                    className="sa-btn-secondary min-h-9 px-3 text-xs cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}

            {detail.auditLogs.length > 0 && (
              <details className="text-xs">
                <summary className="cursor-pointer font-semibold text-koma-muted">
                  Histórico auditado da assinatura ({detail.auditLogs.length})
                </summary>
                <div className="mt-2 overflow-auto rounded-lg border border-koma-border bg-koma-page">
                  <table className="w-full text-left text-xs">
                    <thead className="text-koma-muted">
                      <tr>
                        <th className="p-2">Data</th>
                        <th className="p-2">Ação</th>
                        <th className="p-2">Ator</th>
                        <th className="p-2">Motivo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-koma-border">
                      {detail.auditLogs.map(log => (
                        <tr key={log.id}>
                          <td className="p-2 whitespace-nowrap">{fmtDate(log.createdAt)}</td>
                          <td className="p-2 font-mono">{log.action}</td>
                          <td className="p-2">{log.actor}</td>
                          <td className="p-2">{log.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </>
        )}
      </div>
    </SuperAdminDialog>
  );
}
