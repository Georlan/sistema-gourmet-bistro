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

const BUCKET_LABELS: Record<PaymentBucket, string> = {
  prepaid: 'Pago no iFood',
  collect_on_delivery: 'A cobrar na entrega',
  review: 'Revisar',
};

export function CashierIfoodChannelSettings({ apiBaseUrl, authHeaders }: Props) {
  const [data, setData] = useState<IfoodSettingsPayload | null>(null);
  const [loading, setLoading] = useState(true);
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

      const catResp = await fetch(`${apiBaseUrl}/api/integracoes/canais/ifood/catalogo/pendencias`, {
        headers: authHeaders,
      });
      if (catResp.ok) {
        const catBody = await catResp.json();
        setCatalogPending(catBody.pending_items || []);
        setCatalogProducts(catBody.local_products || []);
        setCatalogModifiers(catBody.local_modifiers || []);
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
          authorization_status: data?.connection.authorization_status === 'authorized' ? 'authorized' : 'pending',
          authorized_modules: data?.connection.authorized_modules,
          auto_accept: false,
        }),
      });
      const body = await resp.json().catch(() => null);
      if (!resp.ok) {
        throw new Error(body?.detail || 'Não foi possível salvar o vínculo da loja.');
      }
      setData(body as IfoodSettingsPayload);
      setFeedback('Vínculo da loja salvo. Credenciais da aplicação permanecem protegidas no servidor.');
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
      setFeedback('Regra de recebimento atualizada apenas para novos pedidos (histórico preservado).');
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
  const badge = CONNECTION_BADGE[conn?.state || 'nao_conectado'];
  const bucketRows = data?.payment_mappings[activeBucket] || [];

  return (
    <div className="space-y-4">
      <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Store size={18} className="text-koma-foreground" aria-hidden="true" />
              <h3 className="text-base font-bold text-koma-foreground">Conexão iFood por loja</h3>
            </div>
            <p className="text-xs text-koma-muted">
              A credencial da aplicação fica no servidor do KÔMA. Vincule apenas o ID da loja autorizada no Portal do Parceiro.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold ${badge.toneClass}`}>
              {conn?.state === 'conectado' && <CheckCircle2 size={14} aria-hidden="true" />}
              {conn?.state === 'aguardando_autorizacao' && <Clock size={14} aria-hidden="true" />}
              {conn?.state === 'acao_necessaria' && <AlertTriangle size={14} aria-hidden="true" />}
              <span>{badge.label}</span>
            </span>
            <button
              type="button"
              onClick={() => void loadSettings()}
              disabled={loading || saving}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-surface px-3 py-2 text-xs font-semibold text-koma-foreground hover:opacity-90"
            >
              <RefreshCw size={14} aria-hidden="true" />
              <span>Atualizar</span>
            </button>
          </div>
        </div>

        {conn?.state === 'conectado' && conn.activity_state === 'idle_no_orders' && (
          <div className="rounded-xl border border-koma-border bg-koma-surface px-3 py-2 text-xs text-koma-muted">
            Conexão saudável · Sem novos pedidos recentes nesta loja.
            {conn.last_event_at ? ` Último evento: ${new Date(conn.last_event_at).toLocaleString('pt-BR')}.` : ' Nenhum evento recebido ainda.'}
          </div>
        )}

        {conn?.last_error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-koma-foreground">
            {conn.last_error}
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-koma-foreground">
            {error}
          </div>
        )}

        {feedback && (
          <div role="status" className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-koma-foreground">
            {feedback}
          </div>
        )}

        <form onSubmit={handleSaveConnection} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-xs">
            <span className="font-semibold text-koma-foreground">ID da loja no iFood (merchantId)</span>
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
                  onClick={() => void handleDisconnect()}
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
                {saving ? 'Salvando...' : 'Salvar vínculo da loja'}
              </button>
            </div>
          </div>
        </form>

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
                  {mod}: {enabled ? 'autorizado' : 'indisponível'}
                </span>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <CreditCard size={18} className="text-koma-foreground" aria-hidden="true" />
            <h3 className="text-base font-bold text-koma-foreground">Recebimentos e de-para (iFood → KÔMA)</h3>
          </div>
          <p className="text-xs text-koma-muted">
            Pix online do iFood nunca é tratado como Pix manual do KÔMA. Alterar vínculos não reescreve pedidos históricos nem marca repasse como recebido por inferência.
          </p>
        </div>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Categorias de recebimento iFood">
          {(['prepaid', 'collect_on_delivery', 'review'] as PaymentBucket[]).map((bucket) => {
            const count = data?.payment_mappings[bucket].length || 0;
            const selected = activeBucket === bucket;
            return (
              <button
                key={bucket}
                type="button"
                role="tab"
                aria-selected={selected}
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
                    <span className="text-xs font-bold text-koma-foreground">{entry.external_method}</span>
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
                    onChange={(e) => void handleUpdatePaymentMapping(entry, e.target.value, entry.internal_active)}
                    className="min-h-11 rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-xs text-koma-foreground"
                  >
                    <option value="">Não vinculada (Revisar)</option>
                    {(data?.internal_methods || []).map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-koma-foreground">Produtos e complementos sem vínculo</h3>
          <p className="text-xs text-koma-muted">
            Sugestões por nome ou SKU são apenas apoio e nunca são confirmadas sozinhas. Pedidos sem vínculo ficam retidos sem baixar estoque ou emitir fiscal.
          </p>
        </div>

        {!conn?.authorized_modules?.catalog && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-koma-foreground">
            Importação automática de catálogo bloqueada: módulo Catalog ainda não autorizado para esta loja.
          </div>
        )}

        {catalogPending.length === 0 ? (
          <div className="rounded-xl border border-koma-border bg-koma-surface px-3 py-3 text-xs text-koma-muted">
            Nenhum produto ou complemento pendente de vínculo no momento.
          </div>
        ) : (
          <div className="space-y-2">
            {catalogPending.map((item) => {
              const options = item.item_kind === 'product' ? catalogProducts : catalogModifiers;
              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-3 rounded-xl border border-koma-border bg-koma-surface p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="text-xs font-bold text-koma-foreground">
                      {item.external_name} ({item.item_kind})
                    </div>
                    {item.suggested_local_id && (
                      <div className="text-[11px] text-koma-muted">
                        Sugestão ({item.suggested_reason}): confirme manualmente antes de aplicar.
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
                      className="min-h-11 rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-xs text-koma-foreground"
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
      </section>
    </div>
  );
}
