import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  BarChart3,
  Download,
  Headphones,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Store,
} from "lucide-react";
import { formatCurrency } from "../config/subscriptionPlans";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import type { Tenant } from "./superAdminTypes";

export type ReportDomain = "business" | "activation" | "operation" | "reliability" | "support";
export type DataQuality = "real" | "unavailable" | "stale" | "estimated";

export type ReportMetricItem = {
  key: string;
  label: string;
  value: number | string | null;
  unit?: string | null;
  dataQuality: DataQuality;
  formula: string;
  source: string;
  period?: { start?: string; end?: string };
  updatedAt?: string | null;
};

const DOMAINS: Array<{
  id: ReportDomain;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  description: string;
}> = [
  { id: "business", label: "Negócio", icon: BarChart3, description: "Assinaturas SaaS, conversão, MRR contratado e custos KÔMA." },
  { id: "activation", label: "Ativação", icon: Rocket, description: "Tempo até primeiro acesso, cardápio, pedido, venda e caixa." },
  { id: "operation", label: "Operação", icon: Store, description: "Volume de pedidos, GMV dos restaurantes (separado da receita KÔMA) e modalidades." },
  { id: "reliability", label: "Confiabilidade", icon: ShieldCheck, description: "Falhas de impressão, pagamento, outbox, incidentes e dispositivos." },
  { id: "support", label: "Suporte", icon: Headphones, description: "Diagnósticos vs resoluções com evidência, playbooks e feedbacks." },
];

function defaultDateRange(): { start: string; end: string } {
  const now = new Date();
  const end = now.toISOString().slice(0, 10);
  const startDt = new Date(now.getTime() - 29 * 86_400_000);
  const start = startDt.toISOString().slice(0, 10);
  return { start, end };
}

function qualityBadge(quality: DataQuality) {
  switch (quality) {
    case "real":
      return (
        <span className="rounded-full border border-koma-success-border bg-koma-success-bg px-2 py-0.5 text-[10px] font-bold text-koma-success-text">
          Real
        </span>
      );
    case "stale":
      return (
        <span className="rounded-full border border-koma-warning-border bg-koma-warning-bg px-2 py-0.5 text-[10px] font-bold text-koma-warning-text">
          Desatualizado
        </span>
      );
    case "estimated":
      return (
        <span className="rounded-full border border-koma-info-border bg-koma-info-bg px-2 py-0.5 text-[10px] font-bold text-koma-info-text">
          Estimado
        </span>
      );
    default:
      return (
        <span className="rounded-full border border-koma-danger-border bg-koma-danger-bg px-2 py-0.5 text-[10px] font-bold text-koma-danger-text">
          Indisponível
        </span>
      );
  }
}

function formatMetricValue(metric: ReportMetricItem): string {
  if (metric.value === null || metric.value === undefined || metric.dataQuality === "unavailable") {
    return "— Indisponível";
  }
  const num = Number(metric.value);
  if (metric.unit === "BRL" && Number.isFinite(num)) {
    return formatCurrency(num);
  }
  if (metric.unit === "%" && Number.isFinite(num)) {
    return `${num.toFixed(1).replace(".", ",")}%`;
  }
  if (metric.unit && Number.isFinite(num)) {
    return `${num.toLocaleString("pt-BR")} ${metric.unit}`;
  }
  return String(metric.value);
}

interface SuperAdminReportsTabProps {
  tenants: Tenant[];
}

export function SuperAdminReportsTab({ tenants }: SuperAdminReportsTabProps) {
  const initialRange = defaultDateRange();
  const [domain, setDomain] = useState<ReportDomain>("business");
  const [startDate, setStartDate] = useState(initialRange.start);
  const [endDate, setEndDate] = useState(initialRange.end);
  const [tenantFilter, setTenantFilter] = useState("ALL");
  const [metrics, setMetrics] = useState<ReportMetricItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (startDate) params.set("start", startDate);
      if (endDate) params.set("end", endDate);
      if (tenantFilter !== "ALL") params.set("tenant_id", tenantFilter);
      const res = await superAdminFetch(`/api/super-admin/reports/${domain}?${params.toString()}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body?.detail || `Relatório indisponível (HTTP ${res.status}).`);
      }
      const rawMetrics = Array.isArray(body?.metrics)
        ? body.metrics
        : Array.isArray(body?.items)
          ? body.items
          : Array.isArray(body)
            ? body
            : [];
      setMetrics(rawMetrics as ReportMetricItem[]);
    } catch (err) {
      setMetrics([]);
      setError(superAdminErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [domain, startDate, endDate, tenantFilter]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  const handleExportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (startDate) params.set("start", startDate);
      if (endDate) params.set("end", endDate);
      if (tenantFilter !== "ALL") params.set("tenant_id", tenantFilter);
      const res = await superAdminFetch(`/api/super-admin/reports/${domain}/export.csv?${params.toString()}`, {
        headers: { Accept: "text/csv, application/json" },
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.detail || "Falha ao exportar CSV.");
      }
      const csvText = await res.text();
      const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `koma-relatorio-${domain}-${startDate}_${endDate}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      setExporting(false);
    }
  };

  const activeMeta = DOMAINS.find(d => d.id === domain)!;

  return (
    <div className="space-y-5" data-testid="superadmin-reports-tab">
      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <h2 className="font-display flex items-center gap-2 text-lg font-bold text-koma-foreground">
              <Activity className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
              Relatórios & Inteligência Operacional
            </h2>
            <p className="mt-1 text-xs text-koma-muted">
              Cada métrica exibe qualidade do dado, fórmula e fonte canônica. Ausência de dado nunca é convertida em zero.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              disabled={exporting || loading}
              className="sa-btn-primary text-xs"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {exporting ? "Exportando…" : "Exportar CSV"}
            </button>
            <button
              type="button"
              onClick={() => void loadReport()}
              disabled={loading}
              className="sa-btn-secondary min-w-11 px-3 text-xs"
              aria-label="Atualizar relatório"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
              Atualizar
            </button>
          </div>
        </div>

        <div className="sa-subtabs mt-4 border-t border-koma-border pt-4">
          {DOMAINS.map(item => {
            const Icon = item.icon;
            const active = domain === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setDomain(item.id)}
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

      <div className="flex flex-col gap-3 rounded-2xl border border-koma-border bg-koma-card p-4 md:flex-row md:items-end md:justify-between">
        <p className="text-xs text-koma-secondary">{activeMeta.description}</p>
        <div className="flex flex-wrap items-end gap-2 text-xs">
          <label className="grid gap-1">
            <span className="text-[11px] font-semibold text-koma-muted">Início</span>
            <input
              type="date"
              aria-label="Data inicial"
              value={startDate}
              onChange={e => setStartDate(e.target.value)}
              className="sa-focus-ring min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
            />
          </label>
          <label className="grid gap-1">
            <span className="text-[11px] font-semibold text-koma-muted">Fim</span>
            <input
              type="date"
              aria-label="Data final"
              value={endDate}
              onChange={e => setEndDate(e.target.value)}
              className="sa-focus-ring min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
            />
          </label>
          <label className="grid gap-1">
            <span className="text-[11px] font-semibold text-koma-muted">Restaurante</span>
            <select
              aria-label="Filtrar relatório por restaurante"
              value={tenantFilter}
              onChange={e => setTenantFilter(e.target.value)}
              className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
            >
              <option value="ALL">Todos os restaurantes</option>
              {tenants.map(t => (
                <option key={t.id} value={t.id}>#{t.id} · {t.name}</option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-4 text-xs text-koma-danger-text">
          {error}
        </div>
      )}

      {loading ? (
        <div role="status" className="rounded-2xl border border-koma-border bg-koma-card p-10 text-center text-xs text-koma-muted">
          Consolidando métricas reais de {activeMeta.label}…
        </div>
      ) : !error && metrics.length === 0 ? (
        <div className="rounded-2xl border border-koma-border bg-koma-card p-10 text-center text-xs text-koma-muted">
          Nenhuma métrica retornada para o período selecionado.
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {metrics.map(metric => {
            const isUnavailable = metric.value === null || metric.value === undefined || metric.dataQuality === "unavailable";
            return (
              <article
                key={metric.key}
                className="flex flex-col justify-between space-y-3 rounded-2xl border border-koma-border bg-koma-card p-4"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-xs font-bold text-koma-secondary">{metric.label}</h3>
                    {qualityBadge(metric.dataQuality)}
                  </div>
                  <p
                    className={`sa-tabular font-display text-2xl font-bold ${
                      isUnavailable ? "text-koma-muted" : "text-koma-foreground"
                    }`}
                  >
                    {formatMetricValue(metric)}
                  </p>
                </div>

                <div className="space-y-1 border-t border-koma-border-subtle pt-2.5 text-[11px] text-koma-muted">
                  <p><strong className="text-koma-secondary">Fórmula:</strong> {metric.formula}</p>
                  <p><strong className="text-koma-secondary">Fonte:</strong> {metric.source}</p>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default SuperAdminReportsTab;
