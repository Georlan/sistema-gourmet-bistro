import React, { useState } from "react";
import { SuperAdminFinance } from "./SuperAdminFinance";
import { SuperAdminAsaasBillingPanel } from "./SuperAdminAsaasBillingPanel";
import { SuperAdminFoundersPanel } from "./SuperAdminFoundersPanel";
import { SuperAdminPaymentsTab } from "./SuperAdminPaymentsTab";
import {
  Building2,
  CreditCard,
  ReceiptText,
  Store,
} from "lucide-react";
import type { Tenant } from "./superAdminTypes";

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
          <SuperAdminAsaasBillingPanel tenants={tenants} />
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
    </div>
  );
}

export default SuperAdminBillingTab;
