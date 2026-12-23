import React from "react";
import { Activity, History, KeyRound, Settings, Shield, ShieldCheck } from "lucide-react";
import { SuperAdminAuditTab } from "./SuperAdminAuditTab";
import { SuperAdminIntegrationRegistry } from "./SuperAdminIntegrationRegistry";
import { SuperAdminLgpdTab } from "./SuperAdminLgpdTab";
import { SuperAdminOperationsTab } from "./SuperAdminOperationsTab";
import { SuperAdminOperatorsTab } from "./SuperAdminOperatorsTab";
import { SuperAdminSettingsTab } from "./SuperAdminSettingsTab";

export type PlatformView = "health" | "integrations" | "operators" | "audit" | "lgpd" | "settings";

interface SuperAdminPlatformHubProps {
  activeView: PlatformView;
  onChangeView: (view: PlatformView) => void;
}

const views = [
  { id: "health" as const, label: "Saúde", icon: Activity },
  { id: "integrations" as const, label: "Integrações", icon: Settings },
  { id: "operators" as const, label: "Operadores & RBAC", icon: Shield },
  { id: "audit" as const, label: "Auditoria", icon: History },
  { id: "lgpd" as const, label: "LGPD & Privacidade", icon: ShieldCheck },
  { id: "settings" as const, label: "Configurações", icon: KeyRound },
];

export function SuperAdminPlatformHub({
  activeView,
  onChangeView,
}: SuperAdminPlatformHubProps) {
  return (
    <div className="space-y-4" data-testid="superadmin-platform-hub">
      <div className="rounded-2xl border border-koma-border bg-koma-panel p-3 sm:p-4">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="min-w-0">
            <h2 className="font-display text-base font-bold text-koma-foreground">Plataforma e segurança</h2>
            <p className="mt-0.5 text-xs text-koma-muted">
              Escolha um foco abaixo para inspecionar saúde, integrações, RBAC, auditoria ou LGPD.
            </p>
          </div>
          <div className="sa-subtabs" role="group" aria-label="Visões de Plataforma e segurança">
            {views.map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangeView(item.id)}
                  aria-pressed={active}
                  className={`sa-focus-ring inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition-colors ${
                    active
                      ? ""
                      : "border-koma-border bg-koma-card text-koma-secondary hover:border-koma-border-strong hover:text-koma-foreground"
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
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {activeView === "health" && <SuperAdminOperationsTab />}
      {activeView === "integrations" && <SuperAdminIntegrationRegistry />}
      {activeView === "operators" && <SuperAdminOperatorsTab />}
      {activeView === "audit" && <SuperAdminAuditTab />}
      {activeView === "lgpd" && <SuperAdminLgpdTab />}
      {activeView === "settings" && <SuperAdminSettingsTab />}
    </div>
  );
}

export default SuperAdminPlatformHub;
