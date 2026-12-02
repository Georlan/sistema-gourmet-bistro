import React, { useState } from "react";
import { SuperAdminFinance } from "./SuperAdminFinance";
import { SuperAdminAsaasBillingPanel } from "./SuperAdminAsaasBillingPanel";
import { SuperAdminFoundersPanel } from "./SuperAdminFoundersPanel";
import { SuperAdminPaymentsTab } from "./SuperAdminPaymentsTab";
import { CommercialModulesCatalog } from "../components/assinatura/CommercialModulesCatalog";
import {
  Building2,
  CreditCard,
  ReceiptText,
  CheckCircle2,
  Store,
  Tag,
} from "lucide-react";
import type { Tenant } from "./superAdminTypes";
import {
  SUBSCRIPTION_PLANS,
  ANNUAL_DISCOUNT_RATE,
  formatCurrency,
  formatPercentage,
  getSubscriptionPricing,
} from "../config/subscriptionPlans";

interface SuperAdminBillingTabProps {
  tenants: Tenant[];
  tenantsAvailable?: boolean;
}

type FinanceSubTab = "company" | "subscriptions" | "restaurants";

export function SuperAdminBillingTab({
  tenants,
  tenantsAvailable = false,
}: SuperAdminBillingTabProps) {
  const [subTab, setSubTab] = useState<FinanceSubTab>("subscriptions");

  const tabs = [
    { id: "subscriptions" as const, label: "Cobranças & Assinaturas", icon: CreditCard },
    { id: "company" as const, label: "Caixa KÔMA", icon: Building2 },
    { id: "restaurants" as const, label: "Pagamentos dos Restaurantes", icon: Store },
  ];

  return (
    <div className="space-y-6" data-testid="superadmin-finance-hub">
      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <h2 className="font-display flex items-center gap-2 text-lg font-bold text-koma-foreground">
              <ReceiptText className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
              Financeiro KÔMA
            </h2>
            <p className="mt-1 text-xs text-koma-muted">
              Separação explícita entre receita/custos da empresa KÔMA, cobrança de assinaturas SaaS e pagamentos dos consumidores aos lojistas.
            </p>
          </div>

          <div className="sa-subtabs">
            {tabs.map(item => {
              const Icon = item.icon;
              const active = subTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSubTab(item.id)}
                  aria-pressed={active}
                  className={`sa-focus-ring inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                    active ? "" : "border-koma-border bg-koma-page text-koma-secondary hover:border-koma-border-strong hover:text-koma-foreground"
                  }`}
                  style={
                    active
                      ? {
                          backgroundColor: "var(--koma-accent-soft)",
                          borderColor: "var(--koma-accent-border)",
                          color: "var(--koma-accent-text)",
                        }
                      : undefined
                  }
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {subTab === "company" && <SuperAdminFinance tenants={tenants} />}

      {subTab === "subscriptions" && (
        <div className="space-y-6">
          <SuperAdminAsaasBillingPanel />
          <SuperAdminFoundersPanel tenants={tenants} />
        </div>
      )}

      {subTab === "restaurants" && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-koma-warning-border bg-koma-warning-bg p-4 text-xs text-koma-warning-text">
            <strong>Somente leitura e diagnóstico:</strong> Pagamentos de clientes finais (Mercado Pago, PagBank, Pix direto) pertencem aos restaurantes e nunca entram na receita da empresa KÔMA.
          </div>
          <SuperAdminPaymentsTab tenants={tenants} tenantsAvailable={tenantsAvailable} />
        </div>
      )}

      <details className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <summary className="cursor-pointer text-sm font-bold text-koma-foreground">
          Catálogo e roadmap (referência)
        </summary>
        <div className="mt-4 space-y-6">
          <p className="text-xs text-koma-muted">
            Catálogo vigente para novas contratações: referência mensal do catálogo — não é receita recebida e não representa os contratos dos tenants.
          </p>

          <div className="space-y-4 rounded-xl border border-koma-border bg-koma-page p-5">
            <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
              <div>
                <h3 className="flex items-center gap-2 text-base font-bold text-koma-foreground">
                  <ReceiptText className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
                  Catálogo vigente para novas contratações
                </h3>
                <p className="mt-0.5 text-xs text-koma-muted">
                  Consumido diretamente da fonte oficial ({SUBSCRIPTION_PLANS.length} planos com {formatPercentage(ANNUAL_DISCOUNT_RATE)} de desconto anual)
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
              {SUBSCRIPTION_PLANS.map(plan => {
                const pricing = getSubscriptionPricing(plan.price);
                const tenantCount = tenantsAvailable
                  ? tenants.filter(t => t.plan?.toLowerCase() === plan.id).length
                  : null;

                return (
                  <div
                    key={plan.id}
                    className={`flex flex-col justify-between space-y-4 rounded-xl border p-5 ${
                      plan.recommended
                        ? "border-koma-accent bg-koma-card"
                        : "border-koma-border bg-koma-card"
                    }`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-bold text-koma-foreground">{plan.name}</span>
                        {tenantCount !== null ? (
                          <span className="sa-tabular rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 font-mono text-xs font-semibold text-koma-secondary">
                            {tenantCount} perfil(is)
                          </span>
                        ) : (
                          <span className="font-mono text-[10px] text-koma-subtle">
                            Base isolada
                          </span>
                        )}
                      </div>

                      <div>
                        <div className="flex items-baseline gap-1">
                          <span className="sa-tabular text-2xl font-extrabold text-koma-foreground">
                            {formatCurrency(plan.price)}
                          </span>
                          <span className="text-xs text-koma-muted">/mês</span>
                        </div>
                        <div className="mt-0.5 text-xs font-semibold" style={{ color: "var(--koma-accent-text)" }}>
                          + {formatPercentage(plan.splitFeeRate)} por pedido online pago
                        </div>
                        <div className="mt-1 flex items-center gap-1 text-[11px] text-koma-subtle">
                          <Tag className="h-3 w-3" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
                          Anual: {formatCurrency(pricing.annualTotal)}/ano ({formatCurrency(pricing.annualMonthlyEquivalent)}/mês)
                        </div>
                      </div>

                      <p className="text-xs text-koma-muted">{plan.tagline}</p>
                      <p className="text-[11px] text-koma-subtle">Tarifas do provedor de pagamento são cobradas separadamente.</p>

                      <div className="space-y-2 border-t border-koma-border pt-2">
                        {plan.features.map(f => (
                          <div key={f} className="flex items-start gap-2 text-xs text-koma-secondary">
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-koma-success-text" aria-hidden="true" />
                            <span>{f}</span>
                          </div>
                        ))}
                        {plan.upcomingFeatures.length > 0 && (
                          <div className="space-y-1 border-t border-koma-border pt-2">
                            <span className="text-xs font-semibold text-koma-muted">Em preparação — fora da oferta atual</span>
                            {plan.upcomingFeatures.map(feature => <p key={feature} className="text-xs text-koma-muted">{feature}</p>)}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <CommercialModulesCatalog />
        </div>
      </details>
    </div>
  );
}

export default SuperAdminBillingTab;
