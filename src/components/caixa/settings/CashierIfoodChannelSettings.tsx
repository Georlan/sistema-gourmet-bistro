import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  CreditCard,
  Link2,
  PackageCheck,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Store,
  Unplug,
} from 'lucide-react';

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
    module_limitations: string[];
    last_event_at: string | null;
    last_error: string | null;
    auto_accept: boolean;
    server_managed_credentials: boolean;
  };
  payment_mappings: {
    prepaid: PaymentMappingEntry[];
    collect_on_delivery: PaymentMappingEntry[];
    review: PaymentMappingEntry[];
  };
  internal_methods: InternalMethodOption[];
}

function hasLocalCatalogQueue(
  connection: IfoodSettingsPayload['connection'] | undefined,
): connection is IfoodSettingsPayload['connection'] & { merchant_id: string } {
  return !!connection?.merchant_id
    && (connection.environment === 'test' || connection.environment === 'production')
    && connection.state === 'conectado'
    && connection.auto_accept === false
    && connection.authorization_status === 'authorized'
    && connection.authorized_modules?.events === true
    && connection.authorized_modules?.order === true;
}

const CONNECTION_BADGE: Record<ConnectionState, { label: string; style: React.CSSProperties }> = {
  nao_conectado: {
    label: 'Não conectado',
    style: {
      background: 'var(--koma-surface-card)',
      borderColor: 'var(--koma-border-default)',
      color: 'var(--koma-text-muted)',
    },
  },
  aguardando_autorizacao: {
    label: 'Aguardando autorização',
    style: {
      background: 'var(--koma-warning-bg)',
      borderColor: 'var(--koma-warning-border)',
      color: 'var(--koma-warning-text)',
    },
  },
  conectado: {
    label: 'Conectado',
    style: {
      background: 'var(--koma-success-bg)',
      borderColor: 'var(--koma-success-border)',
      color: 'var(--koma-success-text)',
    },
  },
  acao_necessaria: {
    label: 'Ação necessária',
    style: {
      background: 'var(--koma-danger-bg)',
      borderColor: 'var(--koma-danger-border)',
      color: 'var(--koma-danger-text)',
    },
  },
};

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
  const merchantInputRef = useRef<HTMLInputElement | null>(null);

  const latestLoad = useRef(0);
  const loadSettings = useCallback(async () => {
    const request = ++latestLoad.current;
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch(`${apiBaseUrl}/api/integracoes/canais/ifood`, {
        headers: authHeaders,
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => null);
        throw new Error(body?.detail || 'Não foi possível carregar as configurações do iFood.');
      }
      const payload = (await resp.json()) as IfoodSettingsPayload;
      if (request !== latestLoad.current) return;

      // Publish a single merchant-scoped snapshot. Never pair a new binding
      // with the previous merchant's items or an unconfirmed empty queue.
      let catalog = { pending_items: [], links: [], local_products: [], local_modifiers: [] };
      let failed = false;
      if (hasLocalCatalogQueue(payload.connection)) {
        try {
          const mid = payload.connection.merchant_id;
          const catResp = await fetch(`${apiBaseUrl}/api/integracoes/canais/ifood/catalogo/pendencias?merchant_id=${encodeURIComponent(mid)}`, {
            headers: authHeaders,
          });
          if (!catResp.ok) throw new Error('Catálogo indisponível');
          const body = await catResp.json();
          if (!Array.isArray(body.pending_items) || !Array.isArray(body.links)
            || !Array.isArray(body.local_products) || !Array.isArray(body.local_modifiers)
            || body.pending_items.some((item: CatalogPendingItem) => item.merchant_id !== mid)
            || body.links.some((link: CatalogLinkEntry) => link.merchant_id !== mid)) {
            throw new Error('Catálogo incompatível com a loja');
          }
          catalog = body;
        } catch {
          failed = true;
        }
      }
      if (request !== latestLoad.current) return;
      setData(payload);
      setMerchantId(payload.connection.merchant_id || '');
      setMerchantName(payload.connection.merchant_name || '');
      setEnvironment(payload.connection.environment || 'test');
      setCatalogError(failed);
      setCatalogPending(catalog.pending_items);
      setCatalogLinks(catalog.links);
      setCatalogProducts(catalog.local_products);
      setCatalogModifiers(catalog.local_modifiers);
      setSelectedLocalByPath({});
    } catch (err) {
      if (request !== latestLoad.current) return;
      setCatalogError(true);
      setError(err instanceof Error ? err.message : 'Falha ao carregar configurações do canal.');
    } finally {
      if (request === latestLoad.current) setLoading(false);
    }
  }, [apiBaseUrl, authHeaders]);

  useEffect(() => {
    void loadSettings();
    return () => { latestLoad.current += 1; };
  }, [loadSettings]);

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
      setData(body as IfoodSettingsPayload);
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
    if (!chosenId || loading || saving || catalogError || !hasLocalCatalogQueue(data?.connection)
      || pendingItem.merchant_id !== data.connection.merchant_id) return;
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
  const showCatalogQueue = hasLocalCatalogQueue(conn);
  const productionBinding = showCatalogQueue && conn.environment === 'production';
  const badge = CONNECTION_BADGE[conn?.state || 'nao_conectado'];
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

    if (showCatalogQueue && !catalogError) {
      items.push({
        id: 'catalog-state',
        title: 'Vínculos locais de produtos',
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
  }, [data, conn, showCatalogQueue, catalogError, catalogPending.length, catalogLinks.length]);

  const stageSummary = useMemo(() => {
    if (!conn || conn.state === 'nao_conectado') {
      return {
        badge: 'Sem loja vinculada',
        title: 'Integração iFood desligada',
        description: 'Nenhuma loja vinculada. O envio de solicitação no KÔMA não libera produção sozinho nem expõe credenciais.',
        tone: 'neutral' as const,
      };
    }
    if (conn.environment === 'test') {
      return {
        badge: 'Bancada / Piloto (Teste)',
        title: 'iFood homologado em bancada / piloto — não é produção comercial',
        description:
          conn.state === 'conectado'
            ? 'Vínculo ativo em ambiente de teste. Pedidos de lojas reais de produção não entram neste ambiente.'
            : 'Vínculo em ambiente de teste aguardando autorização ou ajuste no Portal do Parceiro.',
        tone: 'info' as const,
      };
    }
    if (productionBinding) {
      return {
        badge: 'Loja autorizada no iFood',
        title: 'Ativação do piloto não confirmada por esta tela',
        description: 'O vínculo tem acesso a eventos e pedidos. Confira os produtos e valide o recebimento com o responsável pelo piloto.',
        tone: 'success' as const,
      };
    }
    return {
      badge: 'Produção NÃO liberada',
      title: 'Ambiente de produção selecionado, mas ainda bloqueado',
      description:
        'A operação comercial só inicia após aprovação explícita da loja no Portal do Parceiro, módulos Events + Order ativos e credenciais liberadas no servidor.',
      tone: 'warning' as const,
    };
  }, [conn, productionBinding]);

  const nextAction = useMemo(() => {
    if (!conn || conn.state === 'nao_conectado') {
      return {
        title: 'Vincular loja de teste ou piloto',
        detail: 'Informe o UUID da loja no formulário abaixo e salve para registrar o vínculo local no KÔMA.',
        ctaLabel: 'Preencher ID da loja',
        onClick: () => {
          setSection('connection');
          window.setTimeout(() => merchantInputRef.current?.focus(), 0);
        },
      };
    }
    if (conn.state === 'acao_necessaria') {
      return {
        title: 'Corrigir autorização pendente no Portal do Parceiro',
        detail: conn.last_error || 'Verifique as permissões da loja no Portal do Parceiro do iFood e clique em Atualizar.',
        ctaLabel: 'Atualizar status',
        onClick: () => void loadSettings(),
      };
    }
    if (conn.state === 'aguardando_autorizacao') {
      return {
        title: 'Aprovar acesso no Portal do Parceiro do iFood',
        detail: 'A intenção foi salva apenas no KÔMA. Depois da aprovação na loja, clique em Atualizar para consultar o vínculo.',
        ctaLabel: 'Atualizar status',
        onClick: () => void loadSettings(),
      };
    }
    if (showCatalogQueue && catalogError) {
      return {
        title: 'Conferir os vínculos da loja',
        detail: 'A consulta falhou. Atualize a fila antes de confirmar um vínculo.',
        ctaLabel: 'Atualizar fila',
        onClick: () => void loadSettings(),
      };
    }
    if (showCatalogQueue && catalogPending.length > 0) {
      return {
        title: `Vincular ${catalogPending.length} ${catalogPending.length === 1 ? 'item pendente' : 'itens pendentes'} de catálogo`,
        detail: 'Pedidos com itens sem vínculo ficam retidos sem baixar estoque até a confirmação manual do de-para.',
        ctaLabel: 'Ir para Produtos',
        onClick: () => setSection('catalog'),
      };
    }
    if (reviewPaymentsCount > 0) {
      return {
        title: `Revisar ${reviewPaymentsCount} ${reviewPaymentsCount === 1 ? 'forma de recebimento' : 'formas de recebimento'}`,
        detail: 'Associe a forma externa a um método ativo do KÔMA para evitar pedidos marcados para revisão no Caixa.',
        ctaLabel: 'Ir para Recebimentos',
        onClick: () => {
          setActiveBucket('review');
          setSection('payments');
        },
      };
    }
    return {
      title: conn.environment === 'production' ? 'Conferir o histórico da loja' : 'Conferir eventos de teste',
      detail: 'Acompanhe os eventos recebidos na aba Sincronização.',
      ctaLabel: 'Ver Sincronização',
      onClick: () => setSection('sync'),
    };
  }, [conn, showCatalogQueue, catalogError, catalogPending.length, reviewPaymentsCount, loadSettings]);

  if (loading && !data) {
    return (
      <div className="rounded-2xl border border-koma-border bg-koma-panel p-5 text-sm text-koma-muted">
        Carregando configurações do canal iFood...
      </div>
    );
  }

  if (!data && error) {
    return (
      <section className="rounded-2xl border border-koma-border bg-koma-panel p-4">
        <h3 className="font-semibold text-koma-foreground">Integração com iFood</h3>
        <p role="alert" className="mt-2 text-sm text-koma-muted">Não foi possível consultar a integração.</p>
        <button
          type="button"
          onClick={() => void loadSettings()}
          className="mt-3 min-h-11 rounded-xl border border-koma-border bg-koma-card px-4 text-sm font-semibold text-koma-foreground"
        >
          Tentar novamente
        </button>
      </section>
    );
  }

  const stageStyle: React.CSSProperties =
    stageSummary.tone === 'success'
      ? { background: 'var(--koma-success-bg)', borderColor: 'var(--koma-success-border)', color: 'var(--koma-text-primary)' }
      : stageSummary.tone === 'warning'
        ? { background: 'var(--koma-warning-bg)', borderColor: 'var(--koma-warning-border)', color: 'var(--koma-text-primary)' }
        : stageSummary.tone === 'info'
          ? { background: 'var(--koma-info-bg)', borderColor: 'var(--koma-info-border)', color: 'var(--koma-text-primary)' }
          : { background: 'var(--koma-surface-card)', borderColor: 'var(--koma-border-default)', color: 'var(--koma-text-primary)' };

  return (
    <div className="space-y-4">
      {/* Vínculo da loja e próxima ação */}
      <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-3" aria-label="Resumo operacional iFood">
        <div className="rounded-xl border p-3.5" style={stageStyle}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex min-h-7 items-center rounded-full border border-koma-border bg-koma-panel px-2.5 py-0.5 text-xs font-bold text-koma-foreground">
                {stageSummary.badge}
              </span>
              <span className="inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold" style={badge.style}>
                {conn?.state === 'conectado' && <CheckCircle2 size={13} aria-hidden="true" />}
                {conn?.state === 'aguardando_autorizacao' && <Clock size={13} aria-hidden="true" />}
                {conn?.state === 'acao_necessaria' && <AlertTriangle size={13} aria-hidden="true" />}
                <span>{badge.label}</span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => void loadSettings()}
              disabled={loading || saving}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-panel px-3 text-xs font-semibold text-koma-foreground transition hover:bg-koma-raised disabled:opacity-50"
            >
              <RefreshCw size={14} aria-hidden="true" /> Atualizar
            </button>
          </div>
          <p className="mt-2 text-sm font-bold text-koma-foreground">{stageSummary.title}</p>
          <p className="mt-1 text-xs leading-relaxed text-koma-secondary">{stageSummary.description}</p>
        </div>

        <div className="flex flex-col gap-3 rounded-xl border border-koma-border bg-koma-card p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-koma-muted">
              Próxima ação útil
            </span>
            <p className="mt-0.5 text-sm font-bold text-koma-foreground">{nextAction.title}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-koma-muted">{nextAction.detail}</p>
          </div>
          <button
            type="button"
            onClick={nextAction.onClick}
            disabled={loading || saving}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl px-4 text-xs font-bold transition"
            style={{
              background: 'var(--koma-action-bg)',
              color: 'var(--koma-action-text)',
            }}
          >
            <span>{nextAction.ctaLabel}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
      </section>

      <nav aria-label="Configurações do iFood" className="flex flex-wrap gap-2">
        {CHANNEL_SECTIONS.map(({ id, label }) => {
          const badgeCount =
            id === 'catalog' && showCatalogQueue && !catalogError && catalogPending.length > 0
              ? catalogPending.length
              : id === 'payments' && reviewPaymentsCount > 0
                ? reviewPaymentsCount
                : 0;
          return (
            <button
              key={id}
              type="button"
              aria-pressed={section === id}
              onClick={() => {
                setSection(id);
                setConfirmDisconnect(false);
                setFeedback(null);
                setError(null);
              }}
              className="min-h-11 max-w-full rounded-xl border px-3.5 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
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
          {error}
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

      {section === 'connection' && (
        <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Store size={18} className="text-koma-foreground" aria-hidden="true" />
              <h3
                className="text-base font-bold text-koma-foreground"
                style={{ fontFamily: 'var(--koma-font-display)' }}
              >
                Conexão iFood por loja
              </h3>
            </div>
            <p className="text-xs leading-relaxed text-koma-muted">
              Credenciais da aplicação ficam protegidas no servidor do KÔMA (nunca exibidas aqui). Registre o ID da loja e confirme a aprovação no Portal do Parceiro.
            </p>
          </div>

          {conn?.merchant_id && (
            <p className="rounded-xl border border-koma-border bg-koma-card p-3 text-sm text-koma-muted">
              {conn.environment === 'production' ? 'Ambiente de produção' : 'Ambiente de teste'} ·{' '}
              {conn.last_event_at
                ? `Último evento: ${new Date(conn.last_event_at).toLocaleString('pt-BR')}.`
                : 'Nenhum evento recebido ainda.'}
            </p>
          )}

          {conn?.state === 'acao_necessaria' && (
            <p
              className="rounded-xl border p-3 text-sm text-koma-foreground"
              style={{ background: 'var(--koma-danger-bg)', borderColor: 'var(--koma-danger-border)' }}
            >
              Verifique a autorização da loja no Portal do Parceiro antes de retomar.
            </p>
          )}

          <form onSubmit={handleSaveConnection} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-xs">
              <span className="font-semibold text-koma-foreground">ID da loja no iFood</span>
              <input
                ref={merchantInputRef}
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

            {environment === 'production' && !productionBinding && (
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
                <span>{conn?.auto_accept ? 'O piloto exige aceite manual.' : 'Aceite manual dos pedidos.'}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {conn?.merchant_id && (
                  <button
                    type="button"
                    onClick={() => setConfirmDisconnect(true)}
                    disabled={loading || saving}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-4 py-2 text-xs font-semibold text-koma-foreground hover:bg-koma-raised"
                  >
                    <Unplug size={14} aria-hidden="true" />
                    <span>Desconectar loja</span>
                  </button>
                )}
                <button
                  type="submit"
                  disabled={loading || saving || !merchantId.trim()}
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
                  disabled={loading || saving}
                  className="min-h-11 rounded-xl border border-koma-border bg-koma-panel px-3.5 text-sm font-semibold text-koma-foreground"
                >
                  Manter conexão
                </button>
                <button
                  type="button"
                  onClick={() => void handleDisconnect()}
                  disabled={loading || saving}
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
                      disabled={loading || saving}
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

      {section === 'catalog' && (
        <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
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
              Confira cada sugestão antes de confirmar. O vínculo vale só no KÔMA e não publica o catálogo no iFood.
            </p>
          </div>

          {!conn?.authorized_modules?.catalog && (
            <div
              className="rounded-xl border px-3 py-2.5 text-xs"
              style={{
                background: 'var(--koma-warning-bg)',
                borderColor: 'var(--koma-warning-border)',
                color: 'var(--koma-warning-text)',
              }}
            >
              Importação automática de catálogo bloqueada: módulo Catalog ainda não autorizado para esta loja.
            </div>
          )}

          {!showCatalogQueue ? (
            <p className="rounded-xl border border-koma-border bg-koma-card p-3.5 text-xs text-koma-muted">
              A fila exige uma loja autorizada para eventos e pedidos, com aceite manual.
            </p>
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
                            disabled={loading || saving || !selectedVal}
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
      )}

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
              <dt className="text-[11px] font-medium text-koma-muted">Escopo do vínculo</dt>
              <dd className="mt-1 text-xs font-bold text-koma-foreground">
                {productionBinding
                  ? 'Loja autorizada · aceite manual'
                  : conn?.environment === 'test'
                    ? 'Bancada / Piloto (Teste)'
                    : 'Produção não liberada'}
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
        </section>
      )}
    </div>
  );
}
