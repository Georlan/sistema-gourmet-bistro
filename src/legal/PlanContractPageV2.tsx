import React, { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  FileText,
  Gift,
  Info,
  Lock,
  Mail,
  Phone,
  Printer,
  QrCode,
  ShieldCheck,
  Store,
  User,
} from 'lucide-react';
import { KOMA_WORDMARK_ON_DARK_SRC } from '../brand/komaBrand';
import { API_BASE_URL } from '../config/api';
import { trackOperationalAction } from '../analytics';
import {
  SUBSCRIPTION_PLANS,
  ONLINE_ORDER_COMMISSION_ENABLED,
  formatCurrency,
  formatPercentage,
  getSubscriptionPricing,
  type SubscriptionPlanId,
} from '../config/subscriptionPlans';
import {
  LEGAL_SOURCE_BLOB_SHA,
  LEGAL_SOURCE_COMMIT,
  contractLegalBundle,
} from './legalEvidence';
import { LEGAL_PROVIDER_NAME, LEGAL_VERSION } from './legalContent';
import { getOperatorSession } from '../utils/authSession';
import { isValidCpf, taxIdKind } from './taxId';
import './legal.css';
import './planSubscriptionFlow.css';
import './paymentOptionsCatalog.css';

type BillingMethod = 'pix' | 'credit_card' | 'debit_card' | 'boleto' | 'pix_automatic';
type BillingCycle = 'mensal' | 'anual';
type OperationProfile = 'generic' | 'pizzaria' | 'acai' | 'churrasco' | 'marmitaria';

type BackendPaymentOption = {
  id: string;
  method: BillingMethod;
  label: string;
  availabilityStatus: 'available' | 'pending_homologation' | 'blocked_kyc';
  availabilityReason?: string | null;
} & (
  | { available: false }
  | {
      available: true;
      description: string;
      totalAmount: string;
      surchargeAmount: string;
      differenceVsPix?: string | null;
      installments?: number;
      installmentAmount?: string | null;
      isRecurring?: boolean;
    }
);

type BackendPaymentCatalog = {
  catalogVersion: string;
  provider: string;
  plan: string;
  billingCycle: BillingCycle;
  trialDays: number;
  chargeToday: string;
  baseMonthlyPrice: string;
  annualDiscountRate: string;
  annualDiscountAmount: string;
  annualTotal: string;
  renewalTerms: string;
  options: BackendPaymentOption[];
};

const OPERATION_PROFILE_OPTIONS: Array<{ value: OperationProfile; label: string }> = [
  { value: 'pizzaria', label: 'Pizzaria' },
  { value: 'marmitaria', label: 'Marmitaria / Quentinhas' },
  { value: 'acai', label: 'Açaí' },
  { value: 'churrasco', label: 'Churrasco' },
  { value: 'generic', label: 'Outro tipo de operação' },
];

type ContractForm = {
  contractingPartyName: string;
  taxId: string;
  responsibleName: string;
  representativeTaxId: string;
  representativeRole: string;
  email: string;
  phone: string;
  restaurantName: string;
  operationProfile: OperationProfile | '';
};

type ContractReceipt = {
  protocol: string;
  acceptedAtBrasilia: string;
  contractingParty: {
    name: string;
    taxId: string;
    taxIdKind: string;
    restaurantName: string;
    email: string;
    phone: string;
  };
  representative: { name: string; taxId: string; role: string };
  commercial: {
    plan: string;
    billingCycle: string;
    fixedMonthlyPrice: string;
    billingAmount?: string;
    annualMonthlyEquivalent?: string | null;
    marketplaceRate: string;
  };
  documents: {
    version: string;
    terms: { hash: string };
    commercial: { hash: string };
  };
  evidence: { sourceIp: string };
};

type ActivationResult = {
  restaurantId?: string;
  status?: 'ready' | 'awaiting_release' | 'already_activated';
  message?: string;
  slug?: string;
  trialDays?: number;
  trialEndsAt?: string;
  trialPolicy?: 'acceptance_anchored_v1';
  trialMaterializationPending?: boolean;
  activationToken?: string;
};

type BillingCapabilities = {
  credit_card: boolean;
  pix: boolean;
  boleto?: boolean;
  pixAutomatic?: boolean;
  pixMode?: string;
  checkoutVersion?: string;
  publicKey?: string;
  environment?: string;
  isTestMode?: boolean;
};

type SavedSignup = {
  id: string;
  token?: string;
  data: {
    plan: SubscriptionPlanId;
    billing_cycle: BillingCycle;
    restaurant_name: string;
    operation_profile?: OperationProfile;
    responsible_name: string;
    email: string;
    phone: string;
  };
  receipt?: ContractReceipt | null;
  activation?: ActivationResult | null;
  preActivationCancelled?: boolean;
};

const EMPTY_FORM: ContractForm = {
  contractingPartyName: '',
  taxId: '',
  responsibleName: '',
  representativeTaxId: '',
  representativeRole: '',
  email: '',
  phone: '',
  restaurantName: '',
  operationProfile: '',
};

function resolvePlanId(): SubscriptionPlanId {
  const [, rawPlanId] = window.location.pathname.split('/').filter(Boolean);
  return rawPlanId === 'pocket' || rawPlanId === 'pro' || rawPlanId === 'premium' ? rawPlanId : 'pro';
}

function resolveBillingCycle(): BillingCycle {
  return new URLSearchParams(window.location.search).get('cobranca') === 'anual' ? 'anual' : 'mensal';
}

function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function contractErrorMessage(detail: unknown): string {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => (item && typeof item === 'object' && 'msg' in item ? String(item.msg) : ''))
      .filter(Boolean);
    if (messages.length) return messages.join(' · ');
  }
  return 'Não foi possível registrar a contratação.';
}

function formatReceiptDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeStyle: 'medium' }).format(date);
}

export default function PlanContractPageV2() {
  const initialPlanId = useMemo(resolvePlanId, []);
  const initialCycle = useMemo(resolveBillingCycle, []);
  const returnedFromProvider = useMemo(() => {
    const value = new URLSearchParams(window.location.search).get('retorno');
    return value === 'saldo-mercadopago' || value === 'account-money'
      || value === 'mercado-pago' || value === 'pix-automatico';
  }, []);
  const isLinkRequested = useMemo(
    () => new URLSearchParams(window.location.search).get('vincular') === '1',
    [],
  );
  const operatorSession = useMemo(
    () => (isLinkRequested ? getOperatorSession('caixa') : null),
    [isLinkRequested],
  );
  const [linkedTenant, setLinkedTenant] = useState<{
    id: string;
    name: string;
    slug: string;
    plan: SubscriptionPlanId;
    operationProfile: OperationProfile;
  } | null>(null);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedPlanId, setSelectedPlanId] = useState<SubscriptionPlanId>(initialPlanId);
  const [billingCycle, setBillingCycle] = useState<BillingCycle>(initialCycle);
  const [billingMethod, setBillingMethod] = useState<BillingMethod>('pix');
  const [paymentCatalog, setPaymentCatalog] = useState<BackendPaymentCatalog | null>(null);
  const [paymentCatalogFailed, setPaymentCatalogFailed] = useState(false);
  const [form, setForm] = useState<ContractForm>(EMPTY_FORM);
  const [accepted, setAccepted] = useState(false);
  const [requestId, setRequestId] = useState(newRequestId);
  const [signupToken, setSignupToken] = useState('');
  const [resumeCandidate, setResumeCandidate] = useState<SavedSignup | null>(null);
  const [signupNotice, setSignupNotice] = useState('');
  const [receipt, setReceipt] = useState<ContractReceipt | null>(null);
  const [activationResult, setActivationResult] = useState<ActivationResult | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCheckingBilling, setIsCheckingBilling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showReceipt, setShowReceipt] = useState(false);
  const [preActivationCancelled, setPreActivationCancelled] = useState(false);
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [cancelBlocked, setCancelBlocked] = useState(false);
  const [legalMismatch, setLegalMismatch] = useState(false);
  const cancelPending = useRef(false);
  const [capabilities, setCapabilities] = useState<BillingCapabilities>({
    credit_card: false,
    pix: false,
    boleto: false,
    pixAutomatic: false,
    checkoutVersion: '',
    publicKey: '',
  });

  // Cada etapa substitui o conteúdo da anterior. Voltar ao topo evita que
  // o formulário de pagamento abra fora da área visível, sobretudo no celular.
  const checkoutComplete = Boolean(activationResult);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'auto' }));
    return () => window.cancelAnimationFrame(frame);
  }, [step, checkoutComplete]);

  const [cardNumber, setCardNumber] = useState('');
  const [cardHolder, setCardHolder] = useState('');
  const [cardExp, setCardExp] = useState('');
  const [cardCvv, setCardCvv] = useState('');
  const [cardDoc, setCardDoc] = useState('');

  const activePlanId = useMemo<SubscriptionPlanId>(() => {
    const value = receipt?.commercial.plan?.toLowerCase().trim();
    return value === 'pocket' || value === 'pro' || value === 'premium' ? value : selectedPlanId;
  }, [receipt, selectedPlanId]);
  const activeBillingCycle = useMemo<BillingCycle>(() => {
    const value = receipt?.commercial.billingCycle?.toLowerCase().trim();
    return value === 'anual' || value === 'annual' ? 'anual' : receipt ? 'mensal' : billingCycle;
  }, [receipt, billingCycle]);
  const plan = useMemo(
    () => SUBSCRIPTION_PLANS.find((candidate) => candidate.id === activePlanId) ?? SUBSCRIPTION_PLANS[1],
    [activePlanId],
  );
  const pricing = useMemo(() => {
    if (!receipt) return getSubscriptionPricing(plan.price);
    const fixedMonthlyPrice = Number.parseFloat(receipt.commercial.fixedMonthlyPrice);
    const monthly = Number.isFinite(fixedMonthlyPrice) ? fixedMonthlyPrice : plan.price;
    const acceptedAnnualTotal = Number.parseFloat(receipt.commercial.billingAmount || '');
    const annualTotal = activeBillingCycle === 'anual' && Number.isFinite(acceptedAnnualTotal)
      ? acceptedAnnualTotal
      : getSubscriptionPricing(monthly).annualTotal;
    return {
      monthly,
      annualTotal,
      annualMonthlyEquivalent: annualTotal / 12,
      annualSavings: monthly * 12 - annualTotal,
    };
  }, [receipt, plan.price, activeBillingCycle]);
  const marketplaceRate = receipt
    ? Number.parseFloat(receipt.commercial.marketplaceRate)
    : plan.splitFeeRate;
  const fixedBillingRequired = receipt
    ? Number.parseFloat(receipt.commercial.fixedMonthlyPrice) > 0
    : plan.price > 0;
  const checkoutV5 = capabilities.checkoutVersion === "v5";
  const visiblePaymentCatalog = checkoutV5 && !receipt && paymentCatalog?.plan === activePlanId && paymentCatalog?.billingCycle === activeBillingCycle ? paymentCatalog : null;
  // V5 has only the Pix-by-cycle flow. No old quote or local calculation authorizes
  // a new V5 acceptance; a historical signed receipt remains independent.
  const pixQuote = visiblePaymentCatalog?.options.find(
    (option) => option.method === 'pix' && option.available
      && option.surchargeAmount === '0.00'
      && /^\d+\.\d{2}$/.test(option.totalAmount)
      && Number(option.totalAmount) > 0,
  );
  const confirmedPixTotal = pixQuote?.available ? Number(pixQuote.totalAmount) : null;
  const pixQuoteRequired = checkoutV5 && !receipt && fixedBillingRequired;
  const pixQuoteMissing = pixQuoteRequired && confirmedPixTotal === null;
  const pixQuotePending = pixQuoteMissing && capabilities.pix;
  const acceptedAmount = Number.parseFloat(receipt?.commercial.billingAmount || '');
  const baseCycleAmount = activeBillingCycle === 'anual' ? pricing.annualTotal : pricing.monthly;
  const nextChargeAmount = !fixedBillingRequired ? 0 : receipt && Number.isFinite(acceptedAmount)
    ? acceptedAmount
    : confirmedPixTotal ?? baseCycleAmount;
  const contractLocked = Boolean(receipt);
  const contractingTaxKind = taxIdKind(form.taxId);
  const isCompany = contractingTaxKind === 'cnpj';
  const representativeName = isCompany ? form.responsibleName.trim() : form.contractingPartyName.trim();
  const representativeTaxId = isCompany ? form.representativeTaxId.trim() : form.taxId.trim();
  const representativeRole = isCompany ? form.representativeRole.trim() : 'Titular da contratação';
  const representativeValid = Boolean(representativeName) && isValidCpf(representativeTaxId) && Boolean(representativeRole);
  const baseFieldsValid =
    form.contractingPartyName.trim().length >= 2
    && Boolean(contractingTaxKind)
    && form.restaurantName.trim().length >= 2
    && Boolean(form.operationProfile)
    && form.email.includes('@')
    && form.phone.replace(/\D/g, '').length >= 8;
  const methodAvailable = !fixedBillingRequired || (
    billingMethod === 'pix' ? capabilities.pix && (!pixQuoteRequired || confirmedPixTotal !== null)
    : billingMethod === 'credit_card' && !checkoutV5 && capabilities.credit_card
  );
  const cardFieldsValid =
    cardNumber.replace(/\D/g, '').length >= 13
    && cardHolder.trim().length >= 2
    && /^\d{2}\/\d{2,4}$/.test(cardExp.trim())
    && /^\d{3,4}$/.test(cardCvv.trim());
  const paymentFieldsValid = !fixedBillingRequired || billingMethod !== 'credit_card' || cardFieldsValid;
  const canContinue = methodAvailable
    && ((baseFieldsValid && representativeValid && accepted) || Boolean(receipt))
    && paymentFieldsValid
    && !isSubmitting
    && !activationResult && !preActivationCancelled && !cancelBusy && !cancelConfirm && !cancelBlocked && (!legalMismatch || Boolean(receipt));

  const billingMethodLabel = billingMethod === 'pix'
    ? 'Pix imediato'
    : billingMethod === 'boleto'
      ? 'Boleto'
      : billingMethod === 'pix_automatic'
        ? 'Pix Automático'
        : billingMethod === 'debit_card'
          ? 'Cartão de débito'
          : 'Cartão de crédito';
  const pixManualMode = capabilities.pixMode === 'manual_post_trial';
  // A resumed receipt retains its own legal version. A linked account is not
  // assumed to be a first commercial acceptance until the backend confirms it.
  const firstPublicContract = !isLinkRequested && !linkedTenant && (!receipt || receipt.documents.version === LEGAL_VERSION);
  const acceptanceAnchored = firstPublicContract && (receipt?.documents.version || LEGAL_VERSION) === '3.8.1';
  const trialCopy = acceptanceAnchored
    ? 'Na primeira contratação, são 7 dias grátis completos desde o aceite comercial. A implantação não reinicia nem adia a contagem.'
    : firstPublicContract
      ? 'Na primeira contratação, os 7 dias grátis começam após os quatro itens essenciais e a liberação da operação.'
      : 'Na vinculação ou reaceite, o calendário existente é preservado; confira o período e os vencimentos no painel.';
  const paymentTiming = acceptanceAnchored ? 'no vencimento, após os 7 dias desde o primeiro aceite'
    : firstPublicContract ? 'após a implantação e os 7 dias grátis' : 'no vencimento previsto no calendário da conta';
  const acceptanceChargeCopy = firstPublicContract ? 'Cobrança no aceite: R$ 0.' : 'O aceite não reinicia o período gratuito; cobranças existentes seguem o calendário da conta.';
  const paymentSummaryCopy = `${acceptanceChargeCopy} ${trialCopy}`;

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API_BASE_URL}/api/contracts/payment-methods-v2`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) return;
        const payload = await response.json();
        if (payload.legalVersion && (payload.legalVersion !== LEGAL_VERSION ||
            payload.legalSourceCommit !== LEGAL_SOURCE_COMMIT || payload.legalSourceBlobSha !== LEGAL_SOURCE_BLOB_SHA)) {
          setLegalMismatch(true);
          setError('Os termos foram atualizados. Recarregue a página antes de registrar um novo aceite.');
          return;
        }
        setLegalMismatch(false);
        const isV5 = payload.checkoutVersion === 'v5';
        const publicKey = typeof payload.publicKey === 'string' ? payload.publicKey : '';
        const ccAvailable = !isV5 && Boolean(payload.credit_card) && /^(TEST-|APP_USR-)/.test(publicKey);
        const pixAvailable = Boolean(payload.pix);
        setCapabilities({
          credit_card: ccAvailable,
          pix: pixAvailable,
          boleto: false,
          pixAutomatic: false,
          pixMode: String(payload.pixMode || ''),
          checkoutVersion: isV5 ? 'v5' : 'legacy',
          publicKey,
          environment: payload.environment,
          isTestMode: Boolean(payload.isTestMode),
        });
        setBillingMethod(ccAvailable ? 'credit_card' : 'pix');
      })
      .catch(() => { /* cadastro continua recuperável */ });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!checkoutV5 || contractLocked) return;
    setPaymentCatalog(null);
    setPaymentCatalogFailed(false);
    const controller = new AbortController();
    const params = new URLSearchParams({
      plan: activePlanId,
      billing_cycle: activeBillingCycle,
    });
    fetch(`${API_BASE_URL}/api/contracts/payment-options?${params.toString()}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Cotação indisponível');
        const payload = await response.json() as BackendPaymentCatalog;
        if (controller.signal.aborted) return;
        if (!Array.isArray(payload.options) || payload.plan !== activePlanId || payload.billingCycle !== activeBillingCycle) {
          throw new Error('Cotação incompatível com o plano selecionado');
        }
        setPaymentCatalog(payload);
      })
      .catch(() => {
        if (!controller.signal.aborted) setPaymentCatalogFailed(true);
      });
    return () => controller.abort();
  }, [checkoutV5, contractLocked, activePlanId, activeBillingCycle]);

  useEffect(() => {
    if (!isLinkRequested || !operatorSession?.token) return;
    const controller = new AbortController();
    fetch(`${API_BASE_URL}/api/onboarding/status`, {
      headers: { Authorization: `Bearer ${operatorSession.token}` },
      signal: controller.signal,
    })
      .then(async response => {
        if (!response.ok) return;
        const payload = await response.json();
        const rest = payload?.restaurant;
        const onboarding = payload?.onboarding;
        if (!rest?.id || onboarding?.contractLinked) return;
        const rawPlan = String(rest.plan || '').toLowerCase();
        const validPlan: SubscriptionPlanId =
          rawPlan === 'pocket' || rawPlan === 'pro' || rawPlan === 'premium' ? rawPlan : initialPlanId;
        const rawProfile = String(rest.operationProfile || 'generic') as OperationProfile;
        setLinkedTenant({
          id: String(rest.id),
          name: String(rest.name || ''),
          slug: String(rest.slug || ''),
          plan: validPlan,
          operationProfile: rawProfile,
        });
        setSelectedPlanId(validPlan);
        setBillingMethod('pix');
        setForm(previous => ({
          ...previous,
          restaurantName: String(rest.name || previous.restaurantName),
          operationProfile: rawProfile || previous.operationProfile,
          responsibleName: previous.responsibleName || String(payload?.operator?.name || operatorSession.user?.nome || ''),
          contractingPartyName: previous.contractingPartyName || String(payload?.operator?.name || operatorSession.user?.nome || ''),
          email: previous.email || String(payload?.operator?.email || ''),
          phone: previous.phone || String(payload?.operator?.phone || ''),
        }));
        setSignupNotice(
          `Vinculando contratação ao restaurante #${rest.id} (${rest.name}). Seu cardápio, categorias e horários serão preservados.`,
        );
        setStep(3);
      })
      .catch(() => { /* segue fluxo normal se indisponível */ });
    return () => controller.abort();
  }, [initialPlanId, isLinkRequested, operatorSession]);

  useEffect(() => {
    document.title = `Contratar ${plan.name} | KÔMA`;
  }, [plan.name]);

  useEffect(() => {
    if (contractLocked) return;
    const params = new URLSearchParams(window.location.search);
    params.set('cobranca', billingCycle);
    params.delete('retorno');
    window.history.replaceState(null, '', `/contratar/${selectedPlanId}?${params.toString()}`);
  }, [billingCycle, selectedPlanId, contractLocked]);

  useEffect(() => {
    let token = '';
    try { token = localStorage.getItem('koma_signup_resume') || ''; } catch { /* storage opcional */ }
    if (!token) return;
    const controller = new AbortController();
    fetch(`${API_BASE_URL}/api/signups/current`, {
      headers: { 'X-Signup-Token': token },
      signal: controller.signal,
    })
      .then(async response => {
        if (response.status === 404) {
          try { localStorage.removeItem('koma_signup_resume'); } catch { /* storage opcional */ }
          return;
        }
        if (!response.ok) return;
        const saved = await response.json() as SavedSignup;
        if(saved.preActivationCancelled === true) {
          setSignupToken(token);
          setReceipt(saved.receipt || null);
          setPreActivationCancelled(true);
        } else setResumeCandidate({ ...saved, token });
      })
      .catch(() => { /* nova contratação permanece disponível */ });
    return () => controller.abort();
  }, []);

  const applySavedSignup = (saved: SavedSignup) => {
    const token = saved.token || '';
    setSignupToken(token);
    setPreActivationCancelled(saved.preActivationCancelled === true);
    setRequestId(saved.id);
    setSelectedPlanId(saved.data.plan);
    setBillingCycle(saved.data.billing_cycle);
    setForm(previous => ({
      ...previous,
      restaurantName: saved.data.restaurant_name,
      operationProfile: saved.data.operation_profile || '',
      responsibleName: saved.data.responsible_name,
      contractingPartyName: saved.receipt?.contractingParty.name || saved.data.responsible_name,
      taxId: saved.receipt?.contractingParty.taxId || '',
      email: saved.data.email,
      phone: saved.data.phone,
      representativeTaxId: saved.receipt?.representative.taxId || '',
      representativeRole: saved.receipt?.representative.role || '',
    }));
    if (saved.receipt) {
      setReceipt(saved.receipt);
      setAccepted(true);
    }
    if (saved.activation) setActivationResult(saved.activation);
    setResumeCandidate(null);
    setStep(saved.receipt ? 3 : 2);
    setSignupNotice(returnedFromProvider
      ? 'Retomamos sua inscrição após a autorização no Mercado Pago.'
      : 'Inscrição recuperada. Você pode continuar de onde parou.');
  };

  useEffect(() => {
    if (returnedFromProvider && resumeCandidate?.receipt) applySavedSignup(resumeCandidate);
    // Only the hosted provider return should auto-resume a saved contract.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnedFromProvider, resumeCandidate]);

  const startFresh = () => {
    try { localStorage.removeItem('koma_signup_resume'); } catch { /* storage opcional */ }
    setResumeCandidate(null);
    setPreActivationCancelled(false);
    setCancelConfirm(false);
    setCancelError('');
    setCancelBlocked(false);
    setSignupToken('');
    setReceipt(null);
    setAccepted(false);
    setActivationResult(null);
    setRequestId(newRequestId());
    setStep(1);
    setSignupNotice('Nova contratação iniciada.');
  };

  useEffect(() => {
    if (!receipt || activationResult || preActivationCancelled || cancelBusy) return;
    let active = true;
    const checkBilling = async () => {
      if (document.hidden) return;
      try {
        const response = await fetch(`${API_BASE_URL}/api/contracts/${receipt.protocol}/billing/status`);
        if (!response.ok) return;
        const payload = await response.json();
        if (!active) return;
        if (payload.paymentMethodType === 'pix' || payload.paymentMethodType === 'credit_card') {
          setBillingMethod(payload.paymentMethodType);
        }
        if (payload.billingStatus === 'ready' && !payload.isActivated) {
          setActivationResult({ status: 'awaiting_release', message: 'Meio de pagamento confirmado. A contratação segue para liberação.' });
        } else if (payload.isActivated && payload.restaurantId) {
          setActivationResult({ restaurantId: String(payload.restaurantId), slug: payload.slug });
        }
      } catch { /* estado é recuperável ao recarregar */ }
    };
    void checkBilling();
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void checkBilling();
    }, 5000);
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void checkBilling();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [receipt, activationResult, preActivationCancelled, cancelBusy]);

  const updateField = (field: keyof ContractForm, value: string) => {
    if (contractLocked) return;
    setForm(current => ({ ...current, [field]: value }));
    setError(null);
  };

  const copyValue = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch { setCopied(false); }
  };

  const handleSwitchPlanOrCycle = async () => {
    if (!receipt) {
      setStep(1);
      return;
    }
    setIsCheckingBilling(true);
    setError(null);
    try {
      const response = await fetch(`${API_BASE_URL}/api/contracts/${receipt.protocol}/billing/status`);
      if (response.ok) {
        const payload = await response.json();
        const billingStatus = String(payload.billingStatus || '').trim().toLowerCase();
        const hasActiveBilling = Boolean(payload.isActivated)
          || Boolean(payload.restaurantId)
          || (Boolean(payload.paymentMethodType) && (billingStatus === 'pending' || billingStatus === 'ready'));
        if (hasActiveBilling) {
          setError('Esta contratação possui um meio financeiro em andamento. Cancele a tentativa antes de iniciar outro plano ou ciclo.');
          return;
        }
      } else if (response.status !== 404) {
        setError('Não foi possível verificar o estado financeiro. Tente novamente.');
        return;
      }
    } catch {
      setError('Falha de conexão ao verificar a contratação. Tente novamente.');
      return;
    } finally {
      setIsCheckingBilling(false);
    }
    setReceipt(null);
    setAccepted(false);
    setActivationResult(null);
    setSignupToken('');
    setRequestId(newRequestId());
    try { localStorage.removeItem('koma_signup_resume'); } catch { /* storage opcional */ }
    setSignupNotice('Inscrição anterior encerrada para edição. Seus dados foram preservados.');
    setStep(1);
  };

  const saveSignup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsSubmitting(true);
    setError(null);
    try {
      const response = await fetch(`${API_BASE_URL}/api/signups${signupToken ? '/current' : ''}`, {
        method: signupToken ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(signupToken ? { 'X-Signup-Token': signupToken } : {}),
        },
        body: JSON.stringify({
          event_ref: new URLSearchParams(window.location.search).get("event_ref") || undefined,
          restaurant_name: form.restaurantName,
          operation_profile: form.operationProfile,
          responsible_name: form.responsibleName,
          email: form.email,
          phone: form.phone,
          plan: selectedPlanId,
          billing_cycle: billingCycle,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(contractErrorMessage(data.detail));
      setSignupToken(data.token);
      setRequestId(data.id);
      try { localStorage.setItem('koma_signup_resume', data.token); } catch { /* storage opcional */ }
      setSignupNotice(data.message);
      setForm(previous => ({ ...previous, contractingPartyName: previous.contractingPartyName || previous.responsibleName }));
      setStep(3);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Não foi possível salvar a inscrição.');
    } finally { setIsSubmitting(false); }
  };

  const createAcceptance = async (): Promise<ContractReceipt> => {
    if (receipt) return receipt;
    if (signupToken) {
      const updated = await fetch(`${API_BASE_URL}/api/signups/current`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-Signup-Token': signupToken },
        body: JSON.stringify({
          event_ref: new URLSearchParams(window.location.search).get("event_ref") || undefined,
          restaurant_name: form.restaurantName,
          operation_profile: form.operationProfile,
          responsible_name: representativeName,
          email: form.email,
          phone: form.phone,
          plan: selectedPlanId,
          billing_cycle: billingCycle,
        }),
      });
      if (!updated.ok) throw new Error('Não foi possível atualizar sua inscrição.');
    }
    const response = await fetch(`${API_BASE_URL}/api/contracts/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Request-ID': requestId },
      body: JSON.stringify({
        request_id: requestId,
        signup_token: signupToken || undefined,
        contracting_party_name: form.contractingPartyName.trim(),
        contracting_party_tax_id: form.taxId.trim(),
        event_ref: new URLSearchParams(window.location.search).get("event_ref") || undefined,
        restaurant_name: form.restaurantName.trim(),
        representative_name: representativeName,
        representative_tax_id: representativeTaxId,
        representative_role: representativeRole,
        email: form.email.trim(),
        phone: form.phone.trim(),
        plan: selectedPlanId,
        billing_cycle: billingCycle,
        powers_declared: true,
        legal_version: LEGAL_VERSION,
        legal_source_commit: LEGAL_SOURCE_COMMIT,
        legal_source_blob_sha: LEGAL_SOURCE_BLOB_SHA,
        documents: contractLegalBundle(),
      }),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new Error(contractErrorMessage(payload?.detail));
    const nextReceipt = payload.receipt as ContractReceipt;
    setReceipt(nextReceipt);
    return nextReceipt;
  };

  const tokenizeCard = async (): Promise<string> => {
    const mpPublicKey = capabilities.publicKey;
    if (checkoutV5) throw new Error('Cartão anterior indisponível no checkout atual.');
    if (!mpPublicKey || (!mpPublicKey.startsWith('TEST-') && !mpPublicKey.startsWith('APP_USR-'))) {
      throw new Error('Pagamento por cartão está temporariamente indisponível.');
    }
    const [expMonth, expYear] = cardExp.split('/').map(value => value.trim());
    const cleanDoc = (cardDoc || representativeTaxId || form.taxId).replace(/\D/g, '');
    const response = await fetch(`https://api.mercadopago.com/v1/card_tokens?public_key=${encodeURIComponent(mpPublicKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        card_number: cardNumber.replace(/\D/g, ''),
        expiration_month: Number.parseInt(expMonth || '0', 10),
        expiration_year: expYear?.length === 2 ? Number.parseInt(`20${expYear}`, 10) : Number.parseInt(expYear || '0', 10),
        security_code: cardCvv.trim(),
        cardholder: {
          name: cardHolder.trim(),
          identification: { type: cleanDoc.length > 11 ? 'CNPJ' : 'CPF', number: cleanDoc },
        },
      }),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.id) throw new Error(payload?.cause?.[0]?.description || payload?.message || 'Não foi possível autorizar o cartão.');
    return String(payload.id);
  };

  const handleCheckout = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    trackOperationalAction('signup_checkout', billingMethod, canContinue ? 'requested' : 'blocked');
    if (!canContinue) return;
    setIsSubmitting(true);
    setError(null);
    try {
      if (linkedTenant && operatorSession?.token) {
        const selfAcceptRes = await fetch(`${API_BASE_URL}/api/contracts/self-accept`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${operatorSession.token}`,
            'X-Request-ID': requestId,
          },
          body: JSON.stringify({
            request_id: requestId,
            contracting_party_name: form.contractingPartyName.trim(),
            contracting_party_tax_id: form.taxId.trim(),
            restaurant_name: form.restaurantName.trim(),
            representative_name: representativeName,
            representative_tax_id: representativeTaxId,
            representative_role: representativeRole,
            email: form.email.trim(),
            phone: form.phone.trim(),
            plan: selectedPlanId,
            billing_cycle: billingCycle,
            payment_method_type: billingMethod,
            powers_declared: true,
            legal_version: LEGAL_VERSION,
            legal_source_commit: LEGAL_SOURCE_COMMIT,
            legal_source_blob_sha: LEGAL_SOURCE_BLOB_SHA,
            documents: contractLegalBundle(),
          }),
        });
        const selfPayload = await selfAcceptRes.json().catch(() => null);
        if (!selfAcceptRes.ok) throw new Error(contractErrorMessage(selfPayload?.detail));
        setReceipt(selfPayload.receipt as ContractReceipt);
        trackOperationalAction('signup_checkout', billingMethod, 'succeeded');
        setActivationResult({
          restaurantId: String(selfPayload.restaurantId || linkedTenant.id),
          status: selfPayload.status === 'ready' ? 'ready' : 'awaiting_release',
          message: selfPayload.message,
          slug: selfPayload.slug || linkedTenant.slug,
          trialDays: selfPayload.trialPolicy === 'acceptance_anchored_v1' ? 7 : undefined,
          trialPolicy: selfPayload.trialPolicy,
          trialEndsAt: selfPayload.trialEndsAt,
          trialMaterializationPending: selfPayload.trialMaterializationPending,
        });
        return;
      }

      const activeReceipt = await createAcceptance();
      const freeFixedContract = Number.parseFloat(activeReceipt.commercial.fixedMonthlyPrice) === 0;
      let response: Response;
      if (freeFixedContract) {
        response = await fetch(
          `${API_BASE_URL}/api/contracts/${activeReceipt.protocol}/billing/activate-free`,
          { method: 'POST' },
        );
      } else if (billingMethod === 'pix') {
        response = await fetch(`${API_BASE_URL}/api/contracts/${activeReceipt.protocol}/billing/pix/select`, { method: 'POST' });
      } else if (!checkoutV5 && billingMethod === 'credit_card' && capabilities.credit_card) {
        response = await fetch(`${API_BASE_URL}/api/contracts/${activeReceipt.protocol}/billing/setup`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            payment_method_type: 'credit_card',
            payer_email: form.email.trim(),
            card_token_id: await tokenizeCard(),
          }),
        });
      } else {
        throw new Error(`${billingMethodLabel} está indisponível para esta contratação.`);
      }
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(contractErrorMessage(payload?.detail));
      trackOperationalAction('signup_checkout', billingMethod, 'succeeded');
      setActivationResult({
        restaurantId: payload.restaurantId ? String(payload.restaurantId) : undefined,
        status: payload.status,
        message: payload.message,
        slug: payload.slug || undefined,
        trialDays: payload.trialDays,
        trialPolicy: payload.trialPolicy,
        trialMaterializationPending: payload.trialMaterializationPending,
        trialEndsAt: payload.trialEndsAt || undefined,
        activationToken: payload.activationToken || undefined,
      });
    } catch (checkoutError) {
      trackOperationalAction('signup_checkout', billingMethod, 'failed');
      setError(checkoutError instanceof Error ? checkoutError.message : 'Não foi possível processar a contratação.');
    } finally { setIsSubmitting(false); }
  };

  const cancellationReceipt = receipt || resumeCandidate?.receipt;
  const cancellationToken = signupToken || resumeCandidate?.token;
  const cancellationActivation = activationResult || resumeCandidate?.activation;
  const cancellationAvailable = !isLinkRequested && !linkedTenant && !preActivationCancelled &&
    cancellationReceipt?.documents.version === '3.8.1' && Boolean(cancellationToken) &&
    (!cancellationActivation || cancellationActivation.status === 'awaiting_release' || Boolean(cancellationActivation.activationToken));

  const cancelPreActivation = async () => {
    if (!cancellationAvailable || !cancellationToken || !cancelConfirm || cancelPending.current || cancelBlocked || isSubmitting) return;
    cancelPending.current=true;
    setCancelBusy(true);
    setCancelError('');
    try {
      const response = await fetch(`${API_BASE_URL}/api/signups/current/cancel`, {
        method: 'POST', headers: {'X-Signup-Token': cancellationToken},
      });
      const result = await response.json().catch(() => null);
      if (response.status === 409) {
        setCancelBlocked(true);
        setCancelConfirm(false);
        setCancelError('A contratação não pode ser cancelada aqui. Se já vinculada, acesse Meu Plano para cancelar a renovação.');
        return;
      }
      if (!response.ok || result?.status !== 'cancelled' || result?.cancelled !== true)
        throw new Error('Cancelamento não confirmado. Confira o estado da contratação antes de tentar novamente.');
      setSignupToken(cancellationToken);
      if(cancellationReceipt)setReceipt(cancellationReceipt);
      setResumeCandidate(null);
      setPreActivationCancelled(true);
      setCancelConfirm(false);
    } catch (err) {
      setCancelError(err instanceof Error ? err.message : 'Não foi possível confirmar o cancelamento.');
    } finally {
      cancelPending.current=false;
      setCancelBusy(false);
    }
  };

  const cancellationControl = cancellationAvailable ? (
    <div className="koma-sub-locked-note" data-testid="pre-activation-cancel">
      <div><strong>Cancelar contratação antes da liberação</strong><p>Sem cobrança de mensalidade antecipada. Se a conta administrativa já estiver ativada, gerencie a assinatura em Meu Plano.</p></div>
      {cancelBlocked ? null : !cancelConfirm ? <button type="button" disabled={cancelBusy||isSubmitting} onClick={()=>{setCancelConfirm(true);setCancelError('');}}>Cancelar contratação</button> :
        <><p>Confirmar o cancelamento desta contratação? O acesso pendente não será liberado.</p><button type="button" disabled={cancelBusy} onClick={()=>setCancelConfirm(false)}>Voltar</button><button type="button" disabled={cancelBusy} onClick={()=>void cancelPreActivation()}>{cancelBusy?'Cancelando…':'Confirmar cancelamento'}</button></>}
      {cancelError && <p role="alert">{cancelError} <a href="/?view=caixa&go=assinatura_meu_plano">Meu Plano</a></p>}
    </div>
  ) : null;

  if (preActivationCancelled) {
    return <div className="koma-sub-wrapper">
      <header className="koma-sub-header"><a href="/" className="koma-sub-brand" aria-label="Voltar para o KÔMA"><img src={KOMA_WORDMARK_ON_DARK_SRC} alt="KÔMA"/></a></header>
      <main className="koma-sub-success-page"><section className="koma-sub-success-card" data-testid="pre-activation-cancelled">
        <span className="koma-sub-eyebrow">CONTRATAÇÃO CANCELADA</span>
        <h1>Contratação cancelada.</h1>
        <p>Não haverá liberação de acesso nem seleção de meio de pagamento nesta contratação. Nenhuma nova cobrança é emitida por este cancelamento.</p>
        {receipt && <p>Protocolo preservado: {receipt.protocol}</p>}
        <a href="/" className="koma-sub-primary-action">Voltar para o KÔMA <ArrowRight size={18}/></a>
      </section></main>
    </div>;
  }

  if (activationResult && receipt) {
    const pixSelected = fixedBillingRequired && billingMethod === 'pix';
    return (
      <div className="koma-sub-wrapper">
        <header className="koma-sub-header">
          <a href="/" className="koma-sub-brand" aria-label="Voltar para o KÔMA"><img src={KOMA_WORDMARK_ON_DARK_SRC} alt="KÔMA" /></a>
          <span className="koma-sub-secure"><ShieldCheck size={15} /> Ativação segura</span>
        </header>
        <main className="koma-sub-success-page">
          <section className="koma-sub-success-card">
            <span className="koma-sub-success-icon"><CheckCircle2 size={32} /></span>
            <span className="koma-sub-eyebrow">{activationResult.status === 'awaiting_release' ? 'CONTRATAÇÃO RECEBIDA' : 'CONTRATAÇÃO CONCLUÍDA'}</span>
            <h1>{activationResult.status === 'awaiting_release' ? 'Recebemos sua contratação.' : 'Seu KÔMA está pronto.'}</h1>
            <p>{!fixedBillingRequired
              ? 'Condição contratual histórica mantida: Pocket sem mensalidade fixa conforme contrato anterior.'
              : activationResult.trialPolicy === 'acceptance_anchored_v1' && activationResult.trialEndsAt
                ? `Período grátis contado desde o primeiro aceite comercial, até ${new Date(activationResult.trialEndsAt).toLocaleString('pt-BR', {timeZone:'America/Fortaleza'})}. A implantação não reinicia a contagem. O vencimento e a carência de 5 dias seguem o calendário registrado.`
                : firstPublicContract && !acceptanceAnchored && activationResult.message
                  ? activationResult.message
                  : firstPublicContract
                  ? `${paymentSummaryCopy} ${pixSelected ? 'O Pix será informado no KÔMA no vencimento.' : 'A primeira cobrança segue o calendário registrado.'}`
                  : 'Contrato vinculado. Confira o calendário e eventuais cobranças pendentes no painel; um reaceite não reinicia o período gratuito.'}</p>
            {activationResult.slug && <div className="koma-sub-success-detail"><span>Endereço do estabelecimento</span><strong>https://{activationResult.slug}.komafood.com.br</strong></div>}
            {linkedTenant ? (
              <a href="/?view=caixa" className="koma-sub-primary-action">Voltar ao meu painel operacional <ArrowRight size={18} /></a>
            ) : activationResult.status === 'awaiting_release' ? (
              <div className="koma-sub-success-detail koma-sub-activation-pending"><span>Próximo passo</span><strong>Assim que a equipe KÔMA liberar seu acesso, enviaremos um convite ao e-mail cadastrado para você criar sua senha.</strong><p>Depois do primeiro login, conclua os quatro itens essenciais para liberar a operação. {trialCopy}</p></div>
            ) : activationResult.activationToken ? (
              <a href={`/ativar#token=${encodeURIComponent(activationResult.activationToken)}`} className="koma-sub-primary-action">Concluir primeiro acesso <ArrowRight size={18} /></a>
            ) : (
              <div className="koma-sub-success-detail koma-sub-activation-pending"><span>Primeiro acesso</span><strong>Seu acesso está sendo preparado. Utilize o convite enviado ao responsável.</strong></div>
            )}
            {cancellationControl}
            <button type="button" className="koma-sub-text-action" onClick={() => setShowReceipt(current => !current)}><FileText size={16} /> {showReceipt ? 'Ocultar comprovante' : 'Ver comprovante de contratação'}</button>
          </section>
          {showReceipt && (
            <section className="koma-sub-receipt" aria-label="Comprovante de contratação">
              <div className="koma-sub-receipt-head"><div><span className="koma-sub-eyebrow">COMPROVANTE ELETRÔNICO</span><h2>Comprovante de Contratação e Licenciamento Eletrônico</h2></div><span>Legal v{receipt.documents.version}</span></div>
              <div className="koma-sub-receipt-grid">
                <div><strong>Contratante</strong><p>{receipt.contractingParty.name}<br />{receipt.contractingParty.taxIdKind.toUpperCase()} {receipt.contractingParty.taxId}<br />{receipt.contractingParty.restaurantName}</p></div>
                <div><strong>Condições congeladas</strong><p>Plano {receipt.commercial.plan.toUpperCase()} · {receipt.commercial.billingCycle}<br />Mensalidade-base R$ {receipt.commercial.fixedMonthlyPrice}</p></div>
                <div><strong>Protocolo e evidência</strong><p>{receipt.protocol}<br />Aceito em {formatReceiptDate(receipt.acceptedAtBrasilia)}<br />IP técnico: {receipt.evidence.sourceIp}</p></div>
                <div><strong>Documentos</strong><p>Termos: {receipt.documents.terms.hash}<br />Condições: {receipt.documents.commercial.hash}</p></div>
              </div>
              <div className="koma-sub-receipt-actions"><button type="button" onClick={() => void copyValue(receipt.protocol)}><Copy size={16} /> {copied ? 'Copiado' : 'Copiar protocolo'}</button><button type="button" onClick={() => window.print()}><Printer size={16} /> Imprimir / salvar em PDF</button></div>
            </section>
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="koma-sub-wrapper">
      <header className="koma-sub-header">
        <a href="/" className="koma-sub-brand" aria-label="Voltar para o KÔMA"><img src={KOMA_WORDMARK_ON_DARK_SRC} alt="KÔMA" /></a>
        <nav className="koma-sub-nav" aria-label="Navegação da contratação"><a href="/#planos">Ver planos</a><a href="/legal">Legal e privacidade</a><span className="koma-sub-secure"><ShieldCheck size={14} /> Conexão segura</span></nav>
      </header>

      <main className="koma-sub-container">
        <section className="koma-sub-main">
          {resumeCandidate && (
            <div role="status" className="koma-sub-locked-note">
              <div><strong>Encontramos uma inscrição salva.</strong><p>Você decide se quer retomar ou começar outra contratação.</p></div>
              <button type="button" disabled={cancelBusy||cancelConfirm} onClick={() => applySavedSignup(resumeCandidate)}>Retomar inscrição</button>
              <button type="button" disabled={cancelBusy||cancelConfirm} onClick={startFresh}>Começar outra</button>
            </div>
          )}
          {cancellationControl}
          {signupNotice && <div role="status" className="koma-sub-locked-note">{signupNotice}</div>}

          {step === 1 ? (
            <>
              <div className="koma-sub-heading"><span className="koma-sub-eyebrow">01 · PLANO E COBRANÇA</span><h1>Escolha o KÔMA certo para sua operação.</h1><p>{trialCopy}</p></div>
              <div className="koma-sub-fasttrack-banner">
                <div>
                  <strong>Quer montar seu cardápio grátis antes de assinar o contrato?</strong>
                  <p>Entre direto em modo preparação no celular e contrate somente quando estiver pronto.</p>
                </div>
                <a href={`/comecar?plano=${selectedPlanId}`} className="koma-sub-primary-action">
                  Começar sem burocracia <ArrowRight size={15} />
                </a>
              </div>
              <div className="koma-sub-plan-grid" role="radiogroup" aria-label="Escolha um plano KÔMA">
                {SUBSCRIPTION_PLANS.map(candidate => {
                  const candidatePricing = getSubscriptionPricing(candidate.price);
                  const selected = candidate.id === selectedPlanId;
                  const displayedPrice = billingCycle === 'anual'
                    ? candidatePricing.annualMonthlyEquivalent
                    : candidatePricing.monthly;
                  return (
                    <button key={candidate.id} type="button" role="radio" aria-checked={selected} className={`koma-sub-plan-card ${selected ? 'is-selected' : ''}`} onClick={() => {
                        setSelectedPlanId(candidate.id);
                      }}>
                      <div className="koma-sub-plan-top"><span>{candidate.name.replace('Kôma ', '')}</span>{candidate.recommended && <em>Recomendado</em>}</div>
                      <strong>{formatCurrency(displayedPrice)}<small>/mês{billingCycle === 'anual' ? ' equiv.' : ''}</small></strong>
                      <p>{candidate.tagline}</p><span className="koma-sub-fee">{candidate.splitFeeRate === 0 ? '0% de comissão KÔMA por pedido online' : `${formatPercentage(candidate.splitFeeRate)} por pedido online pago`}</span>
                      <ul>{candidate.features.slice(0, 3).map(feature => <li key={feature}><Check size={14} /> {feature}</li>)}</ul>
                    </button>
                  );
                })}
              </div>
              <div className="koma-sub-billing-selector" role="radiogroup" aria-label="Ciclo de cobrança">
                <button type="button" role="radio" aria-checked={billingCycle === 'mensal'} className={billingCycle === 'mensal' ? 'is-selected' : ''} onClick={() => setBillingCycle('mensal')}><span>Mensal</span><strong>{formatCurrency(pricing.monthly)}/mês</strong><small>Cobrança conforme o calendário da conta.</small></button>
                <button type="button" role="radio" aria-checked={billingCycle === 'anual'} className={billingCycle === 'anual' ? 'is-selected' : ''} onClick={() => setBillingCycle('anual')}><span>Anual <em>Economize 10%</em></span><strong>{formatCurrency(pricing.annualMonthlyEquivalent)}/mês equivalente</strong><small>{formatCurrency(pricing.annualTotal)} por ano, conforme o vencimento. O desconto anual não altera a taxa percentual.</small></button>
              </div>
              <div className="koma-sub-trial-note"><Gift size={19} /><div><strong>{firstPublicContract ? "7 dias grátis completos." : "Calendário da assinatura"}</strong><p>{trialCopy}{acceptanceAnchored && " Após o vencimento, há 5 dias de carência."}</p></div></div>
            </>
          ) : step === 2 ? (
            <>
              <button type="button" className="koma-sub-back" onClick={() => setStep(1)}><ArrowLeft size={16} /> Voltar para plano e cobrança</button>
              <div className="koma-sub-heading"><span className="koma-sub-eyebrow">02 · SEU RESTAURANTE</span><h1>Vamos começar.</h1><p>Salve seus dados para continuar agora ou retomar depois.</p></div>
              {error && <div role="alert" className="koma-sub-error">{error}</div>}
              <form id="koma-signup-form" className="koma-sub-form" onSubmit={saveSignup}>
                <label className="koma-sub-field">
                  <span>Nome do restaurante</span>
                  <div><Store size={16} /><input required minLength={2} value={form.restaurantName} onChange={event => updateField('restaurantName', event.target.value)} /></div>
                </label>
                <label className="koma-sub-field">
                  <span>Tipo de operação</span>
                  <div>
                    <Store size={16} />
                    <select required value={form.operationProfile} onChange={event => updateField('operationProfile', event.target.value)}>
                      <option value="" disabled>Selecione o tipo</option>
                      {OPERATION_PROFILE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  </div>
                  <small>Isso adapta o cadastro do cardápio ao seu negócio. Ex.: pizzaria pode ter tamanhos, sabores e meio a meio; marmitaria usa composição por tamanho.</small>
                </label>
                <label className="koma-sub-field">
                  <span>E-mail de acesso do administrador</span>
                  <div><Mail size={16} /><input required minLength={3} type="email" value={form.email} onChange={event => updateField('email', event.target.value)} /></div>
                  <small>Este e-mail será usado para entrar no KÔMA e receber o convite para criar a senha. Use um endereço que o responsável pela operação consiga acessar.</small>
                </label>
                {(['responsibleName', 'phone'] as const).map(field => (
                  <label key={field} className="koma-sub-field"><span>{{ responsibleName: 'Seu nome', phone: 'WhatsApp' }[field]}</span><div><input required minLength={field === 'phone' ? 10 : 2} type={field === 'phone' ? 'tel' : 'text'} value={form[field]} onChange={event => updateField(field, event.target.value)} /></div></label>
                ))}
              </form>
            </>
          ) : (
            <>
              <button type="button" className="koma-sub-back" onClick={() => linkedTenant ? setStep(1) : void handleSwitchPlanOrCycle()} disabled={isCheckingBilling}><ArrowLeft size={16} /> {isCheckingBilling ? 'Verificando…' : receipt ? 'Trocar plano ou ciclo' : 'Voltar para plano e cobrança'}</button>
              <div className="koma-sub-heading"><span className="koma-sub-eyebrow">03 · CONTRATAÇÃO{fixedBillingRequired ? ' E PAGAMENTO' : ''}</span><h1>{linkedTenant ? `Ative ${linkedTenant.name}.` : 'Ative seu restaurante.'}</h1><p>{fixedBillingRequired ? (`${linkedTenant || (!capabilities.credit_card && capabilities.pix) ? 'Confirme seus dados e a forma Pix.' : 'Escolha cartão de crédito ou Pix.'} ${paymentSummaryCopy}`) : 'Condição contratual histórica: Seu contrato anterior mantém mensalidade fixa de R$ 0 e dispensa meio de pagamento.'}</p></div>
              {error && <div className="koma-sub-error" role="alert"><Info size={18} /> {error}</div>}
              {contractLocked && <div className="koma-sub-locked-note"><Lock size={17} /> O aceite jurídico já foi registrado para esta tentativa.</div>}

              <form id="koma-checkout-form" className="koma-sub-form" onSubmit={handleCheckout}>
                <section className="koma-sub-section-card">
                  <div className="koma-sub-section-title"><span><Building2 size={18} /></span><div><h2>Contratante e restaurante</h2><p>Dados necessários para formalizar a contratação.</p></div></div>
                  <div className="koma-sub-form-grid">
                    <label className="koma-sub-field koma-sub-field-full"><span>Nome completo / Razão social</span><div><User size={16} /><input value={form.contractingPartyName} onChange={event => updateField('contractingPartyName', event.target.value)} disabled={contractLocked} required /></div></label>
                    <label className="koma-sub-field"><span>CPF / CNPJ</span><div><FileText size={16} /><input value={form.taxId} onChange={event => updateField('taxId', event.target.value)} inputMode="text" autoCapitalize="characters" disabled={contractLocked} required /></div>{form.taxId.trim() && !contractingTaxKind && <small className="is-error">Informe um CPF ou CNPJ válido.</small>}</label>
                    <label className="koma-sub-field"><span>Nome do restaurante</span><div><Store size={16} /><input value={form.restaurantName} onChange={event => updateField('restaurantName', event.target.value)} disabled={contractLocked} required /></div></label>
                    <label className="koma-sub-field"><span>E-mail</span><div><Mail size={16} /><input type="email" value={form.email} onChange={event => updateField('email', event.target.value)} disabled={contractLocked} required /></div></label>
                    <label className="koma-sub-field"><span>Telefone / WhatsApp</span><div><Phone size={16} /><input type="tel" value={form.phone} onChange={event => updateField('phone', event.target.value)} disabled={contractLocked} required /></div></label>
                  </div>
                  {isCompany && (
                    <div className="koma-sub-representative">
                      <div className="koma-sub-section-title compact"><span><User size={17} /></span><div><h3>Responsável pelo aceite</h3><p>Identifique a pessoa física com poderes para contratar.</p></div></div>
                      <div className="koma-sub-form-grid">
                        <label className="koma-sub-field koma-sub-field-full"><span>Nome completo do responsável</span><div><User size={16} /><input value={form.responsibleName} onChange={event => updateField('responsibleName', event.target.value)} disabled={contractLocked} required /></div></label>
                        <label className="koma-sub-field"><span>CPF do responsável</span><div><FileText size={16} /><input value={form.representativeTaxId} onChange={event => updateField('representativeTaxId', event.target.value)} inputMode="numeric" disabled={contractLocked} required /></div>{form.representativeTaxId.trim() && !isValidCpf(form.representativeTaxId) && <small className="is-error">Informe um CPF válido.</small>}</label>
                        <label className="koma-sub-field"><span>Cargo / função</span><div><Building2 size={16} /><input value={form.representativeRole} onChange={event => updateField('representativeRole', event.target.value)} disabled={contractLocked} required /></div></label>
                      </div>
                    </div>
                  )}
                </section>

                {fixedBillingRequired ? (
                <section className="koma-sub-section-card" data-testid="checkout-payment-options">
                  <div className="koma-sub-section-title"><span><CreditCard size={18} /></span><div><h2>Escolha como pagar</h2><p>Valores calculados pelo servidor. {acceptanceChargeCopy}</p></div></div>
                  <div className="koma-sub-methods" role="radiogroup" aria-label="Forma de pagamento disponível">
                    {visiblePaymentCatalog?.options?.length ? (
                      visiblePaymentCatalog.options.map(option => {
                        const isAvailable = option.available && /^\d+\.\d{2}$/.test(option.totalAmount) && Number(option.totalAmount) > 0;
                        const isSelected = isAvailable && billingMethod === option.method;
                        const optionTotal = isAvailable ? Number(option.totalAmount) : null;
                        const diffValue = isAvailable ? Number(option.differenceVsPix ?? option.surchargeAmount ?? '0') : 0;
                        const diffLabel = !isAvailable
                          ? (option.availabilityStatus === 'blocked_kyc' ? 'Em breve' : 'Em homologação')
                          : diffValue <= 0
                            ? 'Sem acréscimo'
                            : `+ ${formatCurrency(diffValue)}`;
                        const OptionIcon = option.method === 'pix' || option.method === 'pix_automatic'
                          ? QrCode
                          : option.method === 'boleto'
                            ? FileText
                            : CreditCard;
                        return (
                          <button
                            key={option.id}
                            type="button"
                            role="radio"
                            aria-checked={isSelected}
                            disabled={!isAvailable}
                            className={isSelected ? 'is-selected' : isAvailable ? '' : 'is-disabled'}
                            onClick={() => isAvailable && setBillingMethod(option.method)}
                          >
                            <span className="koma-sub-method-radio" />
                            <OptionIcon size={19} />
                            <div>
                              <strong>
                                {option.label}
                                {optionTotal !== null
                                  ? ` — ${formatCurrency(optionTotal)}${activeBillingCycle === 'anual' ? ' por ano' : ' por mês'}`
                                  : option.availabilityStatus === 'blocked_kyc' ? ' · em breve' : ' · em homologação'}
                              </strong>
                              <small>
                                {diffLabel}
                                {isAvailable && option.method === 'pix' ? ' · o KÔMA absorve a tarifa do Pix da assinatura' : ''}
                                {isAvailable && option.isRecurring ? ' · Recorrência automática' : ''}
                                {isAvailable && option.installments && option.installments > 1 && option.installmentAmount
                                  ? ` · ${option.installments}x de ${formatCurrency(Number(option.installmentAmount))}`
                                  : ''}
                                {!isAvailable && option.availabilityReason ? ` · ${option.availabilityReason}` : ''}
                              </small>
                            </div>
                          </button>
                        );
                      })
                    ) : (
                      <>
                        <button type="button" role="radio" aria-checked={billingMethod === 'pix'} disabled={!capabilities.pix || pixQuotePending} className={billingMethod === 'pix' ? 'is-selected' : ''} onClick={() => setBillingMethod('pix')}>
                          <span className="koma-sub-method-radio" /><QrCode size={19} />
                          <div>
                            <strong>Pix — {pixQuoteMissing ? 'preço-base do plano: ' : ''}{formatCurrency(activeBillingCycle === 'anual' ? pricing.annualTotal : pricing.monthly)}{activeBillingCycle === 'anual' ? ' à vista por ano' : ' por mês'}</strong>
                            <small>{pixQuoteMissing ? 'O total da assinatura será confirmado antes do aceite.' : pixManualMode ? 'Pix pós-teste · instruções oficiais no KÔMA · sem acréscimo ao cliente' : 'QR Code + Pix Copia e Cola · pague com qualquer banco · sem acréscimo ao cliente' + (firstPublicContract ? ' · R$ 0 no aceite' : '')}</small>
                          </div>
                        </button>
                        {!linkedTenant && (
                          <button type="button" role="radio" aria-checked={billingMethod === 'credit_card'} disabled={!capabilities.credit_card} className={billingMethod === 'credit_card' ? 'is-selected' : ''} onClick={() => setBillingMethod('credit_card')}>
                            <span className="koma-sub-method-radio" /><CreditCard size={19} />
                            <div>
                              <strong>Cartão de crédito{!capabilities.credit_card ? (checkoutV5 ? ' · em homologação' : ' · indisponível no momento') : ''}</strong>
                              <small>Recorrente conforme calendário{firstPublicContract ? " · R$ 0 no aceite" : ""}</small>
                            </div>
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  {!checkoutV5 && billingMethod === 'credit_card' && capabilities.credit_card && (
                    <div className="koma-sub-card-fields">
                      <label className="koma-sub-field koma-sub-field-full"><span>Número do cartão</span><div><CreditCard size={16} /><input value={cardNumber} onChange={event => setCardNumber(event.target.value)} inputMode="numeric" required /></div></label>
                      <label className="koma-sub-field koma-sub-field-full"><span>Nome impresso no cartão</span><div><User size={16} /><input value={cardHolder} onChange={event => setCardHolder(event.target.value)} required /></div></label>
                      <label className="koma-sub-field"><span>Validade</span><div><Info size={16} /><input value={cardExp} onChange={event => setCardExp(event.target.value)} placeholder="MM/AA" required /></div></label>
                      <label className="koma-sub-field"><span>CVV</span><div><Lock size={16} /><input type="password" value={cardCvv} onChange={event => setCardCvv(event.target.value)} inputMode="numeric" required /></div></label>
                      <label className="koma-sub-field koma-sub-field-full"><span>CPF/CNPJ do titular <small>(opcional se for o mesmo responsável)</small></span><div><FileText size={16} /><input value={cardDoc} onChange={event => setCardDoc(event.target.value)} /></div></label>
                    </div>
                  )}
                  {billingMethod === 'pix' && capabilities.pix && !pixQuotePending && (
                    <div className="koma-sub-locked-note">
                      <QrCode size={17} /> Nenhum Pix é cobrado hoje.{' '}
                      {pixManualMode
                        ? `Você receberá as instruções de pagamento Pix pelo KÔMA ${paymentTiming}; a quitação será conferida administrativamente.`
                        : activeBillingCycle === 'anual'
                          ? `O KÔMA gerará um único QR Code e Pix Copia e Cola do valor anual ${paymentTiming}, quitando os próximos 12 meses.`
                          : 'O KÔMA exibirá o QR Code e o Pix Copia e Cola da mensalidade no vencimento; um novo QR será gerado a cada vencimento mensal.'}{' '}
                      Você poderá pagar com qualquer banco ou PSP Pix.
                    </div>
                  )}
                  {visiblePaymentCatalog?.renewalTerms && billingMethod !== 'pix' && (
                    <p className="koma-sub-fineprint" style={{ marginTop: '0.6rem' }}>{visiblePaymentCatalog.renewalTerms}</p>
                  )}
                  {pixQuotePending && <p role="status" className="koma-sub-locked-note">{paymentCatalogFailed
                    ? 'Não foi possível confirmar o total no Pix. Sua inscrição está salva; atualize a página para tentar de novo.'
                    : visiblePaymentCatalog ? 'O total no Pix não está disponível para esta contratação no momento.'
                    : 'Confirmando o total no Pix com o KÔMA…'}</p>}
                  {!methodAvailable && !pixQuotePending && <p role="status" className="koma-sub-locked-note">{billingMethodLabel} está indisponível nesta contratação. Escolha outro meio disponível para continuar; sua inscrição permanece salva.</p>}
                  {!capabilities.credit_card && !capabilities.pix && <p role="status">Os pagamentos estão temporariamente indisponíveis. Sua inscrição fica salva para continuar depois.</p>}
                </section>
                ) : (
                  <section className="koma-sub-section-card">
                    <div className="koma-sub-section-title"><span><CheckCircle2 size={18} /></span><div><h2>Condição Contratual Histórica</h2><p>Contrato anterior mantido: o Pocket deste contrato possui condição histórica de mensalidade fixa de R$ 0. Nenhuma assinatura recorrente será criada.</p></div></div>
                    <div className="koma-sub-locked-note"><Info size={17} /> {ONLINE_ORDER_COMMISSION_ENABLED
                      ? <>Pagamentos online dos seus clientes continuam separados: aplica-se a taxa KÔMA contratada de {formatPercentage(marketplaceRate)} nos pagamentos elegíveis, além das tarifas do provedor.</>
                      : <>Comissão KÔMA efetiva: 0% nos próximos pagamentos online, sem split para o KÔMA. Comprovantes anteriores preservam a taxa registrada no aceite. Tarifas do provedor continuam separadas.</>}</div>
                  </section>
                )}

                <section className="koma-sub-legal-acceptance">
                  <input id="legal-acceptance" type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)} disabled={contractLocked || pixQuoteMissing} required />
                  <label htmlFor="legal-acceptance">
                    Declaro que as informações estão corretas, que <strong>possuo poderes</strong> para contratar e aceito os <a href="/legal/termos" target="_blank" rel="noreferrer">Termos de Contratação</a>, as <a href="/legal/planos" target="_blank" rel="noreferrer">Condições Comerciais</a>, o <a href="/legal/dpa" target="_blank" rel="noreferrer">Anexo de Tratamento de Dados</a> e a <a href="/legal/privacidade" target="_blank" rel="noreferrer">Política de Privacidade</a>, versão {receipt?.documents.version || LEGAL_VERSION}.{' '}
                    {!fixedBillingRequired
                      ? <strong>Confirmo a condição histórica do Pocket com mensalidade fixa de R$ 0 e taxa KÔMA de {formatPercentage(marketplaceRate)} sobre pagamentos online elegíveis conforme contrato anterior. Não há recorrência fixa a autorizar.</strong>
                      : pixQuoteMissing
                        ? <strong>O total no Pix precisa ser confirmado antes do aceite.</strong>
                      : billingMethod === 'pix'
                        ? pixManualMode
                          ? <strong>Escolho Pix: {acceptanceChargeCopy} Pagarei {formatCurrency(nextChargeAmount)} por ciclo {paymentTiming}, conforme as instruções do KÔMA, com confirmação administrativa. Não há débito Pix automático.</strong>
                        : activeBillingCycle === 'anual'
                          ? <strong>Escolho Pix anual: {acceptanceChargeCopy} Será gerado um único QR Code/Pix Copia e Cola de {formatCurrency(nextChargeAmount)}, no vencimento, quitando os próximos 12 meses. Não há débito Pix automático.</strong>
                          : <strong>Escolho Pix mensal: {acceptanceChargeCopy} Cada vencimento mensal será pago por um novo QR Code/Pix Copia e Cola de {formatCurrency(nextChargeAmount)}. Não há débito Pix automático.</strong>
                        : <strong>Autorizo a recorrência por {billingMethodLabel}. {acceptanceChargeCopy} Cobrança de {formatCurrency(nextChargeAmount)} {paymentTiming}.</strong>}
                  </label>
                </section>
              </form>
            </>
          )}
        </section>

        <aside className="koma-sub-sidebar">
          <section className="koma-sub-summary-card">
            <span className="koma-sub-eyebrow">SUA CONTRATAÇÃO</span>
            <div className="koma-sub-summary-plan"><div><strong>{plan.name.replace('Kôma ', '')}</strong><span>{activeBillingCycle === 'anual' ? 'Plano anual' : 'Plano mensal'}</span></div><span className="koma-sub-summary-price">{activeBillingCycle === 'anual' ? `${formatCurrency(pricing.annualMonthlyEquivalent)}/mês equiv.` : `${formatCurrency(pricing.monthly)}/mês`}</span></div>
            <dl className="koma-sub-summary-list">
              {fixedBillingRequired && activeBillingCycle === 'anual' && <div><dt>{pixQuoteRequired && confirmedPixTotal === null ? 'Preço-base anual da assinatura' : 'Total anual no vencimento'}</dt><dd>{formatCurrency(pixQuoteRequired && confirmedPixTotal !== null ? confirmedPixTotal : pricing.annualTotal)}</dd></div>}
              <div><dt>Comissão KÔMA nos pedidos online</dt><dd>{formatPercentage(marketplaceRate)}</dd></div><div><dt>Implantação</dt><dd>R$ 0</dd></div><div><dt>Prestador</dt><dd>{LEGAL_PROVIDER_NAME}</dd></div>
            </dl>
          </section>
          <section className="koma-sub-summary-card">
            <div className="koma-sub-timeline">
              {!fixedBillingRequired ? (
                <>
                  <div><span className="is-active"><CheckCircle2 size={16} /></span><div><strong>Hoje</strong><p>Condição histórica do contrato anterior: R$ 0.</p></div></div>
                  <div><span><Info size={16} /></span><div><strong>Pagamentos online</strong><p>{ONLINE_ORDER_COMMISSION_ENABLED ? `Taxa KÔMA contratada: ${formatPercentage(marketplaceRate)} nos pagamentos elegíveis.` : 'Comissão KÔMA efetiva: 0%. Tarifas do provedor são separadas.'}</p></div></div>
                </>
              ) : (
                <>
                  <div><span className="is-active"><Gift size={16} /></span><div><strong>Aceite</strong><p>{acceptanceChargeCopy}</p></div></div>
                  <div><span><Info size={16} /></span><div><strong>Período gratuito</strong><p>{trialCopy}</p></div></div>
                  <div><span>{billingMethod === 'pix' ? <QrCode size={16} /> : <CreditCard size={16} />}</span><div><strong>No vencimento</strong><p>{pixQuoteMissing ? 'Total ainda não confirmado.' : billingMethod === 'pix' ? (pixManualMode ? `Pix a pagar conforme instruções do KÔMA: ${formatCurrency(nextChargeAmount)}.` : `QR Pix disponível: ${formatCurrency(nextChargeAmount)}.`) : `Cobrança automática: ${formatCurrency(nextChargeAmount)}.`}</p></div></div>
                </>
              )}
            </div>
            <div className="koma-sub-due-row"><span>{firstPublicContract ? "A pagar no aceite" : "Taxa de aceite"}</span><strong>{formatCurrency(0)}</strong></div>
            <p className="koma-sub-summary-note">{!fixedBillingRequired
              ? 'Condição histórica do contrato anterior: sem recorrência de mensalidade fixa. A conta Mercado Pago do restaurante para receber clientes é conectada separadamente.'
              : pixQuoteMissing ? 'O valor da assinatura deve ser confirmado antes de continuar.'
              : billingMethod === 'pix'
              ? pixManualMode
                ? 'Pix pós-teste não é débito automático: a cobrança será informada pelo KÔMA e o recebimento confirmado administrativamente.'
              : activeBillingCycle === 'anual'
                ? 'Pix anual não é débito automático: no vencimento, um único QR/Copia e Cola quita os próximos 12 meses.'
                : 'Pix mensal não é débito automático: cada vencimento gera um novo QR/Copia e Cola universal.'
              : `Cartão de crédito é recorrente: cobrança automática ${paymentTiming}.`}</p>
            {step === 1 ? (
              <button key="signup-step-1-btn" type="button" className="koma-sub-primary-action" onClick={() => setStep(linkedTenant ? 3 : 2)}>Continuar <ArrowRight size={18} /></button>
            ) : step === 2 ? (
              <button key="signup-step-2-btn" type="submit" form="koma-signup-form" className="koma-sub-primary-action" disabled={isSubmitting}>{isSubmitting ? 'Salvando…' : 'Salvar e continuar'} <ArrowRight size={18} /></button>
            ) : (
              <button key="signup-step-3-btn" type="submit" form="koma-checkout-form" className="koma-sub-primary-action" disabled={!canContinue} aria-label="Aceitar e registrar contratação">
                {isSubmitting ? 'Processando…' : !fixedBillingRequired ? 'Ativar Pocket' : billingMethod === 'pix' ? 'Escolher Pix' : 'Autorizar cartão'} <ArrowRight size={18} />
              </button>
            )}
            <p className="koma-sub-fineprint">O aceite registra protocolo, hashes dos documentos, condições comerciais e evidências técnicas da contratação.</p>
          </section>
        </aside>
      </main>
    </div>
  );
}
