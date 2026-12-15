import { useActionDialog } from '../components/shared/useActionDialog';
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, MessageCircle, RefreshCw } from "lucide-react";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";

type Permissions = {
  managed: boolean;
  operator_allowed: boolean;
  customer_allowed: boolean;
  operator_registered: boolean;
  customer_requested: boolean;
  operator_effective: boolean;
  customer_effective: boolean;
};
type Usage = {
  attempts: number;
  accepted: number;
  failed: number;
  discarded: number;
  deferred: number;
  average_queue_ms: number | null;
  estimated_customer_cost_brl: string | null;
};
type Queue = {
  total: number;
  by_kind: Record<string, number>;
  oldest_seconds: number | null;
  groups_near_expiry: number;
  ttl_risk: boolean;
  http429_last_24h_in_outbox: number;
};
type Tenant = {
  restaurant_id: number;
  restaurant_name: string;
  saas_status: string;
  permissions: Permissions | null;
  usage: Usage;
  queue: Queue;
};
type Overview = {
  checked_at: string;
  month_utc: string;
  total_restaurants: number;
  page_offset: number;
  page_limit: number;
  sender: {
    state: string;
    connection: string;
    interval_seconds?: number;
    failures?: number;
    next_send_at?: string | null;
    circuit_open_until?: string | null;
  };
  page_totals: Record<string, number>;
  tenants: Tenant[];
};

function optionalDate(value?: string | null) {
  return value ? new Date(value).toLocaleString("pt-BR") : "—";
}

export function SuperAdminWhatsAppPanel() {
  const actionDialog = useActionDialog();
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [offset, setOffset] = useState(0);

  const refresh = useCallback(async (verify = false, nextOffset = offset) => {
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({
        limit: "25",
        offset: String(nextOffset),
        verify_sender: String(verify),
      });
      const response = await superAdminFetch(`/api/super-admin/whatsapp/overview?${query.toString()}`);
      if (!response.ok) throw new Error(`Falha ao consultar WhatsApp (HTTP ${response.status}).`);
      const payload = (await response.json().catch(() => null)) as Overview | null;
      if (payload && typeof payload === "object" && payload.sender && payload.page_totals && Array.isArray(payload.tenants)) {
        setData(payload);
        setOffset(nextOffset);
      } else {
        setData(null);
      }
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [offset]);

  useEffect(() => { void refresh(false, 0); }, []); // No polling: explicit refresh only.

  const resumeSender = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await superAdminFetch('/api/super-admin/whatsapp/sender/resume', { method: 'POST' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.detail || 'Não foi possível retomar os avisos.');
      await refresh();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const change = async (tenant: Tenant, channel: "operator" | "customer") => {
    if (reason.trim().length < 3) {
      setError("Informe um motivo com pelo menos três caracteres antes de alterar permissões.");
      return;
    }
    const current = channel === "operator"
      ? tenant.permissions?.operator_allowed === true
      : tenant.permissions?.customer_allowed === true;
    if (!await actionDialog.ask(`${current ? "Suspender" : "Autorizar"} avisos de ${channel === "operator" ? "comandas" : "clientes"} para ${tenant.restaurant_name}?`)) return;
    setBusyId(tenant.restaurant_id);
    setError(null);
    try {
      const response = await superAdminFetch(
        `/api/super-admin/whatsapp/restaurantes/${tenant.restaurant_id}/permissions`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: reason.trim(),
          [channel === "operator" ? "operator_allowed" : "customer_allowed"]: !current,
        }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.detail || "Falha ao alterar autorização.");
      }
      await refresh(false, offset);
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-4 rounded-xl border border-koma-border bg-koma-card p-4 sm:p-5" aria-label="Controle central WhatsApp">
      {actionDialog.dialog}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display flex items-center gap-2 text-base font-bold text-koma-foreground">
            <MessageCircle className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" /> WhatsApp Business compartilhado
          </h2>
          <p className="mt-1 text-xs text-koma-muted">Liberação por restaurante, fila e aceites HTTP. Aceite HTTP não comprova entrega ao telefone. Nenhum disparo ocorre neste painel.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" style={{ minWidth: 44, minHeight: 44 }} disabled={loading} onClick={() => void refresh(false, offset)}
            className="sa-btn-secondary min-h-11 px-3 text-xs">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" /> Atualizar dados
          </button>
          <button type="button" style={{ minWidth: 44, minHeight: 44 }} disabled={loading} onClick={() => void refresh(true, offset)}
            className="sa-btn-secondary min-h-11 px-3 text-xs">
            Verificar sessão
          </button>
        </div>
      </div>

      {error && <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-xs text-koma-danger-text">{error}</p>}
      {!data && !error && <p className="text-xs text-koma-muted">{loading ? "Consultando…" : "Dados indisponíveis."}</p>}
      {data && <>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-koma-border bg-koma-page p-3 text-xs">
            <div className="text-koma-muted">Canal</div>
            <strong className="mt-0.5 block text-koma-foreground">{data.sender.state === "suspended" ? "Envios suspensos — reconecte o WhatsApp do KÔMA" : data.sender.state === "configured" ? "Configurado" : "Desligado / indisponível"}</strong>
            {data.sender.state === 'suspended' && <div role="status" className="mt-2">
              <p className="text-koma-secondary">Os pedidos continuam no painel. Após reconectar, retome apenas os novos avisos.</p>
              <button type="button" style={{ minWidth: 44, minHeight: 44 }} disabled={loading} onClick={() => void resumeSender()}
                className="sa-btn-secondary mt-2 min-h-11 px-3 text-xs">
                Verificar conexão e retomar
              </button>
            </div>}
            <p className="mt-1 text-koma-muted">Sessão: {data.sender.connection === "matched" ? "Identidade verificada (cache até 30s)"
              : data.sender.connection === "not_verified" ? "Não verificada nesta consulta"
              : data.sender.connection === "mismatch" ? "Remetente divergente: bloqueie envios e confira a sessão"
              : data.sender.connection === "not_open" ? "Sessão Business desconectada"
              : data.sender.connection === "unavailable" ? "Verificação do Business indisponível"
              : data.sender.connection}</p>
          </div>
          <div className="rounded-xl border border-koma-border bg-koma-page p-3 text-xs">
            <div className="text-koma-muted">Vazão central</div>
            <strong className="sa-tabular mt-0.5 block text-koma-foreground">{data.sender.interval_seconds != null ? `1 tentativa a cada ${data.sender.interval_seconds}s` : "Indisponível"}</strong>
            <p className="sa-tabular mt-1 text-koma-muted">Falhas consecutivas: {data.sender.failures ?? "—"}. Circuito até: {optionalDate(data.sender.circuit_open_until)}</p>
          </div>
          <div className="rounded-xl border border-koma-border bg-koma-page p-3 text-xs">
            <div className="text-koma-muted">Agregado desta página ({data.month_utc})</div>
            <strong className="sa-tabular mt-0.5 block text-koma-foreground">{data.page_totals.attempts} tentativas · {data.page_totals.accepted} aceites HTTP</strong>
            <p className="sa-tabular mt-1 text-koma-muted">{data.page_totals.waiting} na fila · {data.page_totals.failed} falhas · {data.page_totals.discarded} descartes</p>
            <p className="mt-1 text-koma-muted">Custo estimado dos avisos aos clientes: {data.page_totals.estimated_customer_cost_brl == null ? "não informado" : `R$ ${data.page_totals.estimated_customer_cost_brl}`} (não é a fatura Railway/Meta).</p>
          </div>
        </div>

        <label className="block text-xs font-semibold text-koma-foreground">
          Motivo obrigatório para liberar ou suspender um canal
          <input value={reason} onChange={e => setReason(e.target.value)} maxLength={1000}
            placeholder="Ex.: homologação autorizada pelo responsável"
            className="sa-focus-ring mt-2 min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-xs text-koma-foreground"
          />
        </label>

        <div className="space-y-3">
          {data.tenants.map(tenant => (
            <div key={tenant.restaurant_id} className="rounded-xl border border-koma-border bg-koma-page p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-koma-foreground">{tenant.restaurant_name} · <span className="font-mono">#{tenant.restaurant_id}</span></strong>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-koma-muted">{tenant.permissions?.managed ? "Política administrada" : "Piloto legado / não configurado"}</span>
                  {tenant.queue.ttl_risk && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-koma-warning-border bg-koma-warning-bg px-2 py-0.5 text-[11px] font-bold text-koma-warning-text">
                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />Fila próxima de expirar
                    </span>
                  )}
                  {tenant.queue.http429_last_24h_in_outbox > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-koma-warning-border bg-koma-warning-bg px-2 py-0.5 text-[11px] font-bold text-koma-warning-text">
                      {tenant.queue.http429_last_24h_in_outbox} eventos HTTP 429 (24h)
                    </span>
                  )}
                </div>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <p>Comandas: <strong>{tenant.permissions?.operator_effective ? "Disponível" : tenant.permissions?.operator_allowed ? "Permitido, aguardando cadastro/canal" : "Não autorizado"}</strong></p>
                  <p className="text-koma-muted">Destino cadastrado: {tenant.permissions?.operator_registered ? "Sim" : "Não"}</p>
                  <button type="button" style={{ minWidth: 44, minHeight: 44 }} disabled={busyId !== null || loading || !tenant.permissions}
                    onClick={() => void change(tenant, "operator")}
                    className="sa-btn-secondary mt-2 min-h-11 px-3 text-xs">
                    {tenant.permissions?.operator_allowed ? "Suspender comandas" : "Autorizar comandas"}
                  </button>
                </div>
                <div>
                  <p>Avisos ao cliente: <strong>{tenant.permissions?.customer_effective ? "Ativos" : tenant.permissions?.customer_allowed ? "Permitidos, exigem autorização da loja" : "Não autorizados"}</strong></p>
                  <p className="text-koma-muted">Permissão da loja: {tenant.permissions?.customer_requested ? "Sim" : "Não"}</p>
                  <button type="button" style={{ minWidth: 44, minHeight: 44 }} disabled={busyId !== null || loading || !tenant.permissions}
                    onClick={() => void change(tenant, "customer")}
                    className="sa-btn-secondary mt-2 min-h-11 px-3 text-xs">
                    {tenant.permissions?.customer_allowed ? "Suspender avisos" : "Autorizar avisos"}
                  </button>
                </div>
              </div>
              <details className="mt-3 border-t border-koma-border pt-2 text-koma-muted">
                <summary className="cursor-pointer font-semibold text-koma-secondary">
                  Detalhes de fila e tentativas ({tenant.queue.total} aguardando · {tenant.usage.failed} falhas)
                </summary>
                <div className="sa-tabular mt-2 space-y-1">
                  <p>
                    {tenant.usage.attempts} tentativas · {tenant.usage.accepted} aceites HTTP · {tenant.usage.failed} falhas · {tenant.usage.discarded} descartes · {tenant.usage.deferred} adiamentos · {tenant.queue.total} aguardando
                  </p>
                  <p>Fila mais antiga: {tenant.queue.oldest_seconds == null ? "—" : `${tenant.queue.oldest_seconds}s`}; espera média de tentativas: {tenant.usage.average_queue_ms == null ? "—" : `${tenant.usage.average_queue_ms}ms`}. Não equivale a entrega no aparelho.</p>
                  <p>Estimativa de custo das notificações ao cliente: {tenant.usage.estimated_customer_cost_brl == null ? "indisponível" : `R$ ${tenant.usage.estimated_customer_cost_brl}`}.</p>
                </div>
              </details>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-koma-muted">
          <span className="sa-tabular">Mostrando {data.tenants.length} de {data.total_restaurants} restaurantes · {optionalDate(data.checked_at)}</span>
          <div className="flex gap-2">
            <button type="button" style={{ minWidth: 44, minHeight: 44 }} disabled={loading || offset === 0} onClick={() => void refresh(false, Math.max(0, offset - 25))} className="sa-btn-secondary min-h-11 px-3 text-xs">Anterior</button>
            <button type="button" style={{ minWidth: 44, minHeight: 44 }} disabled={loading || offset + data.page_limit >= data.total_restaurants} onClick={() => void refresh(false, offset + 25)} className="sa-btn-secondary min-h-11 px-3 text-xs">Próxima</button>
          </div>
        </div>
      </>}
    </section>
  );
}
