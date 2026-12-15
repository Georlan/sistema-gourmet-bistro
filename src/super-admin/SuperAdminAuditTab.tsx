import React, { useState, useEffect } from "react";
import {
  History,
  ShieldCheck,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  User,
  Store,
  FileText,
  AlertCircle,
} from "lucide-react";
import type { SuperAdminAuditLogEntry } from "./superAdminTypes";
import { filterAuditLogs } from "./auditFilters";
import { redactSensitiveData } from "./redaction";
import { superAdminFetch, superAdminErrorMessage } from "./superAdminApi";

export interface AuditLogItem {
  id: string;
  timestamp: string;
  level: "INFO" | "WARNING" | "ERROR" | "CRITICAL";
  source: string;
  message: string;
}

export function SuperAdminAuditTab({ tenantId }: { tenantId?: string }) {
  const [auditLogs, setAuditLogs] = useState<SuperAdminAuditLogEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionFilter, setActionFilter] = useState<string>("ALL");
  const [search, setSearch] = useState("");
  const [tenantFilter, setTenantFilter] = useState("ALL");
  const [actorFilter, setActorFilter] = useState("ALL");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  const fetchAuditLogs = async () => {
    setIsLoading(true);
    setError(null);
    setAuditLogs([]);
    try {
      const res = await superAdminFetch(`/api/super-admin/audit${tenantId ? `?tenant_id=${encodeURIComponent(tenantId)}` : ""}`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          setAuditLogs(data);
        } else {
          throw new Error("Resposta de auditoria inválida.");
        }
      } else {
        const errPayload = await res.json().catch(() => null);
        setError(errPayload?.detail || "Falha ao carregar trilha de auditoria.");
        setAuditLogs([]);
      }
    } catch (err) {
      setError(superAdminErrorMessage(err));
      setAuditLogs([]);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchAuditLogs();
  }, [tenantId]);

  const filteredLogs = filterAuditLogs(auditLogs, {
    action: actionFilter, tenant: tenantId || tenantFilter, actor: actorFilter,
    search, fromDate, toDate,
  });
  const tenantOptions = Array.from(new Map(auditLogs.map(log => [log.restauranteId, log.restaurantName])).entries());
  const actorOptions = Array.from(new Set(auditLogs.map(log => log.actor))).sort();

  const actionOptions = Array.from(new Set(auditLogs.map(log => log.action))).sort();

  const toggleExpand = (id: string) => {
    setExpandedLogId(prev => (prev === id ? null : id));
  };

  const actionBadge = (action: string) => {
    switch (action) {
      case "SUPERADMIN_TENANT_SUSPEND":
        return (
          <span className="rounded-full border border-koma-danger-border bg-koma-danger-bg px-2.5 py-0.5 text-[10px] font-bold text-koma-danger-text">
            SUSPENSÃO
          </span>
        );
      case "SUPERADMIN_TENANT_REACTIVATE":
        return (
          <span className="rounded-full border border-koma-success-border bg-koma-success-bg px-2.5 py-0.5 text-[10px] font-bold text-koma-success-text">
            REATIVAÇÃO
          </span>
        );
      case "SUPERADMIN_TENANT_UPDATE":
        return (
          <span className="rounded-full border border-koma-info-border bg-koma-info-bg px-2.5 py-0.5 text-[10px] font-bold text-koma-info-text">
            EDIÇÃO
          </span>
        );
      default:
        return (
          <span className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-0.5 text-[10px] font-bold text-koma-secondary">
            {action}
          </span>
        );
    }
  };

  const formatDate = (isoString?: string | null) => {
    if (!isoString) return "—";
    const d = new Date(isoString);
    return Number.isNaN(d.getTime()) ? isoString : d.toLocaleString("pt-BR");
  };

  return (
    <div className="space-y-6">
      <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div>
            <h2 className="font-display flex items-center gap-2 text-lg font-bold text-koma-foreground">
              <History className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
              Trilha de Auditoria Persistente
            </h2>
            <p className="mt-0.5 text-xs text-koma-muted">
              {tenantId ? `Histórico administrativo do tenant #${tenantId}` : "Intervenções administrativas de todos os tenants"}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Filtrar ação de auditoria"
              value={actionFilter}
              onChange={e => setActionFilter(e.target.value)}
              className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-2.5 text-xs text-koma-foreground"
            >
              <option value="ALL">Todas as Ações</option>
              {actionOptions.map(action => (
                <option key={action} value={action}>{action}</option>
              ))}
            </select>

            <button
              type="button"
              onClick={fetchAuditLogs}
              disabled={isLoading}
              className="sa-btn-secondary min-h-11 min-w-11 px-3"
              title="Atualizar trilha de auditoria"
              aria-label="Atualizar trilha de auditoria"
            >
              <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-koma-muted">Buscar ID, ator, motivo ou alteração
            <input value={search} onChange={e => setSearch(e.target.value)} type="search" className="sa-focus-ring mt-1 block min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground" />
          </label>
          {!tenantId && <label className="text-xs text-koma-muted">Restaurante
            <select value={tenantFilter} onChange={e => setTenantFilter(e.target.value)} className="sa-focus-ring mt-1 block rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground">
              <option value="ALL">Todos os restaurantes</option>
              {tenantOptions.map(([id, name]) => <option key={id} value={id}>#{id} — {name}</option>)}
            </select>
          </label>}
          <label className="text-xs text-koma-muted">Ator
            <select value={actorFilter} onChange={e => setActorFilter(e.target.value)} className="sa-focus-ring mt-1 block rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground">
              <option value="ALL">Todos os atores</option>
              {actorOptions.map(actor => <option key={actor} value={actor}>{actor}</option>)}
            </select>
          </label>
          <label className="text-xs text-koma-muted">De
            <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className="sa-focus-ring mt-1 block min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground" />
          </label>
          <label className="text-xs text-koma-muted">Até
            <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className="sa-focus-ring mt-1 block min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground" />
          </label>
          <button type="button" onClick={() => { setSearch(""); setTenantFilter("ALL"); setActorFilter("ALL"); setActionFilter("ALL"); setFromDate(""); setToDate(""); }} className="sa-btn-secondary min-h-11 px-3 text-xs">Limpar filtros</button>
        </div>
        <p className="text-[11px] text-koma-muted">
          {filteredLogs.length} de {auditLogs.length} registros retornados. {tenantId ? "Até 100 ações recentes deste tenant." : "Até 200 ações recentes da plataforma, com limite de 100 por tenant."} Os filtros pesquisam somente esta janela; eventos mais antigos podem existir.
        </p>

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-xs text-koma-danger-text" role="alert">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        {filteredLogs.length === 0 ? (
          <div className="py-12 text-center space-y-2">
            {error ? (
              <AlertCircle className="w-8 h-8 text-koma-danger-text mx-auto" aria-hidden="true" />
            ) : (
              <ShieldCheck className="w-8 h-8 mx-auto" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
            )}
            <p className="text-xs font-semibold text-koma-foreground">
              {isLoading
                ? "Carregando auditoria..."
                : error
                  ? "Auditoria indisponível"
                  : actionFilter !== "ALL" || search || tenantFilter !== "ALL" || actorFilter !== "ALL" || fromDate || toDate
                    ? "Nenhum registro nesta janela para os filtros selecionados"
                    : "Nenhum registro de auditoria encontrado"}
            </p>
            <p className="text-[11px] text-koma-muted">
              {error
                ? "A consulta falhou; ausência de registros não deve ser interpretada como ausência de ações administrativas."
                : "Mutações administrativas realizadas no Super Admin são persistidas no banco e exibidas aqui."}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredLogs.map(log => {
              const isExpanded = expandedLogId === log.id;
              const hasData = log.beforeData || log.afterData;

              return (
                <div
                  key={log.id}
                  className="space-y-3 rounded-xl border border-koma-border bg-koma-page p-4 text-xs"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      {actionBadge(log.action)}
                      <span className="font-bold text-koma-foreground flex items-center gap-1">
                        <Store className="w-3.5 h-3.5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
                        {log.restaurantName || `Restaurante #${log.restauranteId}`}
                      </span>
                      <span className="text-[11px] text-koma-subtle font-mono">
                        (ID #{log.restauranteId})
                      </span>
                    </div>

                    <div className="sa-tabular flex flex-wrap items-center gap-2 text-koma-muted font-mono text-[11px]">
                      <span className="flex items-center gap-1">
                        <User className="w-3 h-3 text-koma-subtle" aria-hidden="true" />
                        {log.actor}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDate(log.createdAt)}</span>
                    </div>
                  </div>

                  <p className="font-mono text-[11px] text-koma-muted">Registro #{log.id}</p>
                  <div className="flex items-start gap-2 rounded-xl border border-koma-border bg-koma-panel p-2.5">
                    <FileText className="w-3.5 h-3.5 text-koma-subtle shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <span className="text-koma-muted font-medium">Motivo: </span>
                      <span className="text-koma-foreground">{log.reason}</span>
                    </div>
                  </div>

                  {hasData && (
                    <div>
                      <button
                        type="button"
                        onClick={() => toggleExpand(log.id)}
                        aria-expanded={isExpanded}
                        className="sa-btn-secondary min-h-11 px-3 text-xs"
                      >
                        {isExpanded ? <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" /> : <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />}
                        {isExpanded ? "Ocultar snapshot dos dados" : "Ver alterações (before / after)"}
                      </button>

                      {isExpanded && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3 pt-3 border-t border-koma-border-subtle font-mono text-[11px]">
                          <div className="rounded-xl border border-koma-border bg-koma-panel p-3 overflow-x-auto">
                            <span className="text-koma-warning-text font-bold block mb-1">Estado Anterior (Before):</span>
                            <pre className="text-koma-secondary whitespace-pre-wrap break-words">
                              {JSON.stringify(redactSensitiveData(log.beforeData || {}), null, 2)}
                            </pre>
                          </div>
                          <div className="rounded-xl border border-koma-border bg-koma-panel p-3 overflow-x-auto">
                            <span className="text-koma-success-text font-bold block mb-1">Novo Estado (After):</span>
                            <pre className="text-koma-foreground whitespace-pre-wrap break-words">
                              {JSON.stringify(redactSensitiveData(log.afterData || {}), null, 2)}
                            </pre>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export default SuperAdminAuditTab;
