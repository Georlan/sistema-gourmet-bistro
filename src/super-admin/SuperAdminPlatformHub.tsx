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
    <div className="space-y-5" data-testid="superadmin-platform-hub">
      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold text-koma-foreground">Plataforma e segurança</h2>
            <p className="mt-1 text-xs text-koma-muted">
              Saúde técnica, integrações, operadores RBAC, auditoria e notificações operacionais sanitizadas.
            </p>
          </div>
          <div className="sa-subtabs">
            {views.map((item) => {
              const Icon = item.icon;
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onChangeView(item.id)}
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
                  {item.label}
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
