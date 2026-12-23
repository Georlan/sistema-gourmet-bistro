import React, { useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Layers,
  Loader2,
  ShieldAlert,
  X,
} from "lucide-react";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import type { Tenant } from "./superAdminTypes";

interface SuperAdminCreateIssueModalProps {
  tenant: Tenant;
  onClose: () => void;
  onCreated: (issue: {
    id: string;
    identifier: string;
    title: string;
    url: string;
    status?: string;
  }) => void;
}

const issueTypes = [
  { value: "Bug", label: "Bug / Falha" },
  { value: "Feature", label: "Nova Funcionalidade" },
  { value: "Improvement", label: "Melhoria Operacional" },
  { value: "Tech Debt", label: "Débito Técnico" },
  { value: "Ops", label: "Operação / Suporte" },
];

const productAreas = [
  "Caixa",
  "Cardápio",
  "Pagamentos",
  "Delivery",
  "Impressão",
  "Fiscal",
  "Fidelidade",
  "SuperAdmin",
  "Infra",
];

const priorityOptions = [
  { value: 1, label: "Urgente (P1)" },
  { value: 2, label: "Alta (P2)" },
  { value: 3, label: "Média (P3)" },
  { value: 4, label: "Baixa (P4)" },
  { value: 0, label: "Sem prioridade" },
];

export function SuperAdminCreateIssueModal({
  tenant,
  onClose,
  onCreated,
}: SuperAdminCreateIssueModalProps) {
  const [title, setTitle] = useState("");
  const [type, setType] = useState("Bug");
  const [area, setArea] = useState("Caixa");
  const [priority, setPriority] = useState(2);
  const [description, setDescription] = useState("");
  const [posthogUrl, setPosthogUrl] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [createdIssue, setCreatedIssue] = useState<{
    id: string;
    identifier: string;
    title: string;
    url: string;
  } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !description.trim()) {
      setErrorMessage("Título e descrição são obrigatórios.");
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await superAdminFetch(
        `/api/super-admin/restaurantes/${tenant.id}/issues`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: title.trim(),
            description: description.trim(),
            type,
            area,
            priority,
            posthog_evidence_url: posthogUrl.trim() || null,
          }),
        }
      );

      if (!response.ok) {
        throw new Error(`Falha ao despachar issue para o Linear (HTTP ${response.status})`);
      }

      const data = await response.json();
      if (data.success && data.issue) {
        setCreatedIssue(data.issue);
        onCreated(data.issue);
      } else {
        throw new Error("Resposta do servidor não confirmou a criação da issue.");
      }
    } catch (err) {
      setErrorMessage(superAdminErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-koma-overlay p-4">
      <div className="relative w-full max-w-xl rounded-2xl border border-koma-border bg-koma-dialog p-6 shadow-2xl">
        <button
          type="button"
          onClick={onClose}
          className="absolute right-4 top-4 inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-koma-muted hover:bg-koma-raised hover:text-koma-foreground"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>

        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-koma-border bg-koma-page" style={{ color: "var(--koma-accent-text)" }}>
            <Layers className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-koma-foreground">Criar Issue no Linear</h2>
            <p className="text-xs text-koma-muted">
              Vincular demanda operacional ao Control Plane de Engenharia
            </p>
          </div>
        </div>

        {createdIssue ? (
          <div className="mt-6 space-y-4 rounded-xl border border-koma-success-border bg-koma-success-bg p-5 text-center">
            <CheckCircle2 className="mx-auto h-10 w-10 text-koma-success-text" aria-hidden="true" />
            <h3 className="text-base font-bold text-koma-success-text">Issue criada com sucesso!</h3>
            <p className="text-xs text-koma-secondary">
              A tarefa <strong className="font-mono text-koma-success-text">{createdIssue.identifier}</strong> foi registrada no Linear e associada a este restaurante.
            </p>
            <div className="pt-2">
              <a
                href={createdIssue.url}
                target="_blank"
                rel="noopener noreferrer"
                className="sa-btn-primary text-xs"
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                Abrir {createdIssue.identifier} no Linear
              </a>
            </div>
            <div className="pt-3">
              <button
                type="button"
                onClick={onClose}
                className="text-xs font-bold text-koma-muted hover:text-koma-foreground"
              >
                Fechar janela
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4 text-xs">
            <div className="flex items-start gap-2 rounded-xl border border-koma-warning-border bg-koma-warning-bg p-3 text-[11px] text-koma-warning-text">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">
                  Tenant: #{tenant.id} — {tenant.name}
                </p>
                <p className="mt-0.5">
                  Sanitização ativa: dados pessoais de clientes (nomes, CPFs, telefones, cartões) são proibidos e serão redigidos automaticamente pelo servidor.
                </p>
              </div>
            </div>

            {errorMessage && (
              <div className="flex items-center gap-2 rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-[11px] text-koma-danger-text" role="alert">
                <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{errorMessage}</span>
              </div>
            )}

            <div>
              <label className="block font-bold text-koma-foreground">Título da issue *</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ex: Falha ao sincronizar mesas com smartpos"
                required
                className="sa-focus-ring mt-1 min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-xs text-koma-foreground placeholder:text-koma-subtle"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block font-bold text-koma-foreground">Tipo</label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                  className="sa-focus-ring mt-1 w-full rounded-xl border border-koma-border bg-koma-input px-2 text-xs text-koma-foreground"
                >
                  {issueTypes.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-koma-foreground">Área</label>
                <select
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  className="sa-focus-ring mt-1 w-full rounded-xl border border-koma-border bg-koma-input px-2 text-xs text-koma-foreground"
                >
                  {productAreas.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-koma-foreground">Prioridade</label>
                <select
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                  className="sa-focus-ring mt-1 w-full rounded-xl border border-koma-border bg-koma-input px-2 text-xs text-koma-foreground"
                >
                  {priorityOptions.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block font-bold text-koma-foreground">Descrição do problema / cenário *</label>
              <textarea
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Descreva o comportamento observado, passos para reprodução e contexto operacional..."
                required
                className="sa-focus-ring mt-1 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-xs text-koma-foreground placeholder:text-koma-subtle"
              />
            </div>

            <div>
              <label className="block font-bold text-koma-foreground">
                Link de evidência / PostHog <span className="font-normal text-koma-muted">(opcional)</span>
              </label>
              <input
                type="url"
                value={posthogUrl}
                onChange={(e) => setPosthogUrl(e.target.value)}
                placeholder="https://us.posthog.com/project/648305/events/..."
                className="sa-focus-ring mt-1 min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-xs text-koma-foreground placeholder:text-koma-subtle"
              />
            </div>

            <div className="mt-5 flex justify-end gap-3 border-t border-koma-border pt-3">
              <button
                type="button"
                onClick={onClose}
                disabled={isSubmitting}
                className="sa-btn-secondary text-xs"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="sa-btn-primary text-xs"
              >
                {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                Criar issue no Linear
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export default SuperAdminCreateIssueModal;
