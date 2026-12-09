import React, { useEffect, useState } from "react";
import { CheckCircle2, Clock, Download, FileCheck2, Globe, Lock, RefreshCw, ShieldCheck } from "lucide-react";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";

interface ControlStatusItem {
  id: string;
  label: string;
  evidence: string;
}

interface LgpdOverviewResponse {
  legalVersion: string;
  permissions?: { manageRequests: boolean; exportSummary: boolean };
  isolation: {
    rlsScopedRuntime: boolean;
    activeTenants: number;
  };
  retentionPolicies: {
    orderChatDays: number;
    productImageGraceDays: number;
    contractEvidenceYears: number;
  };
  controlsStatus?: {
    proven: ControlStatusItem[];
    pending: ControlStatusItem[];
  };
  suppliersDpa: Array<{
    supplier: string;
    purpose: string;
    role: string;
    region: string;
    transferMechanism: string;
  }>;
  recentRequests: Array<{
    id: number;
    tenantId: number;
    actor: string;
    action: string;
    reason: string;
    status?: string;
    historyCount?: number;
    details?: { requestType?: string; subjectType?: string; status?: string } | null;
    createdAt?: string | null;
    updatedAt?: string | null;
  }>;
}

export function SuperAdminLgpdTab() {
  const [data, setData] = useState<LgpdOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tenantId, setTenantId] = useState("1");
  const [requestType, setRequestType] = useState<"access" | "export" | "correction" | "deletion" | "revocation">("export");
  const [subjectType, setSubjectType] = useState<"owner" | "consumer" | "staff">("owner");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  const canManage = data?.permissions?.manageRequests === true;
  const canExport = data?.permissions?.exportSummary === true;

  const loadOverview = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await superAdminFetch("/api/super-admin/lgpd/overview");
      if (!res.ok) {
        throw new Error(await superAdminErrorMessage(res));
      }
      setData((await res.json()) as LgpdOverviewResponse);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : "Erro ao carregar painel LGPD.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  const handleRegisterRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage) return;
    const parsedId = Number(tenantId);
    if (!Number.isInteger(parsedId) || parsedId <= 0 || reason.trim().length < 5) {
      setError("Informe um restaurante válido e motivo com ao menos 5 caracteres.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await superAdminFetch("/api/super-admin/lgpd/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenant_id: parsedId,
          request_type: requestType,
          subject_type: subjectType,
          reason: reason.trim(),
        }),
      });
      if (!res.ok) {
        throw new Error(await superAdminErrorMessage(res));
      }
      setReason("");
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao registrar solicitação LGPD.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateRequestStatus = async (
    requestId: number,
    nextStatus: "in_review" | "completed" | "rejected",
  ) => {
    setError(null);
    try {
      const note =
        nextStatus === "in_review"
          ? "Triagem iniciada no Super Admin"
          : nextStatus === "completed"
            ? "Atendimento concluído e registrado"
            : "Solicitação indeferida após conferência";
      const res = await superAdminFetch(`/api/super-admin/lgpd/requests/${requestId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus, note }),
      });
      if (!res.ok) {
        throw new Error(await superAdminErrorMessage(res));
      }
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao atualizar status da solicitação.");
    }
  };

  const handleExportTenant = async () => {
    const parsedId = Number(tenantId);
    if (!Number.isInteger(parsedId) || parsedId <= 0) {
      setError("Informe um ID de restaurante válido para exportar.");
      return;
    }
    setError(null);
    setExportMessage(null);
    try {
      const res = await superAdminFetch(`/api/super-admin/lgpd/export/${parsedId}`);
      if (!res.ok) {
        throw new Error(await superAdminErrorMessage(res));
      }
      const payload = await res.json();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `koma-lgpd-resumo-admin-${parsedId}.json`;
      link.click();
      URL.revokeObjectURL(url);
      setExportMessage(`Resumo administrativo LGPD do restaurante #${parsedId} exportado (não substitui dump integral de titulares).`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao exportar resumo LGPD.");
    }
  };

  return (
    <div className="space-y-4" data-testid="superadmin-lgpd-tab">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-koma-border bg-koma-card p-5">
        <div>
          <h3 className="font-display text-base font-bold text-koma-foreground flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-koma-accent" aria-hidden="true" />
            LGPD, Retenção, Titulares e Fornecedores
          </h3>
          <p className="mt-1 text-xs text-koma-muted">
            Controles operacionais integrados à auditoria imutável, contratos vigentes (v{data?.legalVersion ?? "3.8"}) e isolamento multitenant.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          disabled={loading}
          className="sa-focus-ring inline-flex min-h-10 items-center gap-2 rounded-xl border border-koma-border bg-koma-page px-3.5 py-2 text-xs font-semibold text-koma-foreground hover:border-koma-border-strong"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
          Atualizar
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      {exportMessage && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-700 dark:text-emerald-300">
          {exportMessage}
        </div>
      )}

      {data && (
        <>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
              <div className="flex items-center gap-2 text-xs font-bold text-koma-foreground">
                <Lock className="h-4 w-4 text-koma-accent" aria-hidden="true" />
                Isolamento Multitenant
              </div>
              <p className="mt-2 text-xs text-koma-muted">
                RLS e escopo por restaurante ativos ({data.isolation.activeTenants} estabelecimentos cadastrados).
              </p>
            </div>
            <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
              <div className="flex items-center gap-2 text-xs font-bold text-koma-foreground">
                <FileCheck2 className="h-4 w-4 text-koma-accent" aria-hidden="true" />
                Retenção e Exclusão
              </div>
              <p className="mt-2 text-xs text-koma-muted">
                Chat de pedidos: {data.retentionPolicies.orderChatDays} dias · Imagens órfãs: {data.retentionPolicies.productImageGraceDays} dias · Aceites/contratos: {data.retentionPolicies.contractEvidenceYears} anos.
              </p>
            </div>
            <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
              <div className="flex items-center gap-2 text-xs font-bold text-koma-foreground">
                <Globe className="h-4 w-4 text-koma-accent" aria-hidden="true" />
                Fornecedores e Transferências
              </div>
              <p className="mt-2 text-xs text-koma-muted">
                {data.suppliersDpa.length} fluxos mapeados com ROPA e Resolução CD/ANPD nº 19/2024.
              </p>
            </div>
          </div>

          {data.controlsStatus && (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
                <h4 className="flex items-center gap-2 font-display text-xs font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  Controles comprovados ({data.controlsStatus.proven.length})
                </h4>
                <ul className="mt-2 space-y-1.5 text-xs text-koma-muted">
                  {data.controlsStatus.proven.map((item) => (
                    <li key={item.id} className="rounded-lg border border-koma-border bg-koma-page px-3 py-1.5">
                      <span className="font-semibold text-koma-foreground">{item.label}</span>
                      <span className="block text-[11px] text-koma-muted">{item.evidence}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
                <h4 className="flex items-center gap-2 font-display text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                  <Clock className="h-4 w-4" aria-hidden="true" />
                  Controles pendentes ({data.controlsStatus.pending.length})
                </h4>
                <ul className="mt-2 space-y-1.5 text-xs text-koma-muted">
                  {data.controlsStatus.pending.map((item) => (
                    <li key={item.id} className="rounded-lg border border-koma-border bg-koma-page px-3 py-1.5">
                      <span className="font-semibold text-koma-foreground">{item.label}</span>
                      <span className="block text-[11px] text-koma-muted">{item.evidence}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </>
      )}

      <div className={canManage || canExport ? "grid gap-4 lg:grid-cols-2" : "grid gap-4"}>
        {(canManage || canExport) && (
          <form onSubmit={(e) => void handleRegisterRequest(e)} className="space-y-3 rounded-2xl border border-koma-border bg-koma-card p-5">
            <h4 className="font-display text-sm font-bold text-koma-foreground">{canManage ? "Registrar solicitação de titular" : "Resumo administrativo"}</h4>
            <div className={canManage ? "grid gap-3 sm:grid-cols-3" : "grid gap-3"}>
              <label className="block text-xs">
                <span className="mb-1 block text-koma-muted">Restaurante ID</span>
                <input
                  type="number"
                  min={1}
                  value={tenantId}
                  onChange={(e) => setTenantId(e.target.value)}
                  className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-page px-3 text-xs text-koma-foreground"
                />
              </label>
              {canManage && (
                <>
                  <label className="block text-xs">
                    <span className="mb-1 block text-koma-muted">Direito LGPD</span>
                    <select
                      value={requestType}
                      onChange={(e) => setRequestType(e.target.value as typeof requestType)}
                      className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-page px-3 text-xs text-koma-foreground"
                    >
                      <option value="access">Acesso</option>
                      <option value="export">Portabilidade / Exportação</option>
                      <option value="correction">Correção</option>
                      <option value="deletion">Eliminação</option>
                      <option value="revocation">Revogação</option>
                    </select>
                  </label>
                  <label className="block text-xs">
                    <span className="mb-1 block text-koma-muted">Titular</span>
                    <select
                      value={subjectType}
                      onChange={(e) => setSubjectType(e.target.value as typeof subjectType)}
                      className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-page px-3 text-xs text-koma-foreground"
                    >
                      <option value="owner">Responsável / Lojista</option>
                      <option value="consumer">Consumidor</option>
                      <option value="staff">Equipe</option>
                    </select>
                  </label>
                </>
            )}
          </div>
          {canManage && <label className="block text-xs">
            <span className="mb-1 block text-koma-muted">Motivo / evidência resumida (sem PII excessiva)</span>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex.: Solicitação de acesso art. 18 recebida pelo canal oficial"
              className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-page px-3 text-xs text-koma-foreground"
            />
          </label>}
          <div className="flex flex-wrap gap-2">
            {canManage && <button
              type="submit"
              disabled={submitting}
              className="sa-focus-ring inline-flex min-h-10 items-center gap-2 rounded-xl border border-koma-accent-border bg-koma-accent-soft px-4 py-2 text-xs font-bold text-koma-accent-text"
            >
              Registrar solicitação
            </button>}
            {canExport && <button
              type="button"
              onClick={() => void handleExportTenant()}
              className="sa-focus-ring inline-flex min-h-10 items-center gap-2 rounded-xl border border-koma-border bg-koma-page px-4 py-2 text-xs font-semibold text-koma-foreground"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Exportar resumo administrativo LGPD
            </button>}
          </div>
        </form>
        )}

        <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
          <h4 className="font-display text-sm font-bold text-koma-foreground">Fornecedores, DPAs e transferência internacional</h4>
          <div className="mt-3 space-y-2 max-h-60 overflow-y-auto">
            {(data?.suppliersDpa || []).map((item) => (
              <div key={item.supplier} className="rounded-xl border border-koma-border bg-koma-page px-3 py-2 text-xs">
                <div className="flex items-center justify-between font-semibold text-koma-foreground">
                  <span>{item.supplier}</span>
                  <span className="text-[11px] text-koma-muted">{item.region}</span>
                </div>
                <p className="mt-0.5 text-[11px] text-koma-muted">
                  {item.purpose} · {item.role} · {item.transferMechanism}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {data && data.recentRequests.length > 0 && (
        <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
          <h4 className="font-display text-sm font-bold text-koma-foreground">Acompanhamento de solicitações LGPD</h4>
          <div className="mt-3 space-y-2">
            {data.recentRequests.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-koma-border bg-koma-page px-3 py-2 text-xs">
                <div>
                  <span className="font-semibold text-koma-foreground">#{item.id} · Restaurante #{item.tenantId}</span>
                  <span className="mx-2 text-koma-muted">·</span>
                  <span className="rounded-full border border-koma-border px-2 py-0.5 text-[10px] font-bold uppercase text-koma-foreground">
                    {item.status || "registered"}
                  </span>
                  {item.details?.requestType && (
                    <span className="ml-2 text-koma-muted">({item.details.requestType} / {item.details.subjectType})</span>
                  )}
                  <p className="mt-0.5 text-[11px] text-koma-muted">{item.reason}</p>
                </div>
                {canManage && <div className="flex flex-wrap items-center gap-1.5">
                  {item.status !== "in_review" && item.status !== "completed" && item.status !== "rejected" && (
                    <button
                      type="button"
                      onClick={() => void handleUpdateRequestStatus(item.id, "in_review")}
                      className="rounded-lg border border-koma-border px-2 py-1 text-[11px] font-semibold text-koma-foreground hover:border-koma-border-strong"
                    >
                      Em análise
                    </button>
                  )}
                  {item.status !== "completed" && item.status !== "rejected" && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleUpdateRequestStatus(item.id, "completed")}
                        className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"
                      >
                        Concluir
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleUpdateRequestStatus(item.id, "rejected")}
                        className="rounded-lg border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px] font-semibold text-red-700 dark:text-red-300"
                      >
                        Recusar
                      </button>
                    </>
                  )}
                </div>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export default SuperAdminLgpdTab;
