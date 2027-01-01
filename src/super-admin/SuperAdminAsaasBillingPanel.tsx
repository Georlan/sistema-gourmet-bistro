import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { RefreshCw, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { formatCurrency } from '../config/subscriptionPlans';
import { superAdminErrorMessage, superAdminFetch } from './superAdminApi';
import { SuperAdminSubscriptionManagerModal } from './SuperAdminSubscriptionManagerModal';
import type { Tenant } from './superAdminTypes';

type InvoiceSummary = {
  id: string;
  period: string;
  commercialPeriod?: string | null;
  commercialDueAt?: string | null;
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
  delinquencyBlockEnabled?: boolean;
  delinquencyBlockAfterAt?: string | null;
  delinquencyBlockSuppressed?: boolean;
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

type PricingSimulation = {
  total: string;
  installments: string[];
  gatewayFeeEstimate: string | null;
  effectiveGatewayFeeEstimate?: string | null;
  effectiveNetAfterGatewayEstimate?: string | null;
  hasEffectivePromotion?: boolean;
  netAfterGatewayEstimate: string | null;
  feeAbsorbedEstimate: string | null;
  differenceVsPix: string;
  settlementDays: number | null;
  feeSource: string;
  feeEffectiveUntil: string | null;
};

function BillingPricingSimulator() {
  const [plan, setPlan] = useState('pocket');
  const [cycle, setCycle] = useState('monthly');
  const [method, setMethod] = useState('pix');
  const [quote, setQuote] = useState<PricingSimulation | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const founder = plan === 'founders';
  const annual = !founder && cycle === 'annual';
  const canInstall = annual && method === 'credit_card';
  const money = (value: string | null) => value === null ? 'A confirmar' : formatCurrency(Number(value));

  const simulate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const params = new URLSearchParams();
    new FormData(event.currentTarget).forEach((value, key) => params.set(key, String(value)));
    if (founder) params.set('cycle', 'monthly');
    setBusy(true);
    setQuote(null);
    setError('');
    try {
      const response = await superAdminFetch('/api/super-admin/billing/pricing-simulation?' + params);
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Confira os parâmetros da simulação.');
      setQuote(result);
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const field = 'min-h-10 rounded-md border border-koma-border bg-koma-page px-2';
  return (
    <details className="rounded-lg border border-koma-border p-3">
      <summary className="cursor-pointer font-semibold">Simular preços e tarifas</summary>
      <form onSubmit={simulate} className="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div className="grid gap-1"><label htmlFor="billing-simulator-plan">Plano</label><select id="billing-simulator-plan" name="plan" value={plan} onChange={e => setPlan(e.target.value)} className={field}>
          <option value="pocket">Pocket</option><option value="pro">Pro</option>
          <option value="premium">Premium</option><option value="founders">Founders histórico</option>
        </select></div>
        <div className="grid gap-1"><label htmlFor="billing-simulator-cycle">Ciclo</label><select id="billing-simulator-cycle" name="cycle" value={founder ? 'monthly' : cycle} disabled={founder} onChange={e => setCycle(e.target.value)} className={field}>
          <option value="monthly">Mensal</option><option value="annual">Anual</option>
        </select></div>
        <div className="grid gap-1"><label htmlFor="billing-simulator-method">Modalidade</label><select id="billing-simulator-method" name="method" value={method} onChange={e => setMethod(e.target.value)} className={field}>
          <option value="pix">Pix</option><option value="boleto">Boleto</option><option value="credit_card">Cartão</option>
        </select></div>
        <div className="grid gap-1"><label htmlFor="billing-simulator-fee_period">Custo do provedor</label><select id="billing-simulator-fee_period" name="fee_period" className={field}>
          <option value="standard">Tarifa padrão</option><option value="promotional">Comparar com tarifa vigente</option>
        </select></div>
        <label className="grid gap-1">Parcelas<input name="installments" key={String(canInstall)} type="number" min="1" max="12" defaultValue="1" disabled={!canInstall} className={field} /></label>
        <label className="grid gap-1">Desconto adicional (%)<input name="discount" type="number" min="0" max="100" step="0.01" defaultValue="0" disabled={founder} className={field} /></label>
        <label className="grid gap-1">Tarifa absorvida (%)<input name="absorption" type="number" min="0" max="100" step="0.01" defaultValue="100" disabled={founder || method === 'pix'} className={field} /></label>
        <button type="submit" disabled={busy} className="min-h-10 self-end rounded-md border border-koma-border px-3 font-semibold">
          {busy ? 'Calculando…' : 'Simular'}
        </button>
      </form>
      <p className="mt-2 text-xs text-koma-muted">Simulação sem cobrança. O catálogo vigente não oferece adicionais avulsos para compra.</p>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      {quote && <div role="status" className="mt-3 space-y-1 text-sm">
        <p><strong>Cliente paga {money(quote.total)}</strong> · Diferença sobre Pix {money(quote.differenceVsPix)}</p>
        <p>Parcelas {quote.installments.map(money).join(' + ')}</p>
        <p>Tarifa estimada {money(quote.gatewayFeeEstimate)} · Absorvida pelo KÔMA {money(quote.feeAbsorbedEstimate)} · Líquido estimado {money(quote.netAfterGatewayEstimate)}</p>
        {quote.hasEffectivePromotion && <p>Tarifa promocional {money(quote.effectiveGatewayFeeEstimate ?? null)} · Líquido com promoção {money(quote.effectiveNetAfterGatewayEstimate ?? null)}</p>}
        <p className="text-xs text-koma-muted">{quote.feeSource}{quote.feeEffectiveUntil ? ' · Promoção até ' + quote.feeEffectiveUntil : ''}{quote.settlementDays !== null ? ' · Recebimento de referência em ' + quote.settlementDays + ' dia(s)' : ''}</p>
      </div>}
    </details>
  );
}

export function SuperAdminAsaasBillingPanel({ tenants = [] }: { tenants?: Tenant[] }) {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookEventRow[]>([]);
  const [includeTest, setIncludeTest] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [manualModal, setManualModal] = useState<{ restaurantId: string; invoiceId: string; amount: string } | null>(null);
  const [managedTenant, setManagedTenant] = useState<{ restaurantId: string; restaurantName?: string } | null>(null);
  const [lookupId, setLookupId] = useState('');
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
      const ovData = await ovRes.json().catch(() => null);
      if (ovData && typeof ovData === 'object' && ovData.asaas && Array.isArray(ovData.tenants)) {
        setOverview(ovData);
      } else {
        setOverview(null);
      }
      if (whRes.ok) {
        const whBody = await whRes.json().catch(() => null);
        setWebhooks(Array.isArray(whBody?.events) ? whBody.events : []);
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
      <BillingPricingSimulator />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-koma-foreground">Assinaturas, Cobranças e Webhooks</h2>
          <p className="text-xs text-koma-muted">
            Estado operacional das assinaturas SaaS, inadimplência, bruto/taxas/líquido e eventos de gateway.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <form
            onSubmit={e => {
              e.preventDefault();
              const clean = lookupId.trim();
              if (/^\d+$/.test(clean)) {
                setManagedTenant({ restaurantId: clean });
              }
            }}
            className="flex items-center gap-1.5"
          >
            <input
              type="text"
              inputMode="numeric"
              value={lookupId}
              onChange={e => setLookupId(e.target.value)}
              placeholder="Abrir ID #"
              aria-label="Abrir gerenciador por ID do restaurante"
              className="min-h-10 w-28 rounded-lg border border-koma-border bg-koma-page px-2.5 text-xs"
            />
            <button
              type="submit"
              disabled={!/^\d+$/.test(lookupId.trim())}
              className="min-h-10 rounded-lg border border-koma-border bg-koma-page px-3 text-xs font-semibold hover:bg-koma-raised cursor-pointer disabled:opacity-50"
            >
              Gerenciar assinatura
            </button>
          </form>
          <button
            type="button"
            disabled={busy}
            onClick={() => void load()}
            className="min-h-10 inline-flex items-center gap-1.5 rounded-lg border border-koma-border bg-koma-page px-3 text-xs font-semibold cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
            Atualizar assinaturas
          </button>
          {tenants.some(t => (t.accountType || 'real') !== 'real') && (
            <button
              type="button"
              onClick={() => setIncludeTest(prev => !prev)}
              aria-pressed={includeTest}
              className="min-h-10 rounded-lg border border-koma-border bg-koma-page px-3 text-xs font-semibold cursor-pointer"
            >
              {includeTest ? 'Incluindo testes' : 'Somente reais'}
            </button>
          )}
        </div>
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
                {overview.asaas.enabled ? 'Habilitado' : 'Desabilitado'} · API {overview.asaas.apiKeyConfigured ? 'OK' : 'Pendente'} · Webhook {overview.asaas.webhookTokenConfigured ? 'OK' : 'Pendente'}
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
                {overview.tenants
                  .filter(row => {
                    if (includeTest || tenants.length === 0) return true;
                    const match = tenants.find(t => String(t.id) === String(row.restaurantId));
                    return !match || (match.accountType || 'real') === 'real';
                  })
                  .map(row => {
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
                          <span className="block text-koma-muted">
                            Carência: {new Date(row.graceUntil).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}
                          </span>
                        )}
                        <span className="block text-[11px] text-koma-muted mt-0.5">
                          {row.delinquencyBlockEnabled === false
                            ? 'Somente aviso (sem bloqueio)'
                            : row.delinquencyBlockAfterAt
                              ? `Bloquear após ${new Date(row.delinquencyBlockAfterAt).toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' })}`
                              : 'Bloqueio auto ativo'}
                        </span>
                      </td>
                      <td className="p-2.5">
                        {inv ? (
                          <div>
                            <span className="font-semibold">{inv.commercialPeriod || inv.period} · {inv.status}{inv.commercialPeriod && ` (chave interna ${inv.period})`}</span>
                            <div className="text-koma-muted">
                              Bruto {formatCurrency(Number(inv.grossAmount))}
                              {inv.providerFeeAmount ? ` · Taxa ${formatCurrency(Number(inv.providerFeeAmount))}` : ''}
                              {inv.netAmount ? ` · Líq. ${formatCurrency(Number(inv.netAmount))}` : ''}
                            </div>
                          </div>
                        ) : 'Sem fatura'}
                      </td>
                      <td className="p-2.5 space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setManagedTenant({ restaurantId: row.restaurantId, restaurantName: row.restaurantName })}
                          className="inline-flex items-center gap-1 rounded border border-koma-border px-2 py-1 hover:bg-koma-raised cursor-pointer"
                        >
                          <SlidersHorizontal className="h-3 w-3" />
                          Gerenciar assinatura
                        </button>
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

      {managedTenant && (
        <SuperAdminSubscriptionManagerModal
          restaurantId={managedTenant.restaurantId}
          restaurantName={managedTenant.restaurantName}
          onClose={() => setManagedTenant(null)}
          onUpdated={() => void load()}
        />
      )}
    </section>
  );
}
