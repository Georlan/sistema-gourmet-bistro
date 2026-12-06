import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ExternalLink, FileText, RefreshCw, ShieldAlert } from 'lucide-react';
import { API_BASE_URL } from '../../config/api';
import { getOperatorAccessToken } from '../../utils/authSession';
import {
  LEGAL_SOURCE_BLOB_SHA,
  LEGAL_SOURCE_COMMIT,
  contractLegalBundle,
} from '../../legal/legalEvidence';
import { LEGAL_VERSION } from '../../legal/legalContent';
import { isValidCpf, taxIdKind } from '../../legal/taxId';

type CurrentInvoice = {
  id: string;
  period: string;
  status: string;
  provider?: string | null;
  providerStatus?: string | null;
  hostedInvoiceUrl?: string | null;
  externalReference?: string | null;
  paymentMethodType?: string | null;
  amount: string;
  dueAt?: string | null;
  paidAt?: string | null;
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
  canCancel: boolean;
  planLabel?: string | null;
  expectedAmount?: string | null;
  isFounder?: boolean;
  hasPayerTaxId?: boolean;
  priceConflict?: string | null;
  currentInvoice?: CurrentInvoice | null;
};

type PendingContractOffer = {
  required: boolean;
  plan: string;
  planLabel: string;
  billingCycle: 'mensal' | 'anual' | string;
  expectedAmount: string;
  isFounder?: boolean;
  billingDueDay?: number | null;
  nextDueAt?: string | null;
  canAccept: boolean;
  blockedReason?: string | null;
  prefill?: {
    restaurantName?: string;
    contractingPartyName?: string;
    representativeName?: string;
    email?: string;
    phone?: string;
  };
};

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
  return Number.isFinite(n) ? n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : raw;
};

const brtDate = (raw?: string | null) =>
  raw ? new Date(raw).toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' }) : '';

const brtIsoDay = (day?: string | null) => {
  if (!day) return '';
  const [y, m, d] = day.split('-');
  return y && m && d ? `${d}/${m}/${y}` : day;
};

export function SubscriptionControl({ accessToken }: { accessToken?: string }) {
  const token = accessToken || getOperatorAccessToken();
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [pendingOffer, setPendingOffer] = useState<PendingContractOffer | null>(null);
  const [offerOpen, setOfferOpen] = useState(false);
  const [offerPartyName, setOfferPartyName] = useState('');
  const [offerTaxId, setOfferTaxId] = useState('');
  const [offerSameRep, setOfferSameRep] = useState(true);
  const [offerRepName, setOfferRepName] = useState('');
  const [offerRepCpf, setOfferRepCpf] = useState('');
  const [offerEmail, setOfferEmail] = useState('');
  const [offerPhone, setOfferPhone] = useState('');
  const [offerPowers, setOfferPowers] = useState(false);
  const [offerBusy, setOfferBusy] = useState(false);
  const [offerError, setOfferError] = useState('');
  const [accessPolicy, setAccessPolicy] = useState<AccessPolicy | null>(null);
  const [charge, setCharge] = useState<ChargePayload | null>(null);
  const [chargeBusy, setChargeBusy] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [pixCopied, setPixCopied] = useState(false);
  const [cpfCnpj, setCpfCnpj] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const loadSubscription = useCallback(async (signal?: AbortSignal) => {
    if (!token) return;
    try {
      const [subRes, policyRes] = await Promise.all([
        fetch(`${API_BASE_URL}/api/subscription`, {
          headers: { Authorization: `Bearer ${token}` },
          signal,
        }),
        fetch(`${API_BASE_URL}/api/subscription/access-policy`, {
          headers: { Authorization: `Bearer ${token}` },
          signal,
        }),
      ]);
      if (subRes.ok) {
        const data = await subRes.json();
        setSubscription((data?.subscription as Subscription | null) ?? null);
        const offer = (data?.pendingContractOffer as PendingContractOffer | null) ?? null;
        setPendingOffer(offer);
        if (offer?.prefill) {
          setOfferPartyName(prev => prev || offer.prefill?.contractingPartyName || '');
          setOfferRepName(prev => prev || offer.prefill?.representativeName || '');
          setOfferEmail(prev => prev || offer.prefill?.email || '');
          setOfferPhone(prev => prev || offer.prefill?.phone || '');
        }
      }
      if (policyRes.ok) {
        setAccessPolicy(await policyRes.json());
      }
    } catch {
      /* Preserve existing controls when network check is unavailable. */
    }
  }, [token]);

  // Nunca criar cobrança automaticamente ao montar a aba.
  useEffect(() => {
    const controller = new AbortController();
    void loadSubscription(controller.signal);
    return () => controller.abort();
  }, [loadSubscription]);

  useEffect(() => {
    if (!token || !charge || charge.status === 'approved' || charge.status === 'not_due') return;
    if (!charge.qrCode && !charge.invoiceId) return;
    let active = true;
    const pollStatus = async () => {
      if (!active || document.hidden) return;
      try {
        const invoiceParam = charge.invoiceId || subscription?.currentInvoice?.id;
        const query = invoiceParam ? `?invoice_id=${encodeURIComponent(invoiceParam)}` : '';
        const response = await fetch(`${API_BASE_URL}/api/subscription/asaas/status${query}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok || !active) return;
        const data = await response.json().catch(() => null);
        if (data?.status === 'approved' && active) {
          setCharge(prev => (prev ? { ...prev, ...data, status: 'approved' } : data));
          setNotice('Pagamento confirmado! As permissões e o novo ciclo já estão ativos.');
          await loadSubscription();
          window.dispatchEvent(new Event('koma:billing-updated'));
        }
      } catch {
        /* ignore transient polling errors */
      }
    };
    const timer = window.setInterval(() => {
      void pollStatus();
    }, 10000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [token, charge?.invoiceId, charge?.qrCode, charge?.status, subscription?.currentInvoice?.id, loadSubscription]);

  const requestCharge = async (allowEarly = true) => {
    if (!token) return;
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
        await loadSubscription();
        window.dispatchEvent(new Event('koma:billing-updated'));
      } else if (data?.temporaryReleaseUntil) {
        window.dispatchEvent(new Event('koma:billing-updated'));
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Não foi possível obter a cobrança.');
    } finally {
      setChargeBusy(false);
    }
  };

  const verifyPaymentStatus = async () => {
    if (!token) return;
    setStatusBusy(true);
    setErrorMsg('');
    try {
      const invoiceParam = charge?.invoiceId || subscription?.currentInvoice?.id;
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
        setNotice('Pagamento confirmado! As permissões e o novo ciclo já estão ativos.');
        await loadSubscription();
        window.dispatchEvent(new Event('koma:billing-updated'));
      } else {
        setNotice('Pagamento ainda não compensado no provedor. Assim que o webhook ou a consulta confirmar, o acesso será atualizado.');
      }
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Erro ao consultar confirmação.');
    } finally {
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
      setBusy(false);
    }
  };

  const legalDocs = useMemo(() => contractLegalBundle(), []);
  const offerTaxKind = taxIdKind(offerTaxId);

  useEffect(() => {
    if (offerTaxKind === 'cpf') setOfferSameRep(true);
    else if (offerTaxKind === 'cnpj') setOfferSameRep(false);
  }, [offerTaxKind]);

  const submitSelfContractAccept = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingOffer || !token || offerBusy) return;
    setOfferError('');
    if (offerTaxKind === null) {
      setOfferError('Informe um CPF ou CNPJ válido.');
      return;
    }
    const useSame = offerSameRep && offerTaxKind === 'cpf';
    const finalRepName = useSame ? offerPartyName.trim() : offerRepName.trim();
    const finalRepCpf = useSame ? offerTaxId.trim() : offerRepCpf.trim();
    if (!finalRepName || !isValidCpf(finalRepCpf)) {
      setOfferError('Informe o nome e o CPF válido do responsável legal.');
      return;
    }
    if (!offerPowers) {
      setOfferError('Confirme a declaração de poderes e aceite os documentos.');
      return;
    }
    setOfferBusy(true);
    try {
      const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-0000-4000-8000-000000000000`;
      const response = await fetch(`${API_BASE_URL}/api/contracts/self-accept`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          request_id: requestId,
          contracting_party_name: offerPartyName.trim(),
          contracting_party_tax_id: offerTaxId.trim(),
          restaurant_name: pendingOffer.prefill?.restaurantName || 'Restaurante',
          representative_name: finalRepName,
          representative_tax_id: finalRepCpf,
          representative_role: 'Proprietário',
          email: offerEmail.trim(),
          phone: offerPhone.trim(),
          plan: pendingOffer.plan,
          billing_cycle: pendingOffer.billingCycle === 'anual' ? 'anual' : 'mensal',
          payment_method_type: 'pix',
          powers_declared: true,
          legal_version: LEGAL_VERSION,
          legal_source_commit: LEGAL_SOURCE_COMMIT,
          legal_source_blob_sha: LEGAL_SOURCE_BLOB_SHA,
          documents: legalDocs,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof data?.detail === 'string' ? data.detail : 'Não foi possível registrar o aceite.');
      }
      setOfferOpen(false);
      setNotice(data.message || `Contrato aceito (${data.protocol}).`);
      await loadSubscription();
      window.dispatchEvent(new CustomEvent('koma:billing-updated'));
    } catch (err) {
      setOfferError(err instanceof Error ? err.message : 'Erro ao confirmar aceite contratual.');
    } finally {
      setOfferBusy(false);
    }
  };

  if (!subscription && !pendingOffer) return null;

  const setupPending = Boolean(subscription?.trialStartsAfterSetup);
  const isAnnual = ['annual', 'anual'].includes(String(subscription?.billingCycle || pendingOffer?.billingCycle || '').toLowerCase());
  const isPix = (subscription?.paymentMethodType || 'pix') === 'pix';
  const isAnnualPix = isPix && isAnnual;
  const pixPeriodLabel = isAnnualPix ? 'anuidade' : 'mensalidade';
  const isCanceled = subscription?.status === 'canceled';
  const isRestricted = Boolean(accessPolicy?.delinquency?.restricted);
  const currentInv = subscription?.currentInvoice;
  const hostedUrl = charge?.hostedInvoiceUrl || charge?.ticketUrl || currentInv?.hostedInvoiceUrl;

  return (
    <section
      data-testid="subscription-control-panel"
      className="my-4 rounded-2xl border border-koma-border bg-koma-panel p-5 text-sm text-koma-foreground space-y-4"
    >
      {pendingOffer?.required && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3" data-testid="pending-contract-offer-card">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <FileText className="h-4 w-4 text-amber-500" />
                <strong className="text-sm">Contrato comercial aguardando aceite</strong>
                {pendingOffer.isFounder && (
                  <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
                    KÔMA Founders
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-koma-muted">
                {pendingOffer.planLabel} · {brl(pendingOffer.expectedAmount)} / {pendingOffer.billingCycle === 'anual' ? 'ano' : 'mês'}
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
                {offerOpen ? 'Fechar revisão' : 'Revisar e aceitar contrato'}
              </button>
            )}
          </div>

          {offerOpen && pendingOffer.canAccept && (
            <form onSubmit={e => void submitSelfContractAccept(e)} className="space-y-3 border-t border-amber-500/20 pt-3 text-xs">
              <div className="space-y-1.5">
                {Object.entries(legalDocs).map(([docKey, doc]) => (
                  <details key={docKey} className="rounded-lg border border-koma-border bg-koma-page px-3 py-2">
                    <summary className="cursor-pointer font-semibold flex items-center justify-between">
                      <span>{doc.title} (v{LEGAL_VERSION})</span>
                      <span className="text-[10px] text-koma-muted">Ler documento</span>
                    </summary>
                    <p className="mt-2 whitespace-pre-line text-[11px] leading-relaxed text-koma-muted max-h-40 overflow-y-auto">
                      {doc.sections.map(s => `${s.title}\n${s.paragraphs.join('\n')}`).join('\n\n')}
                    </p>
                  </details>
                ))}
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2">
                <label className="block">
                  <span className="block text-koma-muted mb-1">Nome completo ou Razão Social</span>
                  <input type="text" required value={offerPartyName} onChange={e => setOfferPartyName(e.target.value)} className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
                </label>
                <label className="block">
                  <span className="block text-koma-muted mb-1">CPF ou CNPJ</span>
                  <input type="text" required value={offerTaxId} onChange={e => setOfferTaxId(e.target.value)} placeholder="Somente números" className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
                </label>
                <label className="block">
                  <span className="block text-koma-muted mb-1">E-mail</span>
                  <input type="email" required value={offerEmail} onChange={e => setOfferEmail(e.target.value)} className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
                </label>
                <label className="block">
                  <span className="block text-koma-muted mb-1">WhatsApp</span>
                  <input type="tel" required value={offerPhone} onChange={e => setOfferPhone(e.target.value)} className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
                </label>
              </div>
              {offerTaxKind === 'cpf' && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={offerSameRep} onChange={e => setOfferSameRep(e.target.checked)} />
                  <span>Sou o(a) próprio(a) responsável legal pelo restaurante</span>
                </label>
              )}
              {(!offerSameRep || offerTaxKind === 'cnpj') && (
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <label className="block">
                    <span className="block text-koma-muted mb-1">Nome do representante legal</span>
                    <input type="text" required value={offerRepName} onChange={e => setOfferRepName(e.target.value)} className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
                  </label>
                  <label className="block">
                    <span className="block text-koma-muted mb-1">CPF do representante</span>
                    <input type="text" required value={offerRepCpf} onChange={e => setOfferRepCpf(e.target.value)} className="min-h-10 w-full rounded-lg border border-koma-border bg-koma-page px-3" />
                  </label>
                </div>
              )}
              <label className="flex items-start gap-2 cursor-pointer">
                <input type="checkbox" checked={offerPowers} onChange={e => setOfferPowers(e.target.checked)} className="mt-0.5" />
                <span>Declaro ter poderes para representar o restaurante e aceito integralmente os Termos de Uso, Condições Comerciais, DPA e Política de Privacidade.</span>
              </label>
              {offerError && <p className="text-rose-500 font-semibold">{offerError}</p>}
              <button type="submit" disabled={offerBusy} className="min-h-10 rounded-xl koma-btn-success px-4 text-xs font-bold uppercase tracking-wider cursor-pointer disabled:opacity-50">
                {offerBusy ? 'Registrando aceite…' : 'Confirmar aceite contratual'}
              </button>
            </form>
          )}
        </div>
      )}

      {subscription && (<>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-serif text-base font-bold">Sua assinatura e cobranças</h3>
            {subscription.isFounder && (
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                KÔMA Founders
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-koma-muted">
            {subscription.planLabel ? `${subscription.planLabel} · ` : ''}
            {subscription.expectedAmount ? `${brl(subscription.expectedAmount)} / ${isAnnual ? 'ano' : 'mês'} · ` : ''}
            {isCanceled
              ? 'Renovação cancelada.'
              : setupPending
                ? 'Período grátis ainda não iniciado (aguardando implantação).'
                : subscription.paidUntil
                  ? `Período vigente até ${brtDate(subscription.paidUntil)}.`
                  : ''}
            {subscription.graceUntil && subscription.status === 'past_due'
              ? ` Tolerância até ${brtDate(subscription.graceUntil)}.`
              : ''}
          </p>
        </div>

        {!isCanceled && !setupPending && !subscription.priceConflict && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={chargeBusy}
              onClick={() => void requestCharge(true)}
              className="min-h-11 rounded-xl koma-btn-success px-4 text-xs font-bold uppercase tracking-wider cursor-pointer disabled:opacity-50"
            >
              {chargeBusy ? 'Gerando cobrança…' : 'Ver ou pagar cobrança'}
            </button>
            {(charge?.invoiceId || currentInv?.provider === 'asaas') && currentInv?.status !== 'paid' && (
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
        )}
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 rounded-xl border border-koma-border bg-koma-page p-3 text-xs tabular-nums">
        <div>
          <span className="block text-koma-muted">Período grátis</span>
          <strong>
            {setupPending
              ? 'Aguardando implantação'
              : subscription.lastFreeDay
                ? `Até ${brtIsoDay(subscription.lastFreeDay)}`
                : subscription.trialEndsAt
                  ? `Até ${brtDate(subscription.trialEndsAt)}`
                  : 'Não aplicável'}
          </strong>
        </div>
        <div>
          <span className="block text-koma-muted">1ª cobrança elegível</span>
          <strong>
            {subscription.firstChargeEligibleAt
              ? brtDate(subscription.firstChargeEligibleAt)
              : subscription.trialEndsAt
                ? brtDate(subscription.trialEndsAt)
                : 'Após dias grátis'}
          </strong>
        </div>
        <div>
          <span className="block text-koma-muted">Próximo vencimento</span>
          <strong>{subscription.nextDueAt ? brtDate(subscription.nextDueAt) : subscription.paidUntil ? brtDate(subscription.paidUntil) : '—'}</strong>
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
            ? 'No plano anual, um único Pix do valor anual é gerado depois dos 7 dias grátis e quita os próximos 12 meses.'
            : 'No plano mensal, cada vencimento gera um novo QR Code/Pix Copia e Cola.'}
        </p>
      )}

      {currentInv && currentInv.status === 'open' && !charge && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
          <span>
            Fatura {currentInv.period} em aberto ({brl(currentInv.amount)})
            {currentInv.dueAt ? ` com vencimento em ${brtDate(currentInv.dueAt)}` : ''}.
            Clique em <strong>Ver ou pagar cobrança</strong> para exibir o QR Code / Pix Copia e Cola.
          </span>
          {currentInv.hostedInvoiceUrl && (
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
            Fatura {currentInv.period} quitada ({brl(currentInv.amount)})
            {currentInv.paidAt ? ` em ${brtDate(currentInv.paidAt)}` : ''}.
          </span>
          {currentInv.hostedInvoiceUrl && (
            <a href={currentInv.hostedInvoiceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">
              Ver comprovante <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}

      {subscription.provider === 'asaas' && !isCanceled && !setupPending && !charge && !subscription.hasPayerTaxId && (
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
              ? ' Como o trial ainda não começou, nenhum dia grátis será perdido.'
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
