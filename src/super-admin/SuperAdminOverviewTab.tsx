import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CreditCard,
  ExternalLink,
  ListChecks,
  Plus,
  RefreshCw,
  Search,
  ShoppingBag,
  Store,
} from "lucide-react";
import { SUBSCRIPTION_PLANS } from "../config/subscriptionPlans";
import { parseBackendTimestamp } from "../utils/dateTime";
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

function planLabel(planId?: string) {
  if (!planId) return "Não disponível";
  return SUBSCRIPTION_PLANS.find(p => p.id === planId.toLowerCase())?.name || planId;
}

function formatActivity(value?: string | null) {
  if (!value) return "Não disponível";
  const parsed = parseBackendTimestamp(value);
  return parsed ? parsed.toLocaleString("pt-BR") : "Não disponível";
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
  isLoadingTenants,
  refreshTenants,
  onNavigateToTab,
  onSelectTenantDetails,
  globalSearch,
  runtimeHealth,
}: SuperAdminOverviewTabProps) {
  const [tableSearch, setTableSearch] = useState("");
  const [showNewTenantModal, setShowNewTenantModal] = useState(false);
  const [actionQueue, setActionQueue] = useState<ActionQueueItem[]>([]);
  const [queueState, setQueueState] = useState<"loading" | "ready" | "unavailable">("loading");

  const loadActionQueue = useCallback(async () => {
    setQueueState("loading");
    try {
      const res = await superAdminFetch("/api/super-admin/reports/overview-action-queue");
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
  }, []);

  useEffect(() => {
    void loadActionQueue();
  }, [loadActionQueue]);

  const effectiveSearch = (globalSearch || tableSearch).toLowerCase().trim();

  const filteredTenants = tenants.filter(t =>
    !effectiveSearch
    || t.name.toLowerCase().includes(effectiveSearch)
    || t.id.toLowerCase().includes(effectiveSearch)
    || Boolean(t.subdomain?.toLowerCase().includes(effectiveSearch))
    || Boolean(t.plan?.toLowerCase().includes(effectiveSearch)),
  );

  const activeCount = tenantsAvailable ? tenants.filter(t => t.status === "ACTIVE").length : null;
  const monthlyOrders = tenantsAvailable && tenants.every(t => t.monthlyOrders != null)
    ? tenants.reduce((sum, tenant) => sum + Number(tenant.monthlyOrders || 0), 0)
    : null;
  const connectedPayments = tenantsAvailable
    ? tenants.filter(tenant => tenant.onlinePaymentStatus === "connected").length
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
              Prioridades reais de cobrança SaaS, incidentes críticos, dispositivos primários offline e implantações.
            </p>
          </div>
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
                    {item.cta_label || "Abrir"}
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
            <span className="text-xs font-medium text-koma-muted">Restaurantes ativos</span>
            <Store className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
          </div>
          <div className="sa-tabular font-display mt-3 text-2xl font-bold text-koma-foreground">
            {activeCount !== null ? activeCount : "—"}
          </div>
          <p className="mt-1 text-[11px] text-koma-subtle">
            {tenantsAvailable ? `${tenants.length} tenant(s) na fonte cross-tenant` : "Fonte indisponível"}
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
            {monthlyOrders !== null ? "Consolidado dos tenants retornados" : "Dados ainda não disponíveis"}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigateToTab("billing")}
          className="sa-focus-ring rounded-2xl border border-koma-border bg-koma-card p-4 text-left transition-colors hover:border-koma-border-strong"
        >
          <span className="text-xs font-medium text-koma-muted">Financeiro KÔMA</span>
          <strong className="font-display mt-3 block text-xl font-bold text-koma-foreground">
            Recebimentos e custos
          </strong>
          <span className="mt-1 block text-[11px] text-koma-subtle">
            Abrir apuração mensal e registrar despesas
          </span>
        </button>

        <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-koma-muted">Pagamentos online conectados</span>
            <CreditCard className="h-4 w-4 text-koma-subtle" aria-hidden="true" />
          </div>
          <div className="sa-tabular font-display mt-3 text-2xl font-bold text-koma-foreground">
            {connectedPayments !== null ? connectedPayments : "—"}
          </div>
          <p className="mt-1 text-[11px] text-koma-subtle">
            {connectedPayments !== null ? `${connectedPayments} conexão(ões) confirmada(s) pela fonte` : "Fonte indisponível"}
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5 lg:col-span-2">
          <div className="flex flex-col justify-between gap-3 border-b border-koma-border pb-3 sm:flex-row sm:items-center">
            <div>
              <h2 className="font-display flex items-center gap-2 text-base font-bold text-koma-foreground">
                <Store className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
                Restaurantes
                <span className="sa-tabular rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-xs font-semibold text-koma-secondary">
                  {tenantsAvailable ? filteredTenants.length : "—"}
                </span>
              </h2>
              <p className="mt-0.5 text-xs text-koma-muted">
                Leitura cross-tenant com criação rápida e atalhos operacionais
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:flex-none">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-koma-subtle" aria-hidden="true" />
                <input
                  type="search"
                  placeholder="Filtrar restaurantes..."
                  value={tableSearch}
                  onChange={e => setTableSearch(e.target.value)}
                  disabled={!tenantsAvailable}
                  aria-label="Filtrar restaurantes"
                  className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input pl-8 pr-3 text-xs text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none disabled:opacity-50 sm:w-52"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowNewTenantModal(true)}
                className="sa-btn-primary text-xs"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Novo restaurante
              </button>

              <button
                type="button"
                onClick={refreshTenants}
                disabled={isLoadingTenants}
                className="sa-btn-secondary min-w-11 px-2.5"
                title="Atualizar lista"
                aria-label="Atualizar lista de restaurantes"
              >
                <RefreshCw className={`h-4 w-4 ${isLoadingTenants ? "animate-spin" : ""}`} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="sa-table-region" role="region" aria-label="Resumo rápido de restaurantes">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-koma-border font-medium text-koma-muted">
                  <th className="px-3 py-2.5">Restaurante</th>
                  <th className="px-3 py-2.5">Plano</th>
                  <th className="px-3 py-2.5">Pagamento online</th>
                  <th className="px-3 py-2.5">Última atividade</th>
                  <th className="px-3 py-2.5 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-koma-border-subtle">
                {!tenantsAvailable ? (
                  <tr>
                    <td colSpan={5} className="py-12 text-center text-koma-muted">
                      <Store className="mx-auto mb-2 h-8 w-8 text-koma-subtle" aria-hidden="true" />
                      <div className="text-sm font-semibold text-koma-foreground">
                        Dados dos restaurantes indisponíveis
                      </div>
                      <p className="mt-1 text-xs text-koma-subtle">
                        A API cross-tenant não respondeu com uma fonte utilizável.
                      </p>
                    </td>
                  </tr>
                ) : filteredTenants.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-koma-muted">
                      Nenhum restaurante encontrado.
                    </td>
                  </tr>
                ) : (
                  filteredTenants.map(tenant => (
                    <tr key={tenant.id} className="transition-colors hover:bg-koma-raised/50">
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-1.5 font-semibold text-koma-foreground">
                          <span>{tenant.name}</span>
                          {tenant.subdomain && (
                            <a
                              href={`/c/${tenant.subdomain}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Abrir cardápio de ${tenant.name}`}
                              className="text-koma-subtle hover:text-koma-foreground"
                            >
                              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                        <div className="sa-tabular font-mono text-[11px] text-koma-muted">
                          #{tenant.id} {tenant.subdomain ? `· ${tenant.subdomain}.komafood.com.br · /c/${tenant.subdomain}` : ""}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-koma-secondary">{planLabel(tenant.plan)}</td>
                      <td className="px-3 py-3">
                        {tenant.onlinePaymentStatus === "connected" ? (
                          <span className="inline-flex items-center gap-1 text-koma-success-text">
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" /> Conectado
                          </span>
                        ) : tenant.onlinePaymentStatus === "disconnected" ? (
                          <span className="text-koma-warning-text">Desconectado</span>
                        ) : (
                          <span className="text-koma-muted">Não disponível</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-koma-muted">
                        {formatActivity(tenant.lastActivity)}
                      </td>
                      <td className="px-3 py-3 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            onSelectTenantDetails
                              ? onSelectTenantDetails(tenant)
                              : onNavigateToTab("tenants")
                          }
                          className="sa-btn-secondary min-h-10 px-3 py-1.5 text-xs"
                        >
                          Gerenciar
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between pt-2 text-xs text-koma-muted">
            <span className="sa-tabular">
              {tenantsAvailable ? `${tenants.length} tenant(s) carregado(s)` : "Fonte indisponível"}
            </span>
            <button
              type="button"
              onClick={() => onNavigateToTab("tenants")}
              className="flex min-h-10 items-center gap-1 font-semibold hover:underline"
              style={{ color: "var(--koma-accent-text)" }}
            >
              Gestão completa <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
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
