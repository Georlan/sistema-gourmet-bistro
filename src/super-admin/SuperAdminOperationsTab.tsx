import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  Globe,
  HelpCircle,
  MessageCircle,
  RefreshCw,
  Server,
  Wrench,
} from "lucide-react";
import { publicApiFetch, superAdminFetch } from "./superAdminApi";
import type { IntegrationsHealthStatus } from "./superAdminTypes";
import { SuperAdminWhatsAppPanel } from "./SuperAdminWhatsAppPanel";

export function SuperAdminOperationsTab() {
  const [backendHealth, setBackendHealth] = useState<{ status: string; commit?: string; version?: string } | null>(null);
  const [integrationsHealth, setIntegrationsHealth] = useState<IntegrationsHealthStatus | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [showQueuesPanel, setShowQueuesPanel] = useState(false);
  const loadingRef = useRef(false);

  const fetchOperationsData = async () => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setIsLoading(true);
    setBackendHealth(null);
    setIntegrationsHealth(null);

    try {
      const res = await publicApiFetch("/health/live");
      setBackendHealth(res.ok ? await res.json() : { status: "unavailable" });
    } catch {
      setBackendHealth({ status: "unavailable" });
    }

    try {
      const res = await superAdminFetch("/api/super-admin/integrations/health");
      const health = res.ok ? await res.json() : null;
      setIntegrationsHealth(health);
    } catch {
      setIntegrationsHealth(null);
    }

    setIsLoading(false);
    loadingRef.current = false;
  };

  useEffect(() => {
    void fetchOperationsData();
  }, []);

  return (
    <div className="space-y-6">
      <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="font-display flex items-center gap-2 text-lg font-bold text-koma-foreground">
              <Wrench className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
              Saúde Operacional da Plataforma
            </h2>
            <p className="mt-0.5 text-xs text-koma-muted">
              Estado real quando existe prova; serviços externos (Railway, Cloudflare, GitHub, Resend) vivem na aba Integrações sem duplicação.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchOperationsData()}
              disabled={isLoading}
              className="sa-btn-secondary min-w-11 px-3 text-xs"
              title="Atualizar diagnóstico"
            >
              <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
              Atualizar saúde
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <div className="space-y-2 rounded-2xl border border-koma-border bg-koma-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-koma-muted">Backend API</span>
            <Server className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
          </div>
          <div className="flex items-center gap-2">
            {backendHealth?.status === "ok" ? (
              <>
                <CheckCircle2 className="h-4 w-4 text-koma-success-text" aria-hidden="true" />
                <span className="text-sm font-bold text-koma-foreground">Respondendo (live)</span>
              </>
            ) : (
              <>
                <HelpCircle className="h-4 w-4 text-koma-subtle" aria-hidden="true" />
                <span className="text-sm font-bold text-koma-muted">Indisponível / não verificado</span>
              </>
            )}
          </div>
          <p className="font-mono text-[11px] text-koma-subtle">
            Commit: {backendHealth?.commit || "desconhecido"} · versão {backendHealth?.version || "desconhecida"}
          </p>
        </div>

        <div className="space-y-2 rounded-2xl border border-koma-border bg-koma-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-koma-muted">Banco de dados</span>
            <Database className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
          </div>
          <div className="flex items-center gap-2">
            {integrationsHealth?.database?.status === "available" ? (
              <>
                <CheckCircle2 className="h-4 w-4 text-koma-success-text" aria-hidden="true" />
                <span className="text-sm font-bold text-koma-foreground">Disponível</span>
              </>
            ) : integrationsHealth?.database?.status === "unavailable" ? (
              <>
                <AlertTriangle className="h-4 w-4 text-koma-danger-text" aria-hidden="true" />
                <span className="text-sm font-bold text-koma-danger-text">Indisponível</span>
              </>
            ) : (
              <>
                <HelpCircle className="h-4 w-4 text-koma-subtle" aria-hidden="true" />
                <span className="text-sm font-bold text-koma-muted">Não verificado</span>
              </>
            )}
          </div>
          <p className="sa-tabular text-[11px] text-koma-subtle">
            {integrationsHealth?.database?.latency_ms != null ? `SELECT 1 · ${integrationsHealth.database.latency_ms}ms` : "Sem medição"}
          </p>
        </div>

        <div className="space-y-2 rounded-2xl border border-koma-border bg-koma-card p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-koma-muted">Serviço Evolution e sessão legada</span>
            <Globe className="h-4 w-4 text-koma-subtle" aria-hidden="true" />
          </div>
          <div className="flex items-center gap-2">
            {integrationsHealth?.evolution?.service_status === "available" ? (
              <>
                <CheckCircle2 className="h-4 w-4 text-koma-success-text" aria-hidden="true" />
                <span className="text-sm font-bold text-koma-foreground">Serviço respondeu</span>
              </>
            ) : (
              <>
                <HelpCircle className="h-4 w-4 text-koma-warning-text" aria-hidden="true" />
                <span className="text-sm font-bold text-koma-muted">Serviço não confirmado</span>
              </>
            )}
          </div>
          <p className="text-[11px] text-koma-subtle">
            Sessão legada: {integrationsHealth?.evolution?.legacy_session === "open" ? "conectada"
              : integrationsHealth?.evolution?.legacy_session === "not_open" ? "desconectada" : "não verificada"}.
            {integrationsHealth?.evolution?.shared_is_legacy === true
              ? " Usa a mesma instância do Business compartilhado."
              : integrationsHealth?.evolution?.shared_is_legacy === false
                ? " Instância distinta do Business compartilhado; confira a sessão no painel abaixo."
                : " Relação com o Business compartilhado não verificada."}
          </p>
          {integrationsHealth?.evolution?.details?.details && (
            <p className="text-[11px] text-koma-subtle">{integrationsHealth.evolution.details.details}</p>
          )}
        </div>
      </div>

      <section className="rounded-2xl border border-koma-border bg-koma-card p-5 space-y-4" aria-label="Filas e contingência WhatsApp">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <h3 className="font-display flex items-center gap-2 text-base font-bold text-koma-foreground">
              <MessageCircle className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
              Filas & Contingência (WhatsApp Business compartilhado)
            </h3>
            <p className="mt-0.5 text-xs text-koma-muted">
              Detalhes de vazão central, circuito, fila por loja e autorizações auditáveis sob demanda.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowQueuesPanel(prev => !prev)}
            aria-expanded={showQueuesPanel}
            className="sa-btn-secondary shrink-0 text-xs"
          >
            {showQueuesPanel ? (
              <>
                <ChevronUp className="h-4 w-4" aria-hidden="true" />
                Ocultar fila e permissões
              </>
            ) : (
              <>
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
                Abrir fila e permissões
              </>
            )}
          </button>
        </div>
        {showQueuesPanel && <SuperAdminWhatsAppPanel />}
      </section>
    </div>
  );
}

export default SuperAdminOperationsTab;
