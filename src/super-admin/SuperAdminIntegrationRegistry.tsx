import React, { useState, useEffect, useCallback } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart2,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  GitBranch,
  Globe,
  HelpCircle,
  Layers,
  Mail,
  RefreshCw,
  Server,
  XCircle,
} from "lucide-react";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";

export interface IntegrationServiceItem {
  id: string;
  name: string;
  category: string;
  purpose: string;
  status: "connected" | "warning" | "degraded" | "disconnected" | "not_configured" | string;
  configured: boolean;
  latency_ms: number | null;
  last_checked_at: string;
  console_url: string;
  detail: string;
}

interface IntegrationRegistryResponse {
  services: IntegrationServiceItem[];
  checked_at: string;
}

interface McpHealthOverviewResponse {
  catalog_version: string;
  registered_tools_count: number;
  self_health?: {
    status: string;
    introspection?: {
      total: number;
      consecutive_503_streak: number;
      p95_ms: number;
    };
    tools?: {
      total_calls: number;
      cache_hit_ratio: number;
    };
  };
  coordination?: {
    active_claims_count: number;
    active_claims?: Array<{
      claim_id: string;
      actor: string;
      area: string;
      scope: string;
      tenant_id: number | null;
      expires_at: string | null;
    }>;
  };
}

const serviceIcons: Record<string, React.ComponentType<{ className?: string }>> = {
  linear: Layers,
  posthog: BarChart2,
  github: GitBranch,
  railway: Server,
  cloudflare: Globe,
  resend: Mail,
  koma_mcp: Cpu,
};

export function SuperAdminIntegrationRegistry() {
  const [services, setServices] = useState<IntegrationServiceItem[]>([]);
  const [mcpHealth, setMcpHealth] = useState<McpHealthOverviewResponse | null>(null);
  const [lastChecked, setLastChecked] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fetchRegistry = useCallback(async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const response = await superAdminFetch("/api/super-admin/integrations/registry");
      if (!response.ok) {
        throw new Error(`Falha ao obter status das integrações (HTTP ${response.status})`);
      }
      const data: IntegrationRegistryResponse = await response.json();
      setServices(data.services || []);
      setLastChecked(data.checked_at || null);
      try {
        const mcpRes = await superAdminFetch("/api/super-admin/integrations/mcp-health");
        if (mcpRes.ok) {
          const mcpData: McpHealthOverviewResponse = await mcpRes.json();
          setMcpHealth(mcpData);
        }
      } catch {
        // Telemetria detalhada do MCP é opcional para perfis sem platform:health:read.
      }
    } catch (err) {
      setServices([]);
      setLastChecked(null);
      setErrorMessage(superAdminErrorMessage(err));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRegistry();
  }, [fetchRegistry]);

  const getStatusBadge = (status: string, serviceId?: string) => {
    switch (status) {
      case "connected":
        return (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-koma-success-border bg-koma-success-bg px-2.5 py-0.5 text-[11px] font-bold text-koma-success-text">
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> Conectado
          </span>
        );
      case "warning":
      case "degraded":
        return (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-koma-warning-border bg-koma-warning-bg px-2.5 py-0.5 text-[11px] font-bold text-koma-warning-text">
            <AlertTriangle className="h-3 w-3" aria-hidden="true" /> Degradado
          </span>
        );
      case "disconnected":
        return (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-koma-danger-border bg-koma-danger-bg px-2.5 py-0.5 text-[11px] font-bold text-koma-danger-text">
            <XCircle className="h-3 w-3" aria-hidden="true" /> Desconectado
          </span>
        );
      case "not_configured":
        return (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-koma-border bg-koma-raised px-2.5 py-0.5 text-[11px] font-bold text-koma-muted">
            <HelpCircle className="h-3 w-3" aria-hidden="true" /> {["railway", "cloudflare", "linear"].includes(serviceId || "") ? "Opcional desabilitado" : "Não configurado"}
          </span>
        );
      default:
        return (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-koma-border bg-koma-raised px-2.5 py-0.5 text-[11px] font-bold text-koma-muted">
            <HelpCircle className="h-3 w-3" aria-hidden="true" /> Não verificado
          </span>
        );
    }
  };

  const formatTimestamp = (isoString?: string | null) => {
    if (!isoString) return "—";
    try {
      const d = new Date(isoString);
      return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch {
      return isoString;
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold text-koma-foreground">Integrações da plataforma</h2>
            <p className="mt-1 text-xs text-koma-muted">
              Consultas verificadas (Linear, PostHog, GitHub, Railway, Cloudflare e Resend). Cada serviço informa o que foi testado e o que ainda falta.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            {lastChecked && (
              <span className="sa-tabular inline-flex items-center gap-1 text-[11px] text-koma-muted">
                <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                Último probe: {formatTimestamp(lastChecked)}
              </span>
            )}
            <button
              type="button"
              onClick={() => void fetchRegistry()}
              disabled={isLoading}
              className="sa-btn-secondary whitespace-nowrap text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
              Testar conexões agora
            </button>
          </div>
        </div>
      </div>

      {errorMessage && (
        <div className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-4 text-xs text-koma-danger-text" role="alert">
          <p className="font-semibold">Erro ao sondar integrações:</p>
          <p className="mt-1 text-[11px]">{errorMessage}</p>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {services.map((item) => {
          const Icon = serviceIcons[item.id] || Activity;
          return (
            <div
              key={item.id}
              className="flex flex-col justify-between rounded-2xl border border-koma-border bg-koma-card p-5 transition hover:border-koma-border-strong"
            >
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-koma-border bg-koma-page" style={{ color: "var(--koma-accent-text)" }}>
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-koma-foreground">{item.name}</h3>
                      <span className="text-[10px] uppercase tracking-wider text-koma-muted">
                        {({ control_plane: "Engenharia", product_analytics: "Análise de produto", code_ci: "Código e publicação", runtime_infra: "Hospedagem", edge_dns: "Domínios", transactional_email: "E-mails", agent_infra: "Infraestrutura de agentes" } as Record<string, string>)[item.category] || item.category}
                      </span>
                    </div>
                  </div>
                  {getStatusBadge(item.status, item.id)}
                </div>

                <p className="mt-3 text-xs leading-relaxed text-koma-secondary">{item.purpose}</p>

                <div className="mt-4 space-y-2 rounded-xl border border-koma-border bg-koma-page p-3 text-[11px]">
                  <div className="flex items-start justify-between gap-2">
                    <span className="shrink-0 text-koma-muted">Diagnóstico:</span>
                    <span className="break-words text-right font-medium text-koma-foreground">
                      {item.detail}
                    </span>
                  </div>
                  {item.latency_ms !== null && item.latency_ms !== undefined && (
                    <div className="flex items-center justify-between">
                      <span className="text-koma-muted">Latência:</span>
                      <span className="sa-tabular font-mono text-koma-success-text">{item.latency_ms} ms</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="text-koma-muted">Sondagem:</span>
                    <span className="sa-tabular text-koma-secondary">{formatTimestamp(item.last_checked_at)}</span>
                  </div>
                </div>
              </div>

              <div className="mt-5 border-t border-koma-border pt-3">
                <a
                  href={item.console_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="sa-btn-secondary w-full text-xs"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  Abrir console / painel
                </a>
              </div>
            </div>
          );
        })}
      </div>

      {mcpHealth && (
        <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-koma-border bg-koma-page" style={{ color: "var(--koma-accent-text)" }}>
                <Cpu className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h3 className="font-display text-sm font-bold text-koma-foreground">KÔMA MCP V2 · Auto-observabilidade e Coordenação</h3>
                <p className="text-[11px] text-koma-muted">
                  Catálogo {mcpHealth.catalog_version} · {mcpHealth.registered_tools_count} ferramentas registradas · sem PII
                </p>
              </div>
            </div>
            <span className="sa-tabular inline-flex items-center gap-1.5 rounded-full border border-koma-border bg-koma-page px-3 py-1 text-[11px] font-medium text-koma-secondary">
              Claims ativos de agentes: {mcpHealth.coordination?.active_claims_count ?? 0}
            </span>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-koma-border bg-koma-page p-3 text-xs">
              <span className="text-[11px] text-koma-muted">Introspecções OAuth</span>
              <p className="sa-tabular mt-1 font-mono text-sm font-bold text-koma-foreground">
                {mcpHealth.self_health?.introspection?.total ?? 0} (p95 {mcpHealth.self_health?.introspection?.p95_ms ?? 0} ms)
              </p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-page p-3 text-xs">
              <span className="text-[11px] text-koma-muted">Chamadas MCP / Cache</span>
              <p className="sa-tabular mt-1 font-mono text-sm font-bold text-koma-foreground">
                {mcpHealth.self_health?.tools?.total_calls ?? 0} ({Math.round((mcpHealth.self_health?.tools?.cache_hit_ratio ?? 0) * 100)}% hit)
              </p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-page p-3 text-xs">
              <span className="text-[11px] text-koma-muted">Sequência 503 OAuth</span>
              <p className="sa-tabular mt-1 font-mono text-sm font-bold text-koma-foreground">
                {mcpHealth.self_health?.introspection?.consecutive_503_streak ?? 0}
              </p>
            </div>
          </div>

          {(mcpHealth.coordination?.active_claims?.length ?? 0) > 0 && (
            <details className="mt-4 rounded-xl border border-koma-border bg-koma-page p-3">
              <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wider text-koma-muted">
                Frentes ativas declaradas ({mcpHealth.coordination!.active_claims!.length})
              </summary>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {mcpHealth.coordination!.active_claims!.slice(0, 6).map((claim) => (
                  <div key={claim.claim_id} className="rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-[11px]">
                    <div className="flex items-center justify-between gap-2 font-medium text-koma-foreground">
                      <span>{claim.area} · {claim.scope}</span>
                      <span className="text-koma-muted">{claim.tenant_id ? `Loja #${claim.tenant_id}` : "Plataforma"}</span>
                    </div>
                    <p className="mt-0.5 text-koma-secondary">{claim.actor}</p>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

export default SuperAdminIntegrationRegistry;
