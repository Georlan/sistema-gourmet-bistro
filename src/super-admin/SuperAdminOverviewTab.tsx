import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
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
  runtimeHealth,
}: SuperAdminOverviewTabProps) {
  const [showNewTenantModal, setShowNewTenantModal] = useState(false);
  const [includeTest, setIncludeTest] = useState(false);
  const [actionQueue, setActionQueue] = useState<ActionQueueItem[]>([]);
  const [queueState, setQueueState] = useState<"loading" | "ready" | "unavailable">("loading");

  const loadActionQueue = useCallback(async () => {
    setQueueState("loading");
    try {
      const res = await superAdminFetch(`/api/super-admin/reports/overview-action-queue?include_test=${includeTest ? "true" : "false"}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const items = Array.isArray(body) ? body : Array.isArray(body?.items) ? body.items : null;
      if (!items) throw new Error("Formato inválido");
      setActionQueue(items as ActionQueueItem[]);
      setQueueState("ready");
    } catch {
      setActionQueue([]);
      setQueueState("unavailable");
    }
  }, [includeTest]);

  useEffect(() => {
    void loadActionQueue();
  }, [loadActionQueue]);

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
    <div className="space-y-6">
      <section
        aria-label="O que exige ação hoje"
        className="rounded-2xl border border-koma-border bg-koma-card p-5"
        data-testid="overview-action-queue"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-koma-border pb-3">
          <div>
            <h2 className="font-display flex items-center gap-2 text-base font-bold text-koma-foreground">
              <ListChecks className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
              O que exige ação hoje
            </h2>
            <p className="mt-0.5 text-xs text-koma-muted">
              {includeTest
                ? "Mostrando pendências reais e contas de teste."
                : "Apenas pendências de clientes reais (contas de teste ocultas)."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setIncludeTest(prev => !prev)}
              aria-pressed={includeTest}
              className={`sa-focus-ring min-h-10 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                includeTest
                  ? "border-koma-warning-border bg-koma-warning-bg text-koma-warning-text"
                  : "border-koma-border bg-koma-page text-koma-muted hover:text-koma-foreground"
              }`}
            >
              {includeTest ? `Incluindo testes (${testCount})` : `Somente reais (${testCount} teste ocultos)`}
            </button>
            <button
              type="button"
              onClick={() => void loadActionQueue()}
              disabled={queueState === "loading"}
              className="sa-btn-secondary min-h-10 px-3 text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${queueState === "loading" ? "animate-spin" : ""}`} aria-hidden="true" />
              Atualizar fila
            </button>
          </div>
        </div>

        <div className="mt-3">
          {queueState === "loading" ? (
            <p role="status" className="py-4 text-xs text-koma-muted">Consultando pendências reais do dia…</p>
          ) : queueState === "unavailable" ? (
            <div className="rounded-xl border border-koma-border bg-koma-page p-4 text-xs text-koma-muted">
              Fila de ações do dia indisponível no backend atual; utilize os atalhos de Suporte, Dispositivos e Financeiro abaixo.
            </div>
          ) : actionQueue.length === 0 ? (
            <div className="rounded-xl border border-koma-success-border bg-koma-success-bg p-4 text-xs font-medium text-koma-success-text">
              Nenhuma pendência crítica detectada na fila do dia.
            </div>
          ) : (
            <div className="grid gap-2.5 md:grid-cols-2">
              {actionQueue.slice(0, 6).map(item => (
                <div
                  key={item.id}
                  className={`flex items-start justify-between gap-3 rounded-xl border p-3 text-xs ${
                    item.severity === "critical"
                      ? "border-koma-danger-border bg-koma-danger-bg"
                      : item.severity === "high"
                        ? "border-koma-warning-border bg-koma-warning-bg"
                        : "border-koma-border bg-koma-page"
                  }`}
                >
                  <div className="min-w-0">
                    <p className="font-bold text-koma-foreground">{item.title}</p>
                    <p className="mt-0.5 text-koma-secondary">{item.detail}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigateToTab(mapQueueTarget(item))}
                    className="sa-btn-secondary min-h-10 shrink-0 px-2.5 py-1.5 text-xs"
                  >
                    {(item as { actionLabel?: string }).actionLabel || item.cta_label || "Abrir"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      <section aria-label="Indicadores operacionais" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-koma-muted">
              {includeTest ? "Restaurantes ativos (todos)" : "Clientes reais"}
            </span>
            <Store className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
          </div>
          <div className="sa-tabular font-display mt-3 text-2xl font-bold text-koma-foreground">
            {includeTest ? (activeCount ?? "—") : (realCount ?? "—")}
          </div>
          <p className="mt-1 text-[11px] text-koma-subtle">
            {tenantsAvailable
              ? `${operatingRealCount ?? 0} operando de verdade · ${(realCount ?? 0) - (operatingRealCount ?? 0)} sem operação`
              : "Consultando…"}
          </p>
        </div>

        <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-koma-muted">Pedidos no mês</span>
            <ShoppingBag className="h-4 w-4 text-koma-info-text" aria-hidden="true" />
          </div>
          <div className="sa-tabular font-display mt-3 text-2xl font-bold text-koma-foreground">
            {monthlyOrders !== null ? monthlyOrders : "—"}
          </div>
          <p className="mt-1 text-[11px] text-koma-subtle">
            {monthlyOrders !== null
              ? includeTest
                ? "Total do mês (incluindo testes)"
                : "Apenas contas reais"
              : "Consultando…"}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigateToTab("billing")}
          className="sa-focus-ring rounded-2xl border border-koma-border bg-koma-card p-4 text-left transition-colors hover:border-koma-border-strong"
        >
          <span className="text-xs font-medium text-koma-muted">Financeiro KÔMA</span>
          <strong className="font-display mt-3 block text-xl font-bold text-koma-foreground">
            Cobranças e caixa
          </strong>
          <span className="mt-1 block text-[11px] text-koma-subtle">
            Vencimentos, assinaturas e custos reais
          </span>
        </button>

        <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-koma-muted">Pagamentos online</span>
            <CreditCard className="h-4 w-4 text-koma-subtle" aria-hidden="true" />
          </div>
          <div className="sa-tabular font-display mt-3 text-2xl font-bold text-koma-foreground">
            {connectedPayments !== null ? connectedPayments : "—"}
          </div>
          <p className="mt-1 text-[11px] text-koma-subtle">
            {connectedPayments !== null ? `${connectedPayments} loja(s) com recebedor ativo` : "Consultando…"}
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5 lg:col-span-2">
          <div className="flex flex-col justify-between gap-3 border-b border-koma-border pb-3 sm:flex-row sm:items-center">
            <div>
              <h2 className="font-display flex items-center gap-2 text-base font-bold text-koma-foreground">
                <Store className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
                {includeTest ? "Contas carregadas" : "Clientes reais em foco"}
                <span className="sa-tabular rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-xs font-semibold text-koma-secondary">
                  {tenantsAvailable ? visibleTenants.length : "—"}
                </span>
              </h2>
              <p className="mt-0.5 text-xs text-koma-muted">
                Acesso direto sem duplicar a tabela completa — gerencie todos em Restaurantes.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onNavigateToTab("tenants")}
                className="sa-btn-secondary text-xs"
              >
                Ver todos em Restaurantes <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setShowNewTenantModal(true)}
                className="sa-btn-primary text-xs"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Novo restaurante
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {!tenantsAvailable ? (
              <p className="py-6 text-xs text-koma-muted">Carregando clientes…</p>
            ) : visibleTenants.slice(0, 6).map(tenant => (
              <button
                key={tenant.id}
                type="button"
                onClick={() =>
                  onSelectTenantDetails
                    ? onSelectTenantDetails(tenant)
                    : onNavigateToTab("tenants")
                }
                className="sa-focus-ring flex items-center justify-between gap-3 rounded-xl border border-koma-border bg-koma-page p-3.5 text-left transition-colors hover:border-koma-border-strong"
              >
                <div className="min-w-0">
                  <p className="truncate text-xs font-bold text-koma-foreground">
                    #{tenant.id} · {tenant.name}
                  </p>
                  <p className="mt-0.5 text-[11px] text-koma-muted">
                    {tenant.operationalStage === "operating" ? "Operando" : tenant.operationalStage === "paused" ? "Pausado" : "Sem operação"}
                    {" · "}
                    {tenant.plan}
                  </p>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-koma-subtle" aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          <div className="space-y-3 rounded-2xl border border-koma-border bg-koma-card p-5">
            <h3 className="font-display flex items-center gap-2 border-b border-koma-border pb-2 text-sm font-bold text-koma-foreground">
              <AlertTriangle className="h-4 w-4 text-koma-warning-text" aria-hidden="true" />
              Suporte e operações
            </h3>
            <div className="space-y-2 py-2">
              <p className="text-xs font-semibold text-koma-foreground">
                Diagnóstico operacional com fonte real
              </p>
              <p className="text-[11px] text-koma-muted">
                Incidentes agrupados, playbooks auditados, reconhecimento com evidência e 62 links de suporte.
              </p>
              <button
                type="button"
                onClick={() => onNavigateToTab("incidents")}
                className="sa-btn-secondary w-full text-xs"
              >
                Abrir Suporte e operações <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="space-y-3 rounded-2xl border border-koma-border bg-koma-card p-5">
            <h3 className="font-display border-b border-koma-border pb-2 text-sm font-bold text-koma-foreground">
              Serviços centrais
            </h3>
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-koma-secondary">Backend API</span>
                <span className={runtimeHealth?.status === "ok" ? "font-semibold text-koma-success-text" : "text-koma-muted"}>
                  {runtimeHealth?.status === "ok" ? "Saudável" : "Não verificado"}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigateToTab("operations")}
              className="sa-btn-secondary w-full text-xs"
            >
              Abrir Plataforma e segurança <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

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
