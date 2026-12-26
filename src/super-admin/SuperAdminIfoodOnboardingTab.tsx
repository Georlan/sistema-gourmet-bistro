import './superAdminIfoodOnboarding.css';
import React, { useCallback, useEffect, useRef, useState } from "react";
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
import { SuperAdminIfoodPrepareExisting } from "./SuperAdminIfoodPrepareExisting";
import type { Tenant } from "./superAdminTypes";

const STATUS_FILTERS: Array<{ id: string; label: string }> = [
  { id: "", label: "Todas" },
  { id: "received", label: "Recebidas" },
  { id: "awaiting_store_approval", label: "Aguardando aprovação" },
  { id: "verifying", label: "Aprovação registrada" },
  { id: "verified_ready_for_test", label: "Vínculo inativo" },
  { id: "operational_released", label: "Liberadas" },
  { id: "conflict", label: "Conflito" },
  { id: "rejected", label: "Recusadas" },
  { id: "cancelled", label: "Canceladas" },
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
export function SuperAdminIfoodOnboardingTab({ tenants = [], tenantsReady = false }: { tenants?: Tenant[]; tenantsReady?: boolean }) {
  const [preparing, setPreparing] = useState(false);
  const prepareButton = useRef<HTMLButtonElement | null>(null);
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
  const [confirmed, setConfirmed] = useState(false);
  const [stale, setStale] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const statusMessage = useRef<HTMLParagraphElement | null>(null);
  const currentLoad = useRef<AbortController | null>(null);

  const needsMerchant = pending && ["mark_requested", "record_approval", "verify"].includes(pending.action);
  const mismatch = Boolean(needsMerchant && pending?.item.merchant_id && merchantId.trim()
    && pending.item.merchant_id !== merchantId.trim().toLowerCase());
  const canSubmit = !loading && !submitting && !stale && evidence.trim().length >= 3
    && (!needsMerchant || (isValidMerchantId(merchantId) && !mismatch))
    && (pending?.action !== "verify" || confirmed);

  useEffect(() => { if (feedback || error) statusMessage.current?.focus(); }, [feedback, error]);

  const loadQueue = useCallback(async () => {
    currentLoad.current?.abort();
    const controller = new AbortController();
    currentLoad.current = controller;
    setLoading(true);
    setError(null);
    try {
      const query = statusFilter ? `?status_filter=${encodeURIComponent(statusFilter)}` : "";
      const response = await superAdminFetch(`/api/super-admin/ifood-onboarding${query}`, { signal: controller.signal, cache: "no-store" });
      const payload = (await response.json()) as { items?: IfoodOnboardingOperatorItem[] };
      if (controller.signal.aborted) return;
      if (!Array.isArray(payload.items)) throw new Error("A fila está indisponível. Atualize para tentar novamente.");
      setStale(false);
      setItems(payload.items);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setStale(true);
      setError(superAdminErrorMessage(failure));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadQueue();
    return () => currentLoad.current?.abort();
  }, [loadQueue]);

  const openAction = (item: IfoodOnboardingOperatorItem, action: IfoodOnboardingOperatorAction) => {
    setPending({ item, action });
    setEvidence("");
    setConfirmed(false);
    setMerchantId("");
    setMerchantName(item.merchant_name || "");
    setError(null);
    setFeedback(null);
  };

  const cancel = () => {
    setPending(null);
    requestAnimationFrame(() => trigger.current?.focus());
  };

  const submitAction = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pending || !canSubmit) return;
    const { item, action } = pending;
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
            ...(action === "verify" ? { modules: { events: true, order: true } } : {}),
            ...(action === "mark_requested" && merchantName.trim()
              ? { merchant_name: merchantName.trim() }
              : {}),
          }),
        },
      );
      const updated = (await response.json()) as IfoodOnboardingOperatorItem;
      if (updated.id !== item.id || !Object.hasOwn(IFOOD_ONBOARDING_STATUS_LABELS, updated.status)) {
        throw new Error("Resposta inválida. Atualize a fila antes de repetir a ação.");
      }
      setItems((prev) => prev.map((row) => row.id === updated.id ? updated : row)
        .filter(row => !statusFilter || row.status === statusFilter));
      setFeedback(
        `${IFOOD_OPERATOR_ACTION_LABELS[action]}: ${updated.restaurant_name || "loja"} agora está `
        + `“${IFOOD_ONBOARDING_STATUS_LABELS[updated.status] || updated.status}”.`,
      );
      setPending(null);
    } catch (failure) {
      setError(superAdminErrorMessage(failure));
      // Um conflito pode ter sido gravado no servidor. Nunca repetir com dados antigos.
      setStale(true);
      setPending(null);
    } finally {
      setSubmitting(false);
    }
  };

  const closePreparation = () => {
    setPreparing(false);
    requestAnimationFrame(() => prepareButton.current?.focus());
  };
  const onPrepared = (row: IfoodOnboardingOperatorItem) => {
    setStatusFilter("");
    setPreparing(false);
    setFeedback(`Preparação registrada para ${row.restaurant_name || "a loja"}. Pedidos não foram ativados.`);
    if (!statusFilter) void loadQueue();
  };

  return (
    <section aria-label="Onboarding iFood" className="space-y-3 [overflow-wrap:anywhere] admin-ifood-focus">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" ref={prepareButton}
          disabled={!tenantsReady || loading || stale || submitting || Boolean(pending) || preparing}
          onClick={() => { setFeedback(null); setPreparing(true); }}
          className="min-h-11 rounded-lg bg-[var(--koma-action-bg)] px-3 text-sm font-semibold text-[var(--koma-action-text)] disabled:opacity-50">
          Preparar restaurante existente
        </button>
        <select aria-label="Filtrar por status" disabled={submitting || Boolean(pending) || preparing}
          value={statusFilter} onChange={event => {
            setItems([]);
            setFeedback(null);
            setStatusFilter(event.target.value);
          }}
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-koma-border bg-koma-panel px-3 text-sm text-koma-foreground sm:max-w-xs">
          {STATUS_FILTERS.map(filter => (
            <option key={filter.id} value={filter.id}>{filter.id ? filter.label : 'Todas as solicitações'}</option>
          ))}
        </select>
        <button type="button" onClick={() => { setFeedback(null); void loadQueue(); }}
          disabled={loading || submitting || Boolean(pending) || preparing}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-panel px-3 text-sm font-semibold text-koma-foreground disabled:opacity-50">
          <RefreshCw size={14} aria-hidden="true" /> Atualizar fila
        </button>
      </div>
      <p className="max-w-2xl text-sm text-koma-secondary">
        Confira a unidade exata no Portal do Parceiro. A verificação é manual e não libera pedidos.
      </p>

      {preparing && (
        <SuperAdminIfoodPrepareExisting tenants={tenants} disabled={!tenantsReady || stale || loading}
          onCancel={closePreparation} onPrepared={onPrepared} />
      )}
      {error && (
        <p
          role="alert" ref={statusMessage} tabIndex={-1}
          className="rounded-xl border p-3 text-sm text-koma-foreground"
          style={{ background: "var(--koma-danger-bg)", borderColor: "var(--koma-danger-border)" }}
        >
          {error}
        </p>
      )}
      {feedback && (
        <p
          role="status" ref={statusMessage} tabIndex={-1}
          className="rounded-xl border p-3 text-sm text-koma-foreground"
          style={{ background: "var(--koma-success-bg)", borderColor: "var(--koma-success-border)" }}
        >
          {feedback}
        </p>
      )}

      {pending && (
        <form
          onSubmit={submitAction}
          onKeyDown={event => { if (!submitting && event.key === 'Escape') cancel(); }}
          aria-label={`Confirmar ${IFOOD_OPERATOR_ACTION_LABELS[pending.action]}`}
          className="space-y-3 rounded-2xl border border-koma-border bg-koma-panel p-4"
        >
          <h3 className="text-sm font-bold text-koma-foreground">
            {IFOOD_OPERATOR_ACTION_LABELS[pending.action]} —{" "}
            {pending.item.restaurant_name || "loja sem nome"}
          </h3>
          {needsMerchant && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span className="font-semibold text-koma-foreground">
                  ID da unidade (UUID)
                </span>
                <input
                  required
                  autoFocus
                  aria-invalid={mismatch}
                  value={merchantId}
                  onChange={(event) => setMerchantId(event.target.value)}
                  placeholder="Cole o ID exato do portal"
                  autoComplete="off"
                  className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 font-mono text-xs text-koma-foreground outline-none focus:border-[var(--koma-focus-ring)]"
                />
              </label>
              {pending.action === "mark_requested" && <label className="space-y-1 text-sm">
                <span className="font-semibold text-koma-foreground">
                  Nome da loja no iFood (opcional)
                </span>
                <input
                  maxLength={160}
                  value={merchantName}
                  onChange={(event) => setMerchantName(event.target.value)}
                  placeholder="Como aparece no portal"
                  className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground outline-none focus:border-[var(--koma-focus-ring)]"
                />
              </label>}
              {mismatch && <p role="alert" className="text-sm text-koma-danger-text">O ID não confere com a unidade solicitada. Confirme no portal antes de continuar.</p>}
            </div>
          )}
          {pending.action === "verify" && (
            <label className="flex min-h-11 items-center gap-2 text-sm text-koma-foreground">
              <input type="checkbox" required checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
              Confirmei Events e Order no portal para esta unidade. O vínculo ficará inativo.
            </label>
          )}
          <label className="block space-y-1 text-sm">
            <span className="font-semibold text-koma-foreground">Evidência (obrigatória)</span>
            <textarea
              required
              autoFocus={!needsMerchant}
              maxLength={2000}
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
              disabled={!canSubmit}
              className="inline-flex min-h-11 items-center rounded-xl border px-5 py-2 text-sm font-bold disabled:opacity-50"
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
              onClick={cancel}
              disabled={submitting}
              className="inline-flex min-h-11 items-center rounded-xl border border-koma-border bg-koma-card px-4 py-2 text-sm font-semibold text-koma-foreground"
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
      ) : stale && items.length === 0 ? null : items.length === 0 ? (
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
                    <p className="font-display text-base font-bold text-koma-foreground">
                      {item.restaurant_name || "Loja sem nome"}
                    </p>
                    <p className="mt-0.5 text-sm text-koma-muted">
                      {item.source === "existing" ? "Restaurante existente" : "Loja nova"} · CNPJ{" "}
                      {maskCnpj(item.cnpj)} · {formatRequestAge(item.created_at)}
                      {item.contact_name ? ` · ${item.contact_name}` : ""}
                      {item.contact_email ? ` · ${item.contact_email}` : ""}
                    </p>
                    <p className="mt-0.5 break-all font-mono text-xs text-koma-muted">
                      Unidade • {item.merchant_id || "não informado"}
                      {item.merchant_name ? ` (${item.merchant_name})` : ""}
                    </p>
                  </div>
                  <span className="inline-flex min-h-7 shrink-0 items-center rounded-full border border-koma-border bg-koma-card px-2.5 py-0.5 text-sm font-bold text-koma-foreground">
                    {IFOOD_ONBOARDING_STATUS_LABELS[status] || status}
                  </span>
                </div>
                {actions.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {actions.map((action) => (
                      <button
                        key={action}
                        type="button"
                        disabled={stale || loading || submitting || Boolean(pending) || preparing}
                        onClick={event => { trigger.current = event.currentTarget; openAction(item, action); }}
                        className={`inline-flex min-h-11 items-center justify-center rounded-xl border px-3 py-2 text-sm font-semibold disabled:opacity-50 ${["verify", "record_approval", "mark_requested"].includes(action)
                          ? "border-transparent bg-[var(--koma-action-bg)] text-[var(--koma-action-text)]"
                          : "border-koma-border bg-koma-card text-koma-secondary"}`}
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
