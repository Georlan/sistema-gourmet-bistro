import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, RotateCcw } from 'lucide-react';
import { formatCurrency } from '../config/subscriptionPlans';
import { superAdminErrorMessage, superAdminFetch } from './superAdminApi';

type InvoiceSummary = {
  id: string;
  period: string;
  status: string;
  provider?: string | null;
  providerStatus?: string | null;
  providerPaymentId?: string | null;
  hostedInvoiceUrl?: string | null;
  grossAmount: string;
  providerFeeAmount?: string | null;
  netAmount?: string | null;
  dueAt?: string | null;
  paidAt?: string | null;
};

type TenantBillingRow = {
  restaurantId: string;
  restaurantName: string;
  plan: string;
  planLabel: string;
  isFounder: boolean;
  expectedAmount?: string | null;
  priceConflict?: string | null;
  provider?: string | null;
  paymentMethodType?: string | null;
  billingCycle?: string | null;
  subscriptionStatus: string;
  noticeStatus: string;
  newSalesAllowed: boolean;
  dueAt?: string | null;
  graceUntil?: string | null;
  paidUntil?: string | null;
  latestInvoice?: InvoiceSummary | null;
};

type OverviewResponse = {
  activeProvider: string;
  asaas: {
    enabled: boolean;
    asaasEnv: string;
    apiKeyConfigured: boolean;
    webhookTokenConfigured: boolean;
    webhookPath: string;
  };
  counts: {
    total: number;
    asaas: number;
    mercado_pago: number;
    overdue: number;
    restricted: number;
    founders: number;
    integrationAlerts: number;
  };
  tenants: TenantBillingRow[];
};

type WebhookEventRow = {
  id: string;
  provider: string;
  providerEventId: string;
  eventType: string;
  providerPaymentId?: string | null;
  externalReference?: string | null;
  restauranteId?: number | null;
  invoiceId?: string | null;
  processingStatus: string;
  processingReason?: string | null;
  receivedAt?: string | null;
};

export function SuperAdminAsaasBillingPanel() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookEventRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [manualModal, setManualModal] = useState<{ restaurantId: string; invoiceId: string; amount: string } | null>(null);
  const [bankRef, setBankRef] = useState('');
  const [manualReason, setManualReason] = useState('');

  const load = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const [ovRes, whRes] = await Promise.all([
        superAdminFetch('/api/super-admin/billing/overview'),
        superAdminFetch('/api/super-admin/billing/webhooks?limit=30'),
      ]);
      if (!ovRes.ok) {
        const body = await ovRes.json().catch(() => null);
        throw new Error(body?.detail || 'Não foi possível carregar assinaturas.');
      }
      setOverview(await ovRes.json());
      if (whRes.ok) {
        const whBody = await whRes.json();
        setWebhooks(whBody.events || []);
      }
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const reconcileInvoice = async (restaurantId: string, invoiceId: string) => {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/billing/invoices/${encodeURIComponent(restaurantId)}/${encodeURIComponent(invoiceId)}/reconcile`,
        { method: 'POST' },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Falha ao conciliar cobrança.');
      setFeedback(`Conciliação executada (${data?.status || 'ok'}).`);
      await load();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const reprocessWebhook = async (eventId: string) => {
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(`/api/super-admin/billing/webhooks/${encodeURIComponent(eventId)}/reprocess`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Falha ao reprocessar evento.');
      setFeedback(`Evento reprocessado (${data?.event || 'ok'}).`);
      await load();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submitManualPix = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualModal) return;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await superAdminFetch(
        `/api/super-admin/restaurantes/${encodeURIComponent(manualModal.restaurantId)}/invoices/${encodeURIComponent(manualModal.invoiceId)}/confirm-manual-pix`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: manualModal.amount,
            bank_reference: bankRef.trim(),
            reason: manualReason.trim(),
            receipt_notes: 'Contingência auditada via Super Admin Billing V5',
          }),
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail || 'Não foi possível confirmar recebimento manual.');
      setFeedback(`Baixa manual confirmada para fatura ${manualModal.invoiceId}.`);
      setManualModal(null);
      setBankRef('');
      setManualReason('');
      await load();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      data-testid="super-admin-billing-v5"
      className="space-y-4 rounded-xl border border-koma-border bg-koma-card p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-koma-foreground">Assinaturas, Cobranças e Webhooks</h2>
          <p className="text-xs text-koma-muted">
            Estado operacional das assinaturas SaaS, inadimplência, bruto/taxas/líquido e eventos de gateway.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void load()}
          className="min-h-10 inline-flex items-center gap-1.5 rounded-lg border border-koma-border bg-koma-page px-3 text-xs font-semibold cursor-pointer"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
          Atualizar assinaturas
        </button>
      </div>

      {error && <p role="alert" className="text-xs text-rose-500">{error}</p>}
      {feedback && <p role="status" className="text-xs text-emerald-500">{feedback}</p>}

      {overview && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
            <div className="rounded-lg border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted block">Provedor ativo</span>
              <strong className="text-sm">{overview.activeProvider} ({overview.asaas.asaasEnv})</strong>
              <span className="block text-[11px] text-koma-muted mt-0.5">
                {overview.asaas.enabled ? 'Habilitado' : 'Desabilitado'} · API {overview.asaas.apiKeyConfigured ? 'OK' : 'Pendente'}
              </span>
            </div>
            <div className="rounded-lg border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted block">Founders ativos</span>
              <strong className="text-sm">{overview.counts.founders}</strong>
            </div>
            <div className="rounded-lg border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted block">Em atraso / Restritos</span>
              <strong className="text-sm">{overview.counts.overdue} / {overview.counts.restricted}</strong>
            </div>
            <div className="rounded-lg border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted block">Alertas de integração</span>
              <strong className="text-sm">{overview.counts.integrationAlerts}</strong>
            </div>
          </div>

          <div className="overflow-auto rounded-lg border border-koma-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-koma-page text-koma-muted">
                <tr>
                  <th className="p-2.5">Restaurante</th>
                  <th className="p-2.5">Plano / Benefício</th>
                  <th className="p-2.5">Provedor / Status</th>
                  <th className="p-2.5">Vencimento / Carência</th>
                  <th className="p-2.5">Última fatura (Bruto / Taxa / Líquido)</th>
                  <th className="p-2.5">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-koma-border">
                {overview.tenants.map(row => {
                  const inv = row.latestInvoice;
                  return (
                    <tr key={row.restaurantId}>
                      <td className="p-2.5 font-semibold">
                        #{row.restaurantId} · {row.restaurantName}
                      </td>
                      <td className="p-2.5">
                        <div>{row.planLabel}</div>
                        {row.expectedAmount && <span className="text-koma-muted">{formatCurrency(Number(row.expectedAmount))}</span>}
                        {row.priceConflict && <span className="block text-rose-500">{row.priceConflict}</span>}
                      </td>
                      <td className="p-2.5">
                        <div>{row.provider || 'sem gateway'} · {row.subscriptionStatus}</div>
                        <span className="text-koma-muted">
                          {row.newSalesAllowed ? 'Operação liberada' : 'Novas vendas restritas'}
                        </span>
                      </td>
                      <td className="p-2.5">
                        <div>{row.dueAt ? new Date(row.dueAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—'}</div>
                        {row.graceUntil && (
                          <span className="text-koma-muted">
                            Carência: {new Date(row.graceUntil).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
                          </span>
                        )}
                      </td>
                      <td className="p-2.5">
                        {inv ? (
                          <div>
                            <span className="font-semibold">{inv.period} · {inv.status}</span>
                            <div className="text-koma-muted">
                              Bruto {formatCurrency(Number(inv.grossAmount))}
                              {inv.providerFeeAmount ? ` · Taxa ${formatCurrency(Number(inv.providerFeeAmount))}` : ''}
                              {inv.netAmount ? ` · Líq. ${formatCurrency(Number(inv.netAmount))}` : ''}
                            </div>
                          </div>
                        ) : 'Sem fatura'}
                      </td>
                      <td className="p-2.5 space-x-2 whitespace-nowrap">
                        {inv && inv.provider === 'asaas' && inv.status !== 'paid' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void reconcileInvoice(row.restaurantId, inv.id)}
                            className="rounded border border-koma-border px-2 py-1 hover:bg-koma-raised cursor-pointer"
                          >
                            Conciliar
                          </button>
                        )}
                        {inv && inv.status === 'open' && inv.provider !== 'asaas' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setManualModal({ restaurantId: row.restaurantId, invoiceId: inv.id, amount: inv.grossAmount })}
                            className="rounded border border-koma-border px-2 py-1 hover:bg-koma-raised cursor-pointer"
                          >
                            Baixa manual Pix
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {manualModal && (
        <form onSubmit={submitManualPix} className="rounded-lg border border-koma-border bg-koma-page p-4 space-y-3 text-xs">
          <h3 className="font-bold">Contingência: Confirmar Pix Manual Auditado (#{manualModal.restaurantId})</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              Referência bancária / EndToEndId
              <input
                required
                minLength={4}
                value={bankRef}
                onChange={e => setBankRef(e.target.value)}
                className="mt-1 block w-full rounded border border-koma-border bg-koma-card p-2"
              />
            </label>
            <label className="block">
              Justificativa obrigatória
              <input
                required
                minLength={5}
                value={manualReason}
                onChange={e => setManualReason(e.target.value)}
                className="mt-1 block w-full rounded border border-koma-border bg-koma-card p-2"
              />
            </label>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="rounded bg-emerald-700 px-3 py-1.5 font-bold text-white cursor-pointer">
              Confirmar recebimento ({formatCurrency(Number(manualModal.amount))})
            </button>
            <button type="button" onClick={() => setManualModal(null)} className="px-3 py-1.5 cursor-pointer">
              Cancelar
            </button>
          </div>
        </form>
      )}

      <details>
        <summary className="cursor-pointer text-xs font-bold text-koma-muted">
          Eventos de webhook recentes ({webhooks.length})
        </summary>
        <div className="mt-2 overflow-auto rounded-lg border border-koma-border">
          <table className="w-full text-left text-xs">
            <thead className="bg-koma-page text-koma-muted">
              <tr>
                <th className="p-2">Evento</th>
                <th className="p-2">Provedor / ID</th>
                <th className="p-2">Restaurante</th>
                <th className="p-2">Estado</th>
                <th className="p-2">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-koma-border">
              {webhooks.map(ev => (
                <tr key={ev.id}>
                  <td className="p-2 font-mono">{ev.eventType}</td>
                  <td className="p-2 font-mono">{ev.provider} · {ev.providerEventId}</td>
                  <td className="p-2">{ev.restauranteId ?? '—'}</td>
                  <td className="p-2">{ev.processingStatus} ({ev.processingReason || '—'})</td>
                  <td className="p-2">
                    {ev.processingStatus === "failed" && ev.providerPaymentId && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void reprocessWebhook(ev.id)}
                        className="inline-flex items-center gap-1 rounded border border-koma-border px-2 py-1 cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Reprocessar
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
