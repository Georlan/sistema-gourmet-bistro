import React from "react";
import { ArrowLeft, ClipboardList, ReceiptText, Store } from "lucide-react";
import { SuperAdminAccessTab } from "./SuperAdminAccessTab";
import { SuperAdminBillingTab } from "./SuperAdminBillingTab";
import {
  SuperAdminContractsTab,
  type ContractInboxItem,
} from "./SuperAdminContractsTab";
import { SuperAdminPaymentsTab } from "./SuperAdminPaymentsTab";
import { SuperAdminSignupsTab } from "./SuperAdminSignupsTab";
import { SuperAdminTenantsTab } from "./SuperAdminTenantsTab";
import type { OperationalAttention } from "./operationalAttention";
import { SuperAdminTrialsTab } from "./SuperAdminTrialsTab";
import type { Tenant } from "./superAdminTypes";

export type ClientsView =
  | "new"
  | "restaurants"
  | "trials"
  | "access"
  | "payments"
  | "billing";

export type NewClientsView = "signups" | "contracts";

interface SuperAdminClientsHubProps {
  tenants: Tenant[];
  tenantsAvailable: boolean;
  isLoadingTenants: boolean;
  refreshTenants: () => void;
  globalSearch: string;
  contracts: ContractInboxItem[];
  contractsAvailable: boolean;
  isLoadingContracts: boolean;
  pendingContractsCount: number;
  refreshContracts: () => Promise<void>;
  activeView: ClientsView;
  onChangeView: (view: ClientsView) => void;
  activeNewClientsView: NewClientsView;
  onChangeNewClientsView: (view: NewClientsView) => void;
  initialSelectedTenantId?: string | null;
  onSelectTenantHandled?: () => void;
  hideHubHeader?: boolean;
  preloadedAttention?: { items: OperationalAttention[]; checkedAt: string | null; status: "loading" | "ready" | "error" };
}

const clientViews = [
  { id: "new" as const, label: "Novos clientes", icon: ClipboardList },
  { id: "restaurants" as const, label: "Restaurantes", icon: Store },
  { id: "billing" as const, label: "Financeiro KÔMA", icon: ReceiptText },
];

export function SuperAdminClientsHub({
  tenants,
  tenantsAvailable,
  isLoadingTenants,
  refreshTenants,
  globalSearch,
  contracts,
  contractsAvailable,
  isLoadingContracts,
  pendingContractsCount,
  refreshContracts,
  activeView,
  onChangeView,
  activeNewClientsView,
  onChangeNewClientsView,
  initialSelectedTenantId = null,
  onSelectTenantHandled,
  hideHubHeader = false,
  preloadedAttention,
}: SuperAdminClientsHubProps) {
  const isRestaurantContext = activeView !== "new";

  return (
    <div className="space-y-5">
      {!hideHubHeader && (
      <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold text-koma-foreground">Clientes</h2>
            <p className="mt-1 text-xs text-koma-muted">
              Cadastro rápido, gestão de restaurantes, módulos, prazos e financeiro KÔMA no mesmo fluxo.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            {clientViews.map(item => {
              const Icon = item.icon;
              const selected = item.id === "new"
                ? activeView === "new"
                : item.id === "restaurants"
                  ? isRestaurantContext && activeView !== "billing"
                  : activeView === item.id;

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangeView(item.id)}
                  aria-pressed={selected}
                  className={`sa-focus-ring inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                    selected
                      ? ""
                      : "border-koma-border bg-koma-page text-koma-secondary hover:border-koma-border-strong hover:text-koma-foreground"
                  }`}
                  style={
                    selected
                      ? {
                          backgroundColor: "var(--koma-accent-soft)",
                          borderColor: "var(--koma-accent-border)",
                          color: "var(--koma-accent-text)",
                        }
                      : undefined
                  }
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  <span>{item.label}</span>
                  {item.id === "new" && pendingContractsCount > 0 && (
                    <span className="sa-tabular rounded-full border border-koma-warning-border bg-koma-warning-bg px-1.5 py-0.5 text-[10px] text-koma-warning-text">
                      {pendingContractsCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {isRestaurantContext && activeView !== "restaurants" && (
          <div className="mt-4 border-t border-koma-border pt-4">
            <button
              type="button"
              onClick={() => onChangeView("restaurants")}
              className="sa-btn-secondary min-h-10 px-3 py-1.5 text-xs"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Voltar para restaurantes
            </button>
          </div>
        )}
      </div>
      )}

      {hideHubHeader && isRestaurantContext && activeView !== "restaurants" && (
        <div>
          <button
            type="button"
            onClick={() => onChangeView("restaurants")}
            className="sa-btn-secondary min-h-10 px-3 py-1.5 text-xs"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Voltar para restaurantes
          </button>
        </div>
      )}

      {activeView === "new" && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2 rounded-2xl border border-koma-border bg-koma-card p-2">
            <button
              type="button"
              onClick={() => onChangeNewClientsView("signups")}
              aria-pressed={activeNewClientsView === "signups"}
              className={`min-h-11 rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
                activeNewClientsView === "signups"
                  ? "sa-btn-primary"
                  : "text-koma-muted hover:bg-koma-raised hover:text-koma-foreground"
              }`}
            >
              Inscrições
            </button>
            <button
              type="button"
              onClick={() => onChangeNewClientsView("contracts")}
              aria-pressed={activeNewClientsView === "contracts"}
              className={`min-h-11 rounded-xl px-4 py-2 text-xs font-bold transition-colors ${
                activeNewClientsView === "contracts"
                  ? "sa-btn-primary"
                  : "text-koma-muted hover:bg-koma-raised hover:text-koma-foreground"
              }`}
            >
              Contratações
              {pendingContractsCount > 0 ? ` (${pendingContractsCount})` : ""}
            </button>
          </div>

          {activeNewClientsView === "signups" ? (
            <SuperAdminSignupsTab globalSearch={globalSearch} />
          ) : (
            <SuperAdminContractsTab
              items={contracts}
              isLoading={isLoadingContracts}
              available={contractsAvailable}
              globalSearch={globalSearch}
              refreshContracts={refreshContracts}
            />
          )}
        </div>
      )}

      {activeView === "restaurants" && (
        <SuperAdminTenantsTab
          tenants={tenants}
          tenantsAvailable={tenantsAvailable}
          isLoading={isLoadingTenants}
          refreshTenants={refreshTenants}
          globalSearch={globalSearch}
          contracts={contracts}
          contractsAvailable={contractsAvailable}
          onOpenTeamControls={() => onChangeView("access")}
          onOpenCatalogAssistance={() => {
            onChangeNewClientsView("signups");
            onChangeView("new");
          }}
          onOpenContracts={() => {
            onChangeNewClientsView("contracts");
            onChangeView("new");
          }}
          initialSelectedTenantId={initialSelectedTenantId}
          onSelectTenantHandled={onSelectTenantHandled}
          preloadedAttention={preloadedAttention}
        />
      )}

      {activeView === "trials" && (
        <SuperAdminTrialsTab
          tenants={tenants}
          globalSearch={globalSearch}
          refreshTenants={refreshTenants}
        />
      )}

      {activeView === "access" && <SuperAdminAccessTab globalSearch={globalSearch} />}

      {activeView === "payments" && (
        <SuperAdminPaymentsTab tenants={tenants} tenantsAvailable={tenantsAvailable} />
      )}

      {activeView === "billing" && (
        <SuperAdminBillingTab tenants={tenants} tenantsAvailable={tenantsAvailable} />
      )}
    </div>
  );
}

export default SuperAdminClientsHub;
