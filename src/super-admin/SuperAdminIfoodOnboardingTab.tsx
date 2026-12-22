import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  formatRequestAge,
  IFOOD_ONBOARDING_STATUS_LABELS,
  IFOOD_OPERATOR_ACTION_LABELS,
  isValidMerchantId,
  maskCnpj,
  operatorActionsForStatus,
  type IfoodOnboardingOperatorAction,
  type IfoodOnboardingOperatorItem,
  type IfoodOnboardingStatus,
} from "../domain/ifoodOnboarding";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";

const STATUS_FILTERS: Array<{ id: string; label: string }> = [
  { id: "", label: "Todas" },
  { id: "received", label: "Recebidas" },
  { id: "awaiting_store_approval", label: "Aguardando aprovação" },
  { id: "verifying", label: "Conferindo" },
  { id: "verified_ready_for_test", label: "Prontas p/ teste" },
  { id: "operational_released", label: "Liberadas" },
  { id: "conflict", label: "Conflito" },
  { id: "rejected", label: "Recusadas" },
  { id: "expired", label: "Expiradas" },
];

interface PendingAction {
  item: IfoodOnboardingOperatorItem;
  action: IfoodOnboardingOperatorAction;
}

/**
 * Fila do operador do onboarding iFood.
 * Toda transição exige evidência; verify/mark_requested pedem o
 * merchant_id exato conferido no Portal do Parceiro.
 */
export function SuperAdminIfoodOnboardingTab() {
  const [items, setItems] = useState<IfoodOnboardingOperatorItem[]>([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [evidence, setEvidence] = useState("");
  const [merchantId, setMerchantId] = useState("");
  const [merchantName, setMerchantName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const query = statusFilter ? `?status_filter=${encodeURIComponent(statusFilter)}` : "";
      const response = await superAdminFetch(`/api/super-admin/ifood-onboarding${query}`);
      const payload = (await response.json()) as { items?: IfoodOnboardingOperatorItem[] };
      setItems(Array.isArray(payload.items) ? payload.items : []);
    } catch (failure) {
      setError(superAdminErrorMessage(failure));
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const openAction = (item: IfoodOnboardingOperatorItem, action: IfoodOnboardingOperatorAction) => {
    setPending({ item, action });
    setEvidence("");
    setMerchantId(item.merchant_id || "");
    setMerchantName(item.merchant_name || "");
    setError(null);
    setFeedback(null);
  };

  const submitAction = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pending || submitting) return;
    const { item, action } = pending;
    if (evidence.trim().length < 3) {
      setError("Evidência obrigatória: registre o que foi conferido no Portal do Parceiro.");
      return;
    }
    const needsMerchant = action === "verify" || action === "mark_requested";
    if (needsMerchant && !isValidMerchantId(merchantId)) {
      setError("Informe o merchant_id exato (UUID) conferido no Portal do Parceiro.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const response = await superAdminFetch(
        `/api/super-admin/ifood-onboarding/${encodeURIComponent(item.id)}/transitions`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            evidence: evidence.trim(),
            ...(needsMerchant ? { merchant_id: merchantId.trim() } : {}),
            ...(needsMerchant && merchantName.trim()
              ? { merchant_name: merchantName.trim() }
              : {}),
          }),
        },
      );
      const updated = (await response.json()) as IfoodOnboardingOperatorItem;
      setItems((prev) => prev.map((row) => (row.id === updated.id ? updated : row)));
      setFeedback(
        `${IFOOD_OPERATOR_ACTION_LABELS[action]}: ${updated.restaurant_name || "loja"} agora está `
        + `“${IFOOD_ONBOARDING_STATUS_LABELS[updated.status] || updated.status}”.`,
      );
      setPending(null);
    } catch (failure) {
      setError(superAdminErrorMessage(failure));
      // Conflito pode ter sido gravado mesmo com erro: recarrega a fila.
      void loadQueue();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section aria-label="Onboarding iFood" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-koma-foreground">Onboarding iFood</h2>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
            Fila de solicitações de conexão (loja nova e restaurante existente). Verificar exige o
            merchant_id exato e evidência do Portal do Parceiro; a loja nasce pronta para teste,
            sem receber pedidos, até a liberação operacional.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadQueue()}
          disabled={loading}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-panel px-3 text-xs font-semibold text-koma-foreground disabled:opacity-50"
        >
          <RefreshCw size={14} aria-hidden="true" /> Atualizar fila
        </button>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por status">
        {STATUS_FILTERS.map((filter) => (
          <button
            key={filter.id || "all"}
            type="button"
            aria-pressed={statusFilter === filter.id}
            onClick={() => setStatusFilter(filter.id)}
            className="min-h-11 rounded-xl border px-3 py-2 text-xs font-semibold"
            style={
              statusFilter === filter.id
                ? {
                    background: "var(--koma-action-bg)",
                    borderColor: "transparent",
                    color: "var(--koma-action-text)",
                  }
                : {
                    background: "var(--koma-surface-panel)",
                    borderColor: "var(--koma-border-default)",
                    color: "var(--koma-text-primary)",
                  }
            }
          >
            {filter.label}
          </button>
        ))}
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border p-3 text-sm text-koma-foreground"
          style={{ background: "var(--koma-danger-bg)", borderColor: "var(--koma-danger-border)" }}
        >
          {error}
        </p>
      )}
      {feedback && (
        <p
          role="status"
          className="rounded-xl border p-3 text-sm text-koma-foreground"
          style={{ background: "var(--koma-success-bg)", borderColor: "var(--koma-success-border)" }}
        >
          {feedback}
        </p>
      )}

      {pending && (
        <form
          onSubmit={submitAction}
          aria-label={`Confirmar ${IFOOD_OPERATOR_ACTION_LABELS[pending.action]}`}
          className="space-y-3 rounded-2xl border border-koma-border bg-koma-panel p-4"
        >
          <h3 className="text-sm font-bold text-koma-foreground">
            {IFOOD_OPERATOR_ACTION_LABELS[pending.action]} —{" "}
            {pending.item.restaurant_name || "loja sem nome"}
          </h3>
          {(pending.action === "verify" || pending.action === "mark_requested") && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-semibold text-koma-foreground">
                  merchant_id exato (UUID)
                </span>
                <input
                  required
                  value={merchantId}
                  onChange={(event) => setMerchantId(event.target.value)}
                  placeholder="UUID conferido no Portal do Parceiro"
                  autoComplete="off"
                  className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 font-mono text-xs text-koma-foreground outline-none focus:border-[var(--koma-focus-ring)]"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-semibold text-koma-foreground">
                  Nome da loja no iFood (opcional)
                </span>
                <input
                  value={merchantName}
                  onChange={(event) => setMerchantName(event.target.value)}
                  placeholder="Como aparece no portal"
                  className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground outline-none focus:border-[var(--koma-focus-ring)]"
                />
              </label>
            </div>
          )}
          <label className="block space-y-1 text-xs">
            <span className="font-semibold text-koma-foreground">Evidência (obrigatória)</span>
            <textarea
              required
              minLength={3}
              rows={3}
              value={evidence}
              onChange={(event) => setEvidence(event.target.value)}
              placeholder="O que foi conferido no Portal do Parceiro (loja, módulos Order+Events, data/hora…)"
              className="w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground outline-none focus:border-[var(--koma-focus-ring)]"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-11 items-center rounded-xl border px-5 py-2 text-xs font-bold disabled:opacity-50"
              style={{
                background: "var(--koma-success-bg)",
                borderColor: "var(--koma-success-border)",
                color: "var(--koma-success-text)",
              }}
            >
              {submitting ? "Registrando…" : `Confirmar: ${IFOOD_OPERATOR_ACTION_LABELS[pending.action]}`}
            </button>
            <button
              type="button"
              onClick={() => setPending(null)}
              disabled={submitting}
              className="inline-flex min-h-11 items-center rounded-xl border border-koma-border bg-koma-card px-4 py-2 text-xs font-semibold text-koma-foreground"
            >
              Cancelar
            </button>
          </div>
        </form>
      )}

      {loading && items.length === 0 ? (
        <p className="rounded-2xl border border-koma-border bg-koma-panel p-5 text-sm text-koma-muted">
          Carregando fila de onboarding iFood…
        </p>
      ) : items.length === 0 ? (
        <p className="rounded-2xl border border-koma-border bg-koma-panel p-5 text-sm text-koma-muted">
          Nenhuma solicitação neste filtro.
        </p>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => {
            const status = item.status as IfoodOnboardingStatus;
            const actions = operatorActionsForStatus(status);
            return (
              <li
                key={item.id}
                className="space-y-3 rounded-2xl border border-koma-border bg-koma-panel p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-koma-foreground">
                      {item.restaurant_name || "Loja sem nome"}
                    </p>
                    <p className="mt-0.5 text-xs text-koma-muted">
                      {item.source === "existing" ? "Restaurante existente" : "Loja nova"} · CNPJ{" "}
                      {maskCnpj(item.cnpj)} · {formatRequestAge(item.created_at)}
                      {item.contact_name ? ` · ${item.contact_name}` : ""}
                      {item.contact_email ? ` · ${item.contact_email}` : ""}
                    </p>
                    <p className="mt-0.5 break-all font-mono text-[11px] text-koma-muted">
                      merchant: {item.merchant_id || "não informado"}
                      {item.merchant_name ? ` (${item.merchant_name})` : ""}
                    </p>
                  </div>
                  <span className="inline-flex min-h-7 shrink-0 items-center rounded-full border border-koma-border bg-koma-card px-2.5 py-0.5 text-xs font-bold text-koma-foreground">
                    {IFOOD_ONBOARDING_STATUS_LABELS[status] || status}
                  </span>
                </div>
                {actions.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {actions.map((action) => (
                      <button
                        key={action}
                        type="button"
                        onClick={() => openAction(item, action)}
                        className="inline-flex min-h-11 items-center rounded-xl border border-koma-border bg-koma-card px-3.5 py-2 text-xs font-semibold text-koma-foreground"
                      >
                        {IFOOD_OPERATOR_ACTION_LABELS[action]}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
