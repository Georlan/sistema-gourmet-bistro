import './cashierIfoodChannel.css';
import IfoodCatalogImport from './IfoodCatalogImport';
import IfoodCatalogPublish from './IfoodCatalogPublish';
import IfoodPreparationPreview from './IfoodPreparationPreview';
import ifoodLogo from '../../../assets/brand/delivery/ifood.png';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CreditCard,
  Link2,
  PackageCheck,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Unplug,
} from 'lucide-react';
import {
  buildIfoodOnboardingTenantPayload,
  formatCnpj,
  IFOOD_ONBOARDING_NEXT_STEPS,
  IFOOD_ONBOARDING_STATUS_LABELS,
  IFOOD_PARTNER_PORTAL_URL,
  ifoodOnboardingErrorMessage,
  isIfoodOnboardingTerminal,
  isValidMerchantId,
  isValidNumericCnpj,
  normalizeCnpjDigits,
  type IfoodOnboardingTenantView,
} from '../../../domain/ifoodOnboarding';

import { IfoodInsights } from './IfoodInsights';

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
}

type ConnectionState = 'nao_conectado' | 'aguardando_autorizacao' | 'conectado' | 'acao_necessaria';
type ChannelSection = 'connection' | 'payments' | 'catalog' | 'sync';
type PaymentBucket = 'prepaid' | 'collect_on_delivery' | 'review';

interface PaymentMappingEntry {
  id: string;
  provider: string;
  bucket: PaymentBucket;
  effective_bucket: PaymentBucket;
  external_method: string;
  external_brand: string;
  internal_method: string | null;
  internal_active: boolean;
  review_reason: string | null;
  updated_at?: string | null;
}

interface InternalMethodOption {
  id: string;
  label: string;
  active: boolean;
}

interface CatalogPendingItem {
  id: string;
  merchant_id: string;
  external_path_key: string;
  item_kind: string;
  external_order_id?: string | null;
  external_name: string;
  external_code?: string | null;
  error_code?: string;
  occurrences?: number;
  suggested_local_id: string | null;
  suggested_reason: string | null;
  suggested_score?: number;
}

interface CatalogLinkEntry {
  id: string;
  merchant_id: string;
  external_path_key: string;
  item_kind: string;
  local_id: string;
  external_name?: string | null;
  external_code?: string | null;
}

interface IfoodSettingsPayload {
  provider: 'ifood';
  connection: {
    state: ConnectionState;
    activity_state: 'active_recent' | 'idle_no_orders' | 'error';
    merchant_id: string | null;
    merchant_name: string | null;
    environment: 'test' | 'production';
    authorization_status: string;
    authorized_modules: Record<string, boolean>;
    order_test_ready?: boolean;
    catalog_query_enabled?: boolean;
    module_limitations: string[];
    last_event_at: string | null;
    last_error: string | null;
    auto_accept: boolean;
    server_managed_credentials: boolean;
    review_query_enabled?: boolean;
    analytics_query_enabled?: boolean;
  };
  payment_mappings: {
    prepaid: PaymentMappingEntry[];
    collect_on_delivery: PaymentMappingEntry[];
    review: PaymentMappingEntry[];
  };
  internal_methods: InternalMethodOption[];
}

function pendingUnit(connection: IfoodSettingsPayload['connection'] | undefined) {
  return connection?.state === 'aguardando_autorizacao' && connection.authorization_status === 'pending'
    ? connection.merchant_id : null;
}

function preparationScope(connection: IfoodSettingsPayload['connection'] | undefined, request: IfoodOnboardingTenantView | null) {
  const binding = request?.binding;
  if (!connection || connection.state !== 'nao_conectado' || connection.authorization_status !== 'authorized' ||
      request?.status !== 'verified_ready_for_test' || !request.id || !binding?.id ||
      !request.merchant_id || !isValidMerchantId(request.merchant_id) ||
      binding.merchant_id !== request.merchant_id ||
      (connection.merchant_id && connection.merchant_id !== request.merchant_id) ||
      binding.environment !== 'production' || binding.active !== false || binding.auto_accept !== false ||
      binding.authorization_status !== 'authorized' ||
      binding.authorized_modules?.events !== true || binding.authorized_modules?.order !== true) return null;
  return {merchantId:request.merchant_id,onboardingId:request.id,bindingId:binding.id};
}

function hasCatalogQueue(
  connection: IfoodSettingsPayload['connection'] | undefined,
): connection is IfoodSettingsPayload['connection'] & { merchant_id: string } {
  return !!connection?.merchant_id
    && isValidMerchantId(connection.merchant_id)
    && (connection.environment === 'test' || connection.environment === 'production')
    && connection.auto_accept === false
    && connection.authorization_status === 'authorized'
    && connection.authorized_modules?.events === true
    && connection.authorized_modules?.order === true;
}

function isProductionEffectivelyReleased(connection: IfoodSettingsPayload['connection'] | undefined): boolean {
  return !!connection?.merchant_id
    && connection.environment === 'production'
    && connection.state === 'conectado'
    && connection.authorization_status === 'authorized'
    && connection.authorized_modules?.events === true
    && connection.authorized_modules?.order === true;
}

const CHANNEL_SECTIONS: { id: ChannelSection; label: string }[] = [
  { id: 'connection', label: 'Conexão' },
  { id: 'payments', label: 'Recebimentos' },
  { id: 'catalog', label: 'Produtos' },
  { id: 'sync', label: 'Sincronização' },
];

const MODULE_LABELS: Record<string, string> = {
  events: 'Eventos',
  order: 'Pedidos',
  catalog: 'Catálogo',
  merchant: 'Dados da loja',
  shipping: 'Entrega sob demanda',
  financial: 'Financeiro',
  review: 'Avaliações',
  logistics: 'Logística',
  analytics: "Indicadores",
};

const METHOD_LABELS: Record<string, string> = {
  PIX: 'Pix',
  CASH: 'Dinheiro',
  CREDIT: 'Cartão de crédito',
  DEBIT: 'Cartão de débito',
  MEAL_VOUCHER: 'Vale-refeição',
  FOOD_VOUCHER: 'Vale-alimentação',
  DIGITAL_WALLET: 'Carteira digital',
  GIFT_CARD: 'Vale-presente',
  OTHER: 'Outro',
};

const BUCKET_LABELS: Record<PaymentBucket, string> = {
  prepaid: 'Pago no iFood',
  collect_on_delivery: 'A cobrar na entrega',
  review: 'Revisar',
};

const ACTIVITY_LABELS: Record<IfoodSettingsPayload['connection']['activity_state'], string> = {
  active_recent: 'Atividade recente (últimos 15 min)',
  idle_no_orders: 'Sem pedidos nos últimos 15 min',
  error: 'Erro ou pendência na conexão',
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Sem registro';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return 'Sem registro';
  return parsed.toLocaleString('pt-BR');
}

function itemKindLabel(kind: string): string {
  if (kind === 'product') return 'Produto';
  if (kind === 'option') return 'Opção';
  return 'Complemento';
}

export function CashierIfoodChannelSettings({ apiBaseUrl, authHeaders }: Props) {
  const [data, setData] = useState<IfoodSettingsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState<ChannelSection>('connection');
  const [catalogError, setCatalogError] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [merchantId, setMerchantId] = useState('');
  const [merchantName, setMerchantName] = useState('');
  const [environment, setEnvironment] = useState<'test' | 'production'>('test');
  const [activeBucket, setActiveBucket] = useState<PaymentBucket>('prepaid');
  const [catalogPending, setCatalogPending] = useState<CatalogPendingItem[]>([]);
  const [catalogLinks, setCatalogLinks] = useState<CatalogLinkEntry[]>([]);
  const [catalogProducts, setCatalogProducts] = useState<Array<{ id: string; nome: string }>>([]);
  const [catalogModifiers, setCatalogModifiers] = useState<Array<{ id: string; nome: string }>>([]);
  const [selectedLocalByPath, setSelectedLocalByPath] = useState<Record<string, string>>({});
  const [linkSearch, setLinkSearch] = useState('');
  const currentLoad = useRef<AbortController | null>(null);
  const [stale, setStale] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  // Onboarding iFood (loja existente): bloco localizado na seção Conexão.
  const [onboarding, setOnboarding] = useState<IfoodOnboardingTenantView | null>(null);
  const [onboardingCnpj, setOnboardingCnpj] = useState('');
  const [onboardingMerchantId, setOnboardingMerchantId] = useState('');
  const [onboardingSaving, setOnboardingSaving] = useState(false);
  const [onboardingError, setOnboardingError] = useState<string | null>(null);

  const loadSettings = useCallback(async () => {
    currentLoad.current?.abort();
    const controller = new AbortController();
    currentLoad.current = controller;
    const { signal } = controller;
    const endpoint = `${apiBaseUrl}/api/integracoes/canais/ifood`;
    const read = async (suffix: string) => {
      const response = await fetch(endpoint + suffix, { signal, headers: authHeaders, cache: 'no-store' });
      if (!response.ok) throw new Error('Não foi possível consultar o iFood.');
      return response.json();
    };
    setLoading(true);
    setError(null);
    setFeedback(null);
    setOnboardingError(null);
    setCatalogError(false);
    setCatalogLoading(false);
    try {
      const [payload, request]: [IfoodSettingsPayload, IfoodOnboardingTenantView] =
        await Promise.all([read(''), read('/onboarding')]);
      if (signal.aborted) return;
      if (!payload?.connection || !payload.payment_mappings || !request ||
        !Object.hasOwn(IFOOD_ONBOARDING_STATUS_LABELS, request.status)) {
        throw new Error('Não foi possível confirmar a situação do iFood.');
      }
      setData(payload);
      setOnboarding(request);
      setOnboardingCnpj(formatCnpj(request.cnpj));
      setOnboardingMerchantId(pendingUnit(payload.connection) || request.merchant_id || '');
      setMerchantId(payload.connection.merchant_id || '');
      setMerchantName(payload.connection.merchant_name || '');
      setEnvironment(payload.connection.environment || 'test');
      setStale(false);
      setLoading(false);

      if (preparationScope(payload.connection, request) || !hasCatalogQueue(payload.connection)) {
        setCatalogPending([]);
        setCatalogLinks([]);
        setCatalogProducts([]);
        setCatalogModifiers([]);
        setSelectedLocalByPath({});
        return;
      }
      setCatalogLoading(true);
      try {
        const merchant = encodeURIComponent(payload.connection.merchant_id);
        const catBody = await read(`/catalogo/pendencias?merchant_id=${merchant}`);
        if (signal.aborted) return;
        setCatalogPending(catBody.pending_items || []);
        setCatalogLinks(catBody.links || []);
        setCatalogProducts(catBody.local_products || []);
        setCatalogModifiers(catBody.local_modifiers || []);
        setSelectedLocalByPath({});
      } catch {
        if (!signal.aborted) setCatalogError(true);
      } finally {
        if (!signal.aborted) setCatalogLoading(false);
      }
    } catch {
      if (signal.aborted) return;
      setStale(true);
      setLoading(false);
      setError('Não foi possível atualizar o iFood. Os dados exibidos podem estar desatualizados.');
    }
  }, [apiBaseUrl, authHeaders]);

  useEffect(() => {
    void loadSettings();
    return () => currentLoad.current?.abort();
  }, [loadSettings]);

  const handleRequestOnboarding = async (event: React.FormEvent) => {
    event.preventDefault();
    if (onboardingSaving) return;
    setOnboardingError(null);
    if (!isValidNumericCnpj(onboardingCnpj)) {
      setOnboardingError('CNPJ inválido: confira os 14 dígitos do CNPJ da loja.');
      return;
    }
    const merchant = onboardingMerchantId.trim();
    if (merchant && !isValidMerchantId(merchant)) {
      setOnboardingError('ID da unidade inválido: use o formato UUID do Portal do Parceiro ou deixe em branco.');
      return;
    }
    setOnboardingSaving(true);
    try {
      const resp = await fetch(`${apiBaseUrl}/api/integracoes/canais/ifood/onboarding`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify(buildIfoodOnboardingTenantPayload({
          cnpj: onboardingCnpj,
          merchantId: merchant,
        })),
      });
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(ifoodOnboardingErrorMessage(body, 'Não foi possível solicitar a conexão com o iFood.'));
      }
      if (!body?.id || !Object.hasOwn(IFOOD_ONBOARDING_STATUS_LABELS, body.status)) {
        throw new Error('Atualize o status antes de enviar novamente.');
      }
      setOnboarding(body);
      setOnboardingCnpj(formatCnpj(body.cnpj));
      setOnboardingMerchantId(pendingUnit(conn) || body.merchant_id || '');
      setFeedback('Solicitação de conexão registrada.');
    } catch (err) {
      setOnboardingError(err instanceof Error ? err.message : 'Erro ao solicitar conexão com o iFood.');
    } finally {
      setOnboardingSaving(false);
    }
  };

  const handleSaveConnection = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const resp = await fetch(`${apiBaseUrl}/api/integracoes/canais/ifood/conexao`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          merchant_id: merchantId.trim(),
          merchant_name: merchantName.trim() || null,
          environment,
        }),
      });
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.detail || 'Não foi possível salvar o vínculo da loja.');
      }
      const updated = body as IfoodSettingsPayload;
      setData(updated);
      setOnboardingMerchantId(pendingUnit(updated.connection) || '');
      setFeedback(
        updated.connection.state === 'aguardando_autorizacao'
          ? 'Solicitação registrada no KÔMA. Nenhuma autorização foi enviada ao iFood.'
          : 'Dados locais da loja salvos.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar conexão.');
    } finally {
      setSaving(false);
    }
  };

  const handleDisconnect = async () => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const resp = await fetch(`${apiBaseUrl}/api/integracoes/canais/ifood/desconectar`, {
        method: 'POST',
        headers: authHeaders,
      });
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.detail || 'Não foi possível desconectar a loja.');
      }
      currentLoad.current?.abort();
      setCatalogLoading(false);
      setData(body as IfoodSettingsPayload);
      setOnboardingMerchantId('');
      setMerchantId('');
      setMerchantName('');
      setCatalogPending([]);
      setCatalogLinks([]);
      setConfirmDisconnect(false);
      setFeedback('Vínculo da loja inativado. Pedidos históricos foram preservados.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao desconectar.');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdatePaymentMapping = async (
    entry: PaymentMappingEntry,
    internalMethod: string,
    internalActive: boolean,
  ) => {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const resp = await fetch(`${apiBaseUrl}/api/integracoes/canais/ifood/recebimentos`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          bucket: entry.bucket,
          external_method: entry.external_method,
          external_brand: entry.external_brand,
          internal_method: internalMethod || null,
          internal_active: internalActive,
        }),
      });
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.detail || 'Falha ao atualizar forma de recebimento.');
      }
      if (body?.settings) {
        setData(body.settings as IfoodSettingsPayload);
      }
      setFeedback('Forma atualizada para novos pedidos.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar recebimento.');
    } finally {
      setSaving(false);
    }
  };

  const handleApplyCatalogLink = async (pendingItem: {
    merchant_id: string;
    external_path_key: string;
    external_name: string;
  }) => {
    const chosenId = selectedLocalByPath[pendingItem.external_path_key];
    if (!chosenId) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const resp = await fetch(`${apiBaseUrl}/api/integracoes/canais/ifood/catalogo/vinculos/aplicar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          merchant_id: pendingItem.merchant_id,
          entries: [{
            external_path_key: pendingItem.external_path_key,
            local_id: chosenId,
            external_name: pendingItem.external_name,
          }],
        }),
      });
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.detail || 'Não foi possível aplicar vínculo de catálogo.');
      }
      setFeedback('Vínculo confirmado manualmente. Itens pendentes atualizados.');
      await loadSettings();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao vincular item.');
    } finally {
      setSaving(false);
    }
  };

  const conn = data?.connection;
  const showCatalogQueue = hasCatalogQueue(conn);
  const productionReleased = isProductionEffectivelyReleased(conn);

  const bucketRows = data?.payment_mappings[activeBucket] || [];
  const reviewPaymentsCount = data?.payment_mappings.review.length || 0;

  const localNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const prod of catalogProducts) map.set(prod.id, prod.nome);
    for (const mod of catalogModifiers) map.set(mod.id, mod.nome);
    return map;
  }, [catalogProducts, catalogModifiers]);

  const filteredCatalogLinks = useMemo(() => {
    const query = linkSearch.trim().toLocaleLowerCase('pt-BR');
    if (!query) return catalogLinks;
    return catalogLinks.filter((link) => {
      const extName = (link.external_name || '').toLocaleLowerCase('pt-BR');
      const extCode = (link.external_code || '').toLocaleLowerCase('pt-BR');
      const localName = (localNameById.get(link.local_id) || '').toLocaleLowerCase('pt-BR');
      return extName.includes(query) || extCode.includes(query) || localName.includes(query);
    });
  }, [catalogLinks, linkSearch, localNameById]);

  const syncMilestones = useMemo(() => {
    if (!data) return [];
    const items: Array<{ id: string; title: string; detail: string; time: string | null; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = [];

    if (conn?.last_error) {
      items.push({
        id: 'last-error',
        title: 'Última ocorrência registrada',
        detail: conn.last_error,
        time: conn.last_event_at,
        tone: 'danger',
      });
    }

    if (conn?.last_event_at) {
      items.push({
        id: 'last-event',
        title: 'Último evento recebido do iFood',
        detail: `${conn.environment === 'production' ? 'Ambiente de produção' : 'Bancada / piloto (teste)'} · ${ACTIVITY_LABELS[conn.activity_state]}`,
        time: conn.last_event_at,
        tone: 'success',
      });
    }

    if (showCatalogQueue && !catalogLoading && !catalogError) {
      items.push({
        id: 'catalog-state',
        title: 'De-para de catálogo na bancada',
        detail: `${catalogPending.length} pendente(s) · ${catalogLinks.length} vínculo(s) confirmado(s)`,
        time: null,
        tone: catalogPending.length > 0 ? 'warning' : 'success',
      });
    }

    const allMappings = [
      ...data.payment_mappings.prepaid,
      ...data.payment_mappings.collect_on_delivery,
      ...data.payment_mappings.review,
    ];
    const latestMappings = allMappings
      .filter((m) => m.updated_at)
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
      .slice(0, 3);

    for (const m of latestMappings) {
      items.push({
        id: `pay-${m.id}`,
        title: `Regra de recebimento atualizada: ${METHOD_LABELS[m.external_method] ?? m.external_method}${m.external_brand ? ` (${m.external_brand})` : ''}`,
        detail: m.internal_method
          ? `Vinculado em ${BUCKET_LABELS[m.effective_bucket]}`
          : 'Sem forma interna vinculada (Revisar)',
        time: m.updated_at ?? null,
        tone: m.effective_bucket === 'review' ? 'warning' : 'neutral',
      });
    }

    return items;
  }, [data, conn, showCatalogQueue, catalogLoading, catalogError, catalogPending.length, catalogLinks.length]);

  const status = onboarding?.status;
  const pending = status && status !== 'not_started' && !isIfoodOnboardingTerminal(status);
  const legacyPendingId = pendingUnit(conn);
  const ambiguous = (conn?.state === 'acao_necessaria' && !conn.merchant_id)
    || Boolean(legacyPendingId && pending && onboarding?.merchant_id && legacyPendingId !== onboarding.merchant_id);
  const inactive = conn?.state === 'nao_conectado' && conn.authorization_status === 'authorized';
  const testReady = conn?.order_test_ready === true && conn.environment === 'test'
    && conn.state === 'conectado' && hasCatalogQueue(conn);
  const hasLegacy = Boolean(conn?.merchant_id && conn.state !== 'nao_conectado' && !legacyPendingId);
  const fromFiscalProfile = status === 'not_started' && Boolean(onboarding?.cnpj);
  const canRequest = status && !inactive && !ambiguous && !hasLegacy && (!pending || status === 'received');
  const blocked = stale || loading || saving || onboardingSaving;
  const preparation = preparationScope(conn, onboarding);
  const channelStatus = stale ? 'Situação não confirmada'
    : !data ? 'Consultando situação…'
    : ambiguous ? 'Unidade não confirmada'
    : inactive ? 'Autorizado · inativo'
    : testReady ? 'Pronto para teste'
    : hasLegacy && conn?.environment === 'test' ? 'Ambiente de teste'
    : hasLegacy && productionReleased ? 'Vínculo autorizado em produção'
    : hasLegacy ? 'Produção NÃO liberada'
    : pending ? IFOOD_ONBOARDING_STATUS_LABELS[status]
    : legacyPendingId ? 'Unidade salva no KÔMA' : 'Não conectado';
  const nextStep = stale ? 'Atualize a situação para continuar.'
    : preparation ? 'Prepare a prévia do catálogo autorizado. O vínculo comercial continua inativo e os pedidos ainda não chegam ao Caixa.'
    : inactive ? 'Peça ao suporte KÔMA para conferir o pareamento desta unidade. Os pedidos ainda não chegam ao Caixa.'
    : testReady ? 'Gere um pedido na loja de teste e confira Novos pedidos no Caixa. O aceite é manual.'
    : hasLegacy
      ? conn?.state === 'acao_necessaria' || conn?.state === 'aguardando_autorizacao'
        ? 'Confira as permissões de Eventos e Pedidos no Portal do Parceiro e atualize a situação.'
        : productionReleased
          ? 'Confira o último evento em Sincronização. A autorização por si só não confirma o recebimento.'
          : 'O ambiente de teste não recebe pedidos reais. Confira os vínculos em Produtos.'
      : legacyPendingId && !pending
        ? 'Nenhuma solicitação foi enviada ao portal. Confira o CNPJ e o ID da unidade antes de solicitar a conexão.'
        : fromFiscalProfile
          ? 'Confira o CNPJ do perfil fiscal. Se tiver o ID da unidade no iFood, informe abaixo.'
          : status ? IFOOD_ONBOARDING_NEXT_STEPS[status] : '';

  return (
    <div className="space-y-3" aria-busy={loading}>
      <section className="flex items-center gap-3" aria-label="Resumo operacional iFood">
        <img src={ifoodLogo} alt="" width="56" height="48" className="h-12 w-14 shrink-0 rounded-xl cashier-ifood-brand object-contain p-2" />
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg font-bold text-koma-foreground">iFood</h2>
          <p className="text-sm font-medium text-koma-secondary" role="status">{channelStatus}</p>
        </div>
        <button type="button" onClick={() => void loadSettings()} disabled={loading || saving || onboardingSaving}
          aria-label={!data && stale ? 'Tentar novamente' : 'Atualizar situação do iFood'} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-panel text-sm font-semibold text-koma-foreground sm:px-3">
          <RefreshCw size={16} aria-hidden="true" /><span className="hidden sm:inline">{!data && stale ? 'Tentar novamente' : 'Atualizar'}</span>
        </button>
      </section>

      <nav aria-label="Configurações do iFood" className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap">
        {CHANNEL_SECTIONS.map(({ id, label }) => {
          const badgeCount =
            id === 'catalog' && showCatalogQueue && !catalogLoading && !catalogError && catalogPending.length > 0
              ? catalogPending.length
              : id === 'payments' && reviewPaymentsCount > 0
                ? reviewPaymentsCount
                : 0;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={section === id}
              disabled={!data || (ambiguous && id !== 'sync')}
              onClick={() => {
                setSection(id);
                setConfirmDisconnect(false);
                setFeedback(null);
                if (!stale) setError(null);
              }}
              className="min-h-11 max-w-full rounded-xl border px-2 py-2 text-xs sm:px-4 sm:text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              style={
                section === id
                  ? {
                      background: 'var(--koma-action-bg)',
                      borderColor: 'transparent',
                      color: 'var(--koma-action-text)',
                    }
                  : {
                      background: 'var(--koma-surface-panel)',
                      borderColor: 'var(--koma-border-default)',
                      color: 'var(--koma-text-primary)',
                    }
              }
            >
              {label}{badgeCount > 0 ? ` (${badgeCount})` : ''}
            </button>
          );
        })}
      </nav>

      {error && (
        <p
          role="alert"
          className="rounded-xl border p-3 text-sm text-koma-foreground"
          style={{ background: 'var(--koma-danger-bg)', borderColor: 'var(--koma-danger-border)' }}
        >
          {!data && stale ? 'Não foi possível consultar a integração. Tente atualizar a situação.' : error}
        </p>
      )}
      {feedback && (
        <p
          role="status"
          className="rounded-xl border p-3 text-sm text-koma-foreground"
          style={{ background: 'var(--koma-success-bg)', borderColor: 'var(--koma-success-border)' }}
        >
          {feedback}
        </p>
      )}

      {!data && !stale && <p className="min-h-44 rounded-2xl border border-koma-border bg-koma-panel p-4 text-sm text-koma-muted">Consultando a unidade e a solicitação…</p>}
      {data && ambiguous && (
        <p role="alert" className="rounded-xl border border-koma-border bg-koma-panel p-4 text-sm text-koma-foreground">
          {legacyPendingId ? 'O ID da solicitação diverge da unidade salva.' : 'Há mais de uma unidade.'} Confira os vínculos com o suporte.
        </p>
      )}
      {data && (!ambiguous || section === 'sync') && <fieldset disabled={blocked} className="min-w-0">
      {section === 'connection' && (
        <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
          <div className="grid items-start gap-4 cashier-ifood-grid cashier-ifood-gap">
            <div className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
              <h3 className="font-display text-base font-bold text-koma-foreground">
                {inactive ? 'Concluir pareamento' : hasLegacy ? conn?.merchant_name || 'Unidade cadastrada' : pending ? 'Situação da solicitação' : 'Solicitar conexão'}
              </h3>
              <p className="max-w-prose text-sm text-koma-secondary">{nextStep}</p>
              {preparation && (
                <button type="button" disabled={blocked} onClick={() => setSection('catalog')}
                  className="min-h-11 rounded-xl bg-[var(--koma-action-bg)] px-4 py-2 text-sm font-bold text-[var(--koma-action-text)] disabled:opacity-50">
                  Preparar catálogo (prévia)
                </button>
              )}

              {status === 'awaiting_store_approval' && !blocked && !hasLegacy && !inactive && (
                <a href={IFOOD_PARTNER_PORTAL_URL} target="_blank" rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--koma-action-bg)] px-4 py-2 text-sm font-bold text-[var(--koma-action-text)]">
                  Abrir Portal do Parceiro
                </a>
              )}
              {onboarding?.merchant_id && pending && !canRequest && (
                <p className="text-sm text-koma-muted">Unidade • {onboarding.merchant_id}</p>
              )}
              {onboardingError && <p role="alert" className="text-sm text-koma-danger-text">{onboardingError}</p>}
              {canRequest && (
                <form onSubmit={handleRequestOnboarding} className="grid max-w-xl gap-3">
                  <label className="space-y-1 text-sm font-semibold text-koma-foreground">
                    <span>CNPJ da loja</span>
                    <input type="text" inputMode="numeric" maxLength={18} value={onboardingCnpj} readOnly={fromFiscalProfile}
                      onChange={e => setOnboardingCnpj(formatCnpj(normalizeCnpjDigits(e.target.value)))}
                      placeholder="00.000.000/0001-00" required
                      className="block min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-base font-normal" />
                  </label>
                  <label className="space-y-1 text-sm font-semibold text-koma-foreground">
                    <span>ID da unidade no iFood {legacyPendingId || onboarding?.merchant_id ? '' : '(opcional)'}</span>
                    <input type="text" value={onboardingMerchantId} readOnly={Boolean(legacyPendingId)} required={Boolean(legacyPendingId || onboarding?.merchant_id)}
                      onChange={e => setOnboardingMerchantId(e.target.value)}
                      placeholder="UUID do Portal do Parceiro" autoComplete="off"
                      className="block min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-base font-normal" />
                  </label>
                  <button type="submit" disabled={blocked || !onboardingCnpj.trim() ||
                    (pending && onboardingCnpj === formatCnpj(onboarding?.cnpj) && onboardingMerchantId.trim() === (onboarding?.merchant_id || ''))}
                    className="min-h-11 rounded-xl bg-[var(--koma-action-bg)] px-4 py-2 text-sm font-bold text-[var(--koma-action-text)] disabled:bg-koma-raised disabled:text-koma-muted cashier-ifood-align">
                    {onboardingSaving ? 'Enviando…' : pending ? 'Salvar alterações' : 'Solicitar conexão iFood'}
                  </button>
                </form>
              )}
            </div>
            <aside className="space-y-2 border-t border-koma-border pt-3 text-sm leading-relaxed text-koma-secondary cashier-ifood-border-top cashier-ifood-border-left cashier-ifood-padding-top cashier-ifood-padding-left">
              {!hasLegacy && !inactive && (
                <p>O responsável aprova no Portal do Parceiro. Nunca informe sua senha do iFood. A solicitação não ativa pedidos.</p>
              )}
              <p>O recebimento usa Pedidos e Eventos. {conn?.environment === 'test' && hasLegacy
                ? 'A consulta da loja e a importação do cardápio dependem de permissões separadas.'
                : 'Consulta da loja e importação do cardápio bloqueadas até a homologação dos módulos Merchant e Catalog.'}</p>
            </aside>
          </div>

          {conn?.merchant_id && (
            <p className="rounded-xl border border-koma-border bg-koma-card p-3 text-sm text-koma-muted">
              {conn.environment === 'production' ? 'Ambiente de produção' : 'Ambiente de teste'} ·{' '}
              {conn.last_event_at
                ? `Último evento: ${new Date(conn.last_event_at).toLocaleString('pt-BR')}.`
                : 'Nenhum evento recebido ainda.'}
            </p>
          )}

          {!inactive && (!pending || hasLegacy) && <details open={hasLegacy} className="border-t border-koma-border">
          <summary className="list-item min-h-11 cursor-pointer py-3 text-sm font-semibold text-koma-foreground">Configuração manual da unidade</summary>
          <form onSubmit={handleSaveConnection} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-koma-foreground">ID da loja no iFood</span>
              <input
                type="text"
                value={merchantId}
                onChange={(e) => setMerchantId(e.target.value)}
                placeholder="UUID da loja no Portal iFood"
                required
                className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 font-mono text-xs text-koma-foreground outline-none focus:border-[var(--koma-focus-ring)]"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-semibold text-koma-foreground">Nome da loja (referência interna)</span>
              <input
                type="text"
                value={merchantName}
                onChange={(e) => setMerchantName(e.target.value)}
                placeholder="Ex.: Matriz Centro"
                className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground outline-none focus:border-[var(--koma-focus-ring)]"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-semibold text-koma-foreground">Ambiente</span>
              <select
                value={environment}
                onChange={(e) => setEnvironment(e.target.value === 'production' ? 'production' : 'test')}
                className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground outline-none focus:border-[var(--koma-focus-ring)]"
              >
                <option value="test">Teste / Homologação (Bancada)</option>
                <option value="production">Produção (requer Events + Order aprovados)</option>
              </select>
            </label>

            {environment === 'production' && !productionReleased && (
              <div
                className="sm:col-span-3 flex items-start gap-2 rounded-xl border p-3 text-xs"
                style={{
                  background: 'var(--koma-warning-bg)',
                  borderColor: 'var(--koma-warning-border)',
                  color: 'var(--koma-warning-text)',
                }}
              >
                <ShieldAlert size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>
                  Selecionar produção registra apenas a intenção local. A liberação comercial depende de aprovação da loja no Portal do Parceiro e módulos Events + Order autorizados no servidor.
                </span>
              </div>
            )}

            <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-koma-muted">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>Aceite automático desativado por segurança operacional.</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {conn?.merchant_id && (
                  <button
                    type="button"
                    onClick={() => setConfirmDisconnect(true)}
                    disabled={saving}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-4 py-2 text-xs font-semibold text-koma-foreground hover:bg-koma-raised"
                  >
                    <Unplug size={14} aria-hidden="true" />
                    <span>Desconectar loja</span>
                  </button>
                )}
                <button
                  type="submit"
                  disabled={saving || !merchantId.trim()}
                  className="inline-flex min-h-11 items-center rounded-xl border px-5 py-2 text-xs font-bold transition hover:opacity-90 disabled:opacity-50"
                  style={{
                    background: 'var(--koma-success-bg)',
                    borderColor: 'var(--koma-success-border)',
                    color: 'var(--koma-success-text)',
                  }}
                >
                  {saving ? 'Salvando...' : 'Salvar dados da loja'}
                </button>
              </div>
            </div>
          </form>

          {confirmDisconnect && (
            <div
              className="space-y-2 rounded-xl border p-3.5"
              style={{ background: 'var(--koma-danger-bg)', borderColor: 'var(--koma-danger-border)' }}
            >
              <p className="text-sm text-koma-foreground">
                Desconectar esta loja interrompe a entrada de novos pedidos pelo iFood. O histórico continua no KÔMA.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDisconnect(false)}
                  disabled={saving}
                  className="min-h-11 rounded-xl border border-koma-border bg-koma-panel px-3.5 text-sm font-semibold text-koma-foreground"
                >
                  Manter conexão
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  disabled={saving}
                  className="min-h-11 rounded-xl border px-3.5 text-sm font-semibold"
                  style={{
                    background: 'var(--koma-surface-panel)',
                    borderColor: 'var(--koma-danger-border)',
                    color: 'var(--koma-danger-text)',
                  }}
                >
                  Confirmar desconexão
                </button>
              </div>
            </div>
          )}

          {conn && (
            <div className="space-y-2 border-t border-koma-border pt-3">
              <div className="text-xs font-semibold text-koma-foreground">Capacidades autorizadas</div>
              <div className="flex flex-wrap gap-2">
                {Object.entries(conn.authorized_modules).map(([mod, enabled]) => (
                  <span
                    key={mod}
                    className="inline-flex items-center rounded-lg border px-2.5 py-1 text-xs font-medium"
                    style={
                      enabled
                        ? {
                            background: 'var(--koma-success-bg)',
                            borderColor: 'var(--koma-success-border)',
                            color: 'var(--koma-success-text)',
                          }
                        : {
                            background: 'var(--koma-surface-card)',
                            borderColor: 'var(--koma-border-default)',
                            color: 'var(--koma-text-muted)',
                          }
                    }
                  >
                    {MODULE_LABELS[mod] ?? mod}: {enabled ? 'autorizado' : 'indisponível'}
                  </span>
                ))}
              </div>
            </div>
          )}
          </details>}
        </section>
      )}

      {section === 'payments' && (
        <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <CreditCard size={18} className="text-koma-foreground" aria-hidden="true" />
              <h3
                className="text-base font-bold text-koma-foreground"
                style={{ fontFamily: 'var(--koma-font-display)' }}
              >
                Recebimentos do iFood
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-koma-muted">
              Associe as formas do iFood ao Caixa. O que já foi pago no app não é cobrado na entrega. Mudanças não alteram pedidos antigos.
            </p>
          </div>

          <div className="flex flex-wrap gap-2" role="group" aria-label="Categorias de recebimento iFood">
            {(['prepaid', 'collect_on_delivery', 'review'] as PaymentBucket[]).map((bucket) => {
              const count = data?.payment_mappings[bucket].length || 0;
              const selected = activeBucket === bucket;
              return (
                <button
                  key={bucket}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setActiveBucket(bucket)}
                  className="min-h-11 rounded-xl border px-4 py-2 text-xs font-bold transition-colors"
                  style={
                    selected
                      ? {
                          background: 'var(--koma-success-bg)',
                          borderColor: 'var(--koma-success-border)',
                          color: 'var(--koma-text-primary)',
                        }
                      : {
                          background: 'var(--koma-surface-card)',
                          borderColor: 'var(--koma-border-default)',
                          color: 'var(--koma-text-muted)',
                        }
                  }
                >
                  {BUCKET_LABELS[bucket]} ({count})
                </button>
              );
            })}
          </div>

          <div className="space-y-2">
            {bucketRows.length === 0 ? (
              <div className="rounded-xl border border-koma-border bg-koma-card px-3 py-3 text-xs text-koma-muted">
                Nenhum método nesta categoria.
              </div>
            ) : (
              bucketRows.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-col gap-3 rounded-xl border border-koma-border bg-koma-card p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-koma-foreground">
                        {METHOD_LABELS[entry.external_method] ?? entry.external_method}
                      </span>
                      {entry.external_brand && (
                        <span className="rounded-md border border-koma-border bg-koma-panel px-2 py-0.5 text-[11px] text-koma-muted">
                          {entry.external_brand}
                        </span>
                      )}
                      {!entry.internal_method && (
                        <span
                          className="rounded-md border px-2 py-0.5 text-[11px] font-semibold"
                          style={{
                            background: 'var(--koma-warning-bg)',
                            borderColor: 'var(--koma-warning-border)',
                            color: 'var(--koma-warning-text)',
                          }}
                        >
                          Não vinculada
                        </span>
                      )}
                      {entry.internal_method && !entry.internal_active && (
                        <span
                          className="rounded-md border px-2 py-0.5 text-[11px] font-semibold"
                          style={{
                            background: 'var(--koma-danger-bg)',
                            borderColor: 'var(--koma-danger-border)',
                            color: 'var(--koma-danger-text)',
                          }}
                        >
                          Forma interna desativada
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-koma-muted">
                      Origem: {BUCKET_LABELS[entry.bucket]}
                      {entry.updated_at ? ` · Atualizado em ${formatDateTime(entry.updated_at)}` : ''}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Forma interna para ${entry.external_method}`}
                      value={entry.internal_method || ''}
                      disabled={saving}
                      onChange={(e) =>
                        void handleUpdatePaymentMapping(
                          entry,
                          e.target.value,
                          data?.internal_methods.find((method) => method.id === e.target.value)?.active ?? false,
                        )
                      }
                      className="min-h-11 max-w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground"
                    >
                      <option value="">Não vinculada (Revisar)</option>
                      {(data?.internal_methods || []).map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}{opt.active ? '' : ' (desativada)'}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {section === 'catalog' && (preparation ? (
        <IfoodPreparationPreview key={preparation.bindingId+':'+preparation.onboardingId} {...preparation}
          apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} disabled={blocked}/>
      ) : (
        <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
          {conn?.catalog_query_enabled === true && conn.environment === 'test' && conn.merchant_id &&
            conn.authorization_status === 'authorized' && conn.authorized_modules?.catalog === true ? (
              <>
                <IfoodCatalogImport key={conn.merchant_id} apiBaseUrl={apiBaseUrl} authHeaders={authHeaders}
                  merchantId={conn.merchant_id} onApplied={loadSettings} />
                <IfoodCatalogPublish
                  key={`publish-${conn.merchant_id}`}
                  apiBaseUrl={apiBaseUrl}
                  authHeaders={authHeaders}
                  merchantId={conn.merchant_id}
                  links={catalogLinks}
                  localProducts={catalogProducts}
                  onPublished={loadSettings}
                />
              </>
            ) : (
              <p className="text-sm text-koma-muted">
                A importação exige uma unidade de teste autorizada para o módulo Catalog.
              </p>
            )}
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Link2 size={18} className="text-koma-foreground" aria-hidden="true" />
              <h3
                className="text-base font-bold text-koma-foreground"
                style={{ fontFamily: 'var(--koma-font-display)' }}
              >
                Produtos e complementos sem vínculo
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-koma-muted">
              Confira o produto e os complementos antes de confirmar. O vínculo pode retomar pedidos pendentes desta unidade.
            </p>
          </div>

          {!showCatalogQueue ? (
            <p className="rounded-xl border border-koma-border bg-koma-card p-3.5 text-xs text-koma-muted">
              A fila exige autorização da unidade para Eventos e Pedidos e aceite manual.
            </p>
          ) : catalogLoading ? (
            <p role="status" className="text-sm text-koma-muted">Consultando pendências…</p>
          ) : catalogError ? (
            <div className="rounded-xl border border-koma-border bg-koma-card p-3.5 space-y-2">
              <p role="alert" className="text-sm text-koma-foreground">Não foi possível consultar as pendências.</p>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadSettings()}
                className="min-h-11 rounded-xl border border-koma-border bg-koma-panel px-4 text-sm font-semibold text-koma-foreground underline"
              >
                Tentar novamente
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              {catalogPending.length === 0 ? (
                <div className="rounded-xl border border-koma-border bg-koma-card px-3.5 py-3 text-xs text-koma-muted">
                  Nenhum produto ou complemento pendente de vínculo no momento.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {catalogPending.map((item) => {
                    const options = item.item_kind === 'product' ? catalogProducts : catalogModifiers;
                    const suggestion = options.find(({ id }) => id === item.suggested_local_id);
                    const kind = itemKindLabel(item.item_kind);
                    const selectedVal = selectedLocalByPath[item.external_path_key] || '';

                    return (
                      <div
                        key={item.id}
                        className="flex flex-col gap-3 rounded-xl border border-koma-border bg-koma-card p-3.5 lg:flex-row lg:items-center lg:justify-between"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-bold text-koma-foreground">
                              {item.external_name} · {kind}
                            </span>
                            {item.external_code && (
                              <span className="rounded-md border border-koma-border bg-koma-panel px-2 py-0.5 font-mono text-[11px] text-koma-muted">
                                Código {item.external_code}
                              </span>
                            )}
                            {typeof item.occurrences === 'number' && item.occurrences > 0 && (
                              <span
                                className="rounded-md border px-2 py-0.5 text-[11px] font-semibold tabular-nums"
                                style={{
                                  background: 'var(--koma-warning-bg)',
                                  borderColor: 'var(--koma-warning-border)',
                                  color: 'var(--koma-warning-text)',
                                }}
                              >
                                {item.occurrences} {item.occurrences === 1 ? 'ocorrência' : 'ocorrências'}
                              </span>
                            )}
                          </div>
                          {suggestion && (
                            <div className="flex flex-wrap items-center gap-2 text-[11px] text-koma-muted">
                              <span>Sugestão: {suggestion.nome}. Confira antes de confirmar.</span>
                              {selectedVal !== suggestion.id && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSelectedLocalByPath((prev) => ({
                                      ...prev,
                                      [item.external_path_key]: suggestion.id,
                                    }))
                                  }
                                  className="font-semibold text-koma-accent underline"
                                >
                                  Selecionar sugestão
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label={`Vincular ${item.external_name}`}
                            value={selectedVal}
                            onChange={(e) =>
                              setSelectedLocalByPath((prev) => ({
                                ...prev,
                                [item.external_path_key]: e.target.value,
                              }))
                            }
                            className="min-h-11 max-w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground"
                          >
                            <option value="">Selecionar item do KÔMA</option>
                            {options.map((opt) => (
                              <option key={opt.id} value={opt.id}>{opt.nome}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={saving || !selectedVal}
                            onClick={() => void handleApplyCatalogLink(item)}
                            className="inline-flex min-h-11 items-center rounded-xl border px-4 py-2 text-xs font-bold disabled:opacity-50"
                            style={{
                              background: 'var(--koma-success-bg)',
                              borderColor: 'var(--koma-success-border)',
                              color: 'var(--koma-success-text)',
                            }}
                          >
                            Confirmar vínculo
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* De-para confirmado retornado pelo backend */}
              <div className="border-t border-koma-border pt-4 space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-center gap-2">
                    <PackageCheck size={16} className="text-koma-accent" aria-hidden="true" />
                    <h4 className="text-xs font-bold uppercase tracking-[0.06em] text-koma-foreground tabular-nums">
                      Vínculos confirmados ({catalogLinks.length})
                    </h4>
                  </div>
                  {catalogLinks.length >= 5 && (
                    <label className="relative block sm:w-64">
                      <span className="sr-only">Filtrar vínculos confirmados</span>
                      <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-koma-muted" aria-hidden="true" />
                      <input
                        type="search"
                        value={linkSearch}
                        onChange={(e) => setLinkSearch(e.target.value)}
                        placeholder="Filtrar vínculo..."
                        className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input pl-9 pr-3 text-xs text-koma-foreground"
                      />
                    </label>
                  )}
                </div>

                {catalogLinks.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-koma-border bg-koma-card px-3.5 py-3 text-xs text-koma-muted">
                    Nenhum vínculo de catálogo salvo para esta loja ainda.
                  </p>
                ) : filteredCatalogLinks.length === 0 ? (
                  <p className="rounded-xl border border-koma-border bg-koma-card px-3.5 py-3 text-xs text-koma-muted">
                    Nenhum vínculo encontrado para “{linkSearch}”.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {filteredCatalogLinks.map((link) => (
                      <div
                        key={link.id}
                        className="flex flex-col gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="text-xs font-bold text-koma-foreground">
                            {link.external_name || 'Item iFood'}
                          </span>
                          <span className="rounded-md border border-koma-border bg-koma-panel px-2 py-0.5 text-[11px] text-koma-muted">
                            {itemKindLabel(link.item_kind)}
                          </span>
                          {link.external_code && (
                            <span className="rounded-md border border-koma-border bg-koma-panel px-2 py-0.5 font-mono text-[11px] text-koma-muted">
                              Código {link.external_code}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-koma-secondary">
                          <ArrowRight size={13} className="text-koma-accent shrink-0" aria-hidden="true" />
                          <span>{localNameById.get(link.local_id) || `ID local ${link.local_id}`}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      ))}

      {section === 'sync' && (
        <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Activity size={18} className="text-koma-foreground" aria-hidden="true" />
              <h3
                className="text-base font-bold text-koma-foreground"
                style={{ fontFamily: 'var(--koma-font-display)' }}
              >
                Histórico e estado de sincronização
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-koma-muted">
              Exibe apenas fatos reais retornados pelo servidor para este vínculo (sem eventos sintéticos). Pedidos recebidos ficam no fluxo operacional de Vendas.
            </p>
          </div>

          <dl className="grid gap-2.5 sm:grid-cols-3">
            <div className="rounded-xl border border-koma-border bg-koma-card p-3">
              <dt className="text-[11px] font-medium text-koma-muted">Estado operacional</dt>
              <dd className="mt-1 text-xs font-bold text-koma-foreground">
                {conn ? ACTIVITY_LABELS[conn.activity_state] : 'Não conectado'}
              </dd>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-card p-3">
              <dt className="text-[11px] font-medium text-koma-muted">Último evento recebido</dt>
              <dd className="mt-1 text-xs font-bold text-koma-foreground tabular-nums">
                {formatDateTime(conn?.last_event_at)}
              </dd>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-card p-3">
              <dt className="text-[11px] font-medium text-koma-muted">Escopo</dt>
              <dd className="mt-1 text-xs font-bold text-koma-foreground">
                {channelStatus}
              </dd>
            </div>
          </dl>

          <div className="space-y-2">
            <h4 className="text-xs font-bold uppercase tracking-[0.06em] text-koma-foreground">
              Marcos observados neste vínculo
            </h4>
            {syncMilestones.length === 0 ? (
              <div className="rounded-xl border border-koma-border bg-koma-card p-3.5 text-xs text-koma-muted">
                Nenhum marco de sincronização registrado para esta loja ainda.
              </div>
            ) : (
              <ul className="space-y-2">
                {syncMilestones.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-col gap-1 rounded-xl border border-koma-border bg-koma-card px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-koma-foreground">{item.title}</p>
                      <p className="mt-0.5 text-xs text-koma-muted">{item.detail}</p>
                    </div>
                    {item.time && (
                      <span className="shrink-0 text-[11px] font-medium text-koma-muted tabular-nums">
                        {formatDateTime(item.time)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {!blocked && !ambiguous && conn?.environment === 'test' && conn.merchant_id &&
            conn.authorization_status === 'authorized' && (
              <>
                {conn.review_query_enabled === true && (
                  <IfoodInsights key={`reviews-${conn.merchant_id}`} module="reviews" apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} />
                )}
                {conn.analytics_query_enabled === true && (
                  <IfoodInsights key={`analytics-${conn.merchant_id}`} module="analytics" apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} />
                )}
              </>
            )}
        </section>
      )}
      </fieldset>}
    </div>
  );
}
