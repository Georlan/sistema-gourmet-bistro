import React, { useEffect, useMemo, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import { SuperAdminDialog } from "./SuperAdminDialog";
import type { Tenant } from "./superAdminTypes";

type CapabilityMode = "baseline" | "grant" | "revoke";

type Snapshot = {
  plan: string;
  baseline: Record<string, boolean>;
  overrides: Record<string, { enabled: boolean; source: string }>;
  effective: Record<string, boolean>;
};

const CAPABILITY_LABELS: Record<string, string> = {
  printing: "Impressão",
  kds: "KDS",
  waiter_app: "App Garçom",
  loyalty: "Fidelidade",
  coupons: "Cupons",
  courier_app: "App Entregador",
  inventory: "Estoque",
  advanced_reports: "Relatórios avançados",
};

const QUICK_REASONS = [
  "Cortesia comercial",
  "Implantação inicial",
  "Ajuste de contrato",
  "Retorno ao plano",
];

function currentModeFor(snapshot: Snapshot, key: string): CapabilityMode {
  const override = snapshot.overrides[key];
  if (!override) return "baseline";
  return override.enabled ? "grant" : "revoke";
}

function overrideLabel(mode: CapabilityMode) {
  if (mode === "grant") return "Liberado manualmente";
  if (mode === "revoke") return "Bloqueado manualmente";
  return "Segue o plano";
}

export function SuperAdminCapabilitiesModal({
  tenant,
  onClose,
}: {
  tenant: Tenant;
  onClose: () => void;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [draftModes, setDraftModes] = useState<Record<string, CapabilityMode>>({});
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const savingRef = useRef(false);
  const url = `/api/super-admin/restaurantes/${tenant.id}/capabilities`;

  const syncDraftsFromSnapshot = (nextSnapshot: Snapshot) => {
    const initial: Record<string, CapabilityMode> = {};
    for (const key of Object.keys(nextSnapshot.baseline)) {
      initial[key] = currentModeFor(nextSnapshot, key);
    }
    setDraftModes(initial);
  };

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await superAdminFetch(url, { signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(body.detail || "Falha ao carregar recursos.");
        if (!body.baseline || !body.overrides || !body.effective) {
          throw new Error("Resposta de recursos inválida. Recarregue antes de alterar.");
        }
        if (!controller.signal.aborted) {
          setSnapshot(body);
          syncDraftsFromSnapshot(body);
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(superAdminErrorMessage(err));
      }
    })();
    return () => controller.abort();
  }, [url]);

  const capabilityKeys = useMemo(
    () => (snapshot ? Object.keys(snapshot.baseline) : []),
    [snapshot],
  );

  const pendingChanges = useMemo(() => {
    if (!snapshot) return [];
    return capabilityKeys
      .map(key => ({
        capability: key,
        mode: draftModes[key] || currentModeFor(snapshot, key),
        previous: currentModeFor(snapshot, key),
      }))
      .filter(item => item.mode !== item.previous);
  }, [snapshot, capabilityKeys, draftModes]);

  const setCapabilityMode = (key: string, mode: CapabilityMode) => {
    setDraftModes(prev => ({ ...prev, [key]: mode }));
    setSaved(false);
    setError(null);
  };

  const resetAllToBaseline = () => {
    if (!snapshot) return;
    const next: Record<string, CapabilityMode> = {};
    for (const key of capabilityKeys) {
      next[key] = "baseline";
    }
    setDraftModes(next);
    setSaved(false);
  };

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!snapshot || savingRef.current) return;
    if (pendingChanges.length === 0) {
      setError("Altere ao menos um módulo antes de salvar.");
      return;
    }
    if (reason.trim().length < 3) {
      setError("Informe um motivo com pelo menos 3 caracteres.");
      return;
    }

    savingRef.current = true;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const cleanReason = reason.trim();
      let latestBody: Snapshot | null = null;

      if (pendingChanges.length === 1) {
        const single = pendingChanges[0];
        const response = await superAdminFetch(`${url}/${single.capability}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: single.mode, reason: cleanReason }),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.detail || "Falha ao salvar benefício.");
        latestBody = body as Snapshot;
      } else {
        const batchResponse = await superAdminFetch(url, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            changes: pendingChanges.map(({ capability, mode }) => ({ capability, mode })),
            reason: cleanReason,
          }),
        });
        if (batchResponse.status === 404 || batchResponse.status === 405) {
          for (const change of pendingChanges) {
            const singleRes = await superAdminFetch(`${url}/${change.capability}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ mode: change.mode, reason: cleanReason }),
            });
            const singleBody = await singleRes.json().catch(() => null);
            if (!singleRes.ok) throw new Error(singleBody?.detail || "Falha ao salvar benefício.");
            latestBody = singleBody as Snapshot;
          }
        } else {
          const batchBody = await batchResponse.json().catch(() => null);
          if (!batchResponse.ok) throw new Error(batchBody?.detail || "Falha ao salvar alterações.");
          latestBody = batchBody as Snapshot;
        }
      }

      if (latestBody) {
        setSnapshot(latestBody);
        syncDraftsFromSnapshot(latestBody);
      }
      setReason("");
      setSaved(true);
    } catch (err) {
      setError(superAdminErrorMessage(err));
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <SuperAdminDialog
      title={`Recursos e exceções — ${tenant.name}`}
      subtitle={`Plano comercial: ${snapshot?.plan || tenant.plan || "não definido"}. Exceções preservam o plano e não alteram a cobrança.`}
      onClose={onClose}
      busy={busy}
      size="lg"
      closeLabel="Fechar recursos"
      testId="superadmin-capabilities-dialog"
      footer={(
        <>
          <button type="button" onClick={onClose} disabled={busy} className="sa-btn-secondary text-xs">
            Fechar
          </button>
          <button
            type="submit"
            form="capabilities-batch-form"
            disabled={busy || pendingChanges.length === 0 || reason.trim().length < 3}
            className="sa-btn-primary text-xs"
          >
            {busy
              ? "Salvando..."
              : pendingChanges.length > 1
                ? `Salvar alterações (${pendingChanges.length})`
                : "Salvar benefício"}
          </button>
        </>
      )}
    >
      <div className="space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-koma-border bg-koma-page p-3">
          <p className="text-koma-secondary">
            Plano comercial: <strong className="text-koma-foreground">{snapshot?.plan || tenant.plan}</strong>
          </p>
          {snapshot && (
            <button
              type="button"
              onClick={resetAllToBaseline}
              disabled={busy}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-koma-border bg-koma-raised px-2.5 py-1 text-[11px] font-semibold text-koma-secondary hover:text-koma-foreground"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Marcar todos no plano
            </button>
          )}
        </div>

        {!snapshot && !error && (
          <p role="status" className="py-6 text-center text-koma-muted">
            Carregando recursos...
          </p>
        )}

        {error && (
          <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 font-medium text-koma-danger-text">
            {error}
          </p>
        )}

        {saved && (
          <p role="status" className="rounded-xl border border-koma-success-border bg-koma-success-bg p-3 font-medium text-koma-success-text">
            Alteração salva com ator e motivo na Auditoria. O restaurante deve recarregar a sessão.
          </p>
        )}

        {snapshot && (
          <form id="capabilities-batch-form" onSubmit={save} className="space-y-4">
            <div className="sa-table-region rounded-xl border border-koma-border bg-koma-page" role="region" aria-label="Tabela de módulos">
              <table className="min-w-[540px] w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-koma-border text-koma-muted">
                    <th className="px-3 py-2.5">Módulo</th>
                    <th className="px-3 py-2.5">No plano</th>
                    <th className="px-3 py-2.5">Regra atual</th>
                    <th className="px-3 py-2.5 text-right">Definir</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-koma-border-subtle">
                  {capabilityKeys.map(key => {
                    const current = currentModeFor(snapshot, key);
                    const draft = draftModes[key] || current;
                    const includedInPlan = snapshot.baseline[key];
                    const effectiveAfter = draft === "baseline" ? includedInPlan : draft === "grant";
                    const changed = draft !== current;

                    return (
                      <tr key={key} className={changed ? "bg-koma-raised/60" : undefined}>
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-koma-foreground">
                            {CAPABILITY_LABELS[key] || key}
                          </div>
                          <div className={`text-[11px] ${effectiveAfter ? "text-koma-success-text" : "text-koma-subtle"}`}>
                            {effectiveAfter ? "Disponível agora" : "Bloqueado"}
                            {changed ? " (alterado)" : ""}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-koma-secondary">
                          {includedInPlan ? "Sim" : "Não"}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                              current === "grant"
                                ? "border-koma-success-border bg-koma-success-bg text-koma-success-text"
                                : current === "revoke"
                                  ? "border-koma-danger-border bg-koma-danger-bg text-koma-danger-text"
                                  : "border-koma-border bg-koma-card text-koma-secondary"
                            }`}
                          >
                            {overrideLabel(current)}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <div
                            className="inline-flex rounded-xl border border-koma-border bg-koma-card p-0.5"
                            role="group"
                            aria-label={`Definir ${CAPABILITY_LABELS[key] || key}`}
                          >
                            {(
                              [
                                { mode: "baseline", label: "Plano" },
                                { mode: "grant", label: "Liberar" },
                                { mode: "revoke", label: "Bloquear" },
                              ] as const
                            ).map(option => {
                              const selected = draft === option.mode;
                              return (
                                <button
                                  key={option.mode}
                                  type="button"
                                  disabled={busy}
                                  aria-pressed={selected}
                                  onClick={() => setCapabilityMode(key, option.mode)}
                                  className={`min-h-10 rounded-lg px-2.5 py-1 text-[11px] font-bold transition-colors ${
                                    selected
                                      ? option.mode === "revoke"
                                        ? "bg-koma-danger-bg text-koma-danger-text"
                                        : option.mode === "grant"
                                          ? "bg-koma-success-bg text-koma-success-text"
                                          : "bg-koma-raised text-koma-foreground"
                                      : "text-koma-muted hover:text-koma-foreground"
                                  }`}
                                >
                                  {option.label}
                                </button>
                              );
                            })}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {pendingChanges.length > 0 && (
              <p role="status" className="rounded-xl border border-koma-info-border bg-koma-info-bg p-3 text-xs text-koma-info-text">
                {pendingChanges.length} módulo(s) alterado(s):{" "}
                {pendingChanges
                  .map(
                    c =>
                      `${CAPABILITY_LABELS[c.capability] || c.capability} → ${
                        c.mode === "grant" ? "Liberar" : c.mode === "revoke" ? "Bloquear" : "Plano"
                      }`,
                  )
                  .join(" · ")}
              </p>
            )}

            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {QUICK_REASONS.map(item => (
                  <button
                    key={item}
                    type="button"
                    disabled={busy}
                    onClick={() => setReason(item)}
                    className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-1 text-[11px] font-medium text-koma-secondary hover:border-koma-border-strong hover:text-koma-foreground"
                  >
                    {item}
                  </button>
                ))}
              </div>

              <label className="block">
                <span className="mb-1.5 block font-semibold text-koma-secondary">
                  Motivo obrigatório
                </span>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  minLength={3}
                  maxLength={1000}
                  required
                  disabled={busy}
                  placeholder="Ex.: Cortesia comercial de impressão e KDS na implantação."
                  className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 text-xs text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
                />
              </label>
            </div>
          </form>
        )}
      </div>
    </SuperAdminDialog>
  );
}
export default SuperAdminCapabilitiesModal;
