import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  CreditCard,
  RefreshCw,
  ShieldCheck,
  Store,
  Unplug,
} from 'lucide-react';

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
}

type ConnectionState = 'nao_conectado' | 'aguardando_autorizacao' | 'conectado' | 'acao_necessaria';
type ChannelSection = 'connection' | 'payments' | 'catalog';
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
}

interface InternalMethodOption {
  id: string;
  label: string;
  active: boolean;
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

function hasTestCatalogQueue(connection: IfoodSettingsPayload['connection'] | undefined): connection is IfoodSettingsPayload['connection'] & { merchant_id: string } {
  return !!connection?.merchant_id && connection.environment === 'test'
    && connection.authorization_status === 'authorized'
    && connection.authorized_modules?.events === true && connection.authorized_modules?.order === true;
}

const CONNECTION_BADGE: Record<ConnectionState, { label: string; toneClass: string }> = {
  nao_conectado: {
    label: 'Não conectado',
    toneClass: 'border-koma-border bg-koma-surface text-koma-muted',
  },
  aguardando_autorizacao: {
    label: 'Aguardando autorização',
    toneClass: 'border-amber-500/40 bg-amber-500/10 text-koma-foreground',
  },
  conectado: {
    label: 'Conectado',
    toneClass: 'border-emerald-500/40 bg-emerald-500/10 text-koma-foreground',
  },
  acao_necessaria: {
    label: 'Ação necessária',
    toneClass: 'border-rose-500/40 bg-rose-500/10 text-koma-foreground',
  },
};

const CHANNEL_SECTIONS: { id: ChannelSection; label: string }[] = [
  { id: 'connection', label: 'Conexão' },
  { id: 'payments', label: 'Recebimentos' },
  { id: 'catalog', label: 'Produtos' },
];

const MODULE_LABELS: Record<string, string> = {
  events: 'Eventos', order: 'Pedidos', catalog: 'Catálogo',
  merchant: 'Dados da loja', shipping: 'Entrega sob demanda',
  financial: 'Financeiro', review: 'Avaliações', logistics: 'Logística',
};

const METHOD_LABELS: Record<string, string> = {
  PIX: 'Pix', CASH: 'Dinheiro', CREDIT: 'Cartão de crédito', DEBIT: 'Cartão de débito',
  MEAL_VOUCHER: 'Vale-refeição', FOOD_VOUCHER: 'Vale-alimentação',
  DIGITAL_WALLET: 'Carteira digital', GIFT_CARD: 'Vale-presente', OTHER: 'Outro',
};

const BUCKET_LABELS: Record<PaymentBucket, string> = {
  prepaid: 'Pago no iFood',
  collect_on_delivery: 'A cobrar na entrega',
  review: 'Revisar',
};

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
  const [catalogPending, setCatalogPending] = useState<Array<{
    id: string;
    merchant_id: string;
    external_path_key: string;
    item_kind: string;
    external_name: string;
    suggested_local_id: string | null;
    suggested_reason: string | null;
  }>>([]);
  const [catalogProducts, setCatalogProducts] = useState<Array<{ id: string; nome: string }>>([]);
  const [catalogModifiers, setCatalogModifiers] = useState<Array<{ id: string; nome: string }>>([]);
  const [selectedLocalByPath, setSelectedLocalByPath] = useState<Record<string, string>>({});

  const loadSettings = useCallback(async () => {
    setLoading(true);
    setError(null);
    setCatalogError(false);
    try {
      const resp = await fetch(`${apiBaseUrl}/api/integracoes/canais/ifood`, {
        headers: authHeaders,
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => null);
        throw new Error(body?.detail || 'Não foi possível carregar as configurações do iFood.');
      }
      const payload = (await resp.json()) as IfoodSettingsPayload;
      setData(payload);
      setMerchantId(payload.connection.merchant_id || '');
      setMerchantName(payload.connection.merchant_name || '');
      setEnvironment(payload.connection.environment || 'test');

      if (!hasTestCatalogQueue(payload.connection)) {
        setCatalogPending([]);
        setCatalogProducts([]);
        setCatalogModifiers([]);
        setSelectedLocalByPath({});
        return;
      }
      try {
        const merchant = encodeURIComponent(payload.connection.merchant_id);
        const catResp = await fetch(`${apiBaseUrl}/api/integracoes/canais/ifood/catalogo/pendencias?merchant_id=${merchant}`, {
          headers: authHeaders,
        });
        if (!catResp.ok) throw new Error('Catálogo indisponível');
        const catBody = await catResp.json();
        setCatalogPending(catBody.pending_items || []);
        setCatalogProducts(catBody.local_products || []);
        setCatalogModifiers(catBody.local_modifiers || []);
        setSelectedLocalByPath({});
      } catch {
        setCatalogError(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar configurações do canal.');
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, authHeaders]);

  useEffect(() => {
    void loadSettings();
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
      setFeedback(updated.connection.state === 'aguardando_autorizacao'
        ? 'Solicitação registrada no KÔMA. Nenhuma autorização foi enviada ao iFood.'
        : 'Dados locais da loja salvos.');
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

  if (loading && !data) {
    return (
      <div className="rounded-2xl border border-koma-border bg-koma-panel p-5 text-sm text-koma-muted">
        Carregando configurações do canal iFood...
      </div>
    );
  }

  const conn = data?.connection;
  const showTestCatalogQueue = hasTestCatalogQueue(conn);
  const badge = CONNECTION_BADGE[conn?.state || 'nao_conectado'];
  const bucketRows = data?.payment_mappings[activeBucket] || [];

  if (!data && error) {
    return <section className="rounded-2xl border border-koma-border bg-koma-panel p-4">
      <h3 className="font-semibold text-koma-foreground">Integração com iFood</h3>
      <p role="alert" className="mt-2 text-sm text-koma-muted">Não foi possível consultar a integração.</p>
      <button type="button" onClick={() => void loadSettings()} className="mt-3 min-h-11 rounded-xl border border-koma-border px-4 text-sm font-semibold">
        Tentar novamente
      </button>
    </section>;
  }

  return (
    <div className="space-y-4">
      <nav aria-label="Configurações do iFood" className="flex flex-wrap gap-2">
        {CHANNEL_SECTIONS.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={section === id}
            onClick={() => { setSection(id); setConfirmDisconnect(false); setFeedback(null); setError(null); }}
            className={`min-h-11 max-w-full rounded-xl border px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus)] ${section === id ? 'border-transparent bg-[var(--koma-action-bg)] text-[var(--koma-action-text)]' : 'border-koma-border bg-koma-panel text-koma-foreground'}`}>
            {label}{id === 'catalog' && showTestCatalogQueue && !catalogError && catalogPending.length > 0 ? ` (${catalogPending.length})` : ''}
          </button>
        ))}
      </nav>
      {error && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-koma-foreground">{error}</p>}
      {feedback && <p role="status" className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-koma-foreground">{feedback}</p>}
      {section === 'connection' && <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Store size={18} className="text-koma-foreground" aria-hidden="true" />
              <h3 className="text-base font-bold text-koma-foreground">Conexão iFood por loja</h3>
            </div>
            <p className="text-xs text-koma-muted">
              A credencial da aplicação fica no servidor do KÔMA. Registre o ID da loja aqui e confirme o acesso no Portal do Parceiro.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${badge.toneClass}`}>
              {conn?.state === 'conectado' && <CheckCircle2 size={14} aria-hidden="true" />}
              {conn?.state === 'aguardando_autorizacao' && <Clock size={14} aria-hidden="true" />}
              {conn?.state === 'acao_necessaria' && <AlertTriangle size={14} aria-hidden="true" />}
              <span>{badge.label}</span>
            </span>
            <button type="button" onClick={() => void loadSettings()} disabled={loading || saving}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-surface px-3 text-sm font-semibold text-koma-foreground">
              <RefreshCw size={14} aria-hidden="true" /> Atualizar
            </button>
          </div>
        </div>
        {conn?.merchant_id && (
          <p className="rounded-xl border border-koma-border bg-koma-surface p-3 text-sm text-koma-muted">
            {conn.environment === 'production' ? 'Ambiente de produção' : 'Ambiente de teste'} · {conn.last_event_at
              ? `Último evento: ${new Date(conn.last_event_at).toLocaleString('pt-BR')}.`
              : 'Nenhum evento recebido ainda.'}
          </p>
        )}

        {conn?.state === 'acao_necessaria' && (
          <p className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-koma-foreground">
            Verifique a autorização da loja no Portal do Parceiro antes de retomar.
          </p>
        )}

        <form onSubmit={handleSaveConnection} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-xs">
            <span className="font-semibold text-koma-foreground">ID da loja no iFood</span>
            <input
              type="text"
              value={merchantId}
              onChange={(e) => setMerchantId(e.target.value)}
              placeholder="UUID da loja no Portal iFood"
              required
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-surface px-3 py-2 text-sm text-koma-foreground"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="font-semibold text-koma-foreground">Nome da loja (referência interna)</span>
            <input
              type="text"
              value={merchantName}
              onChange={(e) => setMerchantName(e.target.value)}
              placeholder="Ex.: Matriz Centro"
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-surface px-3 py-2 text-sm text-koma-foreground"
            />
          </label>

          <label className="space-y-1 text-xs">
            <span className="font-semibold text-koma-foreground">Ambiente</span>
            <select
              value={environment}
              onChange={(e) => setEnvironment(e.target.value === 'production' ? 'production' : 'test')}
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-surface px-3 py-2 text-sm text-koma-foreground"
            >
              <option value="test">Teste / Homologação</option>
              <option value="production">Produção (requer Events + Order)</option>
            </select>
          </label>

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
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-surface px-4 py-2 text-xs font-semibold text-koma-foreground hover:opacity-90"
                >
                  <Unplug size={14} aria-hidden="true" />
                  <span>Desconectar loja</span>
                </button>
              )}
              <button
                type="submit"
                disabled={saving || !merchantId.trim()}
                className="inline-flex min-h-11 items-center rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-5 py-2 text-xs font-bold text-koma-foreground hover:opacity-90 disabled:opacity-50"
              >
                {saving ? 'Salvando...' : 'Salvar dados da loja'}
              </button>
            </div>
          </div>
        </form>

        {confirmDisconnect && <div className="space-y-2 rounded-xl border border-rose-500/40 p-3">
          <p className="text-sm text-koma-foreground">Desconectar esta loja interrompe a entrada de novos pedidos pelo iFood. O histórico continua no KÔMA.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setConfirmDisconnect(false)} disabled={saving}
              className="min-h-11 rounded-xl border border-koma-border px-3 text-sm">Manter conexão</button>
            <button type="button" onClick={() => void handleDisconnect()} disabled={saving}
              className="min-h-11 rounded-xl border border-rose-500/40 px-3 text-sm font-semibold">Confirmar desconexão</button>
          </div>
        </div>}

        {conn && (
          <div className="space-y-2 border-t border-koma-border pt-3">
            <div className="text-xs font-semibold text-koma-foreground">Capacidades autorizadas</div>
            <div className="flex flex-wrap gap-2">
              {Object.entries(conn.authorized_modules).map(([mod, enabled]) => (
                <span
                  key={mod}
                  className={`inline-flex items-center rounded-lg border px-2.5 py-1 text-xs ${
                    enabled
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-koma-foreground'
                      : 'border-koma-border bg-koma-surface text-koma-muted'
                  }`}
                >
                  {MODULE_LABELS[mod] ?? mod}: {enabled ? 'autorizado' : 'indisponível'}
                </span>
              ))}
            </div>
          </div>
        )}
      </section>}

      {section === 'payments' && <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <CreditCard size={18} className="text-koma-foreground" aria-hidden="true" />
            <h3 className="text-base font-bold text-koma-foreground">Recebimentos do iFood</h3>
          </div>
          <p className="text-xs text-koma-muted">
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
                className={`min-h-11 rounded-xl border px-4 py-2 text-xs font-bold transition-colors ${
                  selected
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-koma-foreground'
                    : 'border-koma-border bg-koma-surface text-koma-muted hover:text-koma-foreground'
                }`}
              >
                {BUCKET_LABELS[bucket]} ({count})
              </button>
            );
          })}
        </div>

        <div className="space-y-2">
          {bucketRows.length === 0 ? (
            <div className="rounded-xl border border-koma-border bg-koma-surface px-3 py-3 text-xs text-koma-muted">
              Nenhum método nesta categoria.
            </div>
          ) : (
            bucketRows.map((entry) => (
              <div
                key={entry.id}
                className="flex flex-col gap-3 rounded-xl border border-koma-border bg-koma-surface p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-koma-foreground">{METHOD_LABELS[entry.external_method] ?? entry.external_method}</span>
                    {entry.external_brand && (
                      <span className="rounded-md border border-koma-border px-2 py-0.5 text-[11px] text-koma-muted">
                        {entry.external_brand}
                      </span>
                    )}
                    {!entry.internal_method && (
                      <span className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-koma-foreground">
                        Não vinculada
                      </span>
                    )}
                    {entry.internal_method && !entry.internal_active && (
                      <span className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold text-koma-foreground">
                        Forma interna desativada
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-koma-muted">
                    Origem: {BUCKET_LABELS[entry.bucket]}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={`Forma interna para ${entry.external_method}`}
                    value={entry.internal_method || ''}
                    disabled={saving}
                    onChange={(e) => void handleUpdatePaymentMapping(entry, e.target.value, data?.internal_methods.find((method) => method.id === e.target.value)?.active ?? false)}
                    className="min-h-11 max-w-full rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-sm text-koma-foreground"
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
      </section>}

      {section === 'catalog' && <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-koma-foreground">Produtos e complementos sem vínculo</h3>
          <p className="text-xs text-koma-muted">
            Sugestões por nome ou SKU são apenas apoio e nunca são confirmadas sozinhas. Na bancada de teste, um item sem vínculo pausa a entrada do pedido sem baixar estoque nem emitir nota.
          </p>
        </div>

        {!conn?.authorized_modules?.catalog && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-koma-foreground">
            Importação automática de catálogo bloqueada: módulo Catalog ainda não autorizado para esta loja.
          </div>
        )}

        {!showTestCatalogQueue ? (
          <p className="rounded-xl border border-koma-border bg-koma-surface p-3 text-xs text-koma-muted">
            A fila está disponível apenas para uma loja de teste autorizada. Ainda não recebe pedidos de produção.
          </p>
        ) : catalogError ? (
          <div className="rounded-xl border border-koma-border bg-koma-surface p-3">
            <p role="alert" className="text-sm text-koma-foreground">Não foi possível consultar as pendências.</p>
            <button type="button" disabled={loading} onClick={() => void loadSettings()} className="min-h-11 text-sm font-semibold underline">
              Tentar novamente
            </button>
          </div>
        ) : catalogPending.length === 0 ? (
          <div className="rounded-xl border border-koma-border bg-koma-surface px-3 py-3 text-xs text-koma-muted">
            Nenhum produto ou complemento pendente de vínculo no momento.
          </div>
        ) : (
          <div className="space-y-2">
            {catalogPending.map((item) => {
              const options = item.item_kind === 'product' ? catalogProducts : catalogModifiers;
              const suggestion = options.find(({ id }) => id === item.suggested_local_id);
              const kind = item.item_kind === 'product' ? 'Produto' : item.item_kind === 'option' ? 'Opção' : 'Complemento';
              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-3 rounded-xl border border-koma-border bg-koma-surface p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="text-xs font-bold text-koma-foreground">
                      {item.external_name} · {kind}
                    </div>
                    {suggestion && (
                      <div className="text-[11px] text-koma-muted">
                        Sugestão: {suggestion.nome}. Confira antes de confirmar.
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Vincular ${item.external_name}`}
                      value={selectedLocalByPath[item.external_path_key] || ''}
                      onChange={(e) => setSelectedLocalByPath((prev) => ({
                        ...prev,
                        [item.external_path_key]: e.target.value,
                      }))}
                      className="min-h-11 max-w-full rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-sm text-koma-foreground"
                    >
                      <option value="">Selecionar item do KÔMA</option>
                      {options.map((opt) => (
                        <option key={opt.id} value={opt.id}>{opt.nome}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={saving || !selectedLocalByPath[item.external_path_key]}
                      onClick={() => void handleApplyCatalogLink(item)}
                      className="inline-flex min-h-11 items-center rounded-xl border border-emerald-500/50 bg-emerald-500/15 px-4 py-2 text-xs font-bold text-koma-foreground disabled:opacity-50"
                    >
                      Confirmar vínculo
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>}
    </div>
  );
}
