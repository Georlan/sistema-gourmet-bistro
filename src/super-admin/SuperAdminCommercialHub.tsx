import React, { useState } from "react";
import { CalendarClock, ClipboardCheck, ContactRound, FileSignature, Rocket } from "lucide-react";
import { SuperAdminContractsTab, type ContractInboxItem } from "./SuperAdminContractsTab";
import { SuperAdminLeadsTab } from "./SuperAdminLeadsTab";
import { SuperAdminSignupsTab } from "./SuperAdminSignupsTab";
import { SuperAdminTrialsTab } from "./SuperAdminTrialsTab";
import type { Tenant } from "./superAdminTypes";

export type CommercialView = "leads" | "signups" | "contracts" | "trials";

interface SuperAdminCommercialHubProps {
  tenants: Tenant[];
  refreshTenants: () => void;
  globalSearch: string;
  contracts: ContractInboxItem[];
  contractsAvailable: boolean;
  isLoadingContracts: boolean;
  pendingContractsCount: number;
  refreshContracts: () => Promise<void>;
  initialView?: CommercialView;
}

export function SuperAdminCommercialHub({
  tenants,
  refreshTenants,
  globalSearch,
  contracts,
  contractsAvailable,
  isLoadingContracts,
  pendingContractsCount,
  refreshContracts,
  initialView = "leads",
}: SuperAdminCommercialHubProps) {
  const [view, setView] = useState<CommercialView>(initialView);

  const views = [
    { id: "leads" as const, label: "Leads", icon: ContactRound, badge: 0 },
    { id: "signups" as const, label: "Inscrições & Diagnóstico SaaS", icon: Rocket, badge: 0 },
    { id: "contracts" as const, label: "Contratações", icon: FileSignature, badge: pendingContractsCount },
    { id: "trials" as const, label: "Períodos grátis (Trials)", icon: CalendarClock, badge: 0 },
  ];

  return (
    <div className="space-y-5" data-testid="superadmin-commercial-hub">
      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <h2 className="font-display flex items-center gap-2 text-lg font-bold text-koma-foreground">
              <ClipboardCheck className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
              Comercial e implantação
            </h2>
            <p className="mt-1 text-xs text-koma-muted">
              Captação de leads, inscrições, diagnóstico SaaS Asaas, aceite contratual e liberação de trials.
            </p>
          </div>

          <div className="sa-subtabs">
            {views.map(item => {
              const Icon = item.icon;
              const active = view === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setView(item.id)}
                  aria-pressed={active}
                  className={`sa-focus-ring inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                    active
                      ? ""
                      : "border-koma-border bg-koma-page text-koma-secondary hover:border-koma-border-strong hover:text-koma-foreground"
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
                  <span>{item.label}</span>
                  {item.badge > 0 && (
                    <span className="sa-tabular rounded-full border border-koma-warning-border bg-koma-warning-bg px-1.5 py-0.5 text-[10px] text-koma-warning-text">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {view === "leads" && <SuperAdminLeadsTab />}
      {view === "signups" && <SuperAdminSignupsTab globalSearch={globalSearch} />}
      {view === "contracts" && (
        <SuperAdminContractsTab
          items={contracts}
          isLoading={isLoadingContracts}
          available={contractsAvailable}
          globalSearch={globalSearch}
          refreshContracts={refreshContracts}
        />
      )}
      {view === "trials" && (
        <SuperAdminTrialsTab
          tenants={tenants}
          globalSearch={globalSearch}
          refreshTenants={refreshTenants}
        />
      )}
    </div>
  );
}

export default SuperAdminCommercialHub;
