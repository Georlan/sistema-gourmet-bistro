import React from "react";
import { AlertOctagon, Cpu } from "lucide-react";
import { SuperAdminDevicesTab, type ManagedDeviceRecord } from "./SuperAdminDevicesTab";
import { SuperAdminIncidentCenterTab } from "./SuperAdminIncidentCenterTab";
import type { Tenant } from "./superAdminTypes";

export type OperationsHubView = "devices" | "incidents";

interface SuperAdminOperationsHubProps {
  tenants: Tenant[];
  globalSearch: string;
  activeView: OperationsHubView;
  onChangeView: (view: OperationsHubView) => void;
  preloadedDevices?: { items: ManagedDeviceRecord[]; status: "loading" | "ready" | "error" };
}

export function SuperAdminOperationsHub({
  tenants,
  globalSearch,
  activeView,
  onChangeView,
  preloadedDevices,
}: SuperAdminOperationsHubProps) {
  return (
    <div className="space-y-5" id="superadmin-operations-hub">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-koma-border pb-3">
        <div>
          <h2 className="font-display text-lg font-bold text-koma-foreground">
            Operação & Dispositivos
          </h2>
          <p className="text-xs text-koma-muted">
            Impressoras, maquininhas e atendimento operacional dos restaurantes ativos
          </p>
        </div>

        <div className="inline-flex rounded-xl border border-koma-border bg-koma-card p-1" role="tablist" aria-label="Visões de Operação e Dispositivos">
          <button
            type="button"
            role="tab"
            aria-selected={activeView === "devices"}
            onClick={() => onChangeView("devices")}
            className={`sa-focus-ring inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
              activeView === "devices"
                ? "bg-koma-raised font-bold text-koma-foreground shadow-sm"
                : "text-koma-muted hover:text-koma-foreground"
            }`}
          >
            <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
            Dispositivos
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeView === "incidents"}
            onClick={() => onChangeView("incidents")}
            className={`sa-focus-ring inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors ${
              activeView === "incidents"
                ? "bg-koma-raised font-bold text-koma-foreground shadow-sm"
                : "text-koma-muted hover:text-koma-foreground"
            }`}
          >
            <AlertOctagon className="h-3.5 w-3.5" aria-hidden="true" />
            Suporte & Incidentes
          </button>
        </div>
      </div>

      {activeView === "devices" ? (
        <SuperAdminDevicesTab tenants={tenants} globalSearch={globalSearch} preloadedDevices={preloadedDevices} />
      ) : (
        <SuperAdminIncidentCenterTab tenants={tenants} globalSearch={globalSearch} />
      )}
    </div>
  );
}
