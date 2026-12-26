import React, { useCallback, useEffect, useState } from "react";
import {
  ChevronRight,
  CreditCard,
  ListChecks,
  Plus,
  RefreshCw,
  ShoppingBag,
  Store,
} from "lucide-react";
import { superAdminFetch } from "./superAdminApi";
import { SuperAdminNewTenantModal } from "./SuperAdminNewTenantModal";
import type { Tenant } from "./superAdminTypes";

export type OverviewNavTarget =
  | "incidents"
  | "tenants"
  | "devices"
  | "payments"
  | "billing"
  | "reports"
  | "commercial"
  | "operations"
  | "audit"
  | "settings";

export type ActionQueueItem = {
  id: string;
  category?: string;
  severity: "critical" | "high" | "medium" | "low" | string;
  title: string;
  detail: string;
  tenant_id?: number | string | null;
  target?: OverviewNavTarget | string;
  cta_label?: string;
};

interface SuperAdminOverviewTabProps {
  tenants: Tenant[];
  tenantsAvailable?: boolean;
  isLoadingTenants: boolean;
  refreshTenants: () => void;
  onNavigateToTab: (tab: OverviewNavTarget) => void;
  onSelectTenantDetails?: (tenant: Tenant) => void;
  onToggleStatus: (id: string, currentStatus: "ACTIVE" | "SUSPENDED" | "PENDING") => Promise<boolean>;
  globalSearch: string;
  runtimeHealth?: { status: "ok" | "unavailable"; commit?: string | null; version?: string } | null;
  preloadedQueue?: { items: ActionQueueItem[]; status: "loading" | "ready" | "unavailable" };
  onQueueRefresh?: () => Promise<void> | void;
}

function mapQueueTarget(item: ActionQueueItem): OverviewNavTarget {
  const raw = String(item.target || item.category || "").toLowerCase();
  if (raw.includes("device") || raw.includes("dispositivo")) return "devices";
  if (raw.includes("incident") || raw.includes("support") || raw.includes("print")) return "incidents";
  if (raw.includes("billing") || raw.includes("finance") || raw.includes("cost") || raw.includes("invoice")) return "billing";
  if (raw.includes("signup") || raw.includes("contract") || raw.includes("commercial") || raw.includes("lead")) return "commercial";
  if (raw.includes("report")) return "reports";
  return "tenants";
}

export function SuperAdminOverviewTab({
  tenants,
  tenantsAvailable = false,
  refreshTenants,
  onNavigateToTab,
  onSelectTenantDetails,
  preloadedQueue,
  onQueueRefresh,
}: SuperAdminOverviewTabProps) {
  const [showNewTenantModal, setShowNewTenantModal] = useState(false);
  const [includeTest, setIncludeTest] = useState(false);
  const [localActionQueue, setLocalActionQueue] = useState<ActionQueueItem[]>([]);
  const [localQueueState, setLocalQueueState] = useState<"loading" | "ready" | "unavailable">("loading");

  const usePreloaded = !includeTest && Boolean(preloadedQueue);
  const actionQueue = usePreloaded ? preloadedQueue!.items : localActionQueue;
  const queueState = usePreloaded ? preloadedQueue!.status : localQueueState;

  const loadActionQueue = useCallback(async () => {
    if (!includeTest && onQueueRefresh) {
      await onQueueRefresh();
      return;
    }
    setLocalQueueState("loading");
    try {
      const res = await superAdminFetch(`/api/super-admin/reports/overview-action-queue?include_test=${includeTest ? "true" : "false"}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const items = Array.isArray(body) ? body : Array.isArray(body?.items) ? body.items : null;
      if (!items) throw new Error("Formato inválido");
      setLocalActionQueue(items as ActionQueueItem[]);
      setLocalQueueState("ready");
    } catch {
      setLocalActionQueue([]);
      setLocalQueueState("unavailable");
    }
  }, [includeTest, onQueueRefresh]);

  useEffect(() => {
    if (includeTest || !preloadedQueue) {
      void loadActionQueue();
    }
  }, [includeTest, preloadedQueue, loadActionQueue]);

  const visibleTenants = includeTest
    ? tenants
    : tenants.filter(t => (t.accountType || "real") === "real");
  const testCount = tenantsAvailable
    ? tenants.filter(t => (t.accountType || "real") !== "real").length
    : 0;
  const realCount = tenantsAvailable
    ? tenants.filter(t => (t.accountType || "real") === "real").length
    : null;
  const operatingRealCount = tenantsAvailable
    ? visibleTenants.filter(t => t.operationalStage === "operating" || Number(t.monthlyOrders || 0) > 0 || Boolean(t.lastActivity)).length
    : null;
  const activeCount = tenantsAvailable ? visibleTenants.filter(t => t.status === "ACTIVE").length : null;
  const monthlyOrders = tenantsAvailable && visibleTenants.every(t => t.monthlyOrders != null)
    ? visibleTenants.reduce((sum, tenant) => sum + Number(tenant.monthlyOrders || 0), 0)
    : null;
  const connectedPayments = tenantsAvailable
    ? visibleTenants.filter(tenant => tenant.onlinePaymentStatus === "connected").length
    : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-koma-border bg-koma-panel px-3.5 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setIncludeTest(prev => !prev)}
            aria-pressed={includeTest}
            className={`sa-focus-ring min-h-11 rounded-xl border px-3 text-xs font-bold transition-colors ${
              includeTest
                ? "border-koma-warning-border bg-koma-warning-bg text-koma-warning-text"
                : "border-transparent"
            }`}
            style={
              !includeTest
                ? {
                    backgroundColor: "var(--kc-chrome-selected)",
                    color: "var(--kc-chrome-on-selected)",
                  }
                : undefined
            }
          >
            {includeTest ? `Incluindo testes (${testCount})` : `Somente reais (${testCount} teste ocultos)`}
          </button>

          <button
            type="button"
            onClick={() => void loadActionQueue()}
            disabled={queueState === "loading"}
            className="sa-btn-secondary min-h-11 px-3 text-xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${queueState === "loading" ? "animate-spin" : ""}`} aria-hidden="true" />
            Atualizar fila
          </button>
        </div>

        <button
          type="button"
          onClick={() => setShowNewTenantModal(true)}
          className="sa-btn-primary text-xs"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Novo restaurante
        </button>
      </div>

      <section aria-label="Indicadores operacionais" className="sa-kpi-strip">
        <div className="sa-kpi-cell">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-koma-muted">
              {includeTest ? "Restaurantes ativos (todos)" : "Clientes reais"}
            </span>
            <Store className="h-4 w-4 text-koma-accent" aria-hidden="true" />
          </div>
          <div className="sa-tabular font-display mt-1.5 text-2xl font-bold text-koma-foreground">
            {includeTest ? (activeCount ?? "—") : (realCount ?? "—")}
          </div>
          <p className="mt-0.5 text-[11px] text-koma-subtle">
            {tenantsAvailable
              ? `${operatingRealCount ?? 0} operando de verdade · ${(realCount ?? 0) - (operatingRealCount ?? 0)} sem operação`
              : "Consultando…"}
          </p>
        </div>

        <div className="sa-kpi-cell">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-koma-muted">Pedidos no mês</span>
            <ShoppingBag className="h-4 w-4 text-koma-info-text" aria-hidden="true" />
          </div>
          <div className="sa-tabular font-display mt-1.5 text-2xl font-bold text-koma-foreground">
            {monthlyOrders !== null ? monthlyOrders : "—"}
          </div>
          <p className="mt-0.5 text-[11px] text-koma-subtle">
            {monthlyOrders !== null
              ? includeTest
                ? "Total do mês (incluindo testes)"
                : "Apenas contas reais"
              : "Consultando…"}
          </p>
        </div>

        <div className="sa-kpi-cell">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-koma-muted">Pagamentos online</span>
            <CreditCard className="h-4 w-4 text-koma-subtle" aria-hidden="true" />
          </div>
          <div className="sa-tabular font-display mt-1.5 text-2xl font-bold text-koma-foreground">
            {connectedPayments !== null ? connectedPayments : "—"}
          </div>
          <p className="mt-0.5 text-[11px] text-koma-subtle">
            {connectedPayments !== null ? `${connectedPayments} loja(s) com recebedor ativo` : "Consultando…"}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigateToTab("billing")}
          className="sa-focus-ring sa-kpi-cell text-left transition-colors hover:bg-koma-raised"
        >
          <span className="text-xs font-medium text-koma-muted">Financeiro KÔMA</span>
          <strong className="font-display mt-1.5 block text-lg font-bold text-koma-foreground">
            Cobranças e caixa
          </strong>
          <span className="mt-0.5 block text-[11px] text-koma-subtle">
            Vencimentos, assinaturas e custos reais
          </span>
        </button>
      </section>

      <section
        aria-label="O que exige ação hoje"
        className="sa-surface overflow-hidden"
        data-testid="overview-action-queue"
      >
        <div className="sa-board-col__header">
          <h2 className="font-display flex items-center gap-2 text-sm font-bold text-koma-foreground">
            <ListChecks className="h-4 w-4 text-koma-accent" aria-hidden="true" />
            O que exige ação hoje
          </h2>
          <span className="sa-tabular text-xs font-bold text-koma-secondary">
            {queueState === "ready" ? `${actionQueue.length} pendência(s)` : "—"}
          </span>
        </div>

        <div className="px-4 py-2.5">
          {queueState === "loading" ? (
            <p role="status" className="py-1 text-xs text-koma-muted">Consultando pendências reais do dia…</p>
          ) : queueState === "unavailable" ? (
            <p className="py-1 text-xs text-koma-muted">
              Fila de ações do dia indisponível no backend atual; utilize Operação e Financeiro na barra lateral.
            </p>
          ) : actionQueue.length === 0 ? (
            <p className="py-1 text-xs font-medium text-koma-success-text">
              Nenhuma pendência crítica detectada na fila do dia.
            </p>
          ) : (
            <div className="divide-y divide-koma-border-subtle">
              {actionQueue.slice(0, 6).map(item => (
                <div key={item.id} className="flex items-center justify-between gap-3 py-2.5 text-xs">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                          item.severity === "critical"
                            ? "bg-koma-danger-bg text-koma-danger-text"
                            : item.severity === "high"
                              ? "bg-koma-warning-bg text-koma-warning-text"
                              : "bg-koma-raised text-koma-muted"
                        }`}
                      >
                        {item.severity === "critical" ? "Crítico" : item.severity === "high" ? "Atenção" : "Aviso"}
                      </span>
                      <p className="font-semibold text-koma-foreground">{item.title}</p>
                    </div>
                    <p className="mt-0.5 text-koma-muted">{item.detail}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigateToTab(mapQueueTarget(item))}
                    className="sa-btn-secondary min-h-11 shrink-0 px-3 py-1.5 text-xs"
                  >
                    {(item as { actionLabel?: string }).actionLabel || item.cta_label || "Abrir"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section aria-label={includeTest ? "Contas carregadas" : "Clientes reais em foco"} className="sa-surface overflow-hidden">
        <div className="sa-board-col__header">
          <h2 className="font-display flex items-center gap-2 text-sm font-bold text-koma-foreground">
            <Store className="h-4 w-4 text-koma-accent" aria-hidden="true" />
            {includeTest ? "Contas carregadas" : "Clientes reais"}
            <span className="sa-tabular text-xs font-semibold text-koma-muted">
              ({tenantsAvailable ? visibleTenants.length : "—"})
            </span>
          </h2>
          <button
            type="button"
            onClick={() => onNavigateToTab("tenants")}
            className="sa-focus-ring inline-flex min-h-11 items-center gap-1 rounded-xl px-2 text-xs font-semibold text-koma-accent-text hover:underline"
          >
            Ver todos em Restaurantes <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="divide-y divide-koma-border-subtle px-4">
          {!tenantsAvailable ? (
            <p className="py-4 text-xs text-koma-muted">Carregando clientes…</p>
          ) : visibleTenants.slice(0, 6).map(tenant => (
            <div key={tenant.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className="sa-ticket-badge min-h-10 min-w-10 shrink-0 px-2 py-1">
                  <strong className="sa-tabular font-display text-xs font-bold text-koma-foreground">
                    #{tenant.id}
                  </strong>
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-koma-foreground">{tenant.name}</p>
                  <p className="text-xs text-koma-muted">
                    {tenant.operationalStage === "operating" ? "Operando" : tenant.operationalStage === "paused" ? "Pausado" : "Sem operação"}
                    {" · "}
                    {tenant.plan}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <span className="sa-tabular text-xs font-semibold text-koma-secondary">
                  {tenant.monthlyOrders ?? 0} ped/mês
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onSelectTenantDetails
                      ? onSelectTenantDetails(tenant)
                      : onNavigateToTab("tenants")
                  }
                  className="sa-btn-secondary min-h-11 px-3 py-1.5 text-xs"
                >
                  Abrir 360°
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {showNewTenantModal && (
        <SuperAdminNewTenantModal
          onClose={() => setShowNewTenantModal(false)}
          onCreated={() => {
            refreshTenants();
          }}
        />
      )}
    </div>
  );
}

export default SuperAdminOverviewTab;
