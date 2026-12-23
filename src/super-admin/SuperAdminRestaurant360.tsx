import { parseBackendTimestamp } from "../utils/dateTime";
import { paymentStatusLabel } from "./paymentStatusLabel";
import { supportTargetForCockpit } from "./supportNavigation";
import { summarizeIncidents } from "./incidentSummary";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  BarChart2,
  CalendarClock,
  Cpu,
  CreditCard,
  ExternalLink,
  Headphones,
  History,
  Layers,
  Link2,
  Lock,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Store,
  Unlock,
  UsersRound,
  Wrench,
  AlertTriangle,
} from "lucide-react";
import { formatCurrency, getSubscriptionPlan } from "../config/subscriptionPlans";
import { SuperAdminContractInviteCard, type ContractInviteGenerateInput, type ContractInviteGeneratedResult } from "./SuperAdminContractInviteCard";
import { SuperAdminCreateIssueModal } from "./SuperAdminCreateIssueModal";
import { SuperAdminDevicesTab } from "./SuperAdminDevicesTab";
import { SuperAdminOnboardingQaCard, type OperationalQaSnapshot } from "./SuperAdminOnboardingQaCard";
import { SuperAdminReleaseModal } from "./SuperAdminReleaseModal";
import { SuperAdminSubscriptionManagerModal } from "./SuperAdminSubscriptionManagerModal";
import { SuperAdminSupportLinksCatalog } from "./SuperAdminSupportLinksCatalog";
import { SuperAdminSupportToolkitModal } from "./SuperAdminSupportToolkitModal";
import { SuperAdminTrialModal } from "./SuperAdminTrialModal";
import type { ContractInboxItem } from "./SuperAdminContractsTab";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import type { SupportNavigationTarget } from "./SuperAdminSupportModal";
import { SuperAdminMultistore } from './SuperAdminMultistore';
import { SuperAdminAuditTab } from "./SuperAdminAuditTab";
import type { Tenant } from "./superAdminTypes";

type OperationMode = "consumo_local" | "retirada" | "delivery";

type SectionId =
  | "summary"
  | "implementation"
  | "plan"
  | "team"
  | "payments"
  | "devices"
  | "operation"
  | "support"
  | "history";

type LinkedIssue = {
  id: number;
  provider: string;
  external_issue_id: string;
  external_identifier: string;
  external_url: string;
  title: string;
  status: string;
  priority: string;
  actor: string;
  created_at: string | null;
};

type TenantAnalytics = {
  posthog: {
    operational_dashboard_url: string;
    events_url: string;
    project_id: string;
  };
};

type TenantPrintStatus = {
  configured?: boolean;
  status: "online" | "offline" | "degraded" | "not_configured";
  agent_id: string | null;
  version: string | null;
  is_primary: boolean;
  last_seen_at: string | null;
  seconds_since_heartbeat: number | null;
  queue: {
    pending: number;
    claimed: number;
    failed: number;
  };
  last_job: {
    id: string;
    status: string;
    document_type: string;
    printer_name: string | null;
    created_at: string | null;
  } | null;
  last_error: string | null;
};

type TrialRecord = {
  restaurantId: string;
  trialStatus: "active" | "expired" | "ended" | "converted" | "not_started";
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  daysRemaining: number;
};

type ReleasePreview = {
  restaurant: { operationProfile?: string | null };
  subscription: {
    status: string;
    billingCycle: string;
    paymentMethod: string | null;
    trialStartedAt: string | null;
    trialEndsAt: string | null;
  } | null;
  steps: Record<"profile" | "hours" | "catalog" | "operations", boolean>;
  operations?: {
    configured?: boolean;
    ready?: boolean;
    orderTypes?: string[];
    tableMapEnabled?: boolean;
    blockers?: string[];
    capabilities?: {
      dineIn?: { enabled?: boolean; ready?: boolean };
      pickup?: { enabled?: boolean; ready?: boolean };
      delivery?: { enabled?: boolean; ready?: boolean };
    };
  };
  counts?: { tables?: number; activeProducts?: number };
  catalogAssistance?: { status?: string; filename?: string } | null;
  progress?: { completed?: number; total?: number };
  payments?: { mercadoPagoConnected?: boolean; pixOnlineAvailable?: boolean };
  onboarding?: {
    mode?: string;
    releaseState?: string;
    operationReleased?: boolean;
    requiresKomaRelease?: boolean;
  };
  operationalQa?: OperationalQaSnapshot | null;
  readiness?: {
    configurationComplete?: boolean;
    trialStarted?: boolean;
    operationReleased?: boolean;
    readyToOperate?: boolean;
    blockers?: string[];
  };
  readyForRelease: boolean;
  trialStarted: boolean;
};

type TenantIncident = {
  id: string;
  tenant_id: number;
  tenant_name: string;
  source: "outbox" | "mercado_pago" | "impressao" | "acesso" | "tenant" | string;
  severity: "critical" | "high" | "medium" | "low" | "info" | string;
  title: string;
  detail: string;
  evidence: Record<string, unknown>;
  detected_at: string;
  last_seen_at?: string | null;
  recommended_action: string;
  action_available?: boolean;
  action_type?: string | null;
  action_target_id?: string | null;
};

type CapabilitySnapshot = {
  plan: string;
  baseline: Record<string, boolean>;
  overrides: Record<string, { enabled: boolean; source: string }>;
  effective: Record<string, boolean>;
};

type BillingSnapshot = {
  subscription: {
    status: string;
    nextDueAt?: { fortalezaDate?: string | null; utc?: string | null } | null;
    currentPeriodEnd?: { fortalezaDate?: string | null; utc?: string | null } | null;
    lastPaidAt?: { fortalezaDate?: string | null; utc?: string | null } | null;
  } | null;
  invoices?: Array<{
    id: string;
    period: string;
    status: string;
    totalAmount?: string | null;
    dueAt?: { fortalezaDate?: string | null; utc?: string | null } | null;
    paidAt?: { fortalezaDate?: string | null; utc?: string | null } | null;
  }>;
};

function formatFortalezaBrDate(value?: string | null): string {
  if (!value) return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (match) return `${match[3]}/${match[2]}/${match[1]}`;
  return formatDate(value);
}

function billingStatusLabel(status?: string | null): string {
  if (status === "active") return "Ativa";
  if (status === "past_due") return "Em atraso";
  if (status === "trialing") return "Período grátis";
  if (status === "paused") return "Pausada";
  if (status === "canceled") return "Cancelada";
  return status || "Não configurada";
}

function latestInvoiceStatusLabel(status?: string | null): string {
  if (status === "paid") return "Fatura quitada";
  if (status === "open") return "Fatura em aberto";
  if (status === "refunded") return "Fatura estornada";
  if (status === "canceled" || status === "void") return "Fatura cancelada";
  return status || "Sem fatura";
}

type AccessDetail = {
  totalUsers: number;
  activeUsers: number;
  inactiveUsers: number;
  pendingUsers: number;
  activeAdmins: number;
  diagnostics: Array<{
    severity: "critical" | "warning" | "info";
    code: string;
    message: string;
    action: string;
  }>;
  users: Array<{
    id: string;
    name: string;
    email?: string | null;
    phone?: string | null;
    role: string;
    status: "ativo" | "inativo" | "pendente_ativacao";
    createdAt?: string | null;
    inviteEmailStatus?: string | null;
    inviteExpiresAt?: string | null;
    inviteExpired?: boolean | null;
  }>;
};

interface SuperAdminRestaurant360Props {
  tenant: Tenant;
  contracts: ContractInboxItem[];
  contractsAvailable: boolean;
  operatorPermissions?: readonly string[] | null;
  onBack: () => void;
  onRefreshTenant: () => void;
  onEdit: (tenant: Tenant) => void;
  onSupport: (tenant: Tenant, target?: SupportNavigationTarget) => void;
  onStatus: (tenant: Tenant) => void;
  onBenefits: (tenant: Tenant) => void;
  onOpenTeamControls: () => void;
  onOpenCatalogAssistance: () => void;
  onOpenContracts: () => void;
}

export function hasSuperAdminPermission(
  permissions: readonly string[] | null | undefined,
  required: string | readonly string[],
): boolean {
  if (permissions == null) return true;
  if (permissions.includes("*")) return true;
  const list = Array.isArray(required) ? required : [required];
  return list.some(perm => permissions.includes(perm));
}

const sections: Array<{
  id: SectionId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: "summary", label: "Resumo", icon: Store },
  { id: "implementation", label: "Implantação", icon: Sparkles },
  { id: "plan", label: "Plano & benefícios", icon: ShieldCheck },
  { id: "team", label: "Equipe", icon: UsersRound },
  { id: "payments", label: "Pagamentos", icon: CreditCard },
  { id: "devices", label: "Dispositivos", icon: Cpu },
  { id: "operation", label: "Operação", icon: Wrench },
  { id: "support", label: "Links & Suporte", icon: Link2 },
  { id: "history", label: "Histórico", icon: History },
];

const stepLabels: Record<keyof ReleasePreview["steps"], string> = {
  profile: "Dados do restaurante",
  hours: "Horários",
  catalog: "Produto ativo",
  operations: "Modalidades",
};

function formatDate(value?: string | null) {
  if (!value) return "—";
  const parsed = parseBackendTimestamp(value);
  return parsed ? parsed.toLocaleString("pt-BR") : "—";
}

function trialStatusLabel(status?: TrialRecord["trialStatus"] | null) {
  if (status === "active") return "Ativo";
  if (status === "expired") return "Expirado";
  if (status === "ended") return "Encerrado";
  if (status === "converted") return "Convertido";
  return "Não iniciado";
}

function formatContractMoney(value?: string | null) {
  if (value == null || value === "") return "—";
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? formatCurrency(parsed) : "—";
}

function formatContractRate(value?: string | null) {
  if (value == null || value === "") return "—";
  const parsed = Number(value);
  return Number.isFinite(parsed)
    ? (parsed * 100).toFixed(2).replace(".", ",") + "%"
    : "—";
}


export const READINESS_BLOCKER_LABELS: Record<string, string> = {
  profile: "Dados do restaurante pendentes",
  hours: "Horários de funcionamento pendentes",
  catalog: "Cardápio ainda sem produto ativo",
  operations: "Configuração operacional incompleta",
  trial: "Aguardando revisão e liberação KÔMA",
  test_order: "Primeiro pedido de teste ainda não concluído",
};

const OPERATION_BLOCKER_LABELS: Record<string, string> = {
  order_types: "Modalidades de atendimento não configuradas",
  dine_in_tables: "Salão usa mapa de mesas, mas não há mesas cadastradas",
  delivery_configuration: "Delivery ativo com configuração de entrega incompleta",
  service_charge: "Taxa de serviço ativa com percentual inválido",
};

function blockerLabel(code: string, labels: Record<string, string>) {
  return labels[code] || code.replaceAll("_", " ");
}

function formatBlockers(codes: string[] | undefined, labels: Record<string, string>) {
  return codes?.length ? codes.map(code => blockerLabel(code, labels)).join(" · ") : "";
}

export function SuperAdminRestaurant360({
  tenant,
  contracts,
  contractsAvailable,
  operatorPermissions,
  onBack,
  onRefreshTenant,
  onEdit,
  onSupport,
  onStatus,
  onBenefits,
  onOpenTeamControls,
  onOpenCatalogAssistance,
  onOpenContracts,
}: SuperAdminRestaurant360Props) {
  const [fetchedPermissions, setFetchedPermissions] = useState<string[] | null>(null);
  const [section, setSection] = useState<SectionId>("summary");
  const [trial, setTrial] = useState<TrialRecord | null>(null);
  const [trialAvailable, setTrialAvailable] = useState(false);
  const [release, setRelease] = useState<ReleasePreview | null>(null);
  const [access, setAccess] = useState<AccessDetail | null>(null);
  const [incidents, setIncidents] = useState<TenantIncident[]>([]);
  const [incidentsAvailable, setIncidentsAvailable] = useState(false);
  const [capabilities, setCapabilities] = useState<CapabilitySnapshot | null>(null);
  const [capabilitiesAvailable, setCapabilitiesAvailable] = useState(false);
  const [billingSnapshot, setBillingSnapshot] = useState<BillingSnapshot | null>(null);
  const [billingAvailable, setBillingAvailable] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [trialOpen, setTrialOpen] = useState(false);
  const [subscriptionManagerOpen, setSubscriptionManagerOpen] = useState(false);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [supportToolkitOpen, setSupportToolkitOpen] = useState(false);
  const [supportToolkitTab, setSupportToolkitTab] = useState<"links" | "investigate">("links");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteNotice, setInviteNotice] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [operationsEditing, setOperationsEditing] = useState(false);
  const [operationModes, setOperationModes] = useState<OperationMode[]>([]);
  const [operationReason, setOperationReason] = useState("");
  const [operationBusy, setOperationBusy] = useState(false);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [operationNotice, setOperationNotice] = useState<string | null>(null);
  const [incidentAction, setIncidentAction] = useState<TenantIncident | null>(null);
  const [incidentReason, setIncidentReason] = useState("");
  const [incidentBusy, setIncidentBusy] = useState(false);
  const [incidentActionError, setIncidentActionError] = useState<string | null>(null);
  const [incidentActionNotice, setIncidentActionNotice] = useState<string | null>(null);
  const [linkedIssues, setLinkedIssues] = useState<LinkedIssue[]>([]);
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [issuesSyncing, setIssuesSyncing] = useState(false);
  const [analytics, setAnalytics] = useState<TenantAnalytics | null>(null);
  const [printStatus, setPrintStatus] = useState<TenantPrintStatus | null>(null);
  const [printStatusLoading, setPrintStatusLoading] = useState(false);
  const [createIssueOpen, setCreateIssueOpen] = useState(false);
  const [issuesError, setIssuesError] = useState<string | null>(null);
  const [printStatusError, setPrintStatusError] = useState<string | null>(null);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const mainRequest = useRef(0);
  const mainAbort = useRef<AbortController | null>(null);
  const issueRequest = useRef(0);
  const issueAbort = useRef<AbortController | null>(null);
  const printRequest = useRef(0);
  const printAbort = useRef<AbortController | null>(null);
  const analyticsRequest = useRef(0);
  const analyticsAbort = useRef<AbortController | null>(null);
  const hasLoadedTenantRef = useRef(false);
  const operationBusyRef = useRef(false);
  const incidentBusyRef = useRef(false);
  const inviteBusyRef = useRef(false);

  const loadIssues = useCallback(async (refreshLive = false, preserveExisting = false) => {
    issueAbort.current?.abort();
    const controller = new AbortController();
    issueAbort.current = controller;
    const request = ++issueRequest.current;
    if (!preserveExisting) setLinkedIssues([]);
    setIssuesError(null);
    setIssuesLoading(!preserveExisting);
    setIssuesSyncing(refreshLive || preserveExisting);
    try {
      const url = `/api/super-admin/restaurantes/${tenant.id}/issues${refreshLive ? "?refresh_live=true" : ""}`;
      const res = await superAdminFetch(url, { signal: controller.signal });
      if (request !== issueRequest.current || controller.signal.aborted) return;
      if (!res.ok) throw new Error(`Consulta de issues indisponível (HTTP ${res.status}).`);
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error("Resposta de issues inválida.");
      if (request === issueRequest.current && !controller.signal.aborted) setLinkedIssues(data);
    } catch (error) {
      if (request === issueRequest.current && !controller.signal.aborted) setIssuesError(superAdminErrorMessage(error));
    } finally {
      if (request === issueRequest.current) {
        setIssuesLoading(false);
        setIssuesSyncing(false);
      }
    }
  }, [tenant.id]);

  const loadAnalytics = useCallback(async (preserveExisting = false) => {
    analyticsAbort.current?.abort();
    const controller = new AbortController();
    analyticsAbort.current = controller;
    const request = ++analyticsRequest.current;
    if (!preserveExisting) setAnalytics(null);
    setAnalyticsError(null);
    try {
      const res = await superAdminFetch(`/api/super-admin/restaurantes/${tenant.id}/analytics`, { signal: controller.signal });
      if (request !== analyticsRequest.current || controller.signal.aborted) return;
      if (!res.ok) throw new Error(`Links PostHog indisponíveis (HTTP ${res.status}).`);
      const data = await res.json();
      if (!data?.posthog?.operational_dashboard_url || !data?.posthog?.events_url) throw new Error("Resposta de links PostHog inválida.");
      if (request === analyticsRequest.current && !controller.signal.aborted) setAnalytics(data);
    } catch (error) {
      if (request === analyticsRequest.current && !controller.signal.aborted) setAnalyticsError(superAdminErrorMessage(error));
    }
  }, [tenant.id]);

  const loadPrintStatus = useCallback(async (preserveExisting = false) => {
    printAbort.current?.abort();
    const controller = new AbortController();
    printAbort.current = controller;
    const request = ++printRequest.current;
    if (!preserveExisting) setPrintStatus(null);
    setPrintStatusError(null);
    setPrintStatusLoading(true);
    try {
      const res = await superAdminFetch(`/api/super-admin/restaurantes/${tenant.id}/print-status`, { signal: controller.signal });
      if (request !== printRequest.current || controller.signal.aborted) return;
      if (!res.ok) throw new Error(`Diagnóstico de impressão indisponível (HTTP ${res.status}).`);
      const data = await res.json();
      if (!data || !["online", "offline", "degraded", "not_configured"].includes(data.status) ||
        ![data.queue?.pending, data.queue?.claimed, data.queue?.failed].every(value => typeof value === "number" && Number.isFinite(value) && value >= 0)) {
        throw new Error("Resposta de impressão inválida; fila não verificada.");
      }
      if (request === printRequest.current && !controller.signal.aborted) setPrintStatus(data);
    } catch (error) {
      if (request === printRequest.current && !controller.signal.aborted) setPrintStatusError(superAdminErrorMessage(error));
    } finally {
      if (request === printRequest.current) setPrintStatusLoading(false);
    }
  }, [tenant.id]);

  const effectivePermissions = operatorPermissions !== undefined ? operatorPermissions : fetchedPermissions;
  const canViewBilling = hasSuperAdminPermission(effectivePermissions, ["billing:read", "billing:manage"]);
  const canManageCapabilities = hasSuperAdminPermission(effectivePermissions, "capabilities:manage");
  const canManageTrial = hasSuperAdminPermission(effectivePermissions, ["onboarding:manage", "billing:trial:extend", "billing:manage"]);
  const canSuspendTenant = hasSuperAdminPermission(effectivePermissions, "tenants:suspend");
  const canManageSupport = hasSuperAdminPermission(effectivePermissions, "support:manage");
  const canManageTenants = hasSuperAdminPermission(effectivePermissions, "tenants:manage");
  const canManageOnboarding = hasSuperAdminPermission(effectivePermissions, ["onboarding:manage", "billing:operation:release"]);
  const canEditOperations = hasSuperAdminPermission(effectivePermissions, "onboarding:manage");
  const canManageCommercial = hasSuperAdminPermission(effectivePermissions, "commercial:manage");
  const canReissueActivationInvite = hasSuperAdminPermission(effectivePermissions, ["commercial:manage", "onboarding:manage", "tenants:manage"]);
  const canResolveIncidents = hasSuperAdminPermission(effectivePermissions, ["incidents:resolve", "playbooks:execute"]);
  const canCreateIssue = hasSuperAdminPermission(effectivePermissions, ["support:manage", "incidents:resolve", "platform:integrations:manage"]);

  useEffect(() => {
    if (operatorPermissions !== undefined) return;
    const controller = new AbortController();
    superAdminFetch("/api/super-admin/operators/me", { signal: controller.signal })
      .then(async res => {
        if (!res.ok || controller.signal.aborted) return;
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (Array.isArray(body?.permissions)) {
          setFetchedPermissions(body.permissions.filter((item: unknown): item is string => typeof item === "string"));
        }
      })
      .catch(() => { /* Keep fallback when /operators/me is unavailable. */ });
    return () => controller.abort();
  }, [operatorPermissions]);

  const linkedContract = useMemo(
    () => contracts.find(item => item.linkedRestaurantId === tenant.id) || null,
    [contracts, tenant.id],
  );
  const plan = getSubscriptionPlan(tenant.plan);
  const suspended = tenant.status?.toUpperCase() === "SUSPENDED";

  const loadData = useCallback(async (options?: { background?: boolean }) => {
    mainAbort.current?.abort();
    const controller = new AbortController();
    mainAbort.current = controller;
    const request = ++mainRequest.current;
    const preserveExisting = Boolean(options?.background || hasLoadedTenantRef.current);

    if (preserveExisting) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    const nextErrors: string[] = [];
    void loadIssues(false, preserveExisting);
    void loadAnalytics(preserveExisting);
    void loadPrintStatus(preserveExisting);

    const results = await Promise.allSettled([
      superAdminFetch("/api/super-admin/trials", { signal: controller.signal }).then(async response => {
        const body = await response.json();
        if (!response.ok || !Array.isArray(body)) {
          throw new Error(body?.detail || "Período grátis indisponível.");
        }
        return (body as TrialRecord[]).find(item => item.restaurantId === tenant.id) || null;
      }),
      superAdminFetch("/api/super-admin/onboarding/restaurantes/" + tenant.id + "/release", { signal: controller.signal }).then(async response => {
        const body = await response.json();
        if (!response.ok || !body?.steps || typeof body.steps !== "object") throw new Error(body?.detail || "Implantação indisponível.");
        return body as ReleasePreview;
      }),
      superAdminFetch("/api/super-admin/access/restaurantes/" + tenant.id, { signal: controller.signal }).then(async response => {
        const body = await response.json();
        if (!response.ok || !Array.isArray(body?.users)) throw new Error(body?.detail || "Equipe indisponível.");
        return body as AccessDetail;
      }),
      superAdminFetch("/api/super-admin/incidents?tenant_id=" + encodeURIComponent(tenant.id), { signal: controller.signal }).then(async response => {
        const body = await response.json();
        if (!response.ok || !Array.isArray(body)) {
          throw new Error(body?.detail || "Incidentes operacionais indisponíveis.");
        }
        return body as TenantIncident[];
      }),
      superAdminFetch("/api/super-admin/restaurantes/" + tenant.id + "/capabilities", { signal: controller.signal }).then(async response => {
        const body = await response.json();
        if (!response.ok || !body || typeof body !== "object") {
          throw new Error(body?.detail || "Recursos efetivos indisponíveis.");
        }
        return body as CapabilitySnapshot;
      }),
      canViewBilling
        ? superAdminFetch("/api/super-admin/billing/restaurants/" + encodeURIComponent(String(tenant.id)) + "/subscription", {
            signal: controller.signal,
          }).then(async response => {
            const body = await response.json();
            if (!response.ok || !body || typeof body !== "object") {
              throw new Error(body?.detail || "Assinatura KÔMA indisponível.");
            }
            return body as BillingSnapshot;
          })
        : Promise.resolve(null),
    ]);

    if (request !== mainRequest.current || controller.signal.aborted) return;

    if (results[0].status === "fulfilled") {
      setTrial(results[0].value as TrialRecord | null);
      setTrialAvailable(true);
    } else {
      if (!preserveExisting) {
        setTrial(null);
        setTrialAvailable(false);
      }
      nextErrors.push("Trial: " + superAdminErrorMessage(results[0].reason));
    }

    if (results[1].status === "fulfilled") setRelease(results[1].value as ReleasePreview);
    else {
      if (!preserveExisting) setRelease(null);
      nextErrors.push("Implantação: " + superAdminErrorMessage(results[1].reason));
    }

    if (results[2].status === "fulfilled") setAccess(results[2].value as AccessDetail);
    else {
      if (!preserveExisting) setAccess(null);
      nextErrors.push("Equipe: " + superAdminErrorMessage(results[2].reason));
    }

    if (results[3].status === "fulfilled") {
      setIncidents(results[3].value as TenantIncident[]);
      setIncidentsAvailable(true);
    } else {
      if (!preserveExisting) {
        setIncidents([]);
        setIncidentsAvailable(false);
      }
      nextErrors.push("Incidentes: " + superAdminErrorMessage(results[3].reason));
    }

    if (results[4].status === "fulfilled") {
      setCapabilities(results[4].value as CapabilitySnapshot);
      setCapabilitiesAvailable(true);
    } else {
      if (!preserveExisting) {
        setCapabilities(null);
        setCapabilitiesAvailable(false);
      }
      nextErrors.push("Recursos: " + superAdminErrorMessage(results[4].reason));
    }

    if (results[5].status === "fulfilled" && results[5].value) {
      setBillingSnapshot(results[5].value as BillingSnapshot);
      setBillingAvailable(true);
    } else if (!canViewBilling || results[5].status === "rejected") {
      if (!preserveExisting) {
        setBillingSnapshot(null);
        setBillingAvailable(false);
      }
    }

    hasLoadedTenantRef.current = true;
    setErrors(nextErrors);
    setLoading(false);
    setRefreshing(false);
  }, [tenant.id, canViewBilling, loadAnalytics, loadIssues, loadPrintStatus]);

  useEffect(() => {
    mainAbort.current?.abort();
    issueAbort.current?.abort();
    printAbort.current?.abort();
    analyticsAbort.current?.abort();
    mainRequest.current += 1;
    issueRequest.current += 1;
    printRequest.current += 1;
    analyticsRequest.current += 1;
    hasLoadedTenantRef.current = false;

    setTrial(null);
    setTrialAvailable(false);
    setRelease(null);
    setAccess(null);
    setIncidents([]);
    setIncidentsAvailable(false);
    setCapabilities(null);
    setCapabilitiesAvailable(false);
    setBillingSnapshot(null);
    setBillingAvailable(false);
    setLinkedIssues([]);
    setPrintStatus(null);
    setAnalytics(null);
    setErrors([]);
    setOperationsEditing(false);
    setOperationModes([]);
    setOperationReason("");
    setOperationError(null);
    setOperationNotice(null);
    setIncidentAction(null);
    setIncidentReason("");
    setIncidentActionError(null);
    setIncidentActionNotice(null);
    setInviteNotice(null);
    setInviteError(null);

    void loadData();

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void loadData({ background: true });
      }
    };
    const handleCentralSync = (event: Event) => {
      const detail = (event as CustomEvent<{ scopes?: string[]; scope?: string }>).detail;
      const scopes = Array.isArray(detail?.scopes) ? detail.scopes : detail?.scope ? [detail.scope] : ["all"];
      if (scopes.some(s => s === "all" || s === "billing" || s === "tenants" || s === "incidents")) {
        void loadData({ background: true });
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("koma:super-admin-sync", handleCentralSync);
    return () => {
      mainRequest.current += 1;
      issueRequest.current += 1;
      printRequest.current += 1;
      analyticsRequest.current += 1;
      mainAbort.current?.abort();
      issueAbort.current?.abort();
      printAbort.current?.abort();
      analyticsAbort.current?.abort();
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("koma:super-admin-sync", handleCentralSync);
    };
  }, [tenant.id, loadData]);

  const refreshAll = async () => {
    onRefreshTenant();
    await loadData({ background: true });
  };

  const readySteps = release ? Object.values(release.steps).filter(Boolean).length : null;
  const criticalIncidentCount = incidents.filter(item => item.severity === "critical" || item.severity === "high").length;
  const incidentSummary = useMemo(() => summarizeIncidents(incidents), [incidents]);
  const printingIncidents = incidents.filter(item => item.source === "impressao");
  const printingEnabled = capabilitiesAvailable ? capabilities?.effective?.printing === true : null;

  const incidentTone = (severity: string) => {
    if (severity === "critical" || severity === "high") return "border-rose-900/60 bg-rose-950/20 text-rose-200";
    if (severity === "medium") return "border-amber-900/60 bg-amber-950/20 text-amber-200";
    if (severity === "low") return "border-zinc-700 bg-zinc-900/40 text-koma-secondary";
    return "border-zinc-800 bg-koma-page text-koma-muted";
  };

  const incidentSourceLabel = (source: string) => {
    if (source === "mercado_pago") return "Mercado Pago";
    if (source === "asaas_saas") return "Asaas · Assinaturas";
    if (source === "impressao") return "Impressão";
    if (source === "outbox") return "Integrações / Outbox";
    if (source === "acesso") return "Acesso";
    if (source === "tenant") return "Restaurante";
    return source;
  };

  const openOperationsEditor = () => {
    const current = (release?.operations?.orderTypes || [])
      .filter((value): value is OperationMode => (
        value === "consumo_local" || value === "retirada" || value === "delivery"
      ));
    setOperationModes(current);
    setOperationReason("");
    setOperationError(null);
    setOperationNotice(null);
    setOperationsEditing(true);
  };

  const toggleOperationMode = (mode: OperationMode) => {
    setOperationModes(current => (
      current.includes(mode)
        ? current.filter(item => item !== mode)
        : [...current, mode]
    ));
  };

  const saveOperationModes = async () => {
    if (operationBusy || operationBusyRef.current) return;
    if (operationModes.length === 0) {
      setOperationError("Selecione ao menos uma modalidade.");
      return;
    }
    if (operationReason.trim().length < 3) {
      setOperationError("Informe um motivo administrativo com pelo menos 3 caracteres.");
      return;
    }

    operationBusyRef.current = true;
    setOperationBusy(true);
    setOperationError(null);
    setOperationNotice(null);
    try {
      const response = await superAdminFetch(
        "/api/super-admin/onboarding/restaurantes/" + tenant.id + "/operations",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            order_types: operationModes,
            reason: operationReason.trim(),
          }),
        },
      );
      const body = await response.json();
      if (!response.ok) throw new Error(body?.detail || "Não foi possível atualizar as modalidades.");
      setRelease(body as ReleasePreview);
      setOperationReason("");
      setOperationNotice("Modalidades atualizadas com auditoria. Configurações especializadas não foram alteradas.");
      setOperationsEditing(false);
      onRefreshTenant();
    } catch (error) {
      setOperationError(superAdminErrorMessage(error));
    } finally {
      operationBusyRef.current = false;
      setOperationBusy(false);
    }
  };

  const executeIncidentAction = async () => {
    if (!incidentAction?.action_available || !incidentAction.action_type || !incidentAction.action_target_id || incidentBusy || incidentBusyRef.current) return;
    if (incidentReason.trim().length < 3) {
      setIncidentActionError("Informe um motivo administrativo com pelo menos 3 caracteres.");
      return;
    }

    incidentBusyRef.current = true;
    setIncidentBusy(true);
    setIncidentActionError(null);
    setIncidentActionNotice(null);
    try {
      const response = await superAdminFetch("/api/super-admin/incidents/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenant_id: incidentAction.tenant_id,
          action_type: incidentAction.action_type,
          target_id: incidentAction.action_target_id,
          reason: incidentReason.trim(),
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body?.detail || "Não foi possível executar a ação corretiva.");

      setIncidentActionNotice(body?.message || "Ação corretiva executada e auditada.");
      setIncidentReason("");
      setIncidentAction(null);
      await loadData({ background: true });
    } catch (error) {
      setIncidentActionError(superAdminErrorMessage(error));
    } finally {
      incidentBusyRef.current = false;
      setIncidentBusy(false);
    }
  };

  const reissueActivationInvite = async () => {
    if (!linkedContract || inviteBusy || inviteBusyRef.current) return;
    inviteBusyRef.current = true;
    setInviteBusy(true);
    setInviteNotice(null);
    setInviteError(null);
    try {
      const response = await superAdminFetch(
        "/api/super-admin/signups/" + encodeURIComponent(linkedContract.protocol) + "/activation-invite",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reason: "Reemissão do convite inicial pela ficha Restaurante 360",
          }),
        },
      );
      const body = await response.json();
      if (!response.ok) throw new Error(body?.detail || "Não foi possível reemitir o convite inicial.");
      setInviteNotice("Novo convite agendado. O link anterior foi invalidado.");
      await loadData({ background: true });
    } catch (error) {
      setInviteError(superAdminErrorMessage(error));
    } finally {
      inviteBusyRef.current = false;
      setInviteBusy(false);
    }
  };

  const handleGenerateContractInvite = async (
    input: ContractInviteGenerateInput,
  ): Promise<ContractInviteGeneratedResult> => {
    if (linkedContract) {
      throw new Error("Este restaurante já possui contrato vinculado.");
    }
    const response = await superAdminFetch("/api/super-admin/contracts/invite", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        restaurant_id: Number(tenant.id),
        billing_cycle: input.billing_cycle,
        expires_hours: 72,
        payment_method_type: input.payment_method_type,
        auto_release_on_accept: input.auto_release_on_accept,
        reason: "Link único de aceite contratual gerado pela ficha Restaurante 360",
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(body?.detail || "Não foi possível gerar o link de aceite.");
    }
    return {
      inviteUrl: String(body.inviteUrl || body.invitePath || ""),
      paymentMethodType: body.paymentMethodType ?? input.payment_method_type,
      autoReleaseOnAccept: Boolean(body.autoReleaseOnAccept ?? input.auto_release_on_accept),
      expiresAt: body.expiresAt ?? null,
    };
  };

  const cockpitItems = release ? [
    {
      key: "contract",
      label: "Contratação",
      state: !contractsAvailable
        ? "unknown"
        : linkedContract
          ? "ready"
          : release.onboarding?.mode === "commercial"
            ? "blocked"
            : "optional",
      detail: !contractsAvailable
        ? "Fonte de contratações indisponível"
        : linkedContract
          ? "Contrato vinculado · " + (linkedContract.status === "ACTIVATED" ? "ativado" : "ativação pendente")
          : release.onboarding?.mode === "commercial"
            ? "Implantação comercial sem contrato vinculado"
            : (tenant.accountType || "real") === "real"
              ? "Cliente real histórico · sem contrato digital vinculado"
              : "Conta de teste/QA · sem contratação comercial",
      evidence: linkedContract
        ? "Protocolo " + linkedContract.protocol + " · billing " + (linkedContract.billingStatus || "não informado")
        : release.onboarding?.mode === "commercial"
          ? "Onboarding comercial sem ContractAcceptance vinculado ao tenant"
          : (tenant.accountType || "real") === "real"
            ? "Cadastro anterior ao fluxo de aceite digital"
            : "Modo de onboarding administrativo",
      owner: linkedContract || release.onboarding?.mode !== "commercial" ? "—" : "KÔMA",
      nextStep: linkedContract
        ? "Nenhuma ação necessária; condições congeladas estão disponíveis em Plano & benefícios."
        : release.onboarding?.mode === "commercial"
          ? "Revisar a contratação e o vínculo do restaurante antes de continuar a implantação."
          : (tenant.accountType || "real") === "real"
            ? "Preservar operação atual; formalizar contrato apenas quando aplicável."
            : "Nenhuma ação comercial obrigatória para conta de teste/QA.",
    },
    {
      key: "access",
      label: "Acesso",
      state: access ? (access.activeAdmins > 0 ? "ready" : "blocked") : "unknown",
      detail: access
        ? (access.activeAdmins > 0
          ? access.activeAdmins + " administrador(es) ativo(s)"
          : access.pendingUsers > 0
            ? access.pendingUsers + " convite(s) pendente(s)"
            : "Sem administrador ativo")
        : "Fonte de acesso indisponível",
      evidence: access ? access.totalUsers + " usuário(s) no tenant" : "—",
      owner: access && access.activeAdmins === 0 ? "KÔMA / cliente" : "—",
      nextStep: access && access.activeAdmins > 0
        ? "Nenhuma ação necessária."
        : access?.pendingUsers
          ? "Reemitir o convite inicial ou revisar o usuário pendente."
          : "Criar ou reativar um administrador.",
    },
    {
      key: "operation-profile",
      label: "Tipo de operação",
      state: release.restaurant.operationProfile ? "ready" : "unknown",
      detail: release.restaurant.operationProfile || "Não informado",
      evidence: "Metadado operacional do tenant",
      owner: "KÔMA pode corrigir",
      nextStep: "Corrigir somente se a classificação estiver errada; isso não altera o cardápio automaticamente.",
    },
    {
      key: "profile",
      label: "Dados do restaurante",
      state: release.steps.profile ? "ready" : "pending",
      detail: release.steps.profile ? "Dados essenciais preenchidos" : "Dados essenciais pendentes",
      evidence: "Readiness canônico do onboarding",
      owner: release.steps.profile ? "—" : "Cliente",
      nextStep: release.steps.profile ? "Revisar apenas se houver dado incorreto." : "Completar os dados básicos na tela canônica.",
    },
    {
      key: "hours",
      label: "Horários",
      state: release.steps.hours ? "ready" : "pending",
      detail: release.steps.hours ? "Horários estruturados" : "Horários pendentes",
      evidence: "Readiness canônico do onboarding",
      owner: release.steps.hours ? "—" : "Cliente",
      nextStep: release.steps.hours ? "Revisar somente se a rotina mudou." : "Definir os horários de funcionamento.",
    },
    {
      key: "catalog",
      label: "Cardápio",
      state: release.steps.catalog
        ? "ready"
        : release.catalogAssistance?.status
          ? "waiting"
          : "pending",
      detail: release.steps.catalog
        ? String(release.counts?.activeProducts ?? 0) + " produto(s) ativo(s)"
        : release.catalogAssistance?.status === "processing"
          ? "Fonte recebida · em preparação"
          : release.catalogAssistance?.status
            ? "Fonte recebida · aguardando estruturação"
            : "Nenhum produto ativo nem fonte assistida",
      evidence: release.catalogAssistance?.filename || "Catálogo do tenant",
      owner: release.steps.catalog ? "—" : release.catalogAssistance?.status ? "KÔMA" : "Cliente",
      nextStep: release.steps.catalog
        ? "Revisar catálogo se necessário."
        : release.catalogAssistance?.status
          ? "Estruturar e publicar a fonte assistida antes da liberação."
          : "Enviar a fonte do cardápio ou cadastrar o primeiro produto ativo.",
    },
    {
      key: "operations",
      label: "Modalidades",
      state: release.operations?.configured
        ? (release.operations?.ready ? "ready" : "blocked")
        : "pending",
      detail: release.operations?.orderTypes?.length
        ? release.operations.orderTypes.join(", ")
        : "Não configuradas",
      evidence: release.operations?.blockers?.length
        ? "Blockers: " + formatBlockers(release.operations.blockers, OPERATION_BLOCKER_LABELS)
        : "Política canônica de modalidades",
      owner: release.operations?.configured ? (release.operations?.ready ? "—" : "Cliente / KÔMA") : "Cliente",
      nextStep: release.operations?.configured && release.operations?.ready
        ? "Nenhuma ação necessária."
        : "Corrigir modalidades e resolver as configurações especializadas indicadas pelos blockers.",
    },
    {
      key: "dine-in",
      label: "Salão / mesas",
      state: release.operations?.capabilities?.dineIn?.enabled
        ? (release.operations?.tableMapEnabled
          ? (release.operations?.capabilities?.dineIn?.ready ? "ready" : "blocked")
          : "optional")
        : "optional",
      detail: release.operations?.capabilities?.dineIn?.enabled
        ? (release.operations?.tableMapEnabled
          ? String(release.counts?.tables ?? 0) + " mesa(s) cadastrada(s)"
          : "Consumo local ativo · mapa de mesas desativado")
        : "Consumo local não está ativo",
      evidence: "Readiness operacional do salão",
      owner: release.operations?.capabilities?.dineIn?.enabled && release.operations?.tableMapEnabled && !release.operations?.capabilities?.dineIn?.ready ? "KÔMA / cliente" : "—",
      nextStep: release.operations?.capabilities?.dineIn?.enabled && release.operations?.tableMapEnabled && !release.operations?.capabilities?.dineIn?.ready
        ? "Cadastrar/completar as mesas ou revisar o mapa do salão."
        : "Nenhuma ação obrigatória.",
    },
    {
      key: "delivery",
      label: "Delivery",
      state: release.operations?.capabilities?.delivery?.enabled
        ? (release.operations?.capabilities?.delivery?.ready ? "ready" : "blocked")
        : "optional",
      detail: release.operations?.capabilities?.delivery?.enabled
        ? (release.operations?.capabilities?.delivery?.ready
          ? "Configuração de entrega válida"
          : "Configuração de entrega incompleta")
        : "Delivery não está ativo",
      evidence: "Taxa/tabela/localização conforme modo configurado",
      owner: release.operations?.capabilities?.delivery?.enabled && !release.operations?.capabilities?.delivery?.ready ? "Cliente / KÔMA" : "—",
      nextStep: release.operations?.capabilities?.delivery?.enabled && !release.operations?.capabilities?.delivery?.ready
        ? "Revisar taxa, cobertura/bairros e demais regras de entrega."
        : "Nenhuma ação obrigatória.",
    },
    {
      key: "payment",
      label: "Pagamento online",
      state: (release.payments?.mercadoPagoConnected || tenant.onlinePaymentStatus === "connected") ? "ready" : "optional",
      detail: release.payments?.mercadoPagoConnected
        ? paymentStatusLabel("connected", tenant.onlinePaymentProvider || "mercado_pago")
        : tenant.onlinePaymentStatus === "connected"
          ? paymentStatusLabel("connected", tenant.onlinePaymentProvider)
          : "Pagamento online não conectado",
      evidence: "Conta de pagamento do Cardápio Online",
      owner: (release.payments?.mercadoPagoConnected || tenant.onlinePaymentStatus === "connected")
        ? "—"
        : "Cliente quando quiser pagamento online",
      nextStep: (release.payments?.mercadoPagoConnected || tenant.onlinePaymentStatus === "connected")
        ? "Revisar somente se houver incidente de pagamento."
        : "Configurar formas de pagamento; conectar recebedor apenas se quiser pagamento online.",
    },
    {
      key: "printing",
      label: "Impressão",
      state: printingEnabled === false
        ? "optional"
        : printingEnabled === true && printingIncidents.length > 0
          ? "blocked"
          : printingEnabled === true
            ? "check"
            : "unknown",
      detail: printingEnabled === false
        ? "Recurso de impressão não está habilitado para este restaurante"
        : printingEnabled === true && printingIncidents.length > 0
          ? String(printingIncidents.length) + " incidente(s) de impressão detectado(s)"
          : printingEnabled === true
            ? "Recurso habilitado · nenhum incidente de impressão detectado"
            : "Estado do recurso de impressão indisponível",
      evidence: printingEnabled === false
        ? "Capability efetiva: printing=false"
        : printingEnabled === true && printingIncidents.length > 0
          ? "Central de Incidentes + capability efetiva"
          : printingEnabled === true
            ? "Capability efetiva + ausência de incidente detectado"
            : "Fonte de recursos indisponível",
      owner: printingEnabled === false ? "KÔMA se o recurso precisar ser liberado" : "KÔMA / cliente",
      nextStep: printingEnabled === false
        ? "Nenhuma ação obrigatória se o restaurante não contratou nem recebeu impressão."
        : printingIncidents.length > 0
          ? "Revisar o incidente e abrir a tela de impressão em Modo Suporte para confirmar agente, impressora e fila."
          : "Abrir a tela de impressão em Modo Suporte e confirmar agente, impressora e fila antes do primeiro turno.",
    },
    {
      key: "release",
      label: "Liberação / trial",
      state: release.readiness?.trialStarted
        ? "ready"
        : release.readyForRelease
          ? "waiting"
          : "blocked",
      detail: release.readiness?.trialStarted
        ? "Operação liberada · trial iniciado"
        : release.readyForRelease
          ? "Implantação essencial pronta · aguardando KÔMA"
          : "Ainda há blockers de implantação",
      evidence: release.readiness?.blockers?.length
        ? "Blockers: " + formatBlockers(release.readiness.blockers, READINESS_BLOCKER_LABELS)
        : "Readiness canônico do onboarding",
      owner: release.readiness?.trialStarted ? "—" : release.readyForRelease ? "KÔMA" : "Cliente / KÔMA",
      nextStep: release.readiness?.trialStarted
        ? "Acompanhar o período grátis."
        : release.readyForRelease
          ? "Revisar e liberar a operação; só então iniciar os 7 dias."
          : "Resolver os blockers canônicos antes da revisão KÔMA.",
    },
  ] as const : [];

  const cockpitTone = (state: string) => {
    if (state === "ready") return "border-emerald-900/50 bg-emerald-950/20 text-emerald-200";
    if (state === "blocked") return "border-rose-900/50 bg-rose-950/20 text-rose-200";
    if (state === "waiting") return "border-amber-900/50 bg-amber-950/20 text-amber-200";
    if (state === "optional") return "border-zinc-800 bg-koma-page text-koma-muted";
    if (state === "check") return "border-sky-900/50 bg-sky-950/20 text-sky-200";
    return "border-zinc-800 bg-koma-page text-koma-secondary";
  };

  const cockpitStateLabel = (state: string) => {
    if (state === "ready") return "Pronto";
    if (state === "blocked") return "Bloqueado";
    if (state === "waiting") return "Aguardando";
    if (state === "optional") return "Opcional";
    if (state === "check") return "Verificar";
    if (state === "pending") return "Pendente";
    return "Indisponível";
  };

  return (
    <section className="space-y-5" data-testid="superadmin-restaurant-360">
      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="flex items-start gap-3">
            <button
              type="button"
              onClick={onBack}
              className="sa-btn-secondary mt-0.5 min-h-11 min-w-11 px-2.5"
              aria-label="Voltar para restaurantes"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-xl font-black text-koma-foreground">{tenant.name}</h2>
                <span
                  className={
                    "rounded-full border px-2.5 py-0.5 text-[11px] font-bold " +
                    (suspended
                      ? "border-koma-danger-border bg-koma-danger-bg text-koma-danger-text"
                      : "border-koma-success-border bg-koma-success-bg text-koma-success-text")
                  }
                >
                  {suspended ? "SUSPENSO" : "ATIVO"}
                </span>
                <span className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-0.5 text-[11px] font-bold text-koma-secondary">
                  {plan.name || tenant.plan}
                </span>
              </div>
              <p className="sa-tabular mt-1 font-mono text-[11px] text-koma-muted">
                Tenant #{tenant.id}
                {tenant.subdomain ? ` · ${tenant.subdomain}.komafood.com.br · /c/${tenant.subdomain}` : ""}
              </p>
              <p className="mt-1.5 text-xs text-koma-muted">
                Ficha operacional única do restaurante.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {canViewBilling && (
              <button
                type="button"
                onClick={() => setSubscriptionManagerOpen(true)}
                className="sa-btn-primary text-xs"
              >
                <CreditCard className="h-4 w-4" aria-hidden="true" />
                Plano & Cobrança
              </button>
            )}
            {canManageCapabilities && (
              <button
                type="button"
                onClick={() => onBenefits(tenant)}
                className="sa-btn-secondary text-xs"
              >
                Recursos e exceções
              </button>
            )}
            {canManageTrial && (
              <button
                type="button"
                onClick={() => setTrialOpen(true)}
                className="sa-btn-secondary text-xs"
              >
                <CalendarClock className="h-4 w-4" aria-hidden="true" />
                Liberar dias
              </button>
            )}
            {canSuspendTenant && (
              <button
                type="button"
                onClick={() => onStatus(tenant)}
                className={suspended ? "sa-btn-secondary border-koma-success-border bg-koma-success-bg text-xs text-koma-success-text" : "sa-btn-danger text-xs"}
              >
                {suspended ? <Unlock className="h-4 w-4" aria-hidden="true" /> : <Lock className="h-4 w-4" aria-hidden="true" />}
                {suspended ? "Reativar" : "Suspender"}
              </button>
            )}
            {canManageSupport && (
              <button
                type="button"
                onClick={() => onSupport(tenant)}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-warning-border bg-koma-warning-bg px-3 text-xs font-bold text-koma-warning-text"
              >
                <Headphones className="h-4 w-4" aria-hidden="true" />
                Modo suporte
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSupportToolkitTab("links");
                setSupportToolkitOpen(true);
              }}
              className="sa-btn-secondary text-xs"
            >
              <Link2 className="h-4 w-4" aria-hidden="true" />
              Links & Investigação
            </button>
            {canManageTenants && (
              <button
                type="button"
                onClick={() => onEdit(tenant)}
                className="sa-btn-secondary text-xs"
              >
                <Pencil className="h-4 w-4" aria-hidden="true" />
                Editar cadastro
              </button>
            )}
            <button
              type="button"
              onClick={() => void refreshAll()}
              disabled={loading || refreshing}
              aria-label={refreshing ? "Atualizando ficha do restaurante" : "Atualizar ficha do restaurante"}
              title={refreshing ? "Atualizando…" : "Atualizar ficha do restaurante"}
              className="sa-btn-secondary min-w-11 px-2.5 text-xs"
            >
              <RefreshCw className={"h-4 w-4 " + (loading || refreshing ? "animate-spin" : "")} aria-hidden="true" />
              {refreshing && <span>Atualizando…</span>}
            </button>
          </div>
        </div>

        <div className="sa-subtabs mt-5 border-t border-koma-border pt-4">
          {sections.map(item => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                aria-pressed={active}
                className={
                  "sa-focus-ring inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors " +
                  (active
                    ? ""
                    : "border-koma-border bg-koma-page text-koma-secondary hover:bg-koma-raised hover:text-koma-foreground")
                }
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
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {!loading && errors.length > 0 && (
        <div className="rounded-xl border border-koma-warning-border bg-koma-warning-bg p-4 text-xs text-koma-warning-text" role="status">
          <strong>Algumas fontes estão indisponíveis.</strong>
          {errors.map(message => <p key={message} className="mt-1 text-[11px]">{message}</p>)}
        </div>
      )}

      {section === "summary" && (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-koma-border bg-koma-card p-4">
              <span className="text-[10px] font-bold uppercase text-koma-muted">Trial</span>
              <strong className="mt-2 block text-lg text-koma-foreground">
                {loading && !trial ? "Carregando…" : !trialAvailable ? "Indisponível" : trialStatusLabel(trial?.trialStatus)}
              </strong>
              <p className="mt-1 text-[11px] text-koma-muted">
                {loading && !trialAvailable
                  ? "Consultando período grátis…"
                  : !trialAvailable
                    ? "Fonte indisponível"
                    : trial?.trialStatus === "active"
                      ? trial.daysRemaining + " dia(s) restante(s)"
                      : formatDate(trial?.trialEndsAt)}
              </p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-card p-4">
              <span className="text-[10px] font-bold uppercase text-koma-muted">Implantação</span>
              <strong className="mt-2 block text-lg text-koma-foreground">
                {loading && !release ? "Carregando…" : release ? String(readySteps) + "/4 itens" : "Indisponível"}
              </strong>
              <p className="mt-1 text-[11px] text-koma-muted">
                {loading && !release
                  ? "Consultando readiness…"
                  : !release
                    ? "Fonte indisponível"
                    : release.trialStarted
                      ? "Operação liberada"
                      : release.readyForRelease
                        ? "Pronto para liberar"
                        : "Configuração em andamento"}
              </p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-card p-4">
              <span className="text-[10px] font-bold uppercase text-koma-muted">Equipe</span>
              <strong className="mt-2 block text-lg text-koma-foreground">
                {loading && !access ? "Carregando…" : access ? access.activeUsers + " ativo(s)" : "Indisponível"}
              </strong>
              <p className="mt-1 text-[11px] text-koma-muted">
                {loading && !access ? "Consultando usuários…" : access ? access.activeAdmins + " administrador(es)" : "Fonte indisponível"}
              </p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-card p-4">
              <span className="text-[10px] font-bold uppercase text-koma-muted">Pagamento online</span>
              <strong className="mt-2 block text-base text-koma-foreground">
                {paymentStatusLabel(tenant.onlinePaymentStatus, tenant.onlinePaymentProvider)}
              </strong>
              <p className="mt-1 text-[11px] text-koma-muted">Recebimento dos clientes do restaurante</p>
            </div>
          </div>

          {canViewBilling && (
            <div
              className="rounded-xl border border-koma-border bg-koma-card p-4"
              data-testid="restaurant-360-billing-summary"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="text-[10px] font-bold uppercase text-koma-muted">Assinatura KÔMA</span>
                  <strong className="mt-1 block text-base text-koma-foreground">
                    {loading && !billingSnapshot
                      ? "Carregando…"
                      : !billingAvailable
                        ? "Indisponível"
                        : `${billingStatusLabel(billingSnapshot?.subscription?.status)} · ${latestInvoiceStatusLabel(billingSnapshot?.invoices?.[0]?.status)}`}
                  </strong>
                  <p className="mt-1 text-[11px] text-koma-muted">
                    {billingSnapshot?.subscription?.nextDueAt?.fortalezaDate
                      ? `Próximo vencimento: ${formatFortalezaBrDate(billingSnapshot.subscription.nextDueAt.fortalezaDate)}`
                      : billingSnapshot?.subscription?.currentPeriodEnd?.fortalezaDate
                        ? `Ciclo vigente até ${formatFortalezaBrDate(billingSnapshot.subscription.currentPeriodEnd.fortalezaDate)}`
                        : "Cobrança SaaS do restaurante"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSubscriptionManagerOpen(true)}
                  className="sa-btn-secondary text-xs"
                >
                  Gerenciar assinatura
                </button>
              </div>
            </div>
          )}

          <div
            className="rounded-xl border border-zinc-800 bg-koma-card p-4"
            aria-label="Prontidão operacional e impressão"
          >
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="grid flex-1 gap-3 sm:grid-cols-3 text-xs">
                <div className="rounded-lg border border-zinc-800 bg-koma-page p-3">
                  <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-koma-muted">
                    <Printer className="h-3.5 w-3.5" /> Impressão em tempo real
                  </span>
                  <strong className="mt-1 block text-sm text-koma-foreground">
                    {printStatusLoading
                      ? "Consultando agente…"
                      : printStatusError
                        ? "Indisponível"
                        : printStatus?.status === "online"
                          ? "Agente online"
                          : printStatus?.status === "degraded"
                            ? "Agente com alerta"
                            : printStatus?.status === "offline"
                              ? "Agente offline"
                              : "Não configurada"}
                  </strong>
                  <p className="mt-1 text-[11px] text-koma-muted">
                    {printStatusLoading
                      ? "Consultando agente…"
                      : printStatus?.agent_id
                        ? `${printStatus.agent_id} · fila ${printStatus.queue.pending} pendente(s), ${printStatus.queue.failed} falha(s)`
                        : printStatusError || "Nenhum agente pareado ainda"}
                  </p>
                </div>

                <div className="rounded-lg border border-zinc-800 bg-koma-page p-3">
                  <span className="text-[10px] font-bold uppercase text-koma-muted">Catálogo publicado</span>
                  <strong className="mt-1 block text-sm text-koma-foreground">
                    {loading && !release
                      ? "Consultando…"
                      : !release
                        ? "Indisponível"
                        : release.counts?.activeProducts != null
                          ? `${release.counts.activeProducts} produto(s) ativo(s)`
                          : "—"}
                  </strong>
                  <p className="mt-1 text-[11px] text-koma-muted">
                    {loading && !release
                      ? "Consultando catálogo…"
                      : !release
                        ? "Fonte de implantação indisponível"
                        : release.catalogAssistance?.status
                          ? `Assistência: ${release.catalogAssistance.status}`
                          : release.steps.catalog
                            ? "Pronto para operar"
                            : "Sem produtos ativos"}
                  </p>
                </div>

                <div className="rounded-lg border border-zinc-800 bg-koma-page p-3">
                  <span className="text-[10px] font-bold uppercase text-koma-muted">Impedimentos reais</span>
                  <strong className="mt-1 block text-sm text-koma-foreground">
                    {loading && !release
                      ? "Consultando…"
                      : !release
                        ? "Indisponível"
                        : release.readiness?.blockers?.length
                          ? `${release.readiness.blockers.length} pendência(s)`
                          : "Nenhuma pendência"}
                  </strong>
                  <p className="mt-1 text-[11px] text-koma-muted">
                    {loading && !release
                      ? "Consultando readiness…"
                      : !release
                        ? "Fonte de implantação indisponível"
                        : release.readiness?.blockers?.length
                          ? formatBlockers(release.readiness.blockers, READINESS_BLOCKER_LABELS)
                          : "Pronto conforme readiness do servidor"}
                  </p>
                </div>
              </div>

              {canManageSupport && (
              <div className="flex flex-wrap gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const target = supportTargetForCockpit("printing");
                    onSupport(tenant, target || undefined);
                  }}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-zinc-700 bg-koma-page px-3 py-2 text-xs font-bold text-koma-foreground hover:border-[#00b894]"
                >
                  <Printer className="h-3.5 w-3.5" /> Abrir impressão
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = supportTargetForCockpit("catalog");
                    onSupport(tenant, target || undefined);
                  }}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-zinc-700 bg-koma-page px-3 py-2 text-xs font-bold text-koma-foreground hover:border-[#00b894]"
                >
                  <Layers className="h-3.5 w-3.5" /> Abrir cardápio
                </button>
              </div>
              )}
            </div>
          </div>

          {release && !release.readiness?.trialStarted && (
            <div className="rounded-xl border border-koma-warning-border bg-koma-warning-bg p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-[10px] font-black uppercase tracking-wide text-koma-warning-text">Próximo passo da implantação</p>
                  <p className="mt-1 text-sm font-bold text-koma-foreground">
                    {release.readyForRelease
                      ? "Implantação essencial pronta · aguardando revisão KÔMA"
                      : release.readiness?.blockers?.length
                        ? formatBlockers(release.readiness.blockers, READINESS_BLOCKER_LABELS)
                        : "Readiness carregado sem blocker explícito; revise o cockpit."}
                  </p>
                  <p className="mt-1 text-[11px] text-koma-muted">
                    Fonte: readiness canônico do onboarding. Nenhum estado é inferido a partir da interface.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSection("implementation")}
                  className="sa-btn-secondary shrink-0 text-xs"
                >
                  Abrir cockpit de implantação
                </button>
              </div>
            </div>
          )}

          <div className="grid gap-5 xl:grid-cols-[1.2fr_0.8fr]">
            <div className="rounded-xl border border-zinc-800 bg-koma-card p-5">
              <h3 className="text-sm font-bold text-koma-foreground">Estado operacional</h3>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-zinc-800 bg-koma-page p-3 text-xs"><span className="text-koma-muted">Pedidos no mês</span><strong className="mt-1 block text-base text-koma-foreground">{tenant.monthlyOrders ?? "—"}</strong></div>
                <div className="rounded-lg border border-zinc-800 bg-koma-page p-3 text-xs"><span className="text-koma-muted">Recebimentos no mês</span><strong className="mt-1 block text-base text-koma-foreground">{tenant.monthlyBilling != null ? formatCurrency(tenant.monthlyBilling) : "—"}</strong></div>
                <div className="rounded-lg border border-zinc-800 bg-koma-page p-3 text-xs"><span className="text-koma-muted">Última atividade</span><strong className="mt-1 block text-sm text-koma-foreground">{formatDate(tenant.lastActivity)}</strong></div>
                <div className="rounded-lg border border-zinc-800 bg-koma-page p-3 text-xs"><span className="text-koma-muted">Tipo de operação</span><strong className="mt-1 block text-sm text-koma-foreground">{release?.restaurant.operationProfile || "Não informado"}</strong></div>
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-koma-card p-5">
              <h3 className="text-sm font-bold text-koma-foreground">Pontos de atenção</h3>
              <div className="mt-3 space-y-2">
                {incidentSummary.slice(0, 3).map(({ incident: item, count }) => (
                  <div key={item.id} className={"rounded-lg border p-3 text-[11px] " + incidentTone(item.severity)}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>{item.title}{count > 1 ? ` · ${count} ocorrências` : ""}</strong>
                      <span className="text-[9px] font-black uppercase opacity-75">{incidentSourceLabel(item.source)}</span>
                    </div>
                    <p className="mt-1 opacity-80">{item.recommended_action}</p>
                  </div>
                ))}
                {incidentsAvailable && incidents.length === 0 && (access?.diagnostics?.length ? access.diagnostics.slice(0, 2).map(item => (
                  <div key={item.code} className={
                    "rounded-lg border p-3 text-[11px] " +
                    (item.severity === "critical"
                      ? "border-rose-900/60 bg-rose-950/20 text-rose-200"
                      : item.severity === "warning"
                        ? "border-amber-900/60 bg-amber-950/20 text-amber-200"
                        : "border-zinc-800 bg-koma-page text-koma-secondary")
                  }>
                    <strong>{item.message}</strong>
                    <p className="mt-1 opacity-80">{item.action}</p>
                  </div>
                )) : (
                  <div className="rounded-lg border border-emerald-900/50 bg-emerald-950/20 p-3 text-[11px] text-emerald-300">
                    {access ? "Nenhum incidente operacional ou alerta de acesso identificado." : "Diagnóstico de acesso indisponível."}
                  </div>
                ))}
                {loading && !incidentsAvailable && (
                  <div className="rounded-lg border border-koma-border bg-koma-page p-3 text-[11px] text-koma-muted">
                    Consultando incidentes operacionais…
                  </div>
                )}
                {!loading && !incidentsAvailable && (
                  <div className="rounded-lg border border-koma-border bg-koma-page p-3 text-[11px] text-koma-muted">
                    Diagnóstico de incidentes indisponível; nenhum estado saudável foi presumido.
                  </div>
                )}
                {incidents.length > 0 && <button type="button" onClick={() => setSection("operation")} className="text-[10px] font-bold text-[#00b894] hover:underline">Ver os {incidents.length} incidentes e suas evidências na aba Operação</button>}
              </div>
            </div>
          </div>
        </div>
      )}

      {section === "implementation" && (
        <div className="space-y-5">
          {release?.onboarding?.mode === "administrative" && (
            <SuperAdminOnboardingQaCard
              tenantId={tenant.id}
              tenantName={tenant.name}
              isTestAccount={tenant.accountType === "test"}
              operationalQa={release.operationalQa}
              operationReleased={Boolean(release.onboarding?.operationReleased)}
              onUpdated={refreshAll}
            />
          )}
          <SuperAdminContractInviteCard
            tenantId={tenant.id}
            tenantName={tenant.name}
            tenantPlan={tenant.plan}
            configurationComplete={Boolean(release?.readiness?.configurationComplete)}
            hasLinkedContract={Boolean(linkedContract)}
            canManageCommercial={canManageCommercial}
            isTestAccount={tenant.accountType === "test"}
            operatorPermissions={effectivePermissions}
            ctaLabel="Gerar link único de aceite"
            onGenerateInvite={handleGenerateContractInvite}
          />
          <div className="rounded-xl border border-zinc-800 bg-koma-card p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-koma-foreground">Cockpit de implantação</h3>
                <p className="mt-1 text-xs text-koma-muted">Estados e blockers vêm das projeções canônicas do backend; a ficha apenas organiza a evidência operacional.</p>
              </div>
              {canManageOnboarding && (
                <button type="button" onClick={() => setReleaseOpen(true)} className="rounded-lg bg-[#00b894] px-3 py-2 text-xs font-black text-black">Revisar e liberar</button>
              )}
            </div>

            {release ? (
              <>
                <div className="mt-4 grid gap-3 lg:grid-cols-2">
                  {cockpitItems.map(item => (
                    <div key={item.key} className={"rounded-xl border p-4 " + cockpitTone(item.state)}>
                      <div className="flex items-start justify-between gap-3">
                        <strong className="text-sm">{item.label}</strong>
                        <span className="rounded-full border border-current/20 px-2 py-0.5 text-[9px] font-black uppercase tracking-wide">
                          {cockpitStateLabel(item.state)}
                        </span>
                      </div>
                      <p className="mt-2 text-xs">{item.detail}</p>
                      <div className="mt-3 grid gap-1 text-[10px] opacity-80">
                        <p><strong>Evidência:</strong> {item.evidence}</p>
                        <p><strong>Quem age:</strong> {item.owner}</p>
                        <p><strong>Próximo passo:</strong> {item.nextStep}</p>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                      {item.key === "operations" && canEditOperations && (
                        <button type="button" onClick={openOperationsEditor} className="rounded-lg border border-current/30 px-3 py-1.5 text-[10px] font-black">
                          Corrigir modalidades
                        </button>
                      )}
                      {item.key === "operation-profile" && canManageTenants && (
                        <button type="button" onClick={() => onEdit(tenant)} className="rounded-lg border border-current/30 px-3 py-1.5 text-[10px] font-black">
                          Corrigir tipo
                        </button>
                      )}
                      {item.key === "access" && canManageTenants && (
                        <button type="button" onClick={onOpenTeamControls} className="rounded-lg border border-current/30 px-3 py-1.5 text-[10px] font-black">
                          Gerenciar acessos
                        </button>
                      )}
                      {item.key === "contract" && release.onboarding?.mode === "commercial" && !linkedContract && (
                        <button type="button" onClick={onOpenContracts} className="rounded-lg border border-current/30 px-3 py-1.5 text-[10px] font-black">
                          Abrir contratações
                        </button>
                      )}
                      {item.key === "catalog" && release.catalogAssistance && (
                        <button type="button" onClick={onOpenCatalogAssistance} className="rounded-lg border border-current/30 px-3 py-1.5 text-[10px] font-black">
                          Abrir fila de cardápios
                        </button>
                      )}
                      {canManageSupport && supportTargetForCockpit(item.key) && (
                        <button
                          type="button"
                          onClick={() => {
                            const target = supportTargetForCockpit(item.key);
                            if (target) onSupport(tenant, target);
                          }}
                          className="rounded-lg border border-current/30 px-3 py-1.5 text-[10px] font-black"
                        >
                          Abrir tela canônica em suporte
                        </button>
                      )}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-4 rounded-xl border border-zinc-800 bg-koma-page p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="text-koma-foreground">Readiness de liberação</strong>
                    <span className={release.readyForRelease ? "font-bold text-emerald-300" : "font-bold text-amber-300"}>
                      {release.readiness?.trialStarted
                        ? "Liberado"
                        : release.readyForRelease
                          ? "Pronto para revisão KÔMA"
                          : "Ainda bloqueado"}
                    </span>
                  </div>
                  <p className="mt-2 text-koma-muted">
                    {release.readiness?.blockers?.length
                      ? "Blockers canônicos: " + formatBlockers(release.readiness.blockers, READINESS_BLOCKER_LABELS)
                      : "Nenhum blocker canônico pendente antes da liberação."}
                  </p>
                </div>
                {operationNotice && <div className="mt-4 rounded-lg border border-emerald-900/50 bg-emerald-950/20 p-3 text-xs text-emerald-300">{operationNotice}</div>}
                {operationsEditing && (
                  <div className="mt-4 rounded-xl border border-[#00b894]/40 bg-emerald-950/10 p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h4 className="text-sm font-bold text-koma-foreground">Corrigir modalidades</h4>
                        <p className="mt-1 text-[11px] text-koma-muted">
                          Esta ação altera somente a política canônica de atendimento. Delivery, mesas e outras configurações especializadas continuam separadas e podem gerar blockers de readiness.
                        </p>
                      </div>
                      <button type="button" onClick={() => setOperationsEditing(false)} disabled={operationBusy} className="text-xs text-koma-muted">Cancelar</button>
                    </div>
                    <div className="mt-4 flex flex-wrap gap-2">
                      {([
                        ["retirada", "Retirada"],
                        ["consumo_local", "Consumo no local"],
                        ["delivery", "Delivery"],
                      ] as Array<[OperationMode, string]>).map(([value, label]) => (
                        <label key={value} className="flex cursor-pointer items-center gap-2 rounded-lg border border-zinc-700 bg-koma-page px-3 py-2 text-xs text-koma-secondary">
                          <input
                            type="checkbox"
                            checked={operationModes.includes(value)}
                            onChange={() => toggleOperationMode(value)}
                            disabled={operationBusy}
                          />
                          {label}
                        </label>
                      ))}
                    </div>
                    <label className="mt-4 block text-xs text-koma-muted">
                      Motivo obrigatório
                      <textarea
                        rows={2}
                        value={operationReason}
                        onChange={event => setOperationReason(event.target.value)}
                        placeholder="Ex.: modalidade informada incorretamente durante a implantação."
                        disabled={operationBusy}
                        className="mt-1 w-full resize-none rounded-lg border border-zinc-800 bg-koma-page px-3 py-2 text-koma-foreground"
                      />
                    </label>
                    {operationError && <div className="mt-3 rounded-lg border border-rose-900/50 bg-rose-950/20 p-3 text-xs text-rose-300">{operationError}</div>}
                    <div className="mt-4 flex justify-end">
                      <button type="button" onClick={() => void saveOperationModes()} disabled={operationBusy} className="rounded-lg bg-[#00b894] px-4 py-2 text-xs font-black text-black disabled:opacity-50">
                        {operationBusy ? "Salvando…" : "Salvar modalidades"}
                      </button>
                    </div>
                  </div>
                )}
              </>
            ) : loading ? <p className="mt-4 text-xs text-koma-muted">Consultando implantação…</p> : <p className="mt-4 text-xs text-koma-muted">Fonte de implantação indisponível.</p>}
          </div>

          <div className="grid gap-5 xl:grid-cols-[1.1fr_0.9fr]">
            <div className="rounded-xl border border-koma-border bg-koma-card p-5">
              <h3 className="text-sm font-bold text-koma-foreground">Resumo essencial</h3>
              {release ? (
                <div className="mt-4 grid gap-2 sm:grid-cols-2">
                  {(Object.keys(release.steps) as Array<keyof ReleasePreview["steps"]>).map(key => (
                    <div key={key} className={
                      "rounded-lg border p-3 text-xs " +
                      (release.steps[key]
                        ? "border-koma-success-border bg-koma-success-bg text-koma-success-text"
                        : "border-koma-border bg-koma-page text-koma-muted")
                    }>
                      {release.steps[key] ? "✓ " : "○ "}{stepLabels[key]}
                    </div>
                  ))}
                </div>
              ) : loading ? <p className="mt-4 text-xs text-koma-muted">Consultando resumo essencial…</p> : <p className="mt-4 text-xs text-koma-muted">Fonte de implantação indisponível.</p>}
            </div>

            <div className="rounded-xl border border-zinc-800 bg-koma-card p-5">
              <div className="flex items-start justify-between gap-3">
                <div><h3 className="flex items-center gap-2 text-sm font-bold text-koma-foreground"><CalendarClock className="h-4 w-4 text-violet-300" /> Período grátis</h3><p className="mt-1 text-xs text-koma-muted">Só começa após a liberação comercial; é separado de suspensão, cobrança SaaS e Mercado Pago.</p></div>
                <div className="flex flex-wrap gap-2">
                  {canManageTrial && (
                    <button type="button" onClick={() => setTrialOpen(true)} className="rounded-lg border border-violet-800/60 bg-violet-950/30 px-3 py-2 text-xs font-bold text-violet-200">Gerenciar trial</button>
                  )}
                  {canViewBilling && (
                    <button type="button" onClick={() => setSubscriptionManagerOpen(true)} className="rounded-lg border border-emerald-700/60 bg-emerald-950/30 px-3 py-2 text-xs font-bold text-emerald-200">Gerenciar assinatura</button>
                  )}
                </div>
              </div>
              <div className="mt-4 rounded-xl border border-zinc-800 bg-koma-page p-4">
                <strong className="block text-xl text-koma-foreground">
                  {loading && !trialAvailable ? "Carregando…" : !trialAvailable ? "Indisponível" : trialStatusLabel(trial?.trialStatus)}
                </strong>
                <p className="mt-2 text-xs text-koma-muted">Início: {formatDate(trial?.trialStartedAt)}</p>
                <p className="mt-1 text-xs text-koma-muted">Fim: {formatDate(trial?.trialEndsAt)}</p>
                {trial?.trialStatus === "active" && <p className="mt-1 text-xs font-bold text-violet-200">{trial.daysRemaining} dia(s) restante(s)</p>}
              </div>
            </div>
          </div>
        </div>
      )}

      {section === "plan" && (
        <div className="grid gap-5 xl:grid-cols-2">
          <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
            <span className="text-[11px] font-bold uppercase tracking-wide" style={{ color: "var(--koma-accent-text)" }}>
              Plano de recursos atual
            </span>
            <h3 className="font-display mt-1 text-xl font-black text-koma-foreground">{plan.name}</h3>
            <p className="mt-2 text-xs text-koma-muted">{plan.tagline}</p>
            <div className="mt-4 rounded-xl border border-koma-border bg-koma-page p-3 text-xs">
              <span className="text-koma-muted">Catálogo vigente</span>
              <strong className="sa-tabular mt-1 block text-base text-koma-foreground">
                {formatCurrency(plan.price)}/mês
              </strong>
              <p className="mt-1 text-[11px] text-koma-subtle">Referência atual; não substitui o aceite congelado.</p>
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              {canViewBilling && (
                <button
                  type="button"
                  onClick={() => setSubscriptionManagerOpen(true)}
                  className="sa-btn-primary text-xs"
                >
                  Gerenciar plano e cobrança
                </button>
              )}
              {canManageCapabilities && (
                <button
                  type="button"
                  onClick={() => onBenefits(tenant)}
                  className="sa-btn-secondary text-xs"
                >
                  Gerenciar recursos fora do plano
                </button>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-koma-card p-5">
            <span className="text-[10px] font-black uppercase tracking-wide text-amber-300">Condições contratadas</span>
            {linkedContract ? (
              <>
                <h3 className="mt-1 font-mono text-sm font-bold text-koma-foreground">{linkedContract.protocol}</h3>
                <div className="mt-4 grid gap-3 sm:grid-cols-2 text-xs">
                  <div><span className="text-koma-muted">Plano aceito</span><strong className="mt-1 block text-koma-foreground">{linkedContract.plan.toUpperCase()}</strong></div>
                  <div><span className="text-koma-muted">Ciclo</span><strong className="mt-1 block text-koma-foreground">{linkedContract.billingCycle}</strong></div>
                  <div><span className="text-koma-muted">Mensalidade congelada</span><strong className="mt-1 block text-koma-foreground">{formatContractMoney(linkedContract.fixedMonthlyPrice)}</strong></div>
                  <div><span className="text-koma-muted">Taxa online congelada</span><strong className="mt-1 block text-koma-foreground">{formatContractRate(linkedContract.marketplaceRate)}</strong></div>
                </div>
                <p className="mt-4 text-[11px] text-koma-muted">Benefícios individuais não alteram automaticamente cobrança, ciclo ou taxa do aceite.</p>
              </>
            ) : (
              <div className="mt-3 space-y-3">
                <p className="text-xs text-koma-muted">
                  {contractsAvailable ? "Nenhum aceite vinculado foi localizado para este tenant." : "Inbox de contratações indisponível; termos não são inferidos pelo plano."}
                </p>
                <button
                  type="button"
                  onClick={() => setSection("implementation")}
                  className="sa-btn-secondary text-xs"
                >
                  Enviar aceite contratual na aba Implantação
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {section === "team" && (
        <div className="space-y-5">
          <SuperAdminMultistore key={tenant.id} tenantId={Number(tenant.id)} users={access?.users || []} />
          <div className="grid gap-3 sm:grid-cols-4">
            {[
              ["Total", access?.totalUsers],
              ["Ativos", access?.activeUsers],
              ["Administradores", access?.activeAdmins],
              ["Pendentes", access?.pendingUsers],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-xl border border-zinc-800 bg-koma-card p-4">
                <span className="text-[10px] font-bold uppercase text-koma-muted">{label}</span>
                <strong className="mt-1 block text-xl text-koma-foreground">{value ?? "—"}</strong>
              </div>
            ))}
          </div>

          <div className="overflow-hidden rounded-xl border border-zinc-800 bg-koma-card">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 p-4">
              <div><h3 className="text-sm font-bold text-koma-foreground">Equipe do restaurante</h3><p className="mt-1 text-[11px] text-koma-muted">A ficha mostra somente a equipe deste tenant; o controle auditável existente continua disponível sem expor credenciais.</p></div>
              <div className="flex flex-wrap gap-2">
                {canReissueActivationInvite && linkedContract && access?.users.some(user => user.role === "admin" && user.status === "pendente_ativacao") && (
                  <button type="button" onClick={() => void reissueActivationInvite()} disabled={inviteBusy} className="rounded-lg border border-amber-800/60 bg-amber-950/20 px-3 py-2 text-xs font-bold text-amber-300 disabled:opacity-50">
                    {inviteBusy ? "Reemitindo…" : "Reemitir convite inicial"}
                  </button>
                )}
                {canManageTenants && (
                  <button type="button" onClick={onOpenTeamControls} className="rounded-lg border border-zinc-700 px-3 py-2 text-xs font-bold text-koma-secondary">Gerenciar acessos</button>
                )}
              </div>
            </div>
            {inviteNotice && <div className="border-b border-emerald-900/40 bg-emerald-950/20 px-4 py-3 text-xs text-emerald-300">{inviteNotice}</div>}
            {inviteError && <div className="border-b border-rose-900/40 bg-rose-950/20 px-4 py-3 text-xs text-rose-300">{inviteError}</div>}
            {access ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[700px] text-left text-xs">
                  <thead className="border-b border-zinc-800 text-[10px] uppercase text-koma-muted"><tr><th className="px-4 py-3">Usuário</th><th className="px-4 py-3">Cargo</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Convite</th><th className="px-4 py-3">Criado</th></tr></thead>
                  <tbody className="divide-y divide-zinc-800/60">
                    {access.users.map(user => (
                      <tr key={user.id}>
                        <td className="px-4 py-3"><strong className="text-koma-foreground">{user.name}</strong><div className="mt-0.5 text-[10px] text-koma-muted">{user.email || user.phone || user.id}</div></td>
                        <td className="px-4 py-3 text-koma-secondary">{user.role}</td>
                        <td className="px-4 py-3 text-koma-secondary">{user.status === "ativo" ? "Ativo" : user.status === "inativo" ? "Bloqueado" : "Pendente"}</td>
                        <td className="px-4 py-3 text-koma-secondary">
                          {user.status !== "pendente_ativacao"
                            ? "—"
                            : user.inviteExpired === true
                              ? "Expirado"
                              : user.inviteEmailStatus === "entregue"
                                ? "E-mail entregue"
                                : user.inviteEmailStatus === "falhou"
                                  ? "Falha no e-mail"
                                  : user.inviteEmailStatus === "enviado"
                                    ? "E-mail enviado"
                                    : user.inviteEmailStatus === "na_fila"
                                      ? "Na fila"
                                      : user.inviteEmailStatus === "email_ausente"
                                        ? "Sem e-mail"
                                        : "Não confirmado"}
                          {user.status === "pendente_ativacao" && user.inviteExpiresAt && (
                            <div className="mt-0.5 text-[10px] text-koma-muted">Expira: {formatDate(user.inviteExpiresAt)}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-koma-muted">{formatDate(user.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : loading ? <p className="p-6 text-xs text-koma-muted">Consultando equipe…</p> : <p className="p-6 text-xs text-koma-muted">Fonte de equipe indisponível.</p>}
          </div>
        </div>
      )}

      {section === "payments" && (
        <div className="grid gap-5 xl:grid-cols-2">
          <div className="rounded-xl border border-zinc-800 bg-koma-card p-5">
            <h3 className="flex items-center gap-2 text-base font-bold text-koma-foreground"><CreditCard className="h-4 w-4 text-[#00b894]" /> Pagamentos dos clientes</h3>
            <strong className="mt-4 block text-xl text-koma-foreground">
              {paymentStatusLabel(tenant.onlinePaymentStatus, tenant.onlinePaymentProvider)}
            </strong>
            <p className="mt-2 text-xs text-koma-muted">Mercado Pago do Cardápio Online. Não representa mensalidade SaaS nem Pix anual da contratação.</p>
          </div>
          <div className="rounded-xl border border-zinc-800 bg-koma-card p-5">
            <h3 className="text-base font-bold text-koma-foreground">Condição comercial</h3>
            {linkedContract ? (
              <div className="mt-4 space-y-3 text-xs">
                <div><span className="text-koma-muted">Taxa KÔMA congelada</span><strong className="mt-1 block text-lg text-koma-foreground">{formatContractRate(linkedContract.marketplaceRate)}</strong></div>
                <div><span className="text-koma-muted">Billing da assinatura</span><strong className="mt-1 block text-koma-foreground">{linkedContract.billingStatus || "Não informado"}</strong></div>
              </div>
            ) : <p className="mt-4 text-xs text-koma-muted">Sem contrato vinculado disponível; nenhuma taxa é inferida.</p>}
          </div>
        </div>
      )}

      {section === "operation" && (
        <div className="space-y-5">
          <div className="grid gap-5 xl:grid-cols-[1.1fr_0.9fr]">
          <div className="rounded-xl border border-zinc-800 bg-koma-card p-5">
            <h3 className="flex items-center gap-2 text-base font-bold text-koma-foreground"><Activity className="h-4 w-4 text-[#00b894]" /> Operação atual</h3>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 text-xs">
              <div className="rounded-lg border border-zinc-800 bg-koma-page p-3"><span className="text-koma-muted">Tipo</span><strong className="mt-1 block text-koma-foreground">{release?.restaurant.operationProfile || "Não informado"}</strong></div>
              <div className="rounded-lg border border-zinc-800 bg-koma-page p-3"><span className="text-koma-muted">Modalidades</span><strong className="mt-1 block text-koma-foreground">{release?.operations?.orderTypes?.length ? release.operations.orderTypes.join(", ") : "Não configuradas"}</strong></div>
              <div className="rounded-lg border border-zinc-800 bg-koma-page p-3"><span className="text-koma-muted">Mesas</span><strong className="mt-1 block text-koma-foreground">{release?.counts?.tables ?? "—"}</strong></div>
              <div className="rounded-lg border border-zinc-800 bg-koma-page p-3"><span className="text-koma-muted">Produtos ativos</span><strong className="mt-1 block text-koma-foreground">{release?.counts?.activeProducts ?? "—"}</strong></div>
            </div>
          </div>
          <div className="rounded-xl border border-zinc-800 bg-koma-card p-5">
            <h3 className="text-sm font-bold text-koma-foreground">Ações operacionais</h3>
            <div className="mt-4 grid gap-2">
              {canEditOperations && (
                <button type="button" onClick={openOperationsEditor} className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#00b894]/50 bg-emerald-950/20 px-3 py-2 text-xs font-bold text-emerald-300"><Wrench className="h-4 w-4" /> Corrigir modalidades</button>
              )}
              {canManageSupport && (
                <button type="button" onClick={() => onSupport(tenant)} className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-800/60 bg-amber-950/20 px-3 py-2 text-xs font-bold text-amber-300"><Headphones className="h-4 w-4" /> Modo suporte</button>
              )}
              {canManageTenants && (
                <button type="button" onClick={() => onEdit(tenant)} className="inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs font-bold text-koma-secondary"><Pencil className="h-4 w-4" /> Editar cadastro e operação</button>
              )}
              {tenant.subdomain && <a href={"https://" + tenant.subdomain + ".komafood.com.br/"} target="_blank" rel="noopener noreferrer" className="inline-flex items-center justify-center gap-2 rounded-lg border border-zinc-700 px-3 py-2 text-xs font-bold text-koma-secondary"><ExternalLink className="h-4 w-4" /> Abrir cardápio público</a>}
            </div>
          </div>
          </div>

          {/* Cockpit 360: Control Plane & Engenharia (PostHog & Linear) */}
          <div className="rounded-xl border border-zinc-800 bg-koma-card">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 p-4">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-bold text-koma-foreground flex items-center gap-2">
                    <Layers className="h-4 w-4 text-[#00b894]" /> Diagnóstico e tarefas
                  </h3>
                </div>
                <p className="mt-1 text-[11px] text-koma-muted">
                  Diagnóstico cruzado no PostHog e gestão de tarefas no Linear vinculadas a este restaurante.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void loadIssues(true);
                    void loadPrintStatus();
                  }}
                  disabled={issuesSyncing || printStatusLoading}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-koma-page px-2.5 py-1.5 text-xs font-bold text-koma-secondary hover:text-koma-foreground cursor-pointer"
                  title="Sincronizar status com o Linear e Print Agent"
                >
                  <RefreshCw className={`h-3 w-3 ${issuesSyncing || printStatusLoading ? "animate-spin text-[#00b894]" : ""}`} />
                  Sincronizar
                </button>
                {canCreateIssue && (
                  <button
                    type="button"
                    onClick={() => setCreateIssueOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#00b894] px-3 py-1.5 text-xs font-black text-black hover:bg-[#00a383] cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Criar issue no Linear
                  </button>
                )}
              </div>
            </div>

            <div className="p-4 grid gap-4 xl:grid-cols-3 lg:grid-cols-2">
              {/* Observabilidade & Analytics (PostHog) */}
              <div className="rounded-lg border border-zinc-800 bg-koma-page p-4 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <BarChart2 className="h-4 w-4 text-[#00b894]" />
                      <h4 className="text-xs font-bold text-koma-foreground">PostHog Analytics</h4>
                    </div>
                    <span className="text-[10px] font-medium text-koma-muted">Projeto {analytics?.posthog.project_id || "não consultado"}</span>
                  </div>
                  <p className="mt-2 text-[11px] text-koma-secondary">
                    Abra o painel do projeto e selecione o restaurante nos filtros antes de interpretar seus dados.
                  </p>
                  {analyticsError && <p role="alert" className="mt-3 text-[11px] text-amber-300">{analyticsError}</p>}
                  {analytics && <div className="mt-3 grid gap-2">
                    <a
                      href={analytics.posthog.operational_dashboard_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-between rounded-lg border border-zinc-700/80 bg-zinc-900/60 px-3 py-2 text-xs font-semibold text-koma-foreground hover:border-[#00b894]/50 hover:text-emerald-300"
                    >
                      <span>Visão Diária do Produto (Dashboard 2178362)</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <a
                      href={analytics.posthog.events_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-between rounded-lg border border-zinc-700/80 bg-zinc-900/60 px-3 py-2 text-xs font-semibold text-koma-foreground hover:border-[#00b894]/50 hover:text-emerald-300"
                    >
                      <span>Histórico de Eventos Brutos</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>}
                </div>
              </div>

              {/* Diagnóstico do Print Agent & Fila (KOM-10 / KOM-19) */}
              <div className="rounded-lg border border-zinc-800 bg-koma-page p-4 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Printer className="h-4 w-4 text-[#00b894]" />
                      <h4 className="text-xs font-bold text-koma-foreground">Print Agent & Fila</h4>
                    </div>
                    <span
                      className={
                        "rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase " +
                        (printStatus?.status === "online"
                          ? "border-emerald-800/60 bg-emerald-950/30 text-emerald-300"
                          : printStatus?.status === "degraded"
                            ? "border-amber-800/60 bg-amber-950/30 text-amber-300"
                            : printStatus?.status === "offline"
                              ? "border-rose-800/60 bg-rose-950/30 text-rose-300"
                              : "border-zinc-700 bg-zinc-900 text-koma-muted")
                      }
                    >
                      {printStatusLoading ? "Consultando…" : printStatus?.status === "online"
                        ? "Agente online"
                        : printStatus?.status === "degraded"
                          ? "Degradado"
                          : printStatus?.status === "offline"
                            ? "Offline"
                            : printStatus?.status === "not_configured" ? "Não configurado" : "Não verificado"}
                    </span>
                  </div>
                  <p className="mt-2 text-[11px] text-koma-secondary">
                    Status do daemon local de impressão e volumetria da fila por tenant.
                  </p>

                  <div className="mt-3 space-y-2 text-xs">
                    <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/60 p-2.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-koma-muted">Agente primário:</span>
                        <strong className="text-koma-foreground truncate max-w-[140px]" title={printStatus?.agent_id || "—"}>
                          {printStatus ? printStatus.agent_id || "Nenhum" : "—"}
                        </strong>
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px]">
                        <span className="text-koma-muted">Versão:</span>
                        <span className="text-koma-secondary">{printStatus?.version ? `v${printStatus.version}` : "—"}</span>
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px]">
                        <span className="text-koma-muted">Último heartbeat:</span>
                        <span className="text-koma-secondary">
                          {printStatus?.last_seen_at
                            ? `${formatDate(printStatus.last_seen_at)} ${
                                printStatus.seconds_since_heartbeat !== null
                                  ? `(${printStatus.seconds_since_heartbeat}s atrás)`
                                  : ""
                              }`
                            : "—"}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5 text-center text-[10px]">
                      <div className="rounded-md border border-zinc-800 bg-zinc-900/40 p-1.5">
                        <span className="text-koma-muted block">Pendentes</span>
                        <strong className="text-xs text-koma-foreground font-mono">
                          {printStatus?.queue?.pending ?? "—"}
                        </strong>
                      </div>
                      <div className="rounded-md border border-zinc-800 bg-zinc-900/40 p-1.5">
                        <span className="text-koma-muted block">Em proc.</span>
                        <strong className="text-xs text-koma-foreground font-mono">
                          {printStatus?.queue?.claimed ?? "—"}
                        </strong>
                      </div>
                      <div
                        className={
                          "rounded-md border p-1.5 " +
                          ((printStatus?.queue?.failed ?? 0) > 0
                            ? "border-rose-900/60 bg-rose-950/20 text-rose-300"
                            : "border-zinc-800 bg-zinc-900/40 text-koma-foreground")
                        }
                      >
                        <span className="text-koma-muted block">Falhas</span>
                        <strong className="text-xs font-mono">
                          {printStatus?.queue?.failed ?? "—"}
                        </strong>
                      </div>
                    </div>

                    {printStatusError && <p role="alert" className="text-[11px] text-amber-300">{printStatusError}</p>}
                    {printStatus?.last_error && (
                      <div className="rounded-lg border border-rose-900/60 bg-rose-950/20 p-2 text-[10px] text-rose-300 flex items-start gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0 text-rose-400 mt-0.5" />
                        <span className="truncate" title={printStatus.last_error}>
                          {printStatus.last_error}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {canManageSupport && (
                <div className="mt-3 pt-2">
                  <button
                    type="button"
                    onClick={() =>
                      onSupport(tenant, {
                        tab: "impressao_salao",
                        subTab: "impressao",
                        label: "Impressão",
                      })
                    }
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-900/60 px-3 py-2 text-xs font-semibold text-koma-foreground hover:border-[#00b894]/50 hover:text-emerald-300 cursor-pointer"
                  >
                    <Headphones className="h-3.5 w-3.5 text-amber-400" />
                    <span>Diagnosticar no Modo Suporte</span>
                  </button>
                </div>
                )}
              </div>

              {/* Backlog do Restaurante no Linear */}
              <div className="rounded-lg border border-zinc-800 bg-koma-page p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Layers className="h-4 w-4 text-[#00b894]" />
                    <h4 className="text-xs font-bold text-koma-foreground">Issues no Linear</h4>
                  </div>
                  <span className="text-[10px] font-mono text-koma-muted">{issuesLoading || issuesError ? "—" : linkedIssues.length} vinculada(s)</span>
                </div>
                <p className="mt-2 text-[11px] text-koma-secondary">
                  Tarefas e correções cadastradas e rastreadas no Control Plane.
                </p>

                <div className="mt-3 space-y-2 max-h-48 overflow-y-auto pr-1">
                  {issuesLoading ? (
                    <div className="rounded-lg border border-zinc-800 p-4 text-center text-[11px] text-koma-muted">
                      Carregando issues do restaurante...
                    </div>
                  ) : issuesError ? (
                    <p role="alert" className="text-[11px] text-amber-300">{issuesError}</p>
                  ) : linkedIssues.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-zinc-800 p-4 text-center text-[11px] text-koma-muted">
                      Nenhuma issue vinculada a este restaurante ainda.
                    </div>
                  ) : (
                    linkedIssues.map((issue) => (
                      <div
                        key={issue.id}
                        className="flex items-center justify-between rounded-lg border border-zinc-800 bg-koma-card p-2.5 text-xs hover:border-zinc-700"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-[#00b894] text-[11px]">
                              {issue.external_identifier}
                            </span>
                            <span className="truncate font-semibold text-koma-foreground text-[11px]" title={issue.title}>
                              {issue.title}
                            </span>
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-[10px] text-koma-muted">
                            <span>Status: <strong className="text-koma-secondary">{issue.status}</strong></span>
                            <span>•</span>
                            <span>Por: {issue.actor}</span>
                          </div>
                        </div>
                        <a
                          href={issue.external_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ml-2 flex-shrink-0 p-1.5 text-koma-muted hover:text-koma-foreground"
                          title="Abrir no Linear"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-zinc-800 bg-koma-card">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 p-4">
            <div>
              <h3 className="text-sm font-bold text-koma-foreground">Incidentes operacionais deste restaurante</h3>
              <p className="mt-1 text-[11px] text-koma-muted">Diagnóstico real por tenant: impressão, Mercado Pago, Outbox/integrações, acesso e estado do restaurante.</p>
            </div>
            <span className={
              "rounded-full border px-2.5 py-1 text-[10px] font-black " +
              (!incidentsAvailable
                ? "border-zinc-700 bg-zinc-900 text-koma-muted"
                : criticalIncidentCount > 0
                  ? "border-rose-800/60 bg-rose-950/30 text-rose-300"
                  : incidents.length > 0
                  ? "border-amber-800/60 bg-amber-950/30 text-amber-300"
                  : "border-emerald-800/60 bg-emerald-950/30 text-emerald-300")
            }>
              {loading && !incidentsAvailable
                ? "Carregando…"
                : !incidentsAvailable
                  ? "Indisponível"
                  : criticalIncidentCount > 0
                    ? criticalIncidentCount + " crítico(s)/alto(s)"
                    : incidents.length > 0
                      ? incidents.length + " incidente(s)"
                      : "Sem incidentes"}
            </span>
          </div>
          {loading && !incidentsAvailable ? (
            <div className="p-6 text-xs text-koma-muted">Consultando incidentes operacionais…</div>
          ) : !incidentsAvailable ? (
            <div className="p-6 text-xs text-koma-muted">A fonte de incidentes está indisponível. O painel não presume que o restaurante esteja saudável.</div>
          ) : incidents.length === 0 ? (
            <div className="p-6 text-xs text-emerald-300">Nenhum incidente foi detectado pelas fontes operacionais atuais.</div>
          ) : (
            <div className="divide-y divide-zinc-800/60">
              {incidents.map(item => (
                <article key={item.id} className="p-4 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <span className="text-[9px] font-black uppercase tracking-wide text-koma-muted">{incidentSourceLabel(item.source)}</span>
                      <h4 className="mt-1 font-bold text-koma-foreground">{item.title}</h4>
                    </div>
                    <span className={"rounded-full border px-2 py-0.5 text-[9px] font-black uppercase " + incidentTone(item.severity)}>
                      {item.severity}
                    </span>
                  </div>
                  <p className="mt-2 leading-relaxed text-koma-secondary">{item.detail}</p>
                  <div className="mt-3 rounded-lg border border-zinc-800 bg-koma-page p-3">
                    <strong className="text-koma-foreground">Próximo passo</strong>
                    <p className="mt-1 text-koma-muted">{item.recommended_action}</p>
                    {item.last_seen_at && <p className="mt-1 text-[10px] text-koma-subtle">Último sinal: {formatDate(item.last_seen_at)}</p>}
                    {canResolveIncidents && item.action_available && item.action_type && item.action_target_id && (
                      <button
                        type="button"
                        onClick={() => {
                          setIncidentAction(item);
                          setIncidentReason("");
                          setIncidentActionError(null);
                          setIncidentActionNotice(null);
                        }}
                        className="mt-3 rounded-lg bg-[#00b894] px-3 py-1.5 text-[10px] font-black text-black"
                      >
                        Resolver com ação auditada
                      </button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
          </div>
          {incidentActionNotice && (
            <div className="rounded-lg border border-emerald-900/50 bg-emerald-950/20 p-3 text-xs text-emerald-300">
              {incidentActionNotice}
            </div>
          )}
        </div>
      )}

      {section === "devices" && (
        <SuperAdminDevicesTab tenantId={tenant.id} tenants={[tenant]} />
      )}

      {section === "support" && (
        <SuperAdminSupportLinksCatalog />
      )}

      {section === "history" && (
        <SuperAdminAuditTab key={tenant.id} tenantId={tenant.id} />
      )}

      {incidentAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" role="dialog" aria-modal="true" aria-label="Resolver incidente">
          <div className="w-full max-w-md rounded-2xl border border-koma-border bg-koma-dialog p-5 shadow-2xl">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wide" style={{ color: "var(--koma-accent-text)" }}>
                Ação corretiva auditada
              </span>
              <h3 className="font-display mt-1 text-base font-bold text-koma-foreground">{incidentAction.title}</h3>
              <p className="mt-2 text-xs text-koma-muted">{incidentAction.recommended_action}</p>
            </div>
            <div className="mt-4 rounded-xl border border-koma-border bg-koma-page p-3 text-[11px] text-koma-muted">
              <p><strong className="text-koma-secondary">Ação:</strong> {incidentAction.action_type}</p>
              <p className="mt-1"><strong className="text-koma-secondary">Alvo:</strong> {incidentAction.action_target_id}</p>
              <p className="mt-1">A execução fica restrita ao tenant #{tenant.id} e registrada na auditoria persistente.</p>
            </div>
            <label className="mt-4 block text-xs text-koma-muted">
              Motivo obrigatório
              <textarea
                rows={3}
                value={incidentReason}
                onChange={event => setIncidentReason(event.target.value)}
                disabled={incidentBusy}
                placeholder="Ex.: agente voltou a operar; reenviando o documento retido."
                className="sa-focus-ring mt-1 w-full resize-none rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-koma-foreground"
              />
            </label>
            {incidentActionError && (
              <div role="alert" className="mt-3 rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-xs text-koma-danger-text">
                {incidentActionError}
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2 border-t border-koma-border pt-4">
              <button type="button" onClick={() => setIncidentAction(null)} disabled={incidentBusy} className="sa-btn-secondary text-xs">
                Cancelar
              </button>
              <button type="button" onClick={() => void executeIncidentAction()} disabled={incidentBusy} className="sa-btn-primary text-xs">
                {incidentBusy ? "Executando…" : "Confirmar e executar"}
              </button>
            </div>
          </div>
        </div>
      )}

      {trialOpen && <SuperAdminTrialModal tenant={tenant} onClose={() => setTrialOpen(false)} onUpdated={() => void refreshAll()} />}
      {subscriptionManagerOpen && (
        <SuperAdminSubscriptionManagerModal
          restaurantId={tenant.id}
          restaurantName={tenant.name}
          onClose={() => setSubscriptionManagerOpen(false)}
          onUpdated={() => void refreshAll()}
        />
      )}
      {releaseOpen && <SuperAdminReleaseModal restaurantId={tenant.id} onClose={() => setReleaseOpen(false)} onReleased={() => void refreshAll()} />}
      <SuperAdminSupportToolkitModal
        open={supportToolkitOpen}
        onClose={() => setSupportToolkitOpen(false)}
        initialTab={supportToolkitTab}
        tenant={{ id: tenant.id, name: tenant.name, plan: tenant.plan }}
        incidents={incidents}
      />
      {createIssueOpen && (
        <SuperAdminCreateIssueModal
          tenant={tenant}
          onClose={() => setCreateIssueOpen(false)}
          onCreated={(newIssue) => {
            setLinkedIssues((prev) => [
              {
                id: Date.now(),
                provider: "linear",
                external_issue_id: newIssue.id,
                external_identifier: newIssue.identifier,
                external_url: newIssue.url,
                title: newIssue.title,
                status: newIssue.status || "Todo",
                priority: "2",
                actor: "SuperAdmin",
                created_at: new Date().toISOString(),
              },
              ...prev,
            ]);
          }}
        />
      )}
    </section>
  );
}

export default SuperAdminRestaurant360;
