import React from "react";
import { BarChart3, Settings, Wrench } from "lucide-react";
import { SuperAdminPlatformHub, type PlatformView } from "./SuperAdminPlatformHub";
import { SuperAdminReportsTab } from "./SuperAdminReportsTab";
import type { Tenant } from "./superAdminTypes";

export type MoreHubView = "platform" | "reports" | "diagnostics";

interface SuperAdminMoreHubProps {
  tenants: Tenant[];
  activeView: MoreHubView;
  onChangeView: (view: MoreHubView) => void;
  platformView: PlatformView;
  onChangePlatformView: (view: PlatformView) => void;
  runtimeHealth: {
    status: "ok" | "unavailable";
    commit?: string | null;
    version?: string;
  } | null;
  runtimeEnvironment: string | null;
  frontendBuildSha: string;
}

export function SuperAdminMoreHub({
  tenants,
  activeView,
  onChangeView,
  platformView,
  onChangePlatformView,
  runtimeHealth,
  runtimeEnvironment,
  frontendBuildSha,
}: SuperAdminMoreHubProps) {
  const tabs: Array<{ id: MoreHubView; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: "platform", label: "Plataforma & Operadores", icon: Settings },
    { id: "reports", label: "Relatórios & CSV", icon: BarChart3 },
    { id: "diagnostics", label: "Diagnóstico técnico", icon: Wrench },
  ];

  return (
    <div className="space-y-5" id="superadmin-more-hub">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-koma-border pb-3">
        <div>
          <h2 className="font-display text-lg font-bold text-koma-foreground">
            Configurações & Sistema
          </h2>
          <p className="text-xs text-koma-muted">
            Equipe KÔMA (RBAC), relatórios gerenciais, integrações, auditoria e diagnóstico técnico
          </p>
        </div>

        <div className="flex flex-wrap gap-1 rounded-xl border border-koma-border bg-koma-card p-1" role="tablist" aria-label="Áreas de Configurações">
          {tabs.map(tab => {
            const Icon = tab.icon;
            const isSelected = activeView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => onChangeView(tab.id)}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
                  isSelected
                    ? "bg-koma-raised font-bold text-koma-foreground shadow-sm"
                    : "text-koma-muted hover:text-koma-foreground"
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {activeView === "platform" && (
        <SuperAdminPlatformHub
          activeView={platformView}
          onChangeView={onChangePlatformView}
        />
      )}

      {activeView === "reports" && (
        <SuperAdminReportsTab tenants={tenants} />
      )}

      {activeView === "diagnostics" && (
        <section className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5" data-testid="technical-diagnostics-panel">
          <div>
            <h3 className="font-display text-base font-bold text-koma-foreground">
              Diagnóstico técnico do ambiente
            </h3>
            <p className="mt-1 text-xs text-koma-muted">
              Versões publicadas, ambiente ativo e atalhos técnicos (recolhidos fora do fluxo diário).
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-koma-border bg-koma-raised p-3.5">
              <span className="text-[11px] font-medium text-koma-muted">Backend (API)</span>
              <p className="mt-1 font-mono text-xs font-bold text-koma-foreground" data-testid="diag-backend-commit">
                {runtimeHealth?.commit || "não informado"}
              </p>
              <p className="mt-0.5 text-[11px] text-koma-subtle">
                Status: {runtimeHealth?.status === "ok" ? "Online" : "Não verificado"}
              </p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-raised p-3.5">
              <span className="text-[11px] font-medium text-koma-muted">Frontend (Pages)</span>
              <p className="mt-1 font-mono text-xs font-bold text-koma-foreground" data-testid="diag-frontend-commit">
                {frontendBuildSha}
              </p>
              <p className="mt-0.5 text-[11px] text-koma-subtle">
                Versão: {runtimeHealth?.version || "não informada"}
              </p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-raised p-3.5">
              <span className="text-[11px] font-medium text-koma-muted">Ambiente</span>
              <p className="mt-1 font-mono text-xs font-bold text-koma-foreground" data-testid="diag-environment">
                {runtimeEnvironment || "não verificado"}
              </p>
              <p className="mt-0.5 text-[11px] text-koma-subtle">
                Dados técnicos completos em Plataforma & Operadores
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                onChangePlatformView("health");
                onChangeView("platform");
              }}
              className="sa-btn-secondary text-xs"
            >
              Saúde do sistema e alertas técnicos
            </button>
            <button
              type="button"
              onClick={() => {
                onChangePlatformView("audit");
                onChangeView("platform");
              }}
              className="sa-btn-secondary text-xs"
            >
              Auditoria e logs
            </button>
            <button
              type="button"
              onClick={() => {
                onChangePlatformView("integrations");
                onChangeView("platform");
              }}
              className="sa-btn-secondary text-xs"
            >
              Integrações e WhatsApp
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
