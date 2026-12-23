import React, { useCallback, useEffect, useState } from "react";
import { CalendarClock, RefreshCw, ShieldCheck } from "lucide-react";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import { SuperAdminDialog } from "./SuperAdminDialog";
import type { Tenant } from "./superAdminTypes";

type TrialStatus = "active" | "expired" | "ended" | "converted" | "not_started";
type TrialAction = "start" | "extend" | "end" | "renew";

type TrialRecord = {
  restaurantId: string;
  restaurantName: string;
  plan?: string | null;
  saasStatus: string;
  trialStatus: TrialStatus;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  daysRemaining: number;
};

interface SuperAdminTrialModalProps {
  tenant: Tenant;
  onClose: () => void;
  onUpdated?: () => void;
}

const STATUS_LABELS: Record<TrialStatus, string> = {
  active: "Trial ativo",
  expired: "Trial expirado",
  ended: "Encerrado manualmente",
  converted: "Convertido",
  not_started: "Não iniciado",
};

const QUICK_DAYS = [7, 15, 30] as const;
const QUICK_REASONS = [
  "Cortesia comercial",
  "Extensão de implantação",
  "Aguardando pagamento",
];

function formatDate(value?: string | null) {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString("pt-BR");
}

function statusClasses(status: TrialStatus) {
  if (status === "active") return "border-koma-success-border bg-koma-success-bg text-koma-success-text";
  if (status === "expired") return "border-koma-warning-border bg-koma-warning-bg text-koma-warning-text";
  if (status === "converted") return "border-koma-info-border bg-koma-info-bg text-koma-info-text";
  return "border-koma-border bg-koma-raised text-koma-secondary";
}

function automaticActionForStatus(status: TrialStatus): Exclude<TrialAction, "end"> {
  if (status === "not_started") return "start";
  if (status === "active") return "extend";
  return "renew";
}

export function SuperAdminTrialModal({ tenant, onClose, onUpdated }: SuperAdminTrialModalProps) {
  const [trial, setTrial] = useState<TrialRecord | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [days, setDays] = useState(7);
  const [reason, setReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const loadTrial = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const response = await superAdminFetch("/api/super-admin/trials");
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.detail || "Não foi possível carregar o período grátis.");
      }
      const payload = (await response.json()) as TrialRecord[];
      const current = payload.find(item => item.restaurantId === tenant.id);
      setTrial(
        current || {
          restaurantId: tenant.id,
          restaurantName: tenant.name,
          plan: tenant.plan,
          saasStatus: tenant.status || "ACTIVE",
          trialStatus: "not_started",
          trialStartedAt: null,
          trialEndsAt: null,
          daysRemaining: 0,
        },
      );
    } catch (error) {
      setLoadError(superAdminErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  }, [tenant.id, tenant.name, tenant.plan, tenant.status]);

  useEffect(() => {
    void loadTrial();
  }, [loadTrial]);

  const executeAction = async (selectedAction: TrialAction) => {
    if (!trial || isSubmitting) return;
    if (reason.trim().length < 3) {
      setActionError("Informe um motivo com pelo menos 3 caracteres para a auditoria.");
      return;
    }
    if (selectedAction !== "end" && (!Number.isInteger(days) || days < 1 || days > 90)) {
      setActionError("Informe entre 1 e 90 dias.");
      return;
    }

    setIsSubmitting(true);
    setActionError(null);
    setSuccessMessage(null);
    try {
      const response = await superAdminFetch(`/api/super-admin/trials/restaurantes/${tenant.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: selectedAction,
          ...(selectedAction === "end" ? {} : { days }),
          reason: reason.trim(),
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(payload?.detail || "Não foi possível atualizar o trial.");
      }
      setSuccessMessage(payload?.message || "Período grátis atualizado com sucesso.");
      setReason("");
      await loadTrial();
      onUpdated?.();
    } catch (error) {
      setActionError(superAdminErrorMessage(error));
    } finally {
      setIsSubmitting(false);
    }
  };

  const grantAction = trial ? automaticActionForStatus(trial.trialStatus) : "start";

  return (
    <SuperAdminDialog
      title={`Dias grátis e cortesia — ${tenant.name}`}
      subtitle="Inicie, estenda ou renove dias grátis sem criar cobrança no gateway."
      onClose={onClose}
      busy={isSubmitting}
      size="md"
      closeLabel="Fechar controle de trial"
      testId="superadmin-trial-dialog"
      footer={(
        <>
          <button type="button" onClick={onClose} disabled={isSubmitting} className="sa-btn-secondary text-xs">
            Fechar
          </button>
          {trial?.trialStatus === "active" && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => void executeAction("end")}
              className="sa-btn-danger text-xs"
            >
              Encerrar período grátis
            </button>
          )}
          {trial && (
            <button
              type="submit"
              form="trial-grant-form"
              disabled={isSubmitting}
              className="sa-btn-primary text-xs"
            >
              <CalendarClock className="h-4 w-4" aria-hidden="true" />
              {isSubmitting ? "Aplicando..." : `Liberar +${days} dias`}
            </button>
          )}
        </>
      )}
    >
      {isLoading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-koma-muted">
          <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
          Carregando período grátis...
        </div>
      ) : loadError ? (
        <div className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-4 text-xs text-koma-danger-text">
          <p>{loadError}</p>
          <button type="button" onClick={() => void loadTrial()} className="sa-btn-secondary mt-3 text-xs">
            Tentar novamente
          </button>
        </div>
      ) : trial ? (
        <div className="space-y-4 text-xs">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted">Estado atual</span>
              <div className={`mt-1.5 inline-flex rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${statusClasses(trial.trialStatus)}`}>
                {STATUS_LABELS[trial.trialStatus]}
              </div>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted">Dias restantes</span>
              <p className="sa-tabular font-display mt-1 text-xl font-bold text-koma-foreground">
                {trial.daysRemaining}
              </p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted">Status operacional</span>
              <p className="mt-1 font-bold text-koma-foreground">{trial.saasStatus}</p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted">Início</span>
              <p className="mt-1 font-medium text-koma-secondary">{formatDate(trial.trialStartedAt)}</p>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-page p-3">
              <span className="text-koma-muted">Término</span>
              <p className="mt-1 font-medium text-koma-secondary">{formatDate(trial.trialEndsAt)}</p>
            </div>
          </div>

          <div className="flex gap-2.5 rounded-xl border border-koma-info-border bg-koma-info-bg p-3 text-[11px] text-koma-info-text">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              <strong>Trial e suspensão são controles separados.</strong>{" "}
              Ação automática para este estado:{" "}
              <strong>
                {grantAction === "start"
                  ? "Iniciar primeiro trial"
                  : grantAction === "extend"
                    ? "Estender janela ativa"
                    : "Renovar janela gratuita"}
              </strong>
              .
            </p>
          </div>

          <form
            id="trial-grant-form"
            onSubmit={event => {
              event.preventDefault();
              void executeAction(grantAction);
            }}
            className="space-y-4 rounded-xl border border-koma-border bg-koma-page p-4"
          >
            <div>
              <span className="mb-2 block font-semibold text-koma-secondary">Quantidade rápida de dias</span>
              <div className="flex flex-wrap gap-2">
                {QUICK_DAYS.map(preset => (
                  <button
                    key={preset}
                    type="button"
                    disabled={isSubmitting}
                    aria-pressed={days === preset}
                    onClick={() => setDays(preset)}
                    className={`sa-tabular min-h-11 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                      days === preset
                        ? "border-koma-success-border bg-koma-success-bg text-koma-success-text"
                        : "border-koma-border bg-koma-card text-koma-secondary hover:border-koma-border-strong"
                    }`}
                  >
                    +{preset} dias
                  </button>
                ))}
                <label className="flex items-center gap-2">
                  <span className="sr-only">Outro número de dias</span>
                  <input
                    type="number"
                    min={1}
                    max={90}
                    step={1}
                    value={days}
                    onChange={event => setDays(Math.max(1, Math.min(90, Number(event.target.value) || 1)))}
                    aria-label="Dias"
                    className="sa-focus-ring sa-tabular min-h-11 w-24 rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-xs font-bold text-koma-foreground focus:border-koma-accent focus:outline-none"
                  />
                </label>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {QUICK_REASONS.map(item => (
                  <button
                    key={item}
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => setReason(item)}
                    className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-1 text-[11px] font-medium text-koma-secondary hover:border-koma-border-strong hover:text-koma-foreground"
                  >
                    {item}
                  </button>
                ))}
              </div>
              <label className="block">
                <span className="mb-1.5 block font-semibold text-koma-secondary">
                  Motivo administrativo *
                </span>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={event => setReason(event.target.value)}
                  required
                  placeholder="Ex.: Extensão de cortesia para concluir implantação."
                  className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 text-xs text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
                />
              </label>
            </div>

            {actionError && (
              <div role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">
                {actionError}
              </div>
            )}

            {successMessage && (
              <div role="status" className="rounded-xl border border-koma-success-border bg-koma-success-bg p-3 text-koma-success-text">
                {successMessage}
              </div>
            )}
          </form>
        </div>
      ) : null}
    </SuperAdminDialog>
  );
}

export default SuperAdminTrialModal;
