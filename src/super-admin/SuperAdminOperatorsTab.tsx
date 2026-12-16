import React, { useCallback, useEffect, useState } from "react";
import { KeyRound, Plus, RefreshCw, Shield, UserCheck, UserX } from "lucide-react";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import { SuperAdminDialog } from "./SuperAdminDialog";

export type OperatorRole = "founder" | "engineering" | "support" | "finance" | "commercial" | "ai_agent";

export type OperatorRecord = {
  id: string;
  username: string;
  display_name: string;
  email?: string | null;
  role: OperatorRole | string;
  active: boolean;
  allowed_scopes?: string[];
  created_at?: string | null;
};

type MeSummary = {
  username: string;
  display_name?: string;
  sa_role?: OperatorRole | string;
  role?: OperatorRole | string;
  permissions?: string[];
};

const ROLE_LABELS: Record<OperatorRole, string> = {
  founder: "Founder (Acesso total)",
  engineering: "Engenharia",
  support: "Suporte",
  finance: "Financeiro",
  commercial: "Comercial",
  ai_agent: "Agente de IA (Leitura/Triagem)",
};

export function SuperAdminOperatorsTab() {
  const [me, setMe] = useState<MeSummary | null>(null);
  const [operators, setOperators] = useState<OperatorRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<OperatorRole>("support");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [meRes, listRes] = await Promise.allSettled([
        superAdminFetch("/api/super-admin/operators/me"),
        superAdminFetch("/api/super-admin/operators"),
      ]);

      if (meRes.status === "fulfilled" && meRes.value.ok) {
        const meBody = await meRes.value.json();
        setMe(meBody as MeSummary);
      }

      if (listRes.status === "rejected") {
        throw listRes.reason;
      }
      if (!listRes.value.ok) {
        const body = await listRes.value.json().catch(() => ({}));
        throw new Error(body?.detail || `HTTP ${listRes.value.status}`);
      }
      const listBody = await listRes.value.json();
      setOperators(Array.isArray(listBody) ? listBody : Array.isArray(listBody?.items) ? listBody.items : []);
    } catch (err) {
      setOperators([]);
      setError(superAdminErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !displayName.trim() || password.length < 10 || busy) {
      setFormError("Informe usuário, nome e senha com no mínimo 10 caracteres.");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      const res = await superAdminFetch("/api/super-admin/operators", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim(),
          display_name: displayName.trim(),
          email: email.trim() || null,
          password,
          role,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.detail || "Falha ao criar operador.");
      }
      setNotice(`Operador "${username.trim()}" criado com papel ${role}.`);
      setCreateOpen(false);
      setUsername("");
      setDisplayName("");
      setEmail("");
      setPassword("");
      await loadData();
    } catch (err) {
      setFormError(superAdminErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (op: OperatorRecord) => {
    try {
      const res = await superAdminFetch(`/api/super-admin/operators/${encodeURIComponent(op.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: !op.active, reason: "Atualização administrativa de operador" }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.detail || "Falha ao alterar status.");
      }
      setNotice(`Operador "${op.username}" ${op.active ? "desativado" : "reativado"}.`);
      await loadData();
    } catch (err) {
      setError(superAdminErrorMessage(err));
    }
  };

  const revokeSessions = async (op: OperatorRecord) => {
    try {
      const res = await superAdminFetch(`/api/super-admin/operators/${encodeURIComponent(op.id)}/revoke-session`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Revogação preventiva de sessões" }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.detail || "Falha ao revogar sessões.");
      }
      setNotice(`Sessões de "${op.username}" revogadas.`);
    } catch (err) {
      setError(superAdminErrorMessage(err));
    }
  };

  return (
    <div className="space-y-5" data-testid="superadmin-operators-tab">
      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display flex items-center gap-2 text-base font-bold text-koma-foreground">
              <Shield className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
              Operadores & RBAC da Central
            </h3>
            <p className="mt-1 text-xs text-koma-muted">
              Papéis separados por função (`founder`, `engineering`, `support`, `finance`, `commercial`, `ai_agent`) com auditoria persistente.
            </p>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={() => setCreateOpen(true)} className="sa-btn-primary text-xs">
              <Plus className="h-4 w-4" aria-hidden="true" />
              Novo operador
            </button>
            <button type="button" onClick={() => void loadData()} disabled={loading} aria-label="Atualizar operadores" className="sa-btn-secondary min-h-11 min-w-11 px-3 text-xs">
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
            </button>
          </div>
        </div>

        {me && (
          <div className="mt-4 rounded-xl border border-koma-border bg-koma-page p-3 text-xs">
            <span className="text-koma-muted">Sessão atual:</span>{" "}
            <strong className="text-koma-foreground">{me.display_name || me.username}</strong>{" "}
            <span className="rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 font-mono text-[10px] font-bold text-koma-accent">
              {me.sa_role || me.role || "founder"}
            </span>
          </div>
        )}
      </div>

      {notice && (
        <div role="status" className="rounded-xl border border-koma-success-border bg-koma-success-bg p-3 text-xs text-koma-success-text">
          {notice}
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-koma-warning-border bg-koma-warning-bg p-4 text-xs text-koma-warning-text">
          {error}
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-koma-border bg-koma-card">
        {loading ? (
          <div className="p-8 text-center text-xs text-koma-muted">Carregando operadores…</div>
        ) : operators.length === 0 ? (
          <div className="p-8 text-center text-xs text-koma-muted">
            Nenhum operador adicional cadastrado além da credencial principal.
          </div>
        ) : (
          <div className="sa-table-region">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-koma-border bg-koma-panel text-koma-muted">
                  <th className="px-4 py-3">Operador</th>
                  <th className="px-4 py-3">Papel</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-koma-border-subtle">
                {operators.map(op => (
                  <tr key={op.id}>
                    <td className="px-4 py-3">
                      <strong className="text-koma-foreground">{op.display_name}</strong>
                      <div className="font-mono text-[11px] text-koma-muted">{op.username} {op.email ? `· ${op.email}` : ""}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-koma-secondary">{op.role}</td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${
                          op.active
                            ? "border-koma-success-border bg-koma-success-bg text-koma-success-text"
                            : "border-koma-danger-border bg-koma-danger-bg text-koma-danger-text"
                        }`}
                      >
                        {op.active ? "Ativo" : "Inativo"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex gap-1.5">
                        <button type="button" onClick={() => void toggleActive(op)} className="sa-btn-secondary min-h-11 px-3 text-xs">
                          {op.active ? <UserX className="h-3.5 w-3.5" aria-hidden="true" /> : <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />}
                          {op.active ? "Desativar" : "Reativar"}
                        </button>
                        <button type="button" onClick={() => void revokeSessions(op)} className="sa-btn-secondary min-h-11 px-3 text-xs">
                          <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                          Revogar sessões
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {createOpen && (
        <SuperAdminDialog
          title="Novo operador da Central KÔMA"
          onClose={() => setCreateOpen(false)}
          busy={busy}
          size="md"
          footer={(
            <>
              <button type="button" onClick={() => setCreateOpen(false)} className="sa-btn-secondary text-xs">Cancelar</button>
              <button type="submit" form="operator-create-form" disabled={busy} className="sa-btn-primary text-xs">
                {busy ? "Criando…" : "Criar operador"}
              </button>
            </>
          )}
        >
          <form id="operator-create-form" onSubmit={handleCreate} className="space-y-3 text-xs">
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Usuário *</span>
              <input type="text" required value={username} onChange={e => setUsername(e.target.value)} className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground" />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Nome de exibição *</span>
              <input type="text" required value={displayName} onChange={e => setDisplayName(e.target.value)} className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground" />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">E-mail</span>
              <input type="email" value={email} onChange={e => setEmail(e.target.value)} className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground" />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Papel RBAC *</span>
              <select value={role} onChange={e => setRole(e.target.value as OperatorRole)} className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground">
                {Object.entries(ROLE_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Senha inicial (mín. 10 caracteres) *</span>
              <input type="password" required minLength={10} value={password} onChange={e => setPassword(e.target.value)} className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground" />
            </label>
            {formError && <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">{formError}</p>}
          </form>
        </SuperAdminDialog>
      )}
    </div>
  );
}

export default SuperAdminOperatorsTab;
