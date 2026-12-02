import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CreditCard,
  ExternalLink,
  Eye,
  Headphones,
  Lock,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Store,
  Unlock,
} from "lucide-react";
import { SUBSCRIPTION_PLANS } from "../config/subscriptionPlans";
import { parseBackendTimestamp } from "../utils/dateTime";
import { paymentStatusLabel } from "./paymentStatusLabel";
import {
  attentionLabels,
  compareAttention,
  matchesAttention,
  type OperationalAttention,
} from "./operationalAttention";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import { SuperAdminBillingHistory } from "./SuperAdminBillingHistory";
import { SuperAdminCapabilitiesModal } from "./SuperAdminCapabilitiesModal";
import { SuperAdminDialog } from "./SuperAdminDialog";
import { SuperAdminNewTenantModal } from "./SuperAdminNewTenantModal";
import { READINESS_BLOCKER_LABELS, SuperAdminRestaurant360 } from "./SuperAdminRestaurant360";
import { SuperAdminSubscriptionManagerModal } from "./SuperAdminSubscriptionManagerModal";
import { SuperAdminSupportModal, type SupportNavigationTarget } from "./SuperAdminSupportModal";
import { SuperAdminTrialModal } from "./SuperAdminTrialModal";
import type { ContractInboxItem } from "./SuperAdminContractsTab";
import type { Tenant } from "./superAdminTypes";
import { readAdminShortcut } from "./adminShortcut";

interface SuperAdminTenantsTabProps {
  tenants: Tenant[];
  tenantsAvailable?: boolean;
  isLoading: boolean;
  refreshTenants: () => void;
  globalSearch: string;
  contracts: ContractInboxItem[];
  contractsAvailable: boolean;
  onOpenTeamControls: () => void;
  onOpenCatalogAssistance: () => void;
  onOpenContracts: () => void;
  initialSelectedTenantId?: string | null;
  onSelectTenantHandled?: () => void;
  preloadedAttention?: { items: OperationalAttention[]; checkedAt: string | null; status: "loading" | "ready" | "error" };
}

const OPERATION_PROFILES = [
  { id: "generic", label: "Outro / configurar depois" },
  { id: "pizzaria", label: "Pizzaria" },
  { id: "acai", label: "Açaí" },
  { id: "churrasco", label: "Churrasco" },
  { id: "marmitaria", label: "Marmitaria" },
] as const;

const SUSPEND_QUICK_REASONS = [
  "Inadimplência da assinatura SaaS",
  "Solicitação do cliente",
  "Manutenção operacional",
];

const REACTIVATE_QUICK_REASONS = [
  "Pagamento regularizado",
  "Liberação comercial aprovada",
];

function officialPlan(planId?: string) {
  if (!planId) return undefined;
  return SUBSCRIPTION_PLANS.find(plan => plan.id === planId.toLowerCase());
}

function formatActivity(value?: string | null) {
  if (!value) return "Não disponível";
  const parsed = parseBackendTimestamp(value);
  return parsed ? parsed.toLocaleString("pt-BR") : "Não disponível";
}

export function SuperAdminTenantsTab({
  tenants,
  tenantsAvailable = false,
  isLoading,
  refreshTenants,
  globalSearch,
  contracts,
  contractsAvailable,
  onOpenTeamControls,
  onOpenCatalogAssistance,
  onOpenContracts,
  initialSelectedTenantId = null,
  onSelectTenantHandled,
  preloadedAttention,
}: SuperAdminTenantsTabProps) {
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedPlan, setSelectedPlan] = useState("ALL");
  const [selectedStatus, setSelectedStatus] = useState("ALL");
  const [selectedPayment, setSelectedPayment] = useState("ALL");
  const [selectedTenant, setSelectedTenant] = useState<Tenant | null>(null);
  const shortcutOpened = useRef(false);
  const [benefitsTenant, setBenefitsTenant] = useState<Tenant | null>(null);
  const [planManagerTenant, setPlanManagerTenant] = useState<Tenant | null>(null);
  const [trialTenant, setTrialTenant] = useState<Tenant | null>(null);

  useEffect(() => {
    if (!initialSelectedTenantId || !tenantsAvailable) return;
    const target = tenants.find(item => String(item.id) === String(initialSelectedTenantId));
    if (target) {
      setSelectedTenant(target);
      onSelectTenantHandled?.();
    }
  }, [initialSelectedTenantId, tenants, tenantsAvailable, onSelectTenantHandled]);

  useEffect(() => {
    if (shortcutOpened.current || !tenantsAvailable) return;
    const shortcut = readAdminShortcut(window.location.search);
    const tenant = tenants.find(item => item.id === shortcut.tenantId);
    shortcutOpened.current = true;
    if (!tenant) return;
    if (shortcut.resources) setBenefitsTenant(tenant);
    else setSelectedTenant(tenant);
  }, [tenants, tenantsAvailable]);

  const [supportTenant, setSupportTenant] = useState<Tenant | null>(null);
  const [supportTarget, setSupportTarget] = useState<SupportNavigationTarget | null>(null);
  const [showNewTenantModal, setShowNewTenantModal] = useState(false);

  const [editingTenant, setEditingTenant] = useState<Tenant | null>(null);
  const [editName, setEditName] = useState("");
  const [billingTenant, setBillingTenant] = useState<Tenant | null>(null);
  const [editSlug, setEditSlug] = useState("");
  const [editOperationProfile, setEditOperationProfile] = useState<string | null>(null);
  const [isLoadingOperationProfile, setIsLoadingOperationProfile] = useState(false);
  const [editReason, setEditReason] = useState("");
  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [statusTargetTenant, setStatusTargetTenant] = useState<Tenant | null>(null);
  const [statusReason, setStatusReason] = useState("");
  const [isSubmittingStatus, setIsSubmittingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [attention, setAttention] = useState<OperationalAttention[]>(() => preloadedAttention?.items ?? []);
  const [attentionCheckedAt, setAttentionCheckedAt] = useState<string | null>(() => preloadedAttention?.checkedAt ?? null);
  const [attentionError, setAttentionError] = useState<string | null>(null);
  const [attentionLoading, setAttentionLoading] = useState(() => preloadedAttention?.status === "loading");
  const [attentionFilter, setAttentionFilter] = useState("ALL");
  const [sortBy, setSortBy] = useState("attention");
  const [includeTest, setIncludeTest] = useState(false);
  const [attentionRefresh, setAttentionRefresh] = useState(0);
  const attentionFlight = useRef<Promise<{ checked_at: string; items: OperationalAttention[] }> | null>(null);

  useEffect(() => {
    if (attentionRefresh === 0 && preloadedAttention?.status === "ready") {
      setAttention(preloadedAttention.items);
      setAttentionCheckedAt(preloadedAttention.checkedAt);
      setAttentionLoading(false);
      setAttentionError(null);
    }
  }, [attentionRefresh, preloadedAttention]);

  useEffect(() => {
    if (!tenantsAvailable) return;
    if (attentionRefresh === 0 && preloadedAttention && preloadedAttention.status !== "error") return;
    let active = true;
    setAttentionLoading(true);
    setAttentionError(null);
    if (!attentionFlight.current) {
      attentionFlight.current = (async () => {
        const response = await superAdminFetch("/api/super-admin/incidents/attention");
        const data = await response.json();
        if (!response.ok || !Array.isArray(data?.items) || typeof data?.checked_at !== "string") {
          throw new Error("Diagnóstico de prioridades indisponível.");
        }
        return data;
      })().finally(() => {
        attentionFlight.current = null;
      });
    }
    attentionFlight.current
      .then(data => {
        if (active) {
          setAttention(data.items);
          setAttentionCheckedAt(data.checked_at);
        }
      })
      .catch(error => {
        if (active) {
          setAttention([]);
          setAttentionCheckedAt(null);
          setAttentionError(`Diagnóstico de prioridades indisponível. ${superAdminErrorMessage(error)}`);
        }
      })
      .finally(() => {
        if (active) setAttentionLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tenants, tenantsAvailable, attentionRefresh, preloadedAttention?.status]);

  const attentionByTenant = new Map(attention.map(item => [item.tenant_id, item]));

  const effectiveSearch = (globalSearch || searchTerm).toLowerCase().trim();
  const testAccountsCount = tenants.filter(t => (t.accountType || "real") !== "real").length;
  const filteredTenants = tenants
    .filter(tenant => {
      const matchesAccountType = includeTest || Boolean(effectiveSearch) || (tenant.accountType || "real") === "real";
      const matchesSearch = !effectiveSearch
        || tenant.name.toLowerCase().includes(effectiveSearch)
        || tenant.id.toLowerCase().includes(effectiveSearch)
        || Boolean(tenant.subdomain?.toLowerCase().includes(effectiveSearch))
        || Boolean(tenant.plan?.toLowerCase().includes(effectiveSearch));
      const matchesPlan = selectedPlan === "ALL" || tenant.plan?.toLowerCase() === selectedPlan;
      const normalizedStatus = tenant.status?.toUpperCase() || "ACTIVE";
      const matchesStatus = selectedStatus === "ALL" || normalizedStatus === selectedStatus;
      const matchesPayment = selectedPayment === "ALL" || tenant.onlinePaymentStatus === selectedPayment;
      return matchesAccountType
        && matchesSearch
        && matchesPlan
        && matchesStatus
        && matchesPayment
        && matchesAttention(attentionByTenant.get(tenant.id), attentionFilter);
    })
    .sort((a, b) => {
      if (sortBy === "attention") {
        return compareAttention(attentionByTenant.get(a.id), attentionByTenant.get(b.id)) || a.name.localeCompare(b.name);
      }
      if (sortBy === "name") {
        return a.name.localeCompare(b.name);
      }
      const idA = Number(a.id);
      const idB = Number(b.id);
      if (Number.isFinite(idA) && Number.isFinite(idB)) return idA - idB;
      return String(a.id).localeCompare(String(b.id));
    });

  const loadOperationProfile = async (tenant: Tenant) => {
    setIsLoadingOperationProfile(true);
    try {
      const response = await superAdminFetch(`/api/super-admin/restaurantes/${tenant.id}/operation-profile`);
      const payload = await response.json().catch(() => null);
      if (!response.ok || typeof payload?.operationProfile !== "string") {
        throw new Error(payload?.detail || "Não foi possível carregar o tipo de operação.");
      }
      setEditOperationProfile(payload.operationProfile);
    } catch (error) {
      setEditOperationProfile(null);
      setEditError(superAdminErrorMessage(error));
    } finally {
      setIsLoadingOperationProfile(false);
    }
  };

  const openEditModal = (tenant: Tenant) => {
    setEditingTenant(tenant);
    setEditName(tenant.name || "");
    setEditSlug(tenant.subdomain || "");
    setEditOperationProfile(null);
    setEditReason("");
    setEditError(null);
    void loadOperationProfile(tenant);
  };

  const handleSaveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingTenant) return;
    if (editReason.trim().length < 3) {
      setEditError("O motivo da alteração é obrigatório (mínimo de 3 caracteres).");
      return;
    }
    if (!editOperationProfile) {
      setEditError("Aguarde o carregamento do tipo de operação antes de salvar.");
      return;
    }

    setIsSubmittingEdit(true);
    setEditError(null);
    try {
      const response = await superAdminFetch(`/api/super-admin/restaurantes/${editingTenant.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName.trim(),
          subdomain: editSlug.trim() || undefined,
          reason: editReason.trim(),
        }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.detail || "Falha ao salvar alterações.");
      }

      const profileResponse = await superAdminFetch(
        `/api/super-admin/restaurantes/${editingTenant.id}/operation-profile`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operation_profile: editOperationProfile,
            reason: editReason.trim(),
          }),
        },
      );
      if (!profileResponse.ok) {
        const payload = await profileResponse.json().catch(() => null);
        throw new Error(
          payload?.detail
          || "Os dados principais foram salvos, mas não foi possível salvar o tipo de operação.",
        );
      }

      setEditingTenant(null);
      refreshTenants();
    } catch (error) {
      setEditError(superAdminErrorMessage(error));
    } finally {
      setIsSubmittingEdit(false);
    }
  };

  const openSupportModal = (tenant: Tenant, target?: SupportNavigationTarget) => {
    setSupportTenant(tenant);
    setSupportTarget(target || null);
  };

  const closeSupportModal = () => {
    setSupportTenant(null);
    setSupportTarget(null);
  };

  const openStatusModal = (tenant: Tenant) => {
    setStatusTargetTenant(tenant);
    setStatusReason("");
    setStatusError(null);
  };

  const handleConfirmStatusChange = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!statusTargetTenant) return;
    if (statusReason.trim().length < 3) {
      setStatusError("O motivo da alteração de status é obrigatório (mínimo de 3 caracteres).");
      return;
    }

    const nextStatus = statusTargetTenant.status?.toUpperCase() === "SUSPENDED" ? "ACTIVE" : "SUSPENDED";
    setIsSubmittingStatus(true);
    setStatusError(null);
    try {
      const response = await superAdminFetch(`/api/super-admin/restaurantes/${statusTargetTenant.id}/status`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus, reason: statusReason.trim() }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.detail || "Falha ao alterar status do restaurante.");
      }
      setStatusTargetTenant(null);
      refreshTenants();
    } catch (error) {
      setStatusError(superAdminErrorMessage(error));
    } finally {
      setIsSubmittingStatus(false);
    }
  };

  return (
    <div className="space-y-5">
      {benefitsTenant && (
        <SuperAdminCapabilitiesModal
          key={benefitsTenant.id}
          tenant={benefitsTenant}
          onClose={() => setBenefitsTenant(null)}
        />
      )}

      {planManagerTenant && Number.isFinite(Number(planManagerTenant.id)) && (
        <SuperAdminSubscriptionManagerModal
          restaurantId={Number(planManagerTenant.id)}
          restaurantName={planManagerTenant.name}
          onClose={() => setPlanManagerTenant(null)}
          onUpdated={refreshTenants}
        />
      )}

      {trialTenant && (
        <SuperAdminTrialModal
          tenant={trialTenant}
          onClose={() => setTrialTenant(null)}
          onUpdated={refreshTenants}
        />
      )}

      {!selectedTenant && (
        <>
          <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5">
            <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
              <div>
                <h2 className="font-display flex items-center gap-2 text-lg font-bold text-koma-foreground">
                  <Store className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
                  Gestão de Restaurantes
                </h2>
                <p className="mt-0.5 text-xs text-koma-muted">
                  Controle direto de plano, módulos, dias grátis, travamento operacional e suporte em um lugar.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewTenantModal(true)}
                  className="sa-btn-primary text-xs"
                  title="Novo restaurante"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Novo restaurante
                </button>
                <button
                  type="button"
                  onClick={() => setAttentionRefresh(value => value + 1)}
                  disabled={attentionLoading}
                  className="sa-btn-secondary text-xs"
                >
                  {attentionLoading ? "Diagnosticando…" : "Atualizar prioridades"}
                </button>
                <button
                  type="button"
                  onClick={refreshTenants}
                  disabled={isLoading}
                  className="sa-btn-secondary min-w-11 px-2.5"
                  title="Atualizar lista"
                  aria-label="Atualizar lista"
                >
                  <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flex flex-col items-stretch justify-between gap-3 border-t border-koma-border pt-3 lg:flex-row lg:items-center">
              <div className="relative w-full lg:w-72">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-koma-subtle" aria-hidden="true" />
                <input
                  type="search"
                  placeholder="Buscar por nome, ID, slug ou plano..."
                  value={searchTerm}
                  onChange={event => setSearchTerm(event.target.value)}
                  disabled={!tenantsAvailable}
                  aria-label="Buscar por nome, ID, slug ou plano"
                  className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input pl-9 pr-3 text-xs text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none disabled:opacity-50"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <select
                  aria-label="Filtrar atenção"
                  value={attentionFilter}
                  onChange={event => setAttentionFilter(event.target.value)}
                  className="sa-focus-ring min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
                >
                  <option value="ALL">Toda atenção</option>
                  {Object.entries(attentionLabels).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                  <option value="acesso">Acesso</option>
                  <option value="mercado_pago">Pagamento</option>
                  <option value="impressao">Impressão</option>
                  <option value="outbox">Outbox</option>
                </select>

                <select
                  aria-label="Ordenar restaurantes"
                  value={sortBy}
                  onChange={event => setSortBy(event.target.value)}
                  className="sa-focus-ring min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
                >
                  <option value="id">ID (estável)</option>
                  <option value="attention">Atenção primeiro</option>
                  <option value="name">Nome</option>
                </select>

                <select
                  aria-label="Filtrar plano"
                  value={selectedPlan}
                  onChange={event => setSelectedPlan(event.target.value)}
                  disabled={!tenantsAvailable}
                  className="sa-focus-ring min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground focus:border-koma-accent focus:outline-none disabled:opacity-50"
                >
                  <option value="ALL">Todos os planos</option>
                  {SUBSCRIPTION_PLANS.map(plan => (
                    <option key={plan.id} value={plan.id}>
                      {plan.name}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filtrar status"
                  value={selectedStatus}
                  onChange={event => setSelectedStatus(event.target.value)}
                  disabled={!tenantsAvailable}
                  className="sa-focus-ring min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground focus:border-koma-accent focus:outline-none disabled:opacity-50"
                >
                  <option value="ALL">Todos os status</option>
                  <option value="ACTIVE">Ativos</option>
                  <option value="SUSPENDED">Suspensos</option>
                  <option value="PENDING">Pendentes</option>
                </select>

                <select
                  aria-label="Filtrar pagamento online"
                  value={selectedPayment}
                  onChange={event => setSelectedPayment(event.target.value)}
                  disabled={!tenantsAvailable}
                  className="sa-focus-ring min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground focus:border-koma-accent focus:outline-none disabled:opacity-50"
                >
                  <option value="ALL">Todo pagamento online</option>
                  <option value="connected">Pagamento online conectado</option>
                  <option value="disconnected">Desconectado</option>
                  <option value="pending">Pendente</option>
                </select>

                <button
                  type="button"
                  onClick={() => setIncludeTest(prev => !prev)}
                  aria-pressed={includeTest}
                  className={`sa-focus-ring min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                    includeTest
                      ? "border-koma-warning-border bg-koma-warning-bg text-koma-warning-text"
                      : "border-koma-border bg-koma-input text-koma-muted hover:text-koma-foreground"
                  }`}
                >
                  {includeTest ? `Incluindo testes (${testAccountsCount})` : `Somente reais (${testAccountsCount} teste)`}
                </button>
              </div>
            </div>
          </div>

          <p role="status" className="text-xs text-koma-muted">
            {attentionError
              || (attentionLoading
                ? "Consultando implantação e incidentes…"
                : attentionCheckedAt
                  ? `Diagnóstico consultado em ${formatActivity(attentionCheckedAt)}. Ausência de incidentes não comprova saúde de todas as integrações.`
                  : "Diagnóstico não verificado.")}
          </p>

          <div className="overflow-hidden rounded-2xl border border-koma-border bg-koma-card">
            <div className="hidden md:block" role="region" aria-label="Lista de restaurantes">
              <table className="w-full table-auto text-left text-xs">
                <thead>
                  <tr className="border-b border-koma-border bg-koma-panel font-medium text-koma-muted">
                    <th className="px-3 py-3">Estabelecimento</th>
                    <th className="px-3 py-3">Status & Plano</th>
                    <th className="px-3 py-3">Pagamentos & Cobrança</th>
                    <th className="px-3 py-3">Situação / próximo passo</th>
                    <th className="px-3 py-3">Atividade</th>
                    <th className="px-3 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-koma-border-subtle">
                  {!tenantsAvailable ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-koma-muted">
                        <Store className="mx-auto mb-2 h-8 w-8 text-koma-subtle" aria-hidden="true" />
                        <div className="text-sm font-semibold text-koma-foreground">
                          Dados dos restaurantes indisponíveis
                        </div>
                        <p className="mt-1 text-xs text-koma-subtle">
                          A API cross-tenant não retornou uma fonte utilizável.
                        </p>
                      </td>
                    </tr>
                  ) : filteredTenants.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-12 text-center text-koma-muted">
                        Nenhum restaurante localizado.
                      </td>
                    </tr>
                  ) : (
                    filteredTenants.map(tenant => {
                      const operational = attentionByTenant.get(tenant.id);
                      const plan = officialPlan(tenant.plan);
                      const isSuspended = tenant.status?.toUpperCase() === "SUSPENDED";
                      const hasNumericId = Number.isFinite(Number(tenant.id)) && Number(tenant.id) > 0;

                      return (
                        <tr key={tenant.id} className="transition-colors hover:bg-koma-raised/40">
                          <td className="px-3 py-3 align-top">
                            <div className="flex items-center gap-1.5 font-semibold text-koma-foreground">
                              <span>{tenant.name}</span>
                              {tenant.subdomain && (
                                <a
                                  href={`/c/${tenant.subdomain}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-koma-subtle hover:text-koma-foreground"
                                  title={`Abrir cardápio (/c/${tenant.subdomain})`}
                                  aria-label={`Abrir cardápio de ${tenant.name}`}
                                >
                                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                                </a>
                              )}
                            </div>
                            <div className="sa-tabular font-mono text-[11px] text-koma-muted">
                              #{tenant.id}
                              {tenant.subdomain ? ` · ${tenant.subdomain}.komafood.com.br` : ""}
                            </div>
                            {tenant.subdomain && (
                              <div className="font-mono text-[10px] text-koma-subtle">
                                /c/{tenant.subdomain}
                              </div>
                            )}
                          </td>

                          <td className="px-3 py-3 align-top">
                            <div className="flex flex-col items-start gap-1.5">
                              <span
                                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${
                                  isSuspended
                                    ? "border-koma-danger-border bg-koma-danger-bg text-koma-danger-text"
                                    : "border-koma-success-border bg-koma-success-bg text-koma-success-text"
                                }`}
                              >
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: "currentColor" }}
                                  aria-hidden="true"
                                />
                                {isSuspended
                                  ? "Suspenso"
                                  : tenant.status === "ACTIVE"
                                    ? "Ativo"
                                    : tenant.status === "PENDING"
                                      ? "Pendente"
                                      : tenant.status || "Não verificado"}
                              </span>
                              <span className="inline-flex rounded-full border border-koma-border bg-koma-raised px-2.5 py-0.5 text-[11px] font-semibold text-koma-secondary">
                                {plan?.name || tenant.plan || "Não disponível"}
                              </span>
                            </div>
                          </td>

                          <td className="px-3 py-3 align-top text-koma-secondary">
                            <div
                              className={
                                tenant.onlinePaymentStatus === "connected"
                                  ? "font-medium text-koma-success-text"
                                  : tenant.onlinePaymentStatus === "disconnected"
                                    ? "font-medium text-koma-warning-text"
                                    : "text-koma-muted"
                              }
                            >
                              {paymentStatusLabel(tenant.onlinePaymentStatus)}
                            </div>
                            {tenant.billing ? (
                              <div className="mt-1">
                                <strong className="text-koma-foreground">
                                  {(
                                    {
                                      restricted: "Novas vendas restritas",
                                      overdue: "Em atraso",
                                      due_soon: "Próxima do vencimento",
                                      open: "Fatura aberta",
                                      current: "Sem fatura de taxas aberta",
                                    } as Record<string, string>
                                  )[tenant.billing.status] || tenant.billing.status}
                                </strong>
                                <p className="mt-0.5 text-[10px] text-koma-muted">
                                  Assinatura: {tenant.billing.subscription_status}
                                  {tenant.billing.subscription_due_at
                                    ? ` · ${new Date(tenant.billing.subscription_due_at).toLocaleDateString("pt-BR")}`
                                    : ""}
                                </p>
                                {tenant.billing.open_count > 0 && (
                                  <p className="sa-tabular mt-0.5 text-[11px]">
                                    {Number(tenant.billing.open_total).toLocaleString("pt-BR", {
                                      style: "currency",
                                      currency: "BRL",
                                    })}
                                  </p>
                                )}
                              </div>
                            ) : (
                              <p className="mt-1 text-[10px] text-koma-muted">Cobrança não verificada</p>
                            )}
                            <button
                              type="button"
                              className="mt-1 block min-h-8 text-[11px] font-semibold text-koma-secondary underline hover:text-koma-foreground"
                              onClick={() => setBillingTenant(tenant)}
                            >
                              Histórico de faturas
                            </button>
                          </td>

                          <td className="max-w-[220px] px-3 py-3 align-top text-koma-secondary">
                            <strong
                              className={
                                operational?.priority === "critical"
                                  ? "text-koma-danger-text"
                                  : operational?.priority === "incident" || operational?.priority === "blocked"
                                    ? "text-koma-warning-text"
                                    : "text-koma-secondary"
                              }
                            >
                              {attentionLabels[operational?.priority || "unverified"]}
                            </strong>
                            {operational?.primary_incident ? (
                              <p className="mt-1 text-[11px] text-koma-muted">
                                {operational.primary_incident.title} — {operational.primary_incident.recommended_action}
                              </p>
                            ) : operational?.blockers.length ? (
                              <p className="mt-1 text-[11px] text-koma-muted">
                                {operational.blockers
                                  .map(code => READINESS_BLOCKER_LABELS[code] || code.replaceAll("_", " "))
                                  .join(" · ")}
                              </p>
                            ) : (
                              <p className="mt-1 text-[11px] text-koma-subtle">
                                {operational?.priority === "no_attention"
                                  ? "Sem pendências detectadas."
                                  : "Abra o 360° para detalhes."}
                              </p>
                            )}
                          </td>

                          <td className="px-3 py-3 align-top text-[11px] text-koma-muted">
                            {formatActivity(tenant.lastActivity)}
                          </td>

                          <td className="px-3 py-3 align-top text-right">
                            <div
                              className={`inline-flex max-w-[230px] flex-wrap justify-end gap-1 ${
                                attentionLoading && sortBy === "attention" ? "pointer-events-none opacity-60" : ""
                              }`}
                              aria-busy={attentionLoading && sortBy === "attention"}
                            >
                              <button
                                type="button"
                                onClick={() => setSelectedTenant(tenant)}
                                className="sa-btn-primary min-h-10 px-2.5 py-1.5 text-xs"
                                title="Abrir ficha operacional completa"
                              >
                                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                                Abrir 360°
                              </button>

                              {hasNumericId && (
                                <button
                                  type="button"
                                  onClick={() => setPlanManagerTenant(tenant)}
                                  className="sa-btn-secondary min-h-10 px-2 py-1.5 text-xs"
                                  title="Mudar plano, vencimento e bloqueio"
                                >
                                  <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                                  Plano
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => setBenefitsTenant(tenant)}
                                className="sa-btn-secondary min-h-10 px-2 py-1.5 text-xs"
                                title="Dar ou bloquear módulos por restaurante"
                              >
                                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                                Módulos
                              </button>

                              <button
                                type="button"
                                onClick={() => setTrialTenant(tenant)}
                                className="sa-btn-secondary min-h-10 px-2 py-1.5 text-xs"
                                title="Liberar mais dias de trial ou cortesia"
                              >
                                <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
                                + Dias
                              </button>

                              <button
                                type="button"
                                onClick={() => openStatusModal(tenant)}
                                className={
                                  isSuspended
                                    ? "sa-btn-secondary min-h-10 border-koma-success-border bg-koma-success-bg px-2 py-1.5 text-xs text-koma-success-text"
                                    : "sa-btn-danger min-h-10 px-2 py-1.5 text-xs"
                                }
                                title={isSuspended ? "Ativar operação do restaurante" : "Travar operação do restaurante"}
                              >
                                {isSuspended ? (
                                  <>
                                    <Unlock className="h-3.5 w-3.5" aria-hidden="true" /> Ativar
                                  </>
                                ) : (
                                  <>
                                    <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Travar
                                  </>
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={() => openSupportModal(tenant)}
                                className="inline-flex min-h-10 items-center gap-1 rounded-xl border border-koma-warning-border bg-koma-warning-bg px-2 py-1.5 text-xs font-bold text-koma-warning-text transition-colors"
                                title="Acessar estabelecimento em Modo Suporte auditado"
                              >
                                <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
                                Suporte
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="divide-y divide-koma-border-subtle md:hidden" aria-label="Lista de restaurantes mobile">
              {!tenantsAvailable ? (
                <div className="p-8 text-center text-xs text-koma-muted">
                  Dados dos restaurantes indisponíveis.
                </div>
              ) : filteredTenants.length === 0 ? (
                <div className="p-8 text-center text-xs text-koma-muted">
                  Nenhum restaurante localizado.
                </div>
              ) : (
                filteredTenants.map(tenant => {
                  const operational = attentionByTenant.get(tenant.id);
                  const plan = officialPlan(tenant.plan);
                  const isSuspended = tenant.status?.toUpperCase() === "SUSPENDED";
                  const hasNumericId = /^\d+$/.test(String(tenant.id));
                  const billingStateLabel = tenant.billing
                    ? ({
                        ok: "Cobrança em dia",
                        due_soon: "Vencimento próximo",
                        overdue: "Fatura em atraso",
                        restricted: "Novas vendas restritas",
                      }[tenant.billing.status] || tenant.billing.status)
                    : null;
                  return (
                    <article key={tenant.id} className="space-y-3 p-4 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="truncate text-sm font-bold text-koma-foreground">{tenant.name}</h3>
                          <p className="sa-tabular truncate font-mono text-[11px] text-koma-muted">
                            #{tenant.id} {tenant.subdomain ? `· ${tenant.subdomain}.komafood.com.br` : ""}
                          </p>
                          {tenant.subdomain && (
                            <a
                              href={`/c/${tenant.subdomain}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] underline"
                              style={{ color: "var(--koma-accent-text)" }}
                            >
                              /c/{tenant.subdomain} <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          )}
                        </div>
                        <span
                          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                            isSuspended
                              ? "border-koma-danger-border bg-koma-danger-bg text-koma-danger-text"
                              : "border-koma-success-border bg-koma-success-bg text-koma-success-text"
                          }`}
                        >
                          {isSuspended ? "Suspenso" : tenant.status === "ACTIVE" ? "Ativo" : tenant.status}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-koma-secondary">
                        <span className="rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 font-semibold">
                          {plan?.name || tenant.plan}
                        </span>
                        <span>{paymentStatusLabel(tenant.onlinePaymentStatus, tenant.onlinePaymentProvider)}</span>
                        <span>· {attentionLabels[operational?.priority || "unverified"]}</span>
                        {billingStateLabel && (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                              tenant.billing?.status === "restricted" || tenant.billing?.status === "overdue"
                                ? "border-koma-danger-border bg-koma-danger-bg text-koma-danger-text"
                                : "border-koma-border bg-koma-raised text-koma-secondary"
                            }`}
                          >
                            {billingStateLabel}
                          </span>
                        )}
                      </div>

                      <div
                        className={`grid grid-cols-2 gap-2 ${
                          attentionLoading && sortBy === "attention" ? "pointer-events-none opacity-60" : ""
                        }`}
                        aria-busy={attentionLoading && sortBy === "attention"}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedTenant(tenant)}
                          className="sa-btn-primary col-span-2 min-h-11 text-xs"
                        >
                          <Eye className="h-4 w-4" aria-hidden="true" />
                          Abrir 360°
                        </button>
                        {hasNumericId && (
                          <button
                            type="button"
                            onClick={() => setPlanManagerTenant(tenant)}
                            className="sa-btn-secondary min-h-11 text-xs"
                          >
                            <CreditCard className="h-4 w-4" aria-hidden="true" />
                            Plano
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setBenefitsTenant(tenant)}
                          className="sa-btn-secondary min-h-11 text-xs"
                        >
                          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                          Módulos
                        </button>
                        <button
                          type="button"
                          onClick={() => setTrialTenant(tenant)}
                          className="sa-btn-secondary min-h-11 text-xs"
                        >
                          <CalendarClock className="h-4 w-4" aria-hidden="true" />
                          + Dias
                        </button>
                        <button
                          type="button"
                          onClick={() => setBillingTenant(tenant)}
                          className="sa-btn-secondary min-h-11 text-xs"
                        >
                          Histórico de faturas
                        </button>
                        <button
                          type="button"
                          onClick={() => openSupportModal(tenant)}
                          className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-koma-warning-border bg-koma-warning-bg px-3 text-xs font-bold text-koma-warning-text"
                        >
                          <Headphones className="h-4 w-4" aria-hidden="true" />
                          Suporte
                        </button>
                        <button
                          type="button"
                          onClick={() => openStatusModal(tenant)}
                          className={isSuspended ? "sa-btn-secondary min-h-11 text-xs" : "sa-btn-danger min-h-11 text-xs"}
                        >
                          {isSuspended ? "Ativar" : "Travar"}
                        </button>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </div>
        </>
      )}

      {selectedTenant && (
        <SuperAdminRestaurant360
          tenant={tenants.find(item => item.id === selectedTenant.id) || selectedTenant}
          contracts={contracts}
          contractsAvailable={contractsAvailable}
          onBack={() => setSelectedTenant(null)}
          onRefreshTenant={refreshTenants}
          onEdit={tenant => openEditModal(tenant)}
          onSupport={(tenant, target) => openSupportModal(tenant, target)}
          onStatus={tenant => openStatusModal(tenant)}
          onBenefits={tenant => setBenefitsTenant(tenant)}
          onOpenTeamControls={onOpenTeamControls}
          onOpenCatalogAssistance={onOpenCatalogAssistance}
          onOpenContracts={onOpenContracts}
        />
      )}

      {editingTenant && (
        <SuperAdminDialog
          title={`Editar Estabelecimento #${editingTenant.id}`}
          onClose={() => setEditingTenant(null)}
          busy={isSubmittingEdit}
          size="md"
          testId="superadmin-edit-tenant-dialog"
          footer={(
            <>
              <button
                type="button"
                onClick={() => setEditingTenant(null)}
                disabled={isSubmittingEdit}
                className="sa-btn-secondary text-xs"
              >
                Cancelar
              </button>
              <button
                type="submit"
                form="edit-tenant-form"
                disabled={isSubmittingEdit || isLoadingOperationProfile || !editOperationProfile}
                className="sa-btn-primary text-xs"
              >
                {isSubmittingEdit ? "Salvando..." : "Salvar Alterações"}
              </button>
            </>
          )}
        >
          <form id="edit-tenant-form" onSubmit={handleSaveEdit} className="space-y-4 text-xs">
            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Nome do Estabelecimento</span>
              <input
                type="text"
                value={editName}
                onChange={event => setEditName(event.target.value)}
                required
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-koma-foreground focus:border-koma-accent focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Subdomínio / Slug</span>
              <input
                type="text"
                value={editSlug}
                onChange={event => setEditSlug(event.target.value)}
                placeholder="slug-do-restaurante"
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 font-mono text-koma-foreground focus:border-koma-accent focus:outline-none"
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-koma-border bg-koma-page p-3.5">
              <div>
                <span className="block font-semibold text-koma-secondary">Plano de assinatura</span>
                <p className="mt-1 font-bold text-koma-foreground">
                  {officialPlan(editingTenant.plan)?.name || editingTenant.plan || "Não disponível"}
                </p>
                <p className="mt-0.5 text-[10px] text-koma-subtle">
                  Mudança de plano não é permitida por esta edição genérica; use o fluxo de assinatura.
                </p>
              </div>
              {Number.isFinite(Number(editingTenant.id)) && Number(editingTenant.id) > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const target = editingTenant;
                    setEditingTenant(null);
                    setPlanManagerTenant(target);
                  }}
                  className="sa-btn-secondary min-h-10 text-xs"
                >
                  <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                  Alterar plano e cobrança
                </button>
              )}
            </div>

            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Tipo de operação</span>
              <select
                value={editOperationProfile || ""}
                onChange={event => setEditOperationProfile(event.target.value)}
                disabled={isLoadingOperationProfile || editOperationProfile === null}
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-koma-foreground focus:border-koma-accent focus:outline-none disabled:opacity-60"
              >
                {editOperationProfile === null && <option value="">Carregando configuração...</option>}
                {OPERATION_PROFILES.map(profile => (
                  <option key={profile.id} value={profile.id}>
                    {profile.label}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-[10px] text-koma-subtle">
                Este campo é somente uma configuração: não altera cardápio, preços, complementos, Caixa, Garçom ou regras de pedido automaticamente.
              </span>
            </label>

            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">
                Motivo da Alteração *
              </span>
              <textarea
                rows={2}
                value={editReason}
                onChange={event => setEditReason(event.target.value)}
                required
                placeholder="Ex.: Ajuste cadastral solicitado pelo restaurante."
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
              />
            </label>

            {editError && (
              <div role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-xs text-koma-danger-text">
                {editError}
              </div>
            )}
          </form>
        </SuperAdminDialog>
      )}

      {statusTargetTenant && (
        <SuperAdminDialog
          title={
            statusTargetTenant.status?.toUpperCase() === "SUSPENDED"
              ? `Reativar ${statusTargetTenant.name}`
              : `Travar operação — ${statusTargetTenant.name}`
          }
          onClose={() => setStatusTargetTenant(null)}
          busy={isSubmittingStatus}
          size="sm"
          testId="superadmin-status-dialog"
          footer={(
            <>
              <button
                type="button"
                onClick={() => setStatusTargetTenant(null)}
                disabled={isSubmittingStatus}
                className="sa-btn-secondary text-xs"
              >
                Cancelar
              </button>
              <button
                type="submit"
                form="status-change-form"
                disabled={isSubmittingStatus}
                className={
                  statusTargetTenant.status?.toUpperCase() === "SUSPENDED"
                    ? "sa-btn-primary text-xs"
                    : "sa-btn-danger text-xs"
                }
              >
                {isSubmittingStatus
                  ? "Processando..."
                  : statusTargetTenant.status?.toUpperCase() === "SUSPENDED"
                    ? "Confirmar Reativação"
                    : "Confirmar Suspensão"}
              </button>
            </>
          )}
        >
          <form id="status-change-form" onSubmit={handleConfirmStatusChange} className="space-y-4 text-xs">
            <div
              className={`flex gap-2.5 rounded-xl border p-3.5 ${
                statusTargetTenant.status?.toUpperCase() === "SUSPENDED"
                  ? "border-koma-success-border bg-koma-success-bg text-koma-success-text"
                  : "border-koma-danger-border bg-koma-danger-bg text-koma-danger-text"
              }`}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              {statusTargetTenant.status?.toUpperCase() === "SUSPENDED" ? (
                <p>
                  O restaurante <strong>{statusTargetTenant.name}</strong> voltará a operar normalmente no Caixa,
                  Garçom e Cardápio Digital assim que confirmar.
                </p>
              ) : (
                <p>
                  Suspender <strong>{statusTargetTenant.name}</strong> bloqueia imediatamente o Caixa/Garçom e impede
                  novos pedidos públicos.
                </p>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {(statusTargetTenant.status?.toUpperCase() === "SUSPENDED"
                  ? REACTIVATE_QUICK_REASONS
                  : SUSPEND_QUICK_REASONS
                ).map(item => (
                  <button
                    key={item}
                    type="button"
                    disabled={isSubmittingStatus}
                    onClick={() => setStatusReason(item)}
                    className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-1 text-[11px] font-medium text-koma-secondary hover:border-koma-border-strong hover:text-koma-foreground"
                  >
                    {item}
                  </button>
                ))}
              </div>

              <label className="block">
                <span className="mb-1.5 block font-semibold text-koma-secondary">
                  Motivo da{" "}
                  {statusTargetTenant.status?.toUpperCase() === "SUSPENDED" ? "Reativação" : "Suspensão"} *
                </span>
                <textarea
                  rows={3}
                  value={statusReason}
                  onChange={event => setStatusReason(event.target.value)}
                  required
                  placeholder={
                    statusTargetTenant.status?.toUpperCase() === "SUSPENDED"
                      ? "Ex.: Pagamento da fatura confirmado."
                      : "Ex.: Inadimplência da assinatura SaaS."
                  }
                  className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
                />
              </label>
            </div>

            {statusError && (
              <div role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-xs text-koma-danger-text">
                {statusError}
              </div>
            )}
          </form>
        </SuperAdminDialog>
      )}

      {billingTenant && <SuperAdminBillingHistory tenant={billingTenant} onClose={() => setBillingTenant(null)} />}

      {showNewTenantModal && (
        <SuperAdminNewTenantModal
          onClose={() => setShowNewTenantModal(false)}
          onCreated={refreshTenants}
        />
      )}

      {supportTenant && (
        <SuperAdminSupportModal
          tenant={supportTenant}
          target={supportTarget}
          onClose={closeSupportModal}
          onSessionStarted={closeSupportModal}
        />
      )}
    </div>
  );
}

export default SuperAdminTenantsTab;
