import { OperationalModelSelector } from './OperationalModelSelector';
import { useActionDialog } from '../shared/useActionDialog';
import { operatorBrowserSessionEnabled, operatorBrowserSessionForget } from '../../utils/operatorBrowserSession';
import { ONBOARDING_SETUP_MODE_KEY, useUnsavedSetupChanges } from './setupNavigation';
import { CardapioDigitalSettingsPanel } from '../cardapio/CardapioDigitalSettingsPanel';
import { OnlineMenuOrdersSettings } from '../caixa/online-menu/OnlineMenuOrdersSettings';
import { SubscriptionControl } from '../assinatura/SubscriptionControl';
import { CatalogAssistanceUpload, type CatalogAssistanceSnapshot } from './CatalogAssistanceUpload';
import { QuickMenuImportModal } from '../cardapio/QuickMenuImportModal';
import {
  defaultPresetForOperationProfile,
  RESTAURANT_SEGMENT_PRESETS,
  type RestaurantSegmentPresetId,
} from '../../domain/segmentCategoryPresets';
import { inferCategoryPrintDestination, parsePositiveBrlPrice, slugifyCategoryId } from '../../domain/menuImportParser';
import type { CatalogCategory } from '../../catalog/catalog';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Circle,
  ChevronDown,
  Copy,
  FileSpreadsheet,
  FolderPlus,
  LockKeyhole,
  CreditCard,
  Eye,
  Percent,
  Plus,
  Printer,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Store,
  Table2,
  Truck,
  Users,
  UtensilsCrossed,
  WalletCards,
} from 'lucide-react';

import { API_BASE_URL } from '../../config/api';
import { clearOperatorSession, getOperatorSession } from '../../utils/authSession';
import {
  getSubscriptionPlan,
  normalizeSubscriptionPlan,
  subscriptionHasFeature,
  type SubscriptionPlanId,
} from '../../config/subscriptionPlans';

export { ONBOARDING_SETUP_MODE_KEY } from './setupNavigation';
const ONBOARDING_TEST_ORDER_KEY = 'koma_onboarding_test_order';

type OrderType = 'consumo_local' | 'retirada' | 'delivery';
type OperationProfile = 'generic' | 'pizzaria' | 'acai' | 'churrasco' | 'marmitaria';

type Props = {
  accessToken: string;
  user: Record<string, unknown>;
};

type OnboardingStatus = {
  restaurant: {
    id: string;
    name: string;
    slug: string;
    plan: string;
    operationProfile: OperationProfile;
  };
  trial: {
    status: string;
    startsAt: string | null;
    endsAt: string | null;
    daysRemaining: number | null;
  };
  trialPolicy?: 'acceptance_anchored_v1';
  trialAnchorAt?: string;
  trialAnchorEndsAt?: string;
  trialMaterializationPending?: boolean;
  trialCanStart: boolean;
  readyForRelease: boolean;
  onboarding?: {
    mode: 'commercial' | 'administrative';
    stage?: 'preparando' | 'pronto_para_teste' | 'trialing' | 'active' | 'past_due';
    provisionalPreparation?: boolean;
    contractLinked?: boolean;
    releaseState: 'configuring' | 'awaiting_koma' | 'released';
    operationReleased?: boolean;
    requiresKomaRelease: boolean;
    blockersNow?: string[];
    canConfigureLater?: string[];
  };
  payments: {
    mercadoPagoConnected: boolean;
    pixOnlineAvailable: boolean;
  };
  counts: {
    products: number;
    activeProducts: number;
    orders: number;
    tables: number;
  };
  operations: {
    configured: boolean;
    ready: boolean;
    legacyPolicy: boolean;
    orderTypes: OrderType[];
    tableMapEnabled: boolean;
    serviceChargeEnabled: boolean;
    serviceChargePercent: number;
    blockers: string[];
  };
  catalogAssistance: CatalogAssistanceSnapshot;
  steps: {
    profile: boolean;
    hours: boolean;
    catalog: boolean;
    operations: boolean;
    mercadoPago: boolean;
    firstOrder: boolean;
  };
  progress: {
    completed: number;
    total: number;
    percent: number;
  };
  readiness: {
    configurationComplete: boolean;
    trialStarted: boolean;
    operationReleased?: boolean;
    readyToOperate: boolean;
    blockers: string[];
  };
};

type LoadState = 'loading' | 'ready' | 'error';
type EssentialId = 'profile' | 'hours' | 'operations' | 'catalog';
const ESSENTIAL_ORDER: EssentialId[] = ['profile', 'hours', 'operations', 'catalog'];
const nextGuidedFocus = (snapshot: OnboardingStatus) => {
  const next = ESSENTIAL_ORDER.find(id => !snapshot.steps[id]);
  return next ? `setup-step-${next}` : 'setup-guided-result';
};

type SetupStep = {
  id: string;
  title: string;
  description: string;
  done: boolean;
  optional?: boolean;
  actionLabel: string;
  tab: string;
  subTab: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
};

type PracticalSetupAction = {
  id: string;
  title: string;
  description: string;
  actionLabel: string;
  tab: string;
  subTab: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  context: string;
};

const ONBOARDING_LOAD_TIMEOUT_MS = 10_000;
const OPERATION_PROFILE_OPTIONS: Array<{ value: OperationProfile; label: string }> = [
  { value: 'pizzaria', label: 'Pizzaria' },
  { value: 'marmitaria', label: 'Marmitaria / Quentinhas' },
  { value: 'acai', label: 'Açaí' },
  { value: 'churrasco', label: 'Churrasco' },
  { value: 'generic', label: 'Outro tipo de operação' },
];

const ORDER_TYPE_OPTIONS: Array<{ value: OrderType; label: string; description: string }> = [
  { value: 'retirada', label: 'Retirada', description: 'Pedidos retirados no balcão.' },
  { value: 'consumo_local', label: 'Atendimento presencial', description: 'Pode operar com ou sem mapa de mesas.' },
  { value: 'delivery', label: 'Delivery', description: 'Usa a configuração de entrega já existente.' },
];

const planLabel = (plan: string) => {
  if (plan === 'pocket' || plan === 'pro' || plan === 'premium') {
    return getSubscriptionPlan(plan as SubscriptionPlanId).name;
  }
  return plan || 'KÔMA';
};

const trialLabel = (trial: OnboardingStatus['trial']) => {
  if (trial.status === 'setup' || trial.status === 'not_started') return 'Ainda não iniciado';
  if (trial.status === 'unavailable' && !trial.startsAt) return 'Ainda não iniciado';
  if (trial.status === 'expired' || trial.status === 'ended') return 'Trial encerrado';
  if (trial.status === 'converted') return 'Plano ativo';
  if (typeof trial.daysRemaining === 'number') {
    return trial.daysRemaining === 1 ? '1 dia restante' : `${trial.daysRemaining} dias restantes`;
  }
  return 'Trial ativo';
};

const responseDetail = async (response: Response, fallback: string) => {
  const payload = await response.json().catch(() => null) as { detail?: string } | null;
  return payload?.detail || fallback;
};

const blockerLabel = (blocker: string) => {
  if (blocker === 'order_types') return 'Escolha ao menos uma modalidade de pedido.';
  if (blocker === 'dine_in_tables') return 'O mapa de mesas está ligado. Cadastre ao menos uma mesa ou desligue o mapa nas configurações.';
  if (blocker === 'delivery_configuration') return 'Delivery foi escolhido. Finalize a taxa e a cobertura de entrega nas configurações.';
  if (blocker === 'service_charge') return 'A taxa de serviço ativa precisa de um percentual válido.';
  return blocker;
};

function SetupDisclosure({ id, title, summary, complete, error, children }: {
  id?: string; title: string; summary: string; complete: boolean; error?: string; children: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(!complete);
  useEffect(() => { setExpanded(!complete); }, [complete]);
  return (
    <section id={id} className="mt-4 rounded-2xl border border-koma-border bg-koma-page p-4">
      <button type="button" aria-expanded={expanded || Boolean(error)} onClick={() => setExpanded(!expanded)} className="flex w-full items-center justify-between gap-3 text-left">
        <span className="flex min-w-0 items-center gap-3">
          {complete ? <CheckCircle2 size={18} className="shrink-0 text-emerald-400" /> : <Circle size={18} className="shrink-0 text-koma-subtle" />}
          <span><strong className="block text-sm">{title}</strong><span className="mt-1 block text-xs text-koma-muted">{summary}</span></span>
        </span>
        <span className="shrink-0 text-xs font-bold text-koma-muted">{expanded || error ? 'Recolher' : 'Editar'}</span>
      </button>
      {(expanded || error) && <div className="mt-4 border-t border-koma-border pt-4">{children}</div>}
    </section>
  );
}

export function FirstAccessOnboarding({ accessToken, user }: Props) {
  const actionDialog = useActionDialog(accessToken);
  const [guidedFocusTarget, setGuidedFocusTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!guidedFocusTarget) return;
    const target = document.getElementById(guidedFocusTarget);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
    setGuidedFocusTarget(null);
  }, [guidedFocusTarget]);
  const [guidedSaving, setGuidedSaving] = useState(false);
  const [guidedDirty, setGuidedDirty] = useState(false);
  useUnsavedSetupChanges(guidedDirty);
  const [formRevision, setFormRevision] = useState(0);
  const [editingEssential, setEditingEssential] = useState<EssentialId | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [snapshot, setSnapshot] = useState<OnboardingStatus | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [orderTypes, setOrderTypes] = useState<OrderType[]>([]);
  const [savingOperations, setSavingOperations] = useState(false);
  const [operationError, setOperationError] = useState('');
  const [operationNotice, setOperationNotice] = useState('');
  const [operationProfile, setOperationProfile] = useState<OperationProfile>('generic');
  const [savingOperationProfile, setSavingOperationProfile] = useState(false);
  const [operationProfileError, setOperationProfileError] = useState('');
  const [operationProfileNotice, setOperationProfileNotice] = useState('');
  const [tableCountInput, setTableCountInput] = useState('');
  const [tableCapacityInput, setTableCapacityInput] = useState('4');
  const [savingTables, setSavingTables] = useState(false);
  const [tableSetupError, setTableSetupError] = useState('');
  const [tableSetupNotice, setTableSetupNotice] = useState('');
  const [quickImportOpen, setQuickImportOpen] = useState(false);
  const [existingCategories, setExistingCategories] = useState<CatalogCategory[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<RestaurantSegmentPresetId>('hamburgueria');
  const [applyingPreset, setApplyingPreset] = useState(false);
  const [presetNotice, setPresetNotice] = useState('');
  const [presetError, setPresetError] = useState('');
  const [quickItemName, setQuickItemName] = useState('');
  const [quickItemPrice, setQuickItemPrice] = useState('');
  const [quickItemCategory, setQuickItemCategory] = useState('');
  const [publishingQuickItem, setPublishingQuickItem] = useState(false);
  const [quickItemNotice, setQuickItemNotice] = useState('');
  const [quickItemError, setQuickItemError] = useState('');
  const [copiedMenuLink, setCopiedMenuLink] = useState(false);
  const [copyMenuError, setCopyMenuError] = useState('');

  const headers = useMemo(() => ({
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  }), [accessToken]);

  const snapshotRequest = useRef<AbortController | null>(null);
  const cancelSnapshotLoad = useCallback(() => {
    snapshotRequest.current?.abort();
    snapshotRequest.current = null;
  }, []);

  const applySnapshot = useCallback((next: OnboardingStatus) => {
    // A confirmed save supersedes any status read started before that save.
    cancelSnapshotLoad();
    setSnapshot(next);
    setOperationProfile(next.restaurant.operationProfile || 'generic');
    setSelectedPresetId(defaultPresetForOperationProfile(next.restaurant.operationProfile));
    setTableCountInput((current) => current || (next.counts.tables > 0 ? String(next.counts.tables) : ''));
    if (next.operations.orderTypes.length > 0) {
      setOrderTypes(next.operations.orderTypes);
    }
    setState('ready');
  }, [cancelSnapshotLoad]);

  const finishGuidedStep = async (step: 'profile' | 'hours' | 'operations') => {
    cancelSnapshotLoad();
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), ONBOARDING_LOAD_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${API_BASE_URL}/api/onboarding/status`, {
        headers, cache: 'no-store', signal: controller.signal,
      });
    } catch {
      throw new Error('Etapa salva. Não foi possível confirmar o próximo passo; tente novamente.');
    } finally {
      window.clearTimeout(timer);
    }
    if (!response.ok) throw new Error('Etapa salva. Não foi possível confirmar o próximo passo; tente novamente.');
    const next = await response.json() as OnboardingStatus;
    if (next.steps?.[step] !== true) {
      throw new Error('Etapa salva, mas ainda há informações necessárias para concluir. Revise os campos.');
    }
    applySnapshot(next);
    setGuidedDirty(false);
    setGuidedSaving(false);
    setEditingEssential(null);
    setGuidedFocusTarget(nextGuidedFocus(next));
    return next;
  };

  const returnToLogin = useCallback(() => {
    const current = getOperatorSession('caixa');
    if (current && current.token !== accessToken) return;
    clearOperatorSession('caixa');
    window.location.replace('/?view=caixa');
  }, [accessToken]);

  const explicitSignOut = useCallback(() => {
    if (operatorBrowserSessionEnabled) void operatorBrowserSessionForget().then(returnToLogin);
    else returnToLogin();
  }, [returnToLogin]);

  const loadSnapshot = useCallback(async () => {
    if (snapshotRequest.current) return;
    setState((current) => current === 'ready' ? 'ready' : 'loading');
    setErrorMessage('');
    const controller = new AbortController();
    snapshotRequest.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), ONBOARDING_LOAD_TIMEOUT_MS);
    try {
      const response = await fetch(`${API_BASE_URL}/api/onboarding/status`, {
        method: 'GET',
        headers,
        cache: 'no-store',
        signal: controller.signal,
      });
      if (snapshotRequest.current !== controller) return;
      if ([401, 403, 404].includes(response.status)) {
        setSnapshot(null);
        returnToLogin();
        return;
      }
      if (!response.ok) {
        throw new Error(await responseDetail(response, 'Não foi possível carregar a implantação inicial.'));
      }
      const next = await response.json() as OnboardingStatus;
      if (snapshotRequest.current !== controller) return;
      applySnapshot(next);
    } catch (error) {
      if (snapshotRequest.current !== controller) return;
      setState((current) => current === 'ready' ? 'ready' : 'error');
      setErrorMessage(
        error instanceof DOMException && error.name === 'AbortError'
          ? 'A implantação demorou para responder. Tente novamente.'
          : error instanceof Error
            ? error.message
            : 'Não foi possível carregar a implantação inicial.',
      );
    } finally {
      window.clearTimeout(timeoutId);
      if (snapshotRequest.current === controller) snapshotRequest.current = null;
    }
  }, [applySnapshot, headers, returnToLogin]);

  const loadExistingCategories = useCallback(async (): Promise<{ ok: boolean; categories: CatalogCategory[] }> => {
    try {
      const response = await fetch(`${API_BASE_URL}/produtos/categorias`, { headers, cache: 'no-store' });
      if (!response.ok) return { ok: false, categories: [] };
      const data = await response.json();
      const list = Array.isArray(data) ? (data as CatalogCategory[]) : [];
      setExistingCategories(list);
      return { ok: true, categories: list };
    } catch {
      return { ok: false, categories: [] };
    }
  }, [headers]);

  const categoriesPreloadedRef = useRef(false);
  useEffect(() => {
    if (state !== 'ready' || categoriesPreloadedRef.current) return;
    categoriesPreloadedRef.current = true;
    void loadExistingCategories();
  }, [state, loadExistingCategories]);

  const openQuickImport = async () => {
    await loadExistingCategories();
    setQuickImportOpen(true);
  };

  const applyCategoryPreset = async () => {
    if (applyingPreset) return;
    const preset = RESTAURANT_SEGMENT_PRESETS.find((item) => item.id === selectedPresetId);
    if (!preset) return;
    setApplyingPreset(true);
    setPresetNotice('');
    setPresetError('');
    try {
      const currentResult = await loadExistingCategories();
      if (!currentResult.ok) {
        setPresetError('Não foi possível conferir as categorias existentes antes de criar novas. Tente novamente.');
        return;
      }
      const current = currentResult.categories;
      const existingNames = new Set(current.map((c) => c.nome.trim().toLowerCase()));
      const existingIds = new Set(current.map((c) => c.id));
      const toCreate = preset.categories.filter(
        (cat) => !existingIds.has(cat.id) && !existingNames.has(cat.nome.trim().toLowerCase()),
      );
      let createdCount = 0;
      for (const cat of toCreate) {
        const res = await fetch(`${API_BASE_URL}/produtos/categorias`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(cat),
        });
        if (res.ok) createdCount += 1;
      }
      await loadExistingCategories();
      setPresetNotice(
        createdCount > 0
          ? `${createdCount} categoria(s) de ${preset.label} criadas. Agora cole ou cadastre seus produtos.`
          : `Todas as categorias de ${preset.label} já estão prontas.`,
      );
    } catch (error) {
      setPresetError(error instanceof Error ? error.message : 'Não foi possível criar as categorias iniciais.');
    } finally {
      setApplyingPreset(false);
    }
  };

  const defaultQuickCategoryName = useMemo(() => {
    if (existingCategories.length > 0 && existingCategories[0]?.nome?.trim()) {
      return existingCategories[0].nome.trim();
    }
    const preset = RESTAURANT_SEGMENT_PRESETS.find((item) => item.id === selectedPresetId);
    return preset?.categories[0]?.nome || 'Principais';
  }, [existingCategories, selectedPresetId]);

  const publishQuickFirstItem = async (event: React.FormEvent) => {
    event.preventDefault();
    if (publishingQuickItem) return;
    setQuickItemError('');
    setQuickItemNotice('');

    const nome = quickItemName.trim();
    if (nome.length < 2) {
      setQuickItemError('Informe o nome do produto (pelo menos 2 letras).');
      return;
    }

    const preco = parsePositiveBrlPrice(quickItemPrice);
    if (preco === null) {
      setQuickItemError('Informe um preço válido maior que zero (ex.: 24,90 ou 1.299,90).');
      return;
    }

    setPublishingQuickItem(true);
    try {
      const catLoad = await loadExistingCategories();
      if (!catLoad.ok) {
        setQuickItemError('Não foi possível confirmar as categorias existentes antes de publicar. Confira sua conexão e tente novamente.');
        return;
      }

      const fallbackCategoryName = catLoad.categories[0]?.nome?.trim() || defaultQuickCategoryName;
      const categoryName = quickItemCategory.trim() || fallbackCategoryName;
      const candidateSlugId = slugifyCategoryId(categoryName);
      const matchedCategory = catLoad.categories.find(
        (cat) => cat.nome.trim().toLowerCase() === categoryName.toLowerCase() || cat.id === candidateSlugId,
      );
      const categoryId = matchedCategory?.id || candidateSlugId;
      const destinoImpressao = matchedCategory?.destino_impressao
        || inferCategoryPrintDestination(categoryName);
      const itemId = `prod-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

      const response = await fetch(`${API_BASE_URL}/produtos/importar`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'merge',
          ...(matchedCategory ? {} : { categories: [{ id: categoryId, nome: categoryName, destino_impressao: destinoImpressao }] }),
          products: [{
            id: itemId,
            nome,
            preco,
            categoria_id: categoryId,
            descricao: '',
            ativo: true,
          }],
        }),
      });
      if (!response.ok) {
        throw new Error(await responseDetail(response, 'Não foi possível publicar o produto agora.'));
      }
      setQuickItemName('');
      setQuickItemPrice('');
      setQuickItemNotice(`Produto "${nome}" publicado ✓ Seu cardápio já tem um item disponível.`);
      await loadExistingCategories();
      await loadSnapshot();
    } catch (error) {
      setQuickItemError(error instanceof Error ? error.message : 'Não foi possível publicar o produto agora.');
    } finally {
      setPublishingQuickItem(false);
    }
  };

  const copyPublicMenuUrl = async (slug: string) => {
    setCopyMenuError('');
    const url = `${window.location.origin}/c/${encodeURIComponent(slug)}`;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const helper = document.createElement('textarea');
        helper.value = url;
        helper.setAttribute('readonly', 'true');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        const ok = document.execCommand('copy');
        helper.remove();
        if (!ok) throw new Error('copy_failed');
      }
      setCopiedMenuLink(true);
      window.setTimeout(() => setCopiedMenuLink(false), 2000);
    } catch {
      setCopyMenuError('Não foi possível copiar o link automaticamente. Use "Ver meu cardápio".');
    }
  };

  useEffect(() => {
    void loadSnapshot();
    return cancelSnapshotLoad;
  }, [loadSnapshot, cancelSnapshotLoad]);

  useEffect(() => {
    if (guidedDirty || guidedSaving) cancelSnapshotLoad();
  }, [guidedDirty, guidedSaving, cancelSnapshotLoad]);

  useEffect(() => {
    const shouldWatchRelease = snapshot?.onboarding
      ? snapshot.onboarding.mode === 'commercial' && snapshot.onboarding.releaseState === 'awaiting_koma'
      : Boolean(snapshot?.readyForRelease);
    const awaitingCatalog = snapshot?.onboarding?.mode === 'commercial'
      && !snapshot.steps.catalog
      && ['pending', 'processing'].includes(snapshot.catalogAssistance?.status || '');
    if ((!shouldWatchRelease && !awaitingCatalog) || guidedDirty || guidedSaving || savingOperationProfile || savingOperations) return;

    const timer = window.setInterval(() => {
      if (!document.hidden) void loadSnapshot();
    }, shouldWatchRelease ? 8000 : 30000);
    return () => window.clearInterval(timer);
  }, [
    loadSnapshot,
    snapshot?.onboarding?.mode,
    snapshot?.onboarding?.releaseState,
    snapshot?.readyForRelease,
    snapshot?.steps.catalog,
    snapshot?.catalogAssistance?.status,
    guidedDirty,
    guidedSaving,
    savingOperationProfile,
    savingOperations,
  ]);

  const openCashierAt = (tab: string, subTab: string, setupMode = true) => {
    try {
      sessionStorage.setItem('koma_active_tab', tab);
      sessionStorage.setItem('koma_active_subtab', subTab);
      if (setupMode) sessionStorage.setItem(ONBOARDING_SETUP_MODE_KEY, '1');
      else sessionStorage.removeItem(ONBOARDING_SETUP_MODE_KEY);
    } catch {
      // Storage can be unavailable in private/restricted browser contexts.
    }
    window.location.href = '/?view=caixa';
  };

  const changeOrderTypes = (next: OrderType[]) => {
    setOperationNotice('');
    setOrderTypes(next);
    setGuidedDirty(next.length !== snapshot?.operations.orderTypes.length
      || next.some(item => !snapshot?.operations.orderTypes.includes(item)));
  };

  const saveOperationProfile = async () => {
    setSavingOperationProfile(true);
    setOperationProfileError('');
    setOperationProfileNotice('');
    try {
      const response = await fetch(`${API_BASE_URL}/api/onboarding/operation-profile`, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation_profile: operationProfile }),
      });
      if (!response.ok) {
        throw new Error(await responseDetail(response, 'Não foi possível salvar o tipo de operação.'));
      }
      const next = await response.json() as OnboardingStatus;
      applySnapshot(next);
      const label = OPERATION_PROFILE_OPTIONS.find((option) => option.value === next.restaurant.operationProfile)?.label || next.restaurant.operationProfile;
      setOperationProfileNotice(`Tipo de operação confirmado ✓: ${label}`);
    } catch (error) {
      setOperationProfileError(error instanceof Error ? error.message : 'Não foi possível salvar o tipo de operação.');
    } finally {
      setSavingOperationProfile(false);
    }
  };

  const saveOperations = async () => {
    if (orderTypes.length === 0) {
      setOperationError('Escolha ao menos uma modalidade de pedido.');
      return;
    }
    setSavingOperations(true);
    setOperationError('');
    setOperationNotice('');
    try {
      const response = await fetch(`${API_BASE_URL}/api/onboarding/operations`, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_types: orderTypes }),
      });
      if (!response.ok) {
        throw new Error(await responseDetail(response, 'Não foi possível salvar as modalidades.'));
      }
      const next = await response.json() as OnboardingStatus;
      if (next.steps?.operations !== true) throw new Error('Modalidades ainda não confirmadas. Revise e tente novamente.');
      // The canonical GET also persists the owner alert if this was the fourth essential.
      const confirmed = guidedMode ? await finishGuidedStep('operations') : next;
      if (!guidedMode) {
        applySnapshot(confirmed);
        setGuidedDirty(false);
      }
      const selectedLabels = confirmed.operations.orderTypes
        .map((value) => ORDER_TYPE_OPTIONS.find((option) => option.value === value)?.label || value)
        .join(', ');
      setOperationNotice(`Modalidades salvas ✓${selectedLabels ? `: ${selectedLabels}` : ''}`);
    } catch (error) {
      setOperationError(error instanceof Error ? error.message : 'Não foi possível salvar as modalidades.');
    } finally {
      setSavingOperations(false);
    }
  };

  const bootstrapTables = async () => {
    const count = Number.parseInt(tableCountInput, 10);
    const defaultCapacity = Number.parseInt(tableCapacityInput, 10);
    if (!Number.isFinite(count) || count < 1 || count > 300) {
      setTableSetupError('Informe uma quantidade entre 1 e 300 mesas.');
      return;
    }
    if (!Number.isFinite(defaultCapacity) || defaultCapacity < 1 || defaultCapacity > 50) {
      setTableSetupError('Informe uma capacidade padrão entre 1 e 50 lugares.');
      return;
    }

    setSavingTables(true);
    setTableSetupError('');
    setTableSetupNotice('');
    try {
      const response = await fetch(`${API_BASE_URL}/api/onboarding/tables/bootstrap`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ count, default_capacity: defaultCapacity }),
      });
      if (!response.ok) {
        throw new Error(await responseDetail(response, 'Não foi possível preparar as mesas do salão.'));
      }
      const next = await response.json() as OnboardingStatus;
      applySnapshot(next);
      setTableCountInput(String(count));
      setTableSetupNotice(
        `Salão preparado ✓: ${next.counts.tables} mesa(s) cadastrada(s). Nenhuma mesa existente foi removida.`,
      );
    } catch (error) {
      setTableSetupError(error instanceof Error ? error.message : 'Não foi possível preparar as mesas do salão.');
    } finally {
      setSavingTables(false);
    }
  };

  const steps: SetupStep[] = snapshot ? [
    {
      id: 'profile',
      title: snapshot.steps.profile ? 'Dados do restaurante' : 'Complete os dados do restaurante',
      description: 'Informe nome público, WhatsApp e endereço. Logo, slogan e redes sociais são opcionais.',
      done: snapshot.steps.profile,
      actionLabel: snapshot.steps.profile ? 'Revisar dados' : 'Configurar dados',
      tab: 'cardapio_digital',
      subTab: 'cardapio_perfil',
      icon: Store,
    },
    {
      id: 'hours',
      title: snapshot.steps.hours ? 'Horários de funcionamento' : 'Defina os horários de funcionamento',
      description: 'Os horários informam sua rotina ao cliente. Novos pedidos online dependem do caixa aberto; a agenda não bloqueia pedidos sozinha.',
      done: snapshot.steps.hours,
      actionLabel: snapshot.steps.hours ? 'Revisar horários' : 'Configurar horários',
      tab: 'cardapio_digital',
      subTab: 'cardapio_pedidos',
      icon: CalendarClock,
    },
    {
      id: 'catalog',
      title: snapshot.steps.catalog ? 'Cardápio publicado' : 'Publique o primeiro produto',
      description: snapshot?.catalogAssistance && ['pending', 'processing'].includes(snapshot.catalogAssistance.status)
        ? 'A equipe KÔMA prepara o arquivo recebido. Enquanto isso, complete dados e horários; depois confira o catálogo. O essencial só conclui com um produto ativo.'
        : 'A implantação só considera o catálogo pronto quando houver ao menos um produto ativo.',
      done: snapshot.steps.catalog,
      actionLabel: snapshot.steps.catalog || snapshot.catalogAssistance ? 'Conferir cardápio' : 'Criar produto',
      tab: 'cardapio',
      subTab: 'produtos',
      icon: UtensilsCrossed,
    },
    {
      id: 'operations',
      title: snapshot.steps.operations ? 'Modalidades de pedido' : 'Escolha as modalidades de pedido',
      description: 'Defina se recebe pedidos para retirada, consumo no local ou delivery.',
      done: snapshot.steps.operations,
      actionLabel: snapshot.steps.operations ? 'Editar modalidades' : 'Escolher modalidades',
      tab: '',
      subTab: '',
      icon: ShoppingBag,
    },
  ] : [];

  const planId = snapshot ? normalizeSubscriptionPlan(snapshot.restaurant.plan) : 'pocket';
  const dineInEnabled = Boolean(snapshot?.operations.orderTypes.includes('consumo_local'));
  const deliveryEnabled = Boolean(snapshot?.operations.orderTypes.includes('delivery'));
  const practicalSetupActions: PracticalSetupAction[] = snapshot ? [
    {
      id: 'team',
      title: 'Equipe e acessos',
      description: 'Convide gerente, caixa, garçom e demais pessoas e revise o que cada função pode acessar.',
      actionLabel: 'Configurar equipe',
      tab: 'permissoes_cargos',
      subTab: 'pessoas',
      icon: Users,
      context: 'Primeiro turno',
    },
    ...(dineInEnabled && subscriptionHasFeature(planId, 'waiter_app') ? [{
      id: 'waiter',
      title: 'App do Garçom',
      description: 'Revise permissões do atendimento no salão antes de colocar a equipe para usar mesas e comandas.',
      actionLabel: 'Configurar garçom',
      tab: 'impressao_salao',
      subTab: 'garcom',
      icon: ShieldCheck,
      context: 'Salão',
    }] : []),
    ...(dineInEnabled ? [{
      id: 'service-tax',
      title: 'Taxa de serviço',
      description: 'Defina se o salão cobra serviço e qual percentual será sugerido no fechamento.',
      actionLabel: 'Configurar taxa',
      tab: 'impressao_salao',
      subTab: 'taxa',
      icon: Percent,
      context: 'Salão',
    }] : []),
    ...(deliveryEnabled ? [{
      id: 'delivery',
      title: 'Entrega',
      description: 'Defina taxa padrão, bairros atendidos, pedido mínimo e frete grátis antes de abrir o delivery.',
      actionLabel: 'Configurar entrega',
      tab: 'cardapio_digital',
      subTab: 'cardapio_entrega',
      icon: Truck,
      context: snapshot.operations.blockers.includes('delivery_configuration') ? 'Pendente' : 'Delivery',
    }] : []),
    {
      id: 'payments',
      title: 'Formas de pagamento',
      description: 'Marque Pix, dinheiro, crédito e débito que o restaurante aceita no pedido e no atendimento.',
      actionLabel: 'Configurar pagamentos',
      tab: 'cardapio_digital',
      subTab: 'cardapio_pagamentos',
      icon: WalletCards,
      context: 'Checkout',
    },
    ...(subscriptionHasFeature(planId, 'printing') ? [{
      id: 'printing',
      title: 'Impressão',
      description: 'Instale, pareie e teste a impressora que será usada no balcão ou na cozinha.',
      actionLabel: 'Configurar impressão',
      tab: 'impressao_salao',
      subTab: 'impressao',
      icon: Printer,
      context: 'Plano com impressão',
    }] : []),
    {
      id: 'integrations',
      title: 'Fiscal e integrações',
      description: 'Revise integrações técnicas necessárias para a operação antes da liberação do primeiro turno.',
      actionLabel: 'Abrir integrações',
      tab: 'impressao_salao',
      subTab: 'integracoes',
      icon: CreditCard,
      context: 'Opcional',
    },
  ] : [];

  if (state === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-koma-page px-6 text-koma-foreground">
        {actionDialog.dialog}
        <div className="text-center">
          <RefreshCw size={22} className="mx-auto animate-spin text-emerald-400" />
          <p className="mt-3 text-xs font-bold uppercase tracking-[0.16em] text-koma-muted">Preparando sua implantação…</p>
        </div>
      </main>
    );
  }

  if (state === 'error' || !snapshot) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-koma-page px-6 text-koma-foreground">
        {actionDialog.dialog}
        <section className="w-full max-w-lg rounded-3xl border border-koma-border bg-koma-card p-7 text-center shadow-2xl">
          <h1 className="text-xl font-black">Não foi possível validar a implantação inicial.</h1>
          <p className="mt-2 text-sm text-koma-muted">{errorMessage || 'A implantação não pôde ser carregada agora.'}</p>
          <button type="button" disabled={guidedSaving} onClick={async () => { if (!guidedDirty || await actionDialog.ask('Há alterações não salvas. Descartar e atualizar a implantação?')) void loadSnapshot(); }} className="mt-6 rounded-xl border border-koma-border px-4 py-3 text-xs font-black text-koma-foreground hover:border-emerald-500/40">
            Tentar novamente
          </button>
          <button type="button" onClick={returnToLogin} className="mt-3 block w-full text-xs font-bold text-koma-muted">Ir para o login</button>
        </section>
      </main>
    );
  }

  const restaurantName = snapshot.restaurant.name || String(user?.nome || 'Seu restaurante');
  const configurationComplete = snapshot.readiness.configurationComplete;
  const inferredCommercial = snapshot.trial.status === 'setup' || snapshot.readyForRelease;
  const onboardingMode = snapshot.onboarding?.mode || (inferredCommercial ? 'commercial' : 'administrative');
  const isProvisionalPrep = Boolean(snapshot.onboarding?.provisionalPreparation);
  const contractLinked = snapshot.onboarding?.contractLinked !== false;
  const operationReleased = snapshot.onboarding?.operationReleased
    ?? snapshot.readiness.operationReleased
    ?? snapshot.readiness.trialStarted;
  const releaseState = snapshot.onboarding?.releaseState
    || (!configurationComplete
      ? 'configuring'
      : snapshot.readyForRelease
        ? 'awaiting_koma'
        : operationReleased
          ? 'released'
          : 'configuring');
  const isCommercial = onboardingMode === 'commercial';
  const prospectiveEnabled = import.meta.env?.VITE_KOMA_LEGAL_PF_381_ENABLED==='true';
  const prospectiveFirstAccept = prospectiveEnabled && isProvisionalPrep && !contractLinked;
  const hasRecordedTrial = Boolean(snapshot.trial.startsAt && snapshot.trial.endsAt);
  const anchoredEnd = snapshot.trialPolicy==='acceptance_anchored_v1' && snapshot.trialAnchorEndsAt &&
    Number.isFinite(Date.parse(snapshot.trialAnchorEndsAt)) ? snapshot.trialAnchorEndsAt : null;
  const anchoredLabel = anchoredEnd ? new Date(anchoredEnd).toLocaleString('pt-BR',{timeZone:'America/Fortaleza'}) : null;
  const visibleTrialLabel = isCommercial && (prospectiveEnabled||Boolean(anchoredEnd)) && ['setup','not_started','unavailable'].includes(snapshot.trial.status)
    ? anchoredLabel ? (Date.parse(anchoredEnd!)<=Date.now() ? 'Período grátis encerrado' : 'Até '+anchoredLabel)
      : 'Calendário a confirmar'
    : trialLabel(snapshot.trial);
  const trialIsExpired = ['expired','ended'].includes(snapshot.trial.status) || Boolean(anchoredEnd && Date.parse(anchoredEnd)<=Date.now());
  const commercialTrialCopy = prospectiveFirstAccept
    ? 'Na primeira contratação, os 7 dias grátis completos contam do aceite comercial. A implantação não reinicia a contagem.'
    : anchoredLabel
      ? 'O período gratuito conta desde o primeiro aceite comercial, até '+anchoredLabel+'. A implantação não reinicia a contagem.'
    : hasRecordedTrial
      ? 'Seu período gratuito segue as datas já registradas; concluir a implantação não reinicia a contagem.'
      : 'Seu calendário segue as condições do contrato. Concluir a implantação não concede um novo período gratuito.';
  const isAdministrative = onboardingMode === 'administrative';
  const isAwaitingKoma = releaseState === 'awaiting_koma';
  const guidedSteps = ESSENTIAL_ORDER.map(id => steps.find(step => step.id === id)!);
  const nextStep = (isCommercial && !operationReleased ? guidedSteps : steps).find(step => !step.done);
  const guidedMode = isCommercial && !operationReleased;
  const guidedStep = guidedMode ? editingEssential || nextStep?.id : null;
  const guidedBusy = guidedSaving || savingOperations;
  const selectGuidedStep = async (id: EssentialId) => {
    if (id === guidedStep || guidedBusy || (guidedDirty && !await actionDialog.ask('Há alterações não salvas. Descartar e abrir outra etapa?'))) return;
    setGuidedDirty(false);
    setOrderTypes(snapshot.operations.orderTypes);
    setEditingEssential(id);
    setGuidedFocusTarget(`setup-step-${id}`);
  };
  const operationsForm = (<>
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <div className="flex items-center gap-2">
          {snapshot.steps.operations ? <CheckCircle2 size={18} className="text-emerald-400" /> : <Circle size={18} className="text-koma-subtle" />}
          <h2 className="text-sm font-black">Como o restaurante recebe pedidos?</h2>
        </div>
        <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-koma-muted">
          Escolha as modalidades ativas. Isso não altera silenciosamente mapa de mesas, taxa de serviço ou regras de entrega.
        </p>
      </div>

    </div>

    <div className="mt-4"><OperationalModelSelector value={orderTypes} onChange={changeOrderTypes} disabled={savingOperations}/></div>

    {(() => {
      const visibleOperationBlockers = orderTypes.length > 0
        ? snapshot.operations.blockers.filter((b) => !b.includes('order_type'))
        : snapshot.operations.blockers;
      return visibleOperationBlockers.length > 0 ? (
        <div className="mt-3 rounded-xl border border-amber-500/25 bg-amber-500/10 p-3">
          {visibleOperationBlockers.map((blocker) => (
            <p key={blocker} className="text-[10px] text-amber-700 dark:text-amber-300">• {blockerLabel(blocker)}</p>
          ))}
        </div>
      ) : null;
    })()}
    {operationNotice && (
      <p role="status" className="mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-[10px] font-bold text-emerald-300">
        {operationNotice}
      </p>
    )}
    {operationError && <p role="alert" className="mt-3 rounded-xl border border-rose-500/25 bg-rose-500/10 p-3 text-[10px] font-bold text-rose-300">{operationError}</p>}

    <div className="mt-4 flex justify-end">
      <button
        type="button"
        disabled={savingOperations}
        onClick={() => void saveOperations()}
        className="rounded-xl bg-emerald-500 px-4 py-2.5 text-[10px] font-black text-zinc-950 disabled:opacity-60"
      >
        {savingOperations ? 'Salvando…' : guidedMode ? 'Salvar e continuar' : operationNotice ? 'Salvo ✓' : 'Salvar modalidades'}
      </button>
    </div>
  </>);
  const remainingEssentials = snapshot.progress.total - snapshot.progress.completed;
  const catalogQuickStart = (
    <div className="mb-4 rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.06] p-4 space-y-4">
      <div className="rounded-xl border border-koma-border bg-koma-page/70 px-3 py-2.5 text-[11px] leading-relaxed text-koma-muted">
        <strong className="text-koma-foreground">3 caminhos diretos para começar:</strong> (1) publique 1 item agora, (2) importe lista por texto/planilha ou (3) envie foto/PDF abaixo para migração assistida pela equipe KÔMA.
      </div>
      <form onSubmit={(e) => void publishQuickFirstItem(e)} className="space-y-3" aria-label="Publicar primeiro item rápido">
        <div>
          <strong className="block text-xs font-black text-koma-foreground">
            {snapshot?.steps.catalog
              ? 'Adicionar mais um item rápido pelo celular'
              : 'Publicar 1º item agora (sem sair desta tela)'}
          </strong>
          <p className="mt-1 text-[11px] leading-relaxed text-koma-muted">
            {snapshot?.steps.catalog
              ? 'Você já tem produto ativo. Se quiser, adicione outro item agora ou abra a lista completa abaixo.'
              : 'Cadastre nome e preço do seu primeiro prato para liberar a etapa Cardápio em segundos.'}
          </p>
        </div>
        <div className="grid gap-2.5 sm:grid-cols-[1.5fr_0.85fr_1fr_auto] sm:items-end">
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold text-koma-muted">Nome do produto</span>
            <input
              type="text"
              value={quickItemName}
              onChange={(e) => {
                setQuickItemName(e.target.value);
                setQuickItemError('');
                setQuickItemNotice('');
              }}
              disabled={publishingQuickItem}
              placeholder="Ex.: X-Salada Artesanal"
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-page px-3 text-xs font-semibold text-koma-foreground outline-none focus:border-emerald-500/40"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold text-koma-muted">Preço (R$)</span>
            <input
              type="text"
              inputMode="decimal"
              value={quickItemPrice}
              onChange={(e) => {
                setQuickItemPrice(e.target.value);
                setQuickItemError('');
                setQuickItemNotice('');
              }}
              disabled={publishingQuickItem}
              placeholder="24,90"
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-page px-3 text-xs font-semibold tabular-nums text-koma-foreground outline-none focus:border-emerald-500/40"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-[10px] font-bold text-koma-muted">Categoria</span>
            <input
              type="text"
              value={quickItemCategory}
              onChange={(e) => {
                setQuickItemCategory(e.target.value);
                setQuickItemError('');
                setQuickItemNotice('');
              }}
              disabled={publishingQuickItem}
              placeholder={defaultQuickCategoryName}
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-page px-3 text-xs font-semibold text-koma-foreground outline-none focus:border-emerald-500/40"
            />
          </label>
          <button
            type="submit"
            disabled={publishingQuickItem}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-4 text-xs font-black text-zinc-950 hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
          >
            <Plus size={15} /> {publishingQuickItem ? 'Publicando…' : 'Publicar 1º item'}
          </button>
        </div>
        {quickItemNotice && (
          <p
            role="status"
            className="rounded-xl border px-3 py-2 text-[11px] font-bold"
            style={{
              background: 'var(--koma-success-bg)',
              borderColor: 'var(--koma-success-border)',
              color: 'var(--koma-success-text)',
            }}
          >
            {quickItemNotice}
          </p>
        )}
        {quickItemError && (
          <p
            role="alert"
            className="rounded-xl border px-3 py-2 text-[11px] font-bold"
            style={{
              background: 'var(--koma-danger-bg)',
              borderColor: 'var(--koma-danger-border)',
              color: 'var(--koma-danger-text)',
            }}
          >
            {quickItemError}
          </p>
        )}
      </form>

      <div className="flex flex-col gap-3 border-t border-emerald-500/20 pt-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <strong className="block text-xs font-black text-koma-foreground">
            Caminho rápido: publique seu cardápio agora no celular
          </strong>
          <p className="mt-1 text-[11px] leading-relaxed text-koma-muted">
            Ou cole a lista completa do WhatsApp, planilha ou CSV e revise os preços antes de publicar — sem esperar atendimento manual.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void openQuickImport()}
          className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-card px-4 text-xs font-black text-koma-foreground hover:bg-koma-raised cursor-pointer"
        >
          <FileSpreadsheet size={16} /> Importar texto / planilha
        </button>
      </div>

      <div className="flex flex-col gap-2 border-t border-emerald-500/20 pt-3 sm:flex-row sm:items-center">
        <label className="flex flex-1 items-center gap-2 text-xs">
          <FolderPlus size={15} className="shrink-0 text-emerald-400" />
          <span className="sr-only">Modelo de categorias por segmento</span>
          <select
            value={selectedPresetId}
            onChange={(e) => {
              setSelectedPresetId(e.target.value as RestaurantSegmentPresetId);
              setPresetNotice('');
              setPresetError('');
            }}
            aria-label="Modelo de categorias iniciais"
            className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-page px-3 text-xs font-semibold text-koma-foreground"
          >
            {RESTAURANT_SEGMENT_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                Categorias iniciais: {preset.label} ({preset.categories.length} pastas)
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={applyingPreset}
          onClick={() => void applyCategoryPreset()}
          className="min-h-10 shrink-0 rounded-xl border border-koma-border bg-koma-card px-3.5 text-xs font-bold text-koma-foreground hover:bg-koma-raised disabled:opacity-50 cursor-pointer"
        >
          {applyingPreset ? 'Criando…' : 'Criar categorias do segmento'}
        </button>
      </div>

      {presetNotice && <p role="status" className="text-[11px] font-bold text-emerald-300">{presetNotice}</p>}
      {presetError && <p role="alert" className="text-[11px] font-bold text-rose-400">{presetError}</p>}
    </div>
  );
  const catalogUpload = <CatalogAssistanceUpload accessToken={accessToken} assistance={snapshot.catalogAssistance} onSubmitted={() => void loadSnapshot()} onSavingChange={guidedMode ? setGuidedSaving : undefined} onDirtyChange={guidedMode ? setGuidedDirty : undefined} />;
  const refreshSetup = async () => {
    if (guidedBusy || (guidedDirty && !await actionDialog.ask('Há alterações não salvas. Descartar e atualizar a implantação?'))) return;
    setGuidedDirty(false);
    setEditingEssential(null);
    setFormRevision(value => value + 1);
    void loadSnapshot();
  };

  return (
    <main className="min-h-screen bg-koma-page px-4 py-6 text-koma-foreground sm:px-6 lg:px-8">
      {actionDialog.dialog}
      <div className="mx-auto max-w-5xl space-y-5">
        <button type="button" onClick={explicitSignOut} className="block ml-auto text-xs font-bold text-koma-muted">Sair e ir para o login</button>
        <section className="overflow-hidden rounded-3xl border border-emerald-500/20 bg-koma-card shadow-2xl">
          <div className="border-b border-koma-border bg-emerald-500/[0.06] p-4 sm:p-8">
            <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 text-[10px] font-black uppercase tracking-[0.15em] text-emerald-400">
                  <CheckCircle2 size={13} />
                  {isAdministrative
                    ? 'Ambiente de homologação'
                    : operationReleased
                      ? 'Operação liberada'
                      : 'Implantação em andamento'}
                </div>
                <h1 className="mt-4 text-2xl font-black sm:text-3xl">Bem-vindo ao KÔMA, {restaurantName}</h1>
                <p className="mt-2 max-w-2xl text-sm leading-relaxed text-koma-muted">
                  {isAdministrative
                    ? 'Use este ambiente para homologar a operação. A janela administrativa já está em andamento e não representa o trial comercial de um cliente.'
                    : isAwaitingKoma
                      ? 'Sua configuração essencial está pronta. A equipe KÔMA está revisando e liberando sua operação; você não precisa fazer mais nada agora.'
                      : operationReleased
                        ? 'Tudo pronto. Sua operação foi liberada. ' + commercialTrialCopy
                        : 'Complete os quatro itens essenciais para liberar a operação. ' + commercialTrialCopy}
                </p>
                {(guidedMode || snapshot.steps.catalog) && snapshot.restaurant.slug && (
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <a href={`/c/${encodeURIComponent(snapshot.restaurant.slug)}`} target="_blank" rel="noreferrer"
                      className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-accent/40 bg-koma-card px-4 text-sm font-bold text-koma-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-koma-accent">
                      <Eye size={17} aria-hidden="true" /> Ver meu cardápio<span className="sr-only"> (abre em outra aba)</span>
                    </a>
                    {snapshot.steps.catalog && (
                      <button
                        type="button"
                        onClick={() => void copyPublicMenuUrl(snapshot.restaurant.slug)}
                        className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-page px-4 text-xs font-bold text-koma-foreground hover:bg-koma-raised"
                      >
                        <Copy size={15} aria-hidden="true" />
                        <span>{copiedMenuLink ? 'Link copiado ✓' : 'Copiar link do cardápio'}</span>
                      </button>
                    )}
                    {snapshot.steps.catalog && operationReleased && (
                      <button
                        type="button"
                        onClick={() => openCashierAt('cardapio_digital', 'cardapio_qr_links', false)}
                        className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-page px-4 text-xs font-bold text-koma-foreground hover:bg-koma-raised"
                      >
                        QR Code e divulgação <ArrowRight size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                )}
                {copyMenuError && <p role="alert" className="mt-2 text-xs font-bold text-rose-400">{copyMenuError}</p>}
              </div>
              <div className="grid min-w-[250px] grid-cols-2 gap-2">
                <div className="rounded-2xl border border-koma-border bg-koma-page p-3">
                  <p className="text-[9px] font-black uppercase tracking-wider text-koma-subtle">Plano</p>
                  <p className="mt-1 text-sm font-black">{planLabel(snapshot.restaurant.plan)}</p>
                </div>
                <div className="rounded-2xl border border-koma-border bg-koma-page p-3">
                  <p className="text-[9px] font-black uppercase tracking-wider text-koma-subtle">
                    {isAdministrative ? 'Homologação' : 'Trial'}
                  </p>
                  <p className="mt-1 text-sm font-black">{visibleTrialLabel}</p>
                </div>
              </div>
            </div>
          </div>

          <div className="p-4 sm:p-8">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="flex items-center gap-2 text-sm font-black">
                  <Sparkles size={16} className="text-emerald-400" /> Configuração inicial
                </div>
                <p className="mt-1 text-xs text-koma-muted">
                  {configurationComplete
                    ? '4 de 4 itens essenciais concluídos'
                    : `Falta pouco — ${snapshot.progress.completed} de ${snapshot.progress.total} concluídos`}
                </p>
              </div>
              <button type="button" disabled={guidedBusy} onClick={refreshSetup} className="inline-flex items-center gap-2 self-start rounded-xl border border-koma-border px-3 py-2 text-[10px] font-black text-koma-muted transition hover:border-emerald-500/35 hover:text-emerald-400">
                <RefreshCw size={12} /> Atualizar
              </button>
            </div>


            <div id="setup-guided-review" tabIndex={-1} className="mt-4 h-2 overflow-hidden rounded-full bg-koma-raised" aria-label="Progresso dos essenciais">
              <div className="h-full rounded-full bg-emerald-500" style={{ width: `${snapshot.progress.percent}%` }} />
            </div>
            <h2 className="mt-5 text-sm font-black">{configurationComplete ? 'Essenciais concluídos · pronto para revisão' : `${remainingEssentials === 1 ? 'Falta 1 essencial' : `Faltam ${remainingEssentials} essenciais`} para revisão`}</h2>
            <p className="mt-1 text-xs text-koma-muted">{guidedMode ? 'Uma etapa por vez. Salve para abrir a próxima; toque em uma etapa concluída para revisar.' : 'Você pode configurar os itens em qualquer ordem. O primeiro pendente está destacado.'}</p>

            {isCommercial && (
              <div className="mt-4 grid gap-2 sm:grid-cols-3" aria-label="Resumo rápido das 3 etapas">
                <div className="rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.06] p-3">
                  <p className="text-[10px] font-black text-emerald-300">Já consigo entrar e configurar?</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-koma-muted">
                    Sim. Perfil, horários, produtos, adicionais e simulação da sacola no cardápio público já estão disponíveis no celular. A implantação não altera o calendário contratual.
                  </p>
                </div>
                <div className={`rounded-2xl border p-3 ${operationReleased ? 'border-emerald-500/25 bg-emerald-500/[0.06]' : 'border-amber-500/25 bg-amber-500/[0.06]'}`}>
                  <p className={`text-[10px] font-black ${operationReleased ? 'text-emerald-300' : 'text-amber-300'}`}>Quando a operação e o período gratuito são liberados?</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-koma-muted">
                    {operationReleased
                      ? trialIsExpired ? 'As vendas seguem o estado atual do plano; o período gratuito encerrou.' : 'A operação foi liberada. ' + commercialTrialCopy
                      : configurationComplete && contractLinked
                        ? 'Os 4 essenciais e o aceite contratual estão prontos; aguardando liberação KÔMA. ' + commercialTrialCopy
                        : configurationComplete && !contractLinked
                          ? 'Os 4 essenciais estão prontos. Registre o aceite dos termos (sem exigir gateway prévio). ' + commercialTrialCopy
                          : 'Complete os 4 essenciais abaixo e o aceite dos termos para liberar a operação. ' + commercialTrialCopy}
                  </p>
                  {isProvisionalPrep && !contractLinked && (
                    <a
                      href={`/contratar/${encodeURIComponent(planId)}?vincular=1`}
                      className="mt-2 inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1.5 text-[10px] font-black text-zinc-950"
                    >
                      Aceitar os termos para contratar <ArrowRight size={11} />
                    </a>
                  )}
                </div>
                <div className="rounded-2xl border border-koma-border bg-koma-page p-3">
                  <p className="text-[10px] font-black text-koma-foreground">O que posso completar mais tarde?</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-koma-muted">
                    Endereço definitivo na preparação, CPF/CNPJ e dados fiscais adiáveis, gateway de pagamento online, impressora térmica e equipe.
                  </p>
                </div>
              </div>
            )}

            {guidedMode && (
              <div id="setup-guided-steps" tabIndex={-1} className="mt-5 space-y-3" aria-label="Etapas da inscrição">
                {guidedSteps.map((step, index) => {
                  const active = guidedStep === step.id;
                  const locked = !isProvisionalPrep && !step.done && step !== nextStep;
                  const Icon = step.icon;
                  return (
                    <section key={step.id} id={`setup-step-${step.id}`} tabIndex={-1} className={`scroll-mt-4 overflow-hidden rounded-2xl border ${active ? 'border-koma-accent ring-2 ring-koma-accent/25' : 'border-koma-border'}`}>
                      <button type="button" disabled={locked || guidedBusy} aria-expanded={active} aria-controls={`setup-panel-${step.id}`} aria-current={active ? 'step' : undefined}
                        onClick={() => selectGuidedStep(step.id as EssentialId)}
                        className={`flex min-h-[72px] w-full items-center gap-3 p-4 text-left transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-koma-accent disabled:cursor-default ${active ? 'bg-koma-accent/10' : 'bg-koma-card hover:bg-koma-raised'}`}>
                        <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border ${active ? 'border-koma-accent text-koma-accent' : 'border-koma-border text-koma-muted'}`}><Icon size={18} /></span>
                        <span className="min-w-0 flex-1"><strong className="block text-sm">{index + 1}. {step.id === 'profile' ? 'Dados do restaurante' : step.id === 'hours' ? 'Horários de funcionamento' : step.id === 'operations' ? 'Modalidades de pedido' : 'Cardápio'}</strong>
                          <span className="mt-1 block text-xs text-koma-muted">{active ? 'Você está nesta etapa' : step.done ? 'Concluído · toque para revisar' : locked ? 'Disponível após concluir a etapa anterior' : 'Próxima etapa'}</span>
                        </span>
                        {locked ? <LockKeyhole size={17} className="shrink-0 text-koma-muted" /> : active ? <ChevronDown size={18} className="shrink-0 text-koma-accent" /> : step.done ? <CheckCircle2 size={18} className="shrink-0 text-koma-accent" /> : <ArrowRight size={18} className="shrink-0 text-koma-muted" />}
                      </button>
                      {active && (
                        <div key={formRevision} id={`setup-panel-${step.id}`} className="border-t border-koma-accent/25 bg-koma-page p-3 sm:p-5">
                          {(step.id === 'profile' || step.id === 'hours') && (
                            <section aria-label="Etapa atual do cadastro">
                              {step.id === 'profile' ? (
                                <CardapioDigitalSettingsPanel apiBaseUrl={API_BASE_URL} authHeaders={headers} publicMenuUrl={null} activeSection="perfil" onSectionChange={() => {}} onSetupSavingChange={setGuidedSaving} onSetupDirtyChange={setGuidedDirty} onSetupComplete={async () => { await finishGuidedStep('profile'); }} />
                              ) : (
                                <OnlineMenuOrdersSettings apiBaseUrl={API_BASE_URL} authHeaders={headers} publicMenuUrl={null} onSetupSavingChange={setGuidedSaving} onSetupDirtyChange={setGuidedDirty} onSetupComplete={async () => { await finishGuidedStep('hours'); }} />
                              )}
                            </section>
                          )}
                          {step.id === 'operations' && operationsForm}
                          {step.id === 'catalog' && (
                            <section aria-label="Cardápio do cadastro">
                              {catalogQuickStart}
                              {catalogUpload}
                              <p className="mt-3 text-xs text-koma-muted">Você também pode enviar uma foto/PDF para a equipe preparar ou cadastrar os produtos no Caixa. Esta etapa conclui quando houver um produto ativo.</p>
                              <button type="button" onClick={() => openCashierAt('cardapio', 'produtos', true)} className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-4 py-2 text-sm font-bold">
                                {step.done ? 'Conferir produtos' : 'Cadastrar produtos manualmente'} <ArrowRight size={16} />
                              </button>
                            </section>
                          )}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
            {!guidedMode && <div className="mt-5 space-y-3">
              {[...steps].sort((a, b) => Number(a.done) - Number(b.done)).map((step) => {
                const Icon = step.icon;
                return (
                  <article key={step.id} className={`flex flex-col gap-4 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between ${step === nextStep ? 'border-emerald-500/40 bg-emerald-500/10' : 'border-koma-border bg-koma-page'}`}>
                    <div className="flex min-w-0 gap-3">
                      <div className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border ${step.done ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400' : 'border-koma-border bg-koma-raised text-koma-muted'}`}>
                        <Icon size={17} />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-sm font-black">{step.title}</h2>
                          {step.optional && <span className="rounded-full border border-koma-border px-2 py-0.5 text-[8px] font-black uppercase tracking-wider text-koma-subtle">Opcional</span>}
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-koma-muted">{step.done ? 'Concluído ✓' : step.description}</p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-3 pl-[52px] sm:pl-0">
                      {step.done ? <CheckCircle2 size={18} className="text-emerald-400" /> : <Circle size={18} className="text-koma-subtle" />}
                      <button
                        type="button"
                        disabled={guidedSaving}
                        onClick={() => step.id === 'operations'
                          ? document.getElementById('setup-modalities')?.scrollIntoView({ block: 'start' })
                          : openCashierAt(step.tab, step.subTab, true)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-koma-border bg-koma-raised px-3 py-2 text-[10px] font-black transition hover:border-emerald-500/35 hover:text-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        {step === nextStep ? 'Continuar' : step.actionLabel} <ArrowRight size={12} />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>}
            {isCommercial && (
              <div className="mt-5 grid grid-cols-3 gap-2" aria-label="Etapas da liberação">
                {[
                  { id: 'setup', label: 'Configuração', done: configurationComplete, active: !configurationComplete },
                  { id: 'review', label: 'Revisão KÔMA', done: operationReleased, active: configurationComplete && !operationReleased },
                  { id: 'released', label: 'Liberado', done: operationReleased, active: operationReleased },
                ].map((item, index) => (
                  <div
                    key={item.id}
                    className={`rounded-xl border p-3 ${
                      item.done
                        ? 'border-emerald-500/30 bg-emerald-500/10'
                        : item.active
                          ? 'border-amber-500/30 bg-amber-500/10'
                          : 'border-koma-border bg-koma-page'
                    }`}
                  >
                    <p className="text-[9px] font-black uppercase tracking-wider text-koma-subtle">
                      Etapa {index + 1}
                    </p>
                    <p className="mt-1 flex flex-wrap items-center gap-1 text-[10px] font-black sm:gap-2 sm:text-xs">
                      {item.done ? <CheckCircle2 size={14} className="text-emerald-400" /> : <Circle size={14} className={item.active ? 'text-amber-400' : 'text-koma-subtle'} />}
                      <span className="sm:hidden">{index === 0 ? 'Configurar' : index === 1 ? 'Revisão' : item.label}</span><span className="hidden sm:inline">{item.label}</span>
                    </p>
                  </div>
                ))}
              </div>
            )}

            <details className="mt-5 rounded-2xl border border-koma-border p-4" open={guidedMode ? undefined : true}>
              <summary className="cursor-pointer text-sm font-bold">Ajustes adicionais · opcionais nesta inscrição</summary>
            <p className="mt-5 text-xs font-bold text-koma-muted">Preparação já salva: {[
              Boolean(snapshot.restaurant.operationProfile && snapshot.restaurant.operationProfile !== 'generic') && 'tipo de operação',
              snapshot.steps.operations && 'modalidades',
              snapshot.counts.tables > 0 && `${snapshot.counts.tables} mesas`,
              snapshot.catalogAssistance && !['cancelled', 'superseded'].includes(snapshot.catalogAssistance.status) && 'cardápio recebido',
            ].filter(Boolean).join(' · ') || 'Comece pelos essenciais acima.'}</p>
            {!guidedMode && catalogQuickStart}
            {!guidedMode && catalogUpload}


            <SetupDisclosure title="Tipo de operação" summary={OPERATION_PROFILE_OPTIONS.find(option => option.value === snapshot.restaurant.operationProfile)?.label || 'Escolha o tipo'} complete={Boolean(snapshot.restaurant.operationProfile && snapshot.restaurant.operationProfile !== 'generic')} error={operationProfileError}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Store size={18} className="text-emerald-400" />
                    <h2 className="text-sm font-black">Confirme o tipo de operação</h2>
                    <span className="rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 text-[9px] font-black text-emerald-300">
                      Tipo atual: {OPERATION_PROFILE_OPTIONS.find((option) => option.value === snapshot.restaurant.operationProfile)?.label || snapshot.restaurant.operationProfile}
                    </span>
                  </div>
                  <p id="operation-profile-help" className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
                    Organiza os atalhos. Você pode mudar depois; produtos, preços e complementos são preservados.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={savingOperationProfile}
                  onClick={() => void saveOperationProfile()}
                  className="rounded-xl bg-emerald-500 px-4 py-2.5 text-[10px] font-black text-zinc-950 disabled:opacity-60"
                >
                  {savingOperationProfile ? 'Salvando…' : operationProfileNotice ? 'Confirmado ✓' : 'Confirmar tipo'}
                </button>
              </div>
              <div className="mt-4 max-w-md">
                <label htmlFor="operation-profile" className="mb-2 block text-sm font-bold">Perfil do restaurante</label>
                <select id="operation-profile" value={operationProfile} disabled={savingOperationProfile} aria-describedby="operation-profile-help"
                  onChange={event => {
                    setOperationProfile(event.target.value as OperationProfile);
                    setOperationProfileNotice('');
                    setOperationProfileError('');
                  }}
                  className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-raised px-3 text-sm text-koma-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-koma-accent disabled:opacity-60">
                  {OPERATION_PROFILE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </div>
              {operationProfileNotice && (
                <p role="status" className="mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-[10px] font-bold text-emerald-300">
                  {operationProfileNotice}
                </p>
              )}
              {operationProfileError && (
                <p role="alert" className="mt-3 rounded-xl border border-rose-500/25 bg-rose-500/10 p-3 text-[10px] font-bold text-rose-300">
                  {operationProfileError}
                </p>
              )}
            </SetupDisclosure>

            {!guidedMode && (
            <SetupDisclosure id="setup-modalities" title={snapshot.steps.operations ? 'Modalidades' : 'Pendente · escolha as modalidades'} summary={ORDER_TYPE_OPTIONS.filter(option => snapshot.operations.orderTypes.includes(option.value)).map(option => option.label).join(' · ') || 'Escolha como receber pedidos'} complete={snapshot.steps.operations} error={operationError || (orderTypes.length > 0 ? snapshot.operations.blockers.filter(b => b !== 'order_types') : snapshot.operations.blockers).map(blockerLabel).join(' ')}>
              {operationsForm}
            </SetupDisclosure>
            )}

            {snapshot.operations.orderTypes.includes('consumo_local') && (
              <SetupDisclosure title="Salão" summary={`${snapshot.counts.tables} mesas cadastradas`} complete={snapshot.counts.tables > 0} error={tableSetupError}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <Table2 size={18} className="text-emerald-400" />
                      <h2 className="text-sm font-black">Configure o salão</h2>
                      <span className="rounded-full border border-koma-border px-2 py-0.5 text-[8px] font-black uppercase tracking-wider text-koma-subtle">
                        {snapshot.counts.tables} mesa(s) hoje
                      </span>
                    </div>
                    <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-koma-muted">
                      Informe quantas mesas o restaurante possui e o KÔMA cria Mesa 1, Mesa 2 e assim por diante. Mesas já existentes são preservadas e nenhuma mesa é apagada por este atalho.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCashierAt('impressao_salao', 'mesas', true)}
                    className="rounded-xl border border-koma-border bg-koma-raised px-3 py-2 text-[10px] font-black transition hover:border-emerald-500/35 hover:text-emerald-400"
                  >
                    Editar individualmente <ArrowRight size={12} className="inline" />
                  </button>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                  <label className="block">
                    <span className="text-[9px] font-black uppercase tracking-wider text-koma-subtle">Quantidade de mesas</span>
                    <input
                      inputMode="numeric"
                      min={1}
                      max={300}
                      value={tableCountInput}
                      onChange={(event) => {
                        setTableCountInput(event.target.value);
                        setTableSetupNotice('');
                        setTableSetupError('');
                      }}
                      placeholder="Ex.: 30"
                      className="mt-1 w-full rounded-xl border border-koma-border bg-koma-raised px-3 py-2.5 text-sm font-bold outline-none focus:border-emerald-500/40"
                    />
                  </label>
                  <label className="block">
                    <span className="text-[9px] font-black uppercase tracking-wider text-koma-subtle">Lugares por mesa</span>
                    <input
                      inputMode="numeric"
                      min={1}
                      max={50}
                      value={tableCapacityInput}
                      onChange={(event) => {
                        setTableCapacityInput(event.target.value);
                        setTableSetupNotice('');
                        setTableSetupError('');
                      }}
                      className="mt-1 w-full rounded-xl border border-koma-border bg-koma-raised px-3 py-2.5 text-sm font-bold outline-none focus:border-emerald-500/40"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={savingTables}
                    onClick={() => void bootstrapTables()}
                    className="min-h-[42px] rounded-xl bg-emerald-500 px-4 py-2.5 text-[10px] font-black text-zinc-950 disabled:opacity-60"
                  >
                    {savingTables ? 'Criando…' : snapshot.counts.tables > 0 ? 'Completar mesas' : 'Criar mesas'}
                  </button>
                </div>

                <p className="mt-2 text-[9px] leading-relaxed text-koma-muted">
                  Exemplo: 30 cria as mesas padronizadas de 1 a 30. Se já existirem 1 a 8, somente 9 a 30 serão criadas.
                </p>
                {tableSetupNotice && (
                  <p role="status" className="mt-3 rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-[10px] font-bold text-emerald-300">
                    {tableSetupNotice}
                  </p>
                )}
                {tableSetupError && (
                  <p role="alert" className="mt-3 rounded-xl border border-rose-500/25 bg-rose-500/10 p-3 text-[10px] font-bold text-rose-300">
                    {tableSetupError}
                  </p>
                )}
              </SetupDisclosure>
            )}


            <details className="mt-5 rounded-2xl border border-koma-border p-4">
              <summary className="cursor-pointer text-xs font-bold">Assinatura · {visibleTrialLabel}</summary>
              <SubscriptionControl accessToken={accessToken} />
            </details>

            <section className="mt-6 rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04] p-4 sm:p-5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <p className="text-[9px] font-black uppercase tracking-[0.16em] text-emerald-400">Preparar a operação</p>
                  <h2 className="mt-1 text-base font-black">Deixe o primeiro turno pronto</h2>
                  <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-koma-muted">
                    Estes atalhos não liberam vendas antes da hora. Eles permitem adiantar equipe, salão, entrega, pagamentos, impressão e integrações durante a implantação.
                  </p>
                </div>
                <span className="text-[9px] font-bold text-koma-subtle">Mostramos apenas o que faz sentido para as modalidades e o plano escolhidos.</span>
              </div>

              <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {practicalSetupActions.filter(action => action.context !== 'Opcional').map((action) => {
                  const Icon = action.icon;
                  return (
                    <button
                      key={action.id}
                      type="button"
                      onClick={() => openCashierAt(action.tab, action.subTab, true)}
                      className="group rounded-2xl border border-koma-border bg-koma-page p-4 text-left transition hover:border-emerald-500/35 hover:bg-emerald-500/[0.04]"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-raised text-emerald-400">
                          <Icon size={16} />
                        </span>
                        <span className="rounded-full border border-koma-border px-2 py-0.5 text-[8px] font-black uppercase tracking-wider text-koma-subtle">
                          {action.context}
                        </span>
                      </div>
                      <h3 className="mt-3 text-sm font-black">{action.title}</h3>
                      <p className="mt-1 min-h-[34px] text-[10px] leading-relaxed text-koma-muted">{action.description}</p>
                      <span className="mt-3 inline-flex items-center gap-1 text-[10px] font-black text-emerald-400">
                        {action.actionLabel} <ArrowRight size={11} className="transition-transform group-hover:translate-x-0.5" />
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="mt-6 rounded-2xl border border-koma-border bg-koma-raised/20 p-4">
              <div className="flex items-start gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-page text-koma-muted">
                  <CreditCard size={17} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-black">Pode configurar depois</h2>
                {practicalSetupActions.filter(action => action.context === 'Opcional').map(action => (
                  <button key={action.id} type="button" onClick={() => openCashierAt(action.tab, action.subTab, true)} className="mt-3 block text-xs font-bold text-koma-muted">{action.title} · {action.actionLabel} <ArrowRight size={12} className="inline" /></button>
                ))}
                    <span className="rounded-full border border-koma-border px-2 py-0.5 text-[8px] font-black uppercase tracking-wider text-koma-subtle">Opcional</span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-koma-muted">
                    O restaurante pode operar sem conectar um banco agora. Em Integrações, conecte Mercado Pago ou PagBank para receber Pix com confirmação automática. A assinatura KÔMA é cobrada separadamente.
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <span className={`text-[10px] font-bold ${snapshot.steps.mercadoPago ? 'text-emerald-400' : 'text-koma-subtle'}`}>
                      {snapshot.steps.mercadoPago ? 'KÔMA Pagamentos conectado via Mercado Pago ✓' : 'Nenhum provedor conectado — tudo bem por enquanto'}
                    </span>
                    <button
                      type="button"
                      onClick={() => openCashierAt('impressao_salao', 'integracoes', true)}
                      className="rounded-xl border border-koma-border bg-koma-page px-3 py-2 text-[10px] font-black transition hover:border-emerald-500/35 hover:text-emerald-400"
                    >
                      {snapshot.steps.mercadoPago ? 'Revisar KÔMA Pagamentos' : 'Escolher provedor quando quiser'} <ArrowRight size={12} className="inline" />
                    </button>
                  </div>
                </div>
              </div>
            </section>

            </details>

            {(configurationComplete || snapshot.steps.catalog) && (
              <section className="mt-4 rounded-2xl border border-koma-border bg-koma-raised/20 p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-3">
                    <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-page text-koma-muted">
                      <ShoppingBag size={17} />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-black">Validação antes do primeiro turno</h2>
                        <span className="rounded-full border border-koma-border px-2 py-0.5 text-[8px] font-black uppercase tracking-wider text-koma-subtle">Opcional</span>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-koma-muted">
                        Faça um pedido de teste para validar preparo, pagamento e fechamento. Isso não bloqueia o acesso à operação.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        sessionStorage.setItem(ONBOARDING_TEST_ORDER_KEY, '1');
                      } catch {
                        // Restricted storage only affects automatic marking.
                      }
                      openCashierAt('operacao', 'balcao', false);
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-page px-4 py-2.5 text-[10px] font-black transition hover:border-emerald-500/35 hover:text-emerald-400"
                  >
                    {snapshot.steps.firstOrder ? 'Pedido de teste validado ✓' : 'Fazer pedido de teste'} <ArrowRight size={12} />
                  </button>
                </div>
              </section>
            )}

            {errorMessage && <p className="mt-4 rounded-xl border border-rose-500/25 bg-rose-500/10 p-3 text-[10px] font-bold text-rose-600">{errorMessage}</p>}

            <div id="setup-guided-result" tabIndex={-1} className={`mt-6 flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
              isAwaitingKoma
                ? 'border-amber-500/30 bg-amber-500/10'
                : operationReleased
                  ? 'border-emerald-500/30 bg-emerald-500/10'
                  : 'border-koma-border bg-koma-raised/40'
            }`}>
              <div>
                <p className="text-xs font-black">
                  {!configurationComplete
                    ? `Essenciais: ${snapshot.progress.completed} de ${snapshot.progress.total} concluídos`
                    : isAwaitingKoma
                      ? 'Sua parte está concluída ✓'
                      : isAdministrative
                        ? 'Homologação pronta para continuar'
                        : snapshot.readiness.readyToOperate
                          ? 'Prontidão operacional validada'
                          : 'Tudo pronto! Seu KÔMA está liberado.'}
                </p>
                <p className="mt-1 max-w-2xl text-[10px] leading-relaxed text-koma-muted">
                  {!configurationComplete
                    ? 'Dados do restaurante, horários, produto ativo e modalidades são os únicos itens obrigatórios para esta etapa.'
                    : isAwaitingKoma
                      ? 'A equipe KÔMA está revisando e liberando sua operação em paralelo. Você não precisa configurar Mercado Pago nem permanecer nesta tela; o status será atualizado automaticamente.'
                      : isAdministrative
                        ? 'Este tenant é de QA. A janela de homologação já começou no provisionamento e não representa o início de um trial comercial.'
                        : snapshot.readiness.readyToOperate
                          ? 'O pedido de teste também foi pago e fechado com sucesso.'
                          : 'A operação já pode começar. O pedido de teste continua disponível como validação opcional antes do primeiro turno.'}
                </p>
              </div>

              {isAwaitingKoma && (
                <div className="inline-flex items-center gap-2 self-start rounded-full border border-amber-500/30 bg-koma-page px-3 py-2 text-[10px] font-black text-amber-300">
                  <RefreshCw size={12} className="animate-spin" /> Aguardando KÔMA
                </div>
              )}

              {configurationComplete && operationReleased && (
                <button
                  type="button"
                  onClick={() => openCashierAt('operacao', 'balcao', false)}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-koma-foreground px-5 py-3 text-xs font-black text-koma-page"
                >
                  Entrar no KÔMA <ArrowRight size={14} />
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
      <QuickMenuImportModal
        open={quickImportOpen}
        onClose={() => setQuickImportOpen(false)}
        apiBaseUrl={API_BASE_URL}
        authHeaders={headers}
        existingCategories={existingCategories}
        onImported={async () => {
          await loadExistingCategories();
          await loadSnapshot();
        }}
      />
    </main>
  );
}

export default FirstAccessOnboarding;
