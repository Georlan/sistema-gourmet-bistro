import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Database,
  Info,
  Link2,
  Play,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Store,
  Users,
  Wrench,
} from "lucide-react";
import { redactSensitiveData } from "./redaction";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import { SuperAdminDialog } from "./SuperAdminDialog";
import { SuperAdminSupportLinksCatalog } from "./SuperAdminSupportLinksCatalog";
import type { Tenant } from "./superAdminTypes";

export type IncidentSeverity = "critical" | "high" | "medium" | "low" | "info";
export type IncidentSource = "outbox" | "asaas_saas" | "mercado_pago" | "impressao" | "acesso" | "tenant";

export interface IncidentItem {
  id: string;
  incident_key?: string;
  group_key?: string;
  tenant_id: number;
  tenant_name: string;
  source: IncidentSource;
  severity: IncidentSeverity;
  title: string;
  detail: string;
  hypothesis?: string | null;
  recovery_evidence_hint?: string | null;
  state?: "open" | "acknowledged" | "resolved";
  acknowledged_by?: string | null;
  resolved_by?: string | null;
  resolution_evidence?: string | null;
  evidence: Record<string, unknown>;
  detected_at: string;
  last_seen_at?: string | null;
  recommended_action: string;
  action_available: boolean;
  action_type?: string | null;
  action_target_id?: string | null;
  occurrences?: number;
}

interface SummaryData {
  total: number;
  by_severity: Record<string, number>;
  by_source: Record<string, number>;
}

interface ContextualSupportPayload {
  tenant_id?: number;
  restaurant_name?: string;
  problems?: Array<{ title: string; severity: string; detail: string; hypothesis?: string }>;
  recent_failures?: Array<{ source: string; detail: string; at?: string }>;
  devices?: Array<{ id: string; friendly_name: string; observed_state: string; link_state: string }>;
  recommended_playbooks?: Array<{ playbook: string; label: string; reason?: string }>;
  events?: Array<{ action: string; actor: string; created_at?: string }>;
}

interface SuperAdminIncidentCenterTabProps {
  tenants: Tenant[];
  globalSearch: string;
}

const PLAYBOOK_CATALOG = [
  { id: "deactivate_stale_agents", label: "Desativar agentes obsoletos (>7 dias)" },
  { id: "retry_failed_print_jobs", label: "Reprocessar fila de impressão com falha" },
  { id: "reclaim_stale_outbox", label: "Reenfileirar eventos Outbox retidos" },
  { id: "sync_device_config", label: "Sincronizar configuração dos dispositivos" },
  { id: "request_device_diagnostics", label: "Solicitar diagnóstico remoto aos dispositivos" },
  { id: "revoke_replaced_device", label: "Revogar dispositivo substituído" },
  { id: "reconcile_subscription_status", label: "Reconciliar status de assinatura SaaS" },
  { id: "clear_stale_support_sessions", label: "Encerrar sessões de suporte expiradas" },
  { id: "verify_support_link", label: "Verificar integridade do link de suporte" },
];

function severityBadge(severity: IncidentSeverity) {
  switch (severity) {
    case "critical":
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-koma-danger-border bg-koma-danger-bg px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-koma-danger-text">
          <AlertOctagon className="h-3 w-3" aria-hidden="true" /> Crítico
        </span>
      );
    case "high":
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-koma-warning-border bg-koma-warning-bg px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-koma-warning-text">
          <AlertTriangle className="h-3 w-3" aria-hidden="true" /> Alto
        </span>
      );
    case "medium":
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-koma-warning-border bg-koma-warning-bg px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-koma-warning-text">
          <AlertCircle className="h-3 w-3" aria-hidden="true" /> Médio
        </span>
      );
    case "low":
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-koma-info-border bg-koma-info-bg px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-koma-info-text">
          <Info className="h-3 w-3" aria-hidden="true" /> Baixo
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-[10px] text-koma-muted">
          Info
        </span>
      );
  }
}

function stateBadge(state?: string) {
  if (state === "resolved") {
    return (
      <span className="rounded-full border border-koma-success-border bg-koma-success-bg px-2 py-0.5 text-[10px] font-bold text-koma-success-text">
        Resolvido
      </span>
    );
  }
  if (state === "acknowledged") {
    return (
      <span className="rounded-full border border-koma-info-border bg-koma-info-bg px-2 py-0.5 text-[10px] font-bold text-koma-info-text">
        Reconhecido
      </span>
    );
  }
  return (
    <span className="rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-[10px] font-semibold text-koma-secondary">
      Aberto
    </span>
  );
}

function sourceIcon(source: IncidentSource) {
  switch (source) {
    case "outbox":
      return <Database className="h-3.5 w-3.5 text-koma-info-text" aria-hidden="true" />;
    case "asaas_saas":
    case "mercado_pago":
      return <CreditCard className="h-3.5 w-3.5 text-koma-info-text" aria-hidden="true" />;
    case "impressao":
      return <Printer className="h-3.5 w-3.5 text-koma-warning-text" aria-hidden="true" />;
    case "acesso":
      return <Users className="h-3.5 w-3.5 text-koma-secondary" aria-hidden="true" />;
    case "tenant":
      return <Store className="h-3.5 w-3.5 text-koma-danger-text" aria-hidden="true" />;
  }
}

function sourceLabel(source: IncidentSource) {
  switch (source) {
    case "outbox":
      return "Outbox";
    case "mercado_pago":
      return "Mercado Pago";
    case "asaas_saas":
      return "Asaas · Assinaturas";
    case "impressao":
      return "Impressão";
    case "acesso":
      return "Acessos";
    case "tenant":
      return "Tenant";
  }
}

export function SuperAdminIncidentCenterTab({
  tenants,
  globalSearch,
}: SuperAdminIncidentCenterTabProps) {
  const [subTab, setSubTab] = useState<"incidents" | "context" | "links">("incidents");
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [selectedTenantFilter, setSelectedTenantFilter] = useState<string>("ALL");
  const [selectedSourceFilter, setSelectedSourceFilter] = useState<string>("ALL");
  const [selectedSeverityFilter, setSelectedSeverityFilter] = useState<string>("ALL");
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [expandedEvidence, setExpandedEvidence] = useState<Record<string, boolean>>({});

  // Corrective action modal
  const [actionIncident, setActionIncident] = useState<IncidentItem | null>(null);
  const [actionReason, setActionReason] = useState<string>("");
  const [isSubmittingAction, setIsSubmittingAction] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Resolve with mandatory evidence modal (distinct from Ack)
  const [resolveIncident, setResolveIncident] = useState<IncidentItem | null>(null);
  const [resolveEvidence, setResolveEvidence] = useState("");
  const [resolveBusy, setResolveBusy] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  // Playbook execution modal
  const [playbookOpen, setPlaybookOpen] = useState(false);
  const [playbookKey, setPlaybookKey] = useState(PLAYBOOK_CATALOG[0].id);
  const [playbookTenantId, setPlaybookTenantId] = useState("");
  const [playbookReason, setPlaybookReason] = useState("");
  const [playbookBusy, setPlaybookBusy] = useState(false);
  const [playbookError, setPlaybookError] = useState<string | null>(null);

  // Contextual diagnosis view
  const [contextTenantId, setContextTenantId] = useState(() => tenants[0]?.id || "");
  const [contextData, setContextData] = useState<ContextualSupportPayload | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);

  const fetchIncidents = useCallback(async () => {
    setIsLoading(true);
    setErrorNotice(null);
    try {
      const params = new URLSearchParams();
      if (selectedTenantFilter !== "ALL") params.append("tenant_id", selectedTenantFilter);
      if (selectedSourceFilter !== "ALL") params.append("source", selectedSourceFilter);
      if (selectedSeverityFilter !== "ALL") params.append("severity", selectedSeverityFilter);

      const query = params.toString();
      const [groupedRes, legacyRes, summaryRes] = await Promise.all([
        superAdminFetch(`/api/super-admin/incidents/grouped${query ? `?${query}` : ""}`).catch(() => null),
        superAdminFetch(`/api/super-admin/incidents?${query}`),
        superAdminFetch(`/api/super-admin/incidents/summary${selectedTenantFilter !== "ALL" ? `?tenant_id=${selectedTenantFilter}` : ""}`),
      ]);

      let loaded: IncidentItem[] | null = null;
      if (groupedRes && groupedRes.ok) {
        const groupedData = await groupedRes.json();
        const rawItems = Array.isArray(groupedData)
          ? groupedData
          : Array.isArray(groupedData?.items)
            ? groupedData.items
            : Array.isArray(groupedData?.groups)
              ? groupedData.groups
              : null;
        if (rawItems) {
          loaded = rawItems.map((raw: Record<string, unknown>) => {
            const members = Array.isArray(raw.items) ? (raw.items as Array<Record<string, unknown>>) : [];
            const lead = members[0] ?? {};
            const id = String(raw.id || raw.primary_incident_id || lead.id || raw.group_key || "");
            return {
              ...(lead as Partial<IncidentItem>),
              ...(raw as Partial<IncidentItem>),
              id,
              incident_key: String(raw.incident_key || raw.primary_incident_id || lead.incident_key || id),
              tenant_name: String(raw.tenant_name || lead.tenant_name || `Restaurante #${raw.tenant_id ?? ""}`),
              title: String(raw.title || lead.title || "Incidente operacional"),
              detail: String(raw.detail || lead.detail || raw.hypothesis || raw.recommended_action || ""),
              recommended_action: String(raw.recommended_action || lead.recommended_action || ""),
              detected_at: String(raw.detected_at || lead.detected_at || new Date().toISOString()),
              evidence: (raw.evidence ?? lead.evidence ?? {}) as Record<string, unknown>,
              action_available: Boolean(raw.action_available ?? lead.action_available ?? false),
              action_type: (raw.action_type ?? lead.action_type ?? null) as string | null,
              action_target_id: (raw.action_target_id ?? lead.action_target_id ?? null) as string | null,
              occurrences: Number(raw.occurrences ?? raw.count ?? (members.length || 1)),
            } as IncidentItem;
          });
        }
      }

      if (!loaded) {
        if (!legacyRes.ok) throw new Error("Falha ao consultar diagnósticos de incidentes.");
        const incidentsData = await legacyRes.json();
        loaded = Array.isArray(incidentsData) ? (incidentsData as IncidentItem[]) : [];
      }

      setIncidents(loaded);

      if (summaryRes.ok) {
        const summaryData = await summaryRes.json();
        setSummary(
          summaryData && typeof summaryData === "object" && summaryData.by_severity
            ? summaryData
            : null,
        );
      } else {
        setSummary(null);
      }
    } catch (err: unknown) {
      setErrorNotice(err instanceof Error ? err.message : "Erro de conexão ao carregar Central de Incidentes.");
      setIncidents([]);
      setSummary(null);
    } finally {
      setIsLoading(false);
    }
  }, [selectedTenantFilter, selectedSourceFilter, selectedSeverityFilter]);

  useEffect(() => {
    void fetchIncidents();
  }, [fetchIncidents]);

  const loadContextualSupport = useCallback(async (tenantId: string) => {
    if (!tenantId) return;
    setContextLoading(true);
    setContextError(null);
    try {
      const res = await superAdminFetch(`/api/super-admin/support/restaurantes/${encodeURIComponent(tenantId)}/context`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.detail || `Contexto indisponível (HTTP ${res.status}).`);
      setContextData(body as ContextualSupportPayload);
    } catch (err) {
      setContextData(null);
      setContextError(superAdminErrorMessage(err));
    } finally {
      setContextLoading(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === "context" && contextTenantId) {
      void loadContextualSupport(contextTenantId);
    }
  }, [subTab, contextTenantId, loadContextualSupport]);

  const toggleEvidence = (id: string) => {
    setExpandedEvidence(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const effectiveSearch = (globalSearch || searchTerm).toLowerCase().trim();
  const filteredIncidents = useMemo(() => {
    return incidents.filter(inc => {
      if (!effectiveSearch) return true;
      return (
        (inc.title || "").toLowerCase().includes(effectiveSearch) ||
        (inc.detail || "").toLowerCase().includes(effectiveSearch) ||
        (inc.tenant_name || "").toLowerCase().includes(effectiveSearch) ||
        String(inc.tenant_id || "").includes(effectiveSearch) ||
        (inc.source || "").toLowerCase().includes(effectiveSearch)
      );
    });
  }, [incidents, effectiveSearch]);

  const criticalAndHighIncidents = useMemo(
    () => filteredIncidents.filter(i => i.severity === "critical" || i.severity === "high" || i.severity === "medium"),
    [filteredIncidents],
  );
  const staleAndLowIncidents = useMemo(
    () => filteredIncidents.filter(i => i.severity === "low" || i.severity === "info"),
    [filteredIncidents],
  );

  const handleAckIncident = async (inc: IncidentItem) => {
    const key = inc.incident_key || inc.id;
    try {
      const res = await superAdminFetch(
        `/api/super-admin/incidents/${inc.tenant_id}/${encodeURIComponent(key)}/ack`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ notes: "Reconhecido pelo operador na fila de suporte" }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.detail || "Falha ao reconhecer incidente.");
      }
      setNotice(`Incidente "${inc.title}" reconhecido (em investigação; ainda não resolvido).`);
      await fetchIncidents();
    } catch (err) {
      setErrorNotice(superAdminErrorMessage(err));
    }
  };

  const handleResolveWithEvidence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolveIncident || resolveBusy) return;
    if (resolveEvidence.trim().length < 10) {
      setResolveError("Informe a evidência da resolução com pelo menos 10 caracteres.");
      return;
    }
    setResolveBusy(true);
    setResolveError(null);
    const key = resolveIncident.incident_key || resolveIncident.id;
    try {
      const res = await superAdminFetch(
        `/api/super-admin/incidents/${resolveIncident.tenant_id}/${encodeURIComponent(key)}/resolve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ evidence: resolveEvidence.trim() }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.detail || "Falha ao marcar incidente como resolvido.");
      }
      setNotice(`Incidente "${resolveIncident.title}" marcado como resolvido com evidência auditada.`);
      setResolveIncident(null);
      setResolveEvidence("");
      await fetchIncidents();
    } catch (err) {
      setResolveError(superAdminErrorMessage(err));
    } finally {
      setResolveBusy(false);
    }
  };

  const handleExecutePlaybook = async (e: React.FormEvent) => {
    e.preventDefault();
    const tid = Number(playbookTenantId || tenants[0]?.id);
    if (playbookBusy || !Number.isFinite(tid) || tid <= 0 || playbookReason.trim().length < 5) {
      setPlaybookError("Selecione o restaurante e informe o motivo da execução (mínimo 5 caracteres).");
      return;
    }
    setPlaybookBusy(true);
    setPlaybookError(null);
    try {
      const res = await superAdminFetch("/api/super-admin/incidents/playbooks/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          playbook_key: playbookKey,
          tenant_id: tid,
          reason: playbookReason.trim(),
          confirm_impact: true,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body?.detail || "Falha ao executar playbook.");
      }
      setNotice(body?.message || `Playbook "${playbookKey}" executado com sucesso.`);
      setPlaybookOpen(false);
      setPlaybookReason("");
      await fetchIncidents();
    } catch (err) {
      setPlaybookError(superAdminErrorMessage(err));
    } finally {
      setPlaybookBusy(false);
    }
  };

  const handleExecuteAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionIncident || !actionIncident.action_type || !actionIncident.action_target_id) return;

    if (actionReason.trim().length < 3) {
      setActionError("O motivo da ação corretiva é obrigatório (mínimo 3 caracteres).");
      return;
    }

    setIsSubmittingAction(true);
    setActionError(null);
    setActionSuccess(null);

    try {
      const response = await superAdminFetch("/api/super-admin/incidents/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenant_id: actionIncident.tenant_id,
          action_type: actionIncident.action_type,
          target_id: actionIncident.action_target_id,
          reason: actionReason.trim(),
        }),
      });

      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.detail || "Falha ao executar ação corretiva.");
      }

      const resData = await response.json();
      setActionSuccess(resData.message || "Ação corretiva executada com sucesso.");
      window.setTimeout(() => {
        setActionIncident(null);
        setActionReason("");
        setActionSuccess(null);
        void fetchIncidents();
      }, 900);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Erro inesperado ao executar ação.");
    } finally {
      setIsSubmittingAction(false);
    }
  };

  const renderIncidentCard = (inc: IncidentItem) => {
    const isExpanded = !!expandedEvidence[inc.id];
    return (
      <div
        key={inc.id}
        className="rounded-2xl border border-koma-border bg-koma-card p-4 transition-colors hover:border-koma-border-strong"
      >
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
          <div className="flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              {severityBadge(inc.severity)}
              {stateBadge(inc.state)}
              <span className="flex items-center gap-1 rounded-full border border-koma-border bg-koma-page px-2 py-0.5 text-[11px] font-medium text-koma-secondary">
                {sourceIcon(inc.source)}
                <span>{sourceLabel(inc.source)}</span>
              </span>
              <span className="text-xs font-semibold text-koma-secondary">
                {inc.tenant_name}{" "}
                <span className="font-mono text-koma-subtle">#{inc.tenant_id}</span>
              </span>
              {inc.occurrences && inc.occurrences > 1 && (
                <span className="sa-tabular rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-[10px] font-bold text-koma-muted">
                  {inc.occurrences}x
                </span>
              )}
            </div>

            <h4 className="text-sm font-bold text-koma-foreground">{inc.title}</h4>
            <p className="text-xs leading-relaxed text-koma-secondary">{inc.detail}</p>

            {inc.hypothesis && (
              <p className="text-[11px] text-koma-muted">
                <strong>Hipótese:</strong> {inc.hypothesis}
              </p>
            )}

            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-koma-warning-border bg-koma-warning-bg p-2.5 text-[11px] text-koma-warning-text">
              <span className="font-semibold">Ação recomendada:</span>
              <span>{inc.recommended_action}</span>
            </div>
          </div>

          <div className="flex shrink-0 flex-col items-end gap-2">
            <span className="sa-tabular font-mono text-[11px] text-koma-subtle" title={inc.detected_at}>
              {new Date(inc.detected_at).toLocaleTimeString("pt-BR", {
                hour: "2-digit",
                minute: "2-digit",
                day: "2-digit",
                month: "2-digit",
              })}
            </span>

            <div className="flex flex-wrap justify-end gap-1.5">
              <button
                type="button"
                onClick={() => toggleEvidence(inc.id)}
                aria-expanded={isExpanded}
                className="sa-btn-secondary min-h-11 px-3 py-1.5 text-xs"
              >
                Evidência {isExpanded ? <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />}
              </button>

              {inc.state !== "acknowledged" && inc.state !== "resolved" && (
                <button
                  type="button"
                  onClick={() => void handleAckIncident(inc)}
                  className="sa-btn-secondary min-h-11 px-3 py-1.5 text-xs"
                >
                  Reconhecer
                </button>
              )}

              {inc.state !== "resolved" && (
                <button
                  type="button"
                  onClick={() => {
                    setResolveIncident(inc);
                    setResolveEvidence("");
                    setResolveError(null);
                  }}
                  className="sa-btn-secondary min-h-11 px-3 py-1.5 text-xs"
                >
                  Concluir c/ evidência
                </button>
              )}

              {inc.action_available && (
                <button
                  type="button"
                  onClick={() => {
                    setActionIncident(inc);
                    setActionReason("");
                    setActionError(null);
                    setActionSuccess(null);
                  }}
                  className="sa-btn-primary min-h-11 px-3 py-1.5 text-xs"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Resolver
                </button>
              )}
            </div>
          </div>
        </div>

        {isExpanded && (
          <div className="mt-3 border-t border-koma-border pt-3">
            <span className="text-[10px] font-bold uppercase tracking-wider text-koma-subtle">
              Evidência técnica estruturada:
            </span>
            <pre className="mt-1 overflow-x-auto rounded-xl border border-koma-border bg-koma-page p-3 font-mono text-[11px] text-koma-secondary">
              {JSON.stringify(redactSensitiveData(inc.evidence), null, 2)}
            </pre>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5" data-testid="superadmin-support-ops-tab">
      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2">
              <AlertOctagon className="h-5 w-5 text-koma-danger-text" aria-hidden="true" />
              <h2 className="font-display text-lg font-bold tracking-tight text-koma-foreground">
                Suporte e operações — Incidentes & Playbooks
              </h2>
            </div>
            <p className="mt-1 text-xs text-koma-muted">
              Incidentes agrupados com hipótese, distinção entre reconhecer vs resolver com evidência, playbooks e 62 links de suporte.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setPlaybookOpen(true);
                setPlaybookError(null);
              }}
              className="sa-btn-primary text-xs"
            >
              <Wrench className="h-4 w-4" aria-hidden="true" />
              Executar playbook
            </button>
            <button
              type="button"
              onClick={() => void fetchIncidents()}
              disabled={isLoading}
              className="sa-btn-secondary text-xs"
              title="Atualizar diagnósticos operacionais"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
              Atualizar Diagnósticos
            </button>
          </div>
        </div>

        <div className="sa-subtabs mt-4 border-t border-koma-border pt-4">
          {[
            { id: "incidents" as const, label: "Incidentes & Playbooks", icon: AlertOctagon },
            { id: "context" as const, label: "Diagnóstico contextual", icon: Search },
            { id: "links" as const, label: "62 Links de Suporte & WhatsApp", icon: Link2 },
          ].map(item => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubTab(item.id)}
                aria-pressed={active}
                className={`sa-focus-ring inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                  active ? "" : "border-koma-border bg-koma-page text-koma-secondary hover:border-koma-border-strong hover:text-koma-foreground"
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

      {notice && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-koma-success-border bg-koma-success-bg p-3 text-xs text-koma-success-text">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="min-h-11 px-2 font-bold underline">Fechar</button>
        </div>
      )}

      {subTab === "links" && <SuperAdminSupportLinksCatalog />}

      {subTab === "context" && (
        <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-koma-foreground">Diagnóstico contextual por restaurante</h3>
              <p className="mt-0.5 text-xs text-koma-muted">Consolida problemas atuais, últimas falhas, dispositivos, eventos e playbooks aplicáveis.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Selecionar restaurante para diagnóstico"
                value={contextTenantId}
                onChange={e => setContextTenantId(e.target.value)}
                className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
              >
                <option value="">Selecione um restaurante…</option>
                {tenants.map(t => (
                  <option key={t.id} value={t.id}>#{t.id} · {t.name}</option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void loadContextualSupport(contextTenantId)}
                disabled={!contextTenantId || contextLoading}
                className="sa-btn-secondary text-xs"
              >
                Consultar contexto
              </button>
            </div>
          </div>

          {contextLoading ? (
            <p role="status" className="py-6 text-xs text-koma-muted">Consultando contexto operacional…</p>
          ) : contextError ? (
            <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-xs text-koma-danger-text">{contextError}</p>
          ) : contextData ? (
            <div className="grid gap-4 md:grid-cols-2 text-xs">
              <div className="rounded-xl border border-koma-border bg-koma-page p-4">
                <h4 className="font-bold text-koma-foreground">Problemas & Hipóteses</h4>
                {contextData.problems?.length ? (
                  <ul className="mt-2 space-y-2">
                    {contextData.problems.map((p, i) => (
                      <li key={i} className="rounded-lg border border-koma-border bg-koma-card p-2.5">
                        <strong className="text-koma-foreground">{p.title}</strong>
                        <p className="mt-0.5 text-koma-secondary">{p.detail}</p>
                        {p.hypothesis && <p className="mt-1 text-koma-muted">Hipótese: {p.hypothesis}</p>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-koma-muted">Nenhum problema ativo reportado no contexto.</p>
                )}
              </div>
              <div className="rounded-xl border border-koma-border bg-koma-page p-4">
                <h4 className="font-bold text-koma-foreground">Dispositivos & Playbooks recomendados</h4>
                {contextData.devices?.length ? (
                  <ul className="mt-2 space-y-1.5">
                    {contextData.devices.map(d => (
                      <li key={d.id} className="flex justify-between rounded-lg border border-koma-border bg-koma-card px-2.5 py-2">
                        <span className="font-semibold text-koma-foreground">{d.friendly_name}</span>
                        <span className="font-mono text-koma-muted">{d.link_state} · {d.observed_state}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-koma-muted">Nenhum dispositivo vinculado.</p>
                )}
                {contextData.recommended_playbooks?.length ? (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {contextData.recommended_playbooks.map(pb => (
                      <button
                        key={pb.playbook}
                        type="button"
                        onClick={() => {
                          setPlaybookKey(pb.playbook);
                          setPlaybookTenantId(contextTenantId);
                          setPlaybookOpen(true);
                        }}
                        className="sa-btn-secondary min-h-11 px-3 py-1.5 text-xs"
                      >
                        {pb.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      )}

      {subTab === "incidents" && (
        <>
          {summary && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div className="rounded-2xl border border-koma-danger-border bg-koma-danger-bg p-4">
                <div className="flex items-center justify-between text-xs text-koma-danger-text">
                  <span>Críticos</span>
                  <AlertOctagon className="h-4 w-4" aria-hidden="true" />
                </div>
                <p className="sa-tabular font-display mt-2 text-2xl font-black text-koma-foreground">
                  {summary.by_severity?.critical || 0}
                </p>
              </div>

              <div className="rounded-2xl border border-koma-warning-border bg-koma-warning-bg p-4">
                <div className="flex items-center justify-between text-xs text-koma-warning-text">
                  <span>Altos</span>
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                </div>
                <p className="sa-tabular font-display mt-2 text-2xl font-black text-koma-foreground">
                  {summary.by_severity?.high || 0}
                </p>
              </div>

              <div className="rounded-2xl border border-koma-warning-border bg-koma-card p-4">
                <div className="flex items-center justify-between text-xs text-koma-warning-text">
                  <span>Médios</span>
                  <AlertCircle className="h-4 w-4" aria-hidden="true" />
                </div>
                <p className="sa-tabular font-display mt-2 text-2xl font-bold text-koma-foreground">
                  {summary.by_severity?.medium || 0}
                </p>
              </div>

              <div className="rounded-2xl border border-koma-info-border bg-koma-info-bg p-4">
                <div className="flex items-center justify-between text-xs text-koma-info-text">
                  <span>Baixos / Info</span>
                  <Info className="h-4 w-4" aria-hidden="true" />
                </div>
                <p className="sa-tabular font-display mt-2 text-2xl font-bold text-koma-foreground">
                  {(summary.by_severity?.low || 0) + (summary.by_severity?.info || 0)}
                </p>
              </div>

              <div className="col-span-2 rounded-2xl border border-koma-border bg-koma-card p-4 sm:col-span-1">
                <div className="flex items-center justify-between text-xs text-koma-muted">
                  <span>Total Ativos</span>
                  <ShieldCheck className="h-4 w-4 text-koma-success-text" aria-hidden="true" />
                </div>
                <p className="sa-tabular font-display mt-2 text-2xl font-bold text-koma-foreground">
                  {summary.total || 0}
                </p>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-3 rounded-2xl border border-koma-border bg-koma-card p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-koma-subtle" aria-hidden="true" />
              <input
                type="text"
                placeholder="Buscar por título, detalhe ou ID..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input pl-9 pr-3 text-xs text-koma-foreground placeholder:text-koma-subtle"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filtrar restaurante"
                value={selectedTenantFilter}
                onChange={e => setSelectedTenantFilter(e.target.value)}
                className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
              >
                <option value="ALL">Todos os Restaurantes</option>
                {tenants.map(t => (
                  <option key={t.id} value={t.id}>
                    #{t.id} - {t.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filtrar origem"
                value={selectedSourceFilter}
                onChange={e => setSelectedSourceFilter(e.target.value)}
                className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
              >
                <option value="ALL">Todas as Origens</option>
                <option value="outbox">Outbox</option>
                <option value="mercado_pago">Mercado Pago</option>
                <option value="asaas_saas">Asaas · Assinaturas</option>
                <option value="impressao">Impressão</option>
                <option value="acesso">Acessos</option>
                <option value="tenant">Tenant</option>
              </select>

              <select
                aria-label="Filtrar severidade"
                value={selectedSeverityFilter}
                onChange={e => setSelectedSeverityFilter(e.target.value)}
                className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
              >
                <option value="ALL">Todas as Severidades</option>
                <option value="critical">Crítico</option>
                <option value="high">Alto</option>
                <option value="medium">Médio</option>
                <option value="low">Baixo</option>
              </select>
            </div>
          </div>

          {errorNotice && (
            <div className="flex items-center gap-2 rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-xs text-koma-danger-text">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorNotice}</span>
            </div>
          )}

          <div className="space-y-4">
            {isLoading && incidents.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-koma-muted">
                <RefreshCw className="h-8 w-8 animate-spin" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
                <p className="mt-3 text-xs">Diagnosticando subsistemas em tempo real...</p>
              </div>
            ) : errorNotice ? (
              <div className="rounded-2xl border border-koma-danger-border bg-koma-danger-bg p-10 text-center" role="alert">
                <AlertCircle className="mx-auto h-10 w-10 text-koma-danger-text" aria-hidden="true" />
                <h3 className="mt-3 text-sm font-bold text-koma-danger-text">
                  Diagnóstico indisponível
                </h3>
                <p className="mx-auto mt-1 max-w-lg text-xs text-koma-danger-text">
                  A consulta às fontes monitoradas falhou. O Super Admin não pode afirmar que não há incidentes enquanto o diagnóstico estiver indisponível.
                </p>
                <button
                  type="button"
                  onClick={() => void fetchIncidents()}
                  className="sa-btn-secondary mt-4 text-xs"
                >
                  Tentar diagnóstico novamente
                </button>
              </div>
            ) : filteredIncidents.length === 0 ? (
              <div className="rounded-2xl border border-koma-border bg-koma-card p-12 text-center">
                <CheckCircle2 className="mx-auto h-10 w-10 text-koma-success-text" aria-hidden="true" />
                <h3 className="mt-3 text-sm font-bold text-koma-foreground">
                  Nenhum incidente detectado nas fontes monitoradas.
                </h3>
                <p className="mx-auto mt-1 max-w-md text-xs text-koma-muted">
                  Consulta concluída sem erro ativo na fila do Outbox, webhooks do Mercado Pago,
                  agentes de impressão ou integridade de equipe para os filtros selecionados.
                </p>
              </div>
            ) : (
              <>
                {criticalAndHighIncidents.length > 0 && (
                  <div className="space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-koma-muted">
                      Incidentes prioritários ({criticalAndHighIncidents.length})
                    </h3>
                    {criticalAndHighIncidents.map(renderIncidentCard)}
                  </div>
                )}

                {staleAndLowIncidents.length > 0 && (
                  <details className="rounded-2xl border border-koma-border bg-koma-card p-4" open={criticalAndHighIncidents.length === 0}>
                    <summary className="cursor-pointer text-xs font-bold text-koma-secondary">
                      Alertas de agentes obsoletos / baixa severidade ({staleAndLowIncidents.length}) — separados das falhas críticas
                    </summary>
                    <div className="mt-3 space-y-3">
                      {staleAndLowIncidents.map(renderIncidentCard)}
                    </div>
                  </details>
                )}
              </>
            )}
          </div>
        </>
      )}

      {actionIncident && (
        <SuperAdminDialog
          title="Executar Ação Corretiva"
          onClose={() => setActionIncident(null)}
          busy={isSubmittingAction}
          size="md"
          footer={(
            <>
              <button
                type="button"
                onClick={() => setActionIncident(null)}
                disabled={isSubmittingAction}
                className="sa-btn-secondary text-xs"
              >
                Cancelar
              </button>
              <button
                type="submit"
                form="incident-action-form"
                disabled={isSubmittingAction}
                className="sa-btn-primary text-xs"
              >
                {isSubmittingAction ? "Executando..." : "Confirmar e Executar"}
              </button>
            </>
          )}
        >
          <div className="space-y-4 text-xs">
            <div className="space-y-1.5 rounded-xl border border-koma-border bg-koma-page p-3 text-koma-secondary">
              <p><strong>Incidente:</strong> {actionIncident.title}</p>
              <p><strong>Estabelecimento:</strong> {actionIncident.tenant_name} (#{actionIncident.tenant_id})</p>
              <p><strong>Ação:</strong> <span className="font-mono">{actionIncident.action_type}</span></p>
            </div>

            <form id="incident-action-form" onSubmit={handleExecuteAction} className="space-y-3">
              <label className="block">
                <span className="mb-1 block font-semibold text-koma-secondary">
                  Motivo da Intervenção *
                </span>
                <textarea
                  rows={3}
                  value={actionReason}
                  onChange={e => setActionReason(e.target.value)}
                  required
                  placeholder="Ex: Falha na impressora resolvida no local; reenviando comanda."
                  className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 text-koma-foreground placeholder:text-koma-subtle"
                />
                <span className="mt-1 block text-[10px] text-koma-subtle">
                  Obrigatório para a trilha de auditoria append-only do Super Admin.
                </span>
              </label>

              {actionError && (
                <div className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text" role="alert">
                  {actionError}
                </div>
              )}

              {actionSuccess && (
                <div className="rounded-xl border border-koma-success-border bg-koma-success-bg p-3 text-koma-success-text" role="status">
                  {actionSuccess}
                </div>
              )}
            </form>
          </div>
        </SuperAdminDialog>
      )}

      {resolveIncident && (
        <SuperAdminDialog
          title="Resolver incidente com evidência"
          subtitle="Marcar como resolvido exige evidência verificável (diferente de apenas reconhecer)"
          onClose={() => setResolveIncident(null)}
          busy={resolveBusy}
          size="md"
          footer={(
            <>
              <button type="button" onClick={() => setResolveIncident(null)} className="sa-btn-secondary text-xs">Cancelar</button>
              <button type="submit" form="incident-resolve-form" disabled={resolveBusy} className="sa-btn-primary text-xs">
                {resolveBusy ? "Salvando…" : "Confirmar resolução"}
              </button>
            </>
          )}
        >
          <form id="incident-resolve-form" onSubmit={handleResolveWithEvidence} className="space-y-3 text-xs">
            <p className="font-semibold text-koma-foreground">{resolveIncident.title}</p>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Evidência de resolução (mín. 10 caracteres) *</span>
              <textarea
                rows={3}
                required
                minLength={10}
                value={resolveEvidence}
                onChange={e => setResolveEvidence(e.target.value)}
                placeholder="Ex.: PrintJob reprocessado e confirmado no balcão; heartbeat normalizado."
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 text-koma-foreground"
              />
            </label>
            {resolveError && <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">{resolveError}</p>}
          </form>
        </SuperAdminDialog>
      )}

      {playbookOpen && (
        <SuperAdminDialog
          title="Executar playbook operacional"
          subtitle="Catálogo fechado auditável"
          onClose={() => setPlaybookOpen(false)}
          busy={playbookBusy}
          size="md"
          footer={(
            <>
              <button type="button" onClick={() => setPlaybookOpen(false)} className="sa-btn-secondary text-xs">Cancelar</button>
              <button type="submit" form="playbook-exec-form" disabled={playbookBusy} className="sa-btn-primary text-xs">
                {playbookBusy ? "Executando…" : "Executar playbook"}
              </button>
            </>
          )}
        >
          <form id="playbook-exec-form" onSubmit={handleExecutePlaybook} className="space-y-3 text-xs">
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Playbook *</span>
              <select
                value={playbookKey}
                onChange={e => setPlaybookKey(e.target.value)}
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
              >
                {PLAYBOOK_CATALOG.map(pb => (
                  <option key={pb.id} value={pb.id}>{pb.label}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Restaurante *</span>
              <select
                required
                value={playbookTenantId || tenants[0]?.id || ""}
                onChange={e => setPlaybookTenantId(e.target.value)}
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
              >
                <option value="">Selecione um restaurante…</option>
                {tenants.map(t => (
                  <option key={t.id} value={t.id}>#{t.id} · {t.name}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Motivo operacional *</span>
              <textarea
                rows={2}
                required
                value={playbookReason}
                onChange={e => setPlaybookReason(e.target.value)}
                placeholder="Ex.: limpeza de agentes antigos sem heartbeat há mais de 7 dias"
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 text-koma-foreground"
              />
            </label>
            {playbookError && <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">{playbookError}</p>}
          </form>
        </SuperAdminDialog>
      )}
    </div>
  );
}
