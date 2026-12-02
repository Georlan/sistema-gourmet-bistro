import React from "react";
import { CheckCircle2, CreditCard, HelpCircle, Layers, XCircle } from "lucide-react";
import type { Tenant } from "./superAdminTypes";
import { SUBSCRIPTION_PLANS, formatPercentage } from "../config/subscriptionPlans";

interface SuperAdminPaymentsTabProps {
  tenants: Tenant[];
  tenantsAvailable: boolean;
}

function paymentStatusLabel(status?: string | null) {
  if (status === "connected") return "Conectado";
  if (status === "disconnected") return "Desconectado";
  if (status === "pending") return "Pendente";
  return "Não informado";
}

export function SuperAdminPaymentsTab({
  tenants,
  tenantsAvailable,
}: SuperAdminPaymentsTabProps) {
  const connected = tenantsAvailable
    ? tenants.filter(tenant => tenant.onlinePaymentStatus === "connected").length
    : null;
  const disconnected = tenantsAvailable
    ? tenants.filter(tenant => tenant.onlinePaymentStatus === "disconnected").length
    : null;
  const withoutConfirmedStatus = tenantsAvailable
    ? tenants.length - (connected ?? 0) - (disconnected ?? 0)
    : null;

  return (
    <div className="space-y-6">
      <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5">
        <div>
          <h2 className="font-display flex items-center gap-2 text-lg font-bold text-koma-foreground">
            <CreditCard className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
            Pagamentos online dos restaurantes
          </h2>
          <p className="mt-0.5 text-xs text-koma-muted">
            Cobertura de conexão Mercado Pago / PagBank / Pix informada pela API de restaurantes (somente diagnóstico).
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 border-t border-koma-border pt-3 text-xs md:grid-cols-3">
          <div className="space-y-2 rounded-xl border border-koma-border bg-koma-page p-4">
            <CheckCircle2 className="h-4 w-4 text-koma-success-text" aria-hidden="true" />
            <p className="text-koma-muted">Conectados</p>
            <p className="sa-tabular font-display text-xl font-bold text-koma-foreground">{connected ?? "—"}</p>
          </div>
          <div className="space-y-2 rounded-xl border border-koma-border bg-koma-page p-4">
            <XCircle className="h-4 w-4 text-koma-warning-text" aria-hidden="true" />
            <p className="text-koma-muted">Desconectados</p>
            <p className="sa-tabular font-display text-xl font-bold text-koma-foreground">{disconnected ?? "—"}</p>
          </div>
          <div className="space-y-2 rounded-xl border border-koma-border bg-koma-page p-4">
            <HelpCircle className="h-4 w-4 text-koma-subtle" aria-hidden="true" />
            <p className="text-koma-muted">Sem status confirmado</p>
            <p className="sa-tabular font-display text-xl font-bold text-koma-foreground">{withoutConfirmedStatus ?? "—"}</p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5 lg:col-span-2">
          <div>
            <h3 className="text-base font-bold text-koma-foreground">Conexão por restaurante</h3>
            <p className="mt-0.5 text-xs text-koma-muted">Esta tela não infere transações, webhooks ou valores recebidos.</p>
          </div>
          <div className="sa-table-region">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-koma-border font-medium text-koma-muted">
                  <th className="px-3 py-2.5">Restaurante</th>
                  <th className="px-3 py-2.5">Plano</th>
                  <th className="px-3 py-2.5">Mercado Pago</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-koma-border-subtle">
                {!tenantsAvailable ? (
                  <tr><td colSpan={3} className="py-10 text-center text-koma-muted">Fonte de restaurantes indisponível.</td></tr>
                ) : tenants.length === 0 ? (
                  <tr><td colSpan={3} className="py-10 text-center text-koma-muted">Nenhum restaurante retornado.</td></tr>
                ) : tenants.map(tenant => (
                  <tr key={tenant.id}>
                    <td className="px-3 py-3 font-semibold text-koma-foreground">{tenant.name}</td>
                    <td className="px-3 py-3 text-koma-secondary">{tenant.plan || "Não informado"}</td>
                    <td className="px-3 py-3 text-koma-secondary">{paymentStatusLabel(tenant.onlinePaymentStatus)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5">
          <h3 className="flex items-center gap-2 text-sm font-bold text-koma-foreground">
            <Layers className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
            Catálogo vigente
          </h3>
          <p className="text-[11px] leading-relaxed text-koma-muted">
            A taxa KÔMA incide somente em pedido online pago. A tabela abaixo é a oferta vigente para novos aceites. A taxa efetiva de cada restaurante vem do contrato vinculado. Tarifas do provedor são separadas.
          </p>
          <div className="space-y-2">
            {SUBSCRIPTION_PLANS.map(plan => (
              <div key={plan.id} className="flex items-center justify-between rounded-xl border border-koma-border bg-koma-page px-3 py-2 text-xs">
                <span className="text-koma-secondary">{plan.name}</span>
                <span className="sa-tabular font-mono text-koma-foreground">{formatPercentage(plan.splitFeeRate)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default SuperAdminPaymentsTab;
