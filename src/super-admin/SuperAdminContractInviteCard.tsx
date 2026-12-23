import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, FileSignature, Mail, MessageCircle, RefreshCw } from "lucide-react";
import { superAdminFetch } from "./superAdminApi";

export interface ContractInviteGenerateInput {
  billing_cycle: "mensal" | "anual";
  payment_method_type: "pix" | null;
  auto_release_on_accept: boolean;
}

export interface ContractInviteGeneratedResult {
  inviteUrl: string;
  paymentMethodType?: string | null;
  autoReleaseOnAccept?: boolean;
  expiresAt?: string | null;
}

interface ContractOfferStatusPayload {
  offerStatus: "not_configured" | "awaiting_acceptance" | "invite_queued" | "invite_sent" | "send_failed" | "accepted";
  asaasSyncStatus: "not_applicable" | "asaas_sync_pending" | "asaas_customer_linked";
  providerCustomerId?: string | null;
  recipientEmail?: string | null;
  recipientName?: string | null;
  protocol?: string | null;
  acceptedAt?: string | null;
  lastSentAt?: string | null;
  lastQueuedAt?: string | null;
  lastError?: string | null;
  reminders?: { sent24h?: boolean; sent72h?: boolean };
  history?: Array<{ id: string; status: string; createdAt?: string | null; sentAt?: string | null; lastError?: string | null }>;
}

const OFFER_STATUS_LABEL: Record<ContractOfferStatusPayload["offerStatus"], string> = {
  not_configured: "Oferta não configurada",
  awaiting_acceptance: "Aguardando aceite",
  invite_queued: "Convite enfileirado",
  invite_sent: "Convite enviado",
  send_failed: "Falha de envio",
  accepted: "Contrato aceito",
};

const ASAAS_STATUS_LABEL: Record<ContractOfferStatusPayload["asaasSyncStatus"], string> = {
  not_applicable: "Asaas não aplicável",
  asaas_sync_pending: "Sincronização Asaas pendente",
  asaas_customer_linked: "Cliente Asaas vinculado",
};

interface SuperAdminContractInviteCardProps {
  tenantId: string;
  tenantName: string;
  tenantPlan: string;
  configurationComplete: boolean;
  hasLinkedContract?: boolean;
  ctaLabel?: string;
  canManageCommercial?: boolean;
  isTestAccount?: boolean;
  operatorPermissions?: readonly string[] | null;
  onGenerateInvite: (input: ContractInviteGenerateInput) => Promise<ContractInviteGeneratedResult>;
}

export function canManageContractInvite(
  canManageCommercial?: boolean,
  operatorPermissions?: readonly string[] | null,
): boolean {
  if (typeof canManageCommercial === "boolean") return canManageCommercial;
  if (Array.isArray(operatorPermissions)) {
    return operatorPermissions.includes("*") || operatorPermissions.includes("commercial:manage");
  }
  return true;
}

const FIXED_FEE_PLANS = new Set(["pro", "premium"]);

export function SuperAdminContractInviteCard({
  tenantId,
  tenantName,
  tenantPlan,
  configurationComplete,
  hasLinkedContract = false,
  ctaLabel = "Gerar link único de aceite",
  canManageCommercial,
  isTestAccount = false,
  operatorPermissions,
  onGenerateInvite,
}: SuperAdminContractInviteCardProps) {
  const canManage = canManageContractInvite(canManageCommercial, operatorPermissions);
  const requiresPaymentForAutoRelease = FIXED_FEE_PLANS.has(String(tenantPlan || "").trim().toLowerCase());
  const [billingCycle, setBillingCycle] = useState<"mensal" | "anual">("mensal");
  const [paymentMethodType, setPaymentMethodType] = useState<"pix" | "">(
    requiresPaymentForAutoRelease ? "pix" : "pix",
  );
  const [autoReleaseOnAccept, setAutoReleaseOnAccept] = useState<boolean>(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generated, setGenerated] = useState<ContractInviteGeneratedResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<"link" | "whatsapp" | null>(null);
  const [offerStatus, setOfferStatus] = useState<ContractOfferStatusPayload | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusRefreshing, setStatusRefreshing] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [sendEmailInput, setSendEmailInput] = useState("");
  const [sendNameInput, setSendNameInput] = useState("");
  const [sendBusy, setSendBusy] = useState(false);
  const [sendMessage, setSendMessage] = useState<string | null>(null);

  const offerStatusSeqRef = useRef(0);
  const offerStatusAbortRef = useRef<AbortController | null>(null);
  const hasOfferStatusRef = useRef(false);
  const emailDirtyRef = useRef(false);
  const nameDirtyRef = useRef(false);
  const sendInFlightRef = useRef(false);
  const generateInFlightRef = useRef(false);

  const loadOfferStatus = useCallback(async (options?: { background?: boolean }) => {
    offerStatusAbortRef.current?.abort();
    const controller = new AbortController();
    offerStatusAbortRef.current = controller;
    const seq = ++offerStatusSeqRef.current;

    if (hasOfferStatusRef.current || options?.background) {
      setStatusRefreshing(true);
    } else {
      setStatusLoading(true);
    }

    try {
      const res = await superAdminFetch(`/api/super-admin/contracts/offer-status/${encodeURIComponent(tenantId)}`, {
        signal: controller.signal,
      });
      if (seq !== offerStatusSeqRef.current || controller.signal.aborted) return;
      if (!res.ok) {
        setStatusError("Status da oferta contratual indisponível no momento.");
        return;
      }
      const data = (await res.json()) as ContractOfferStatusPayload;
      if (seq !== offerStatusSeqRef.current || controller.signal.aborted) return;
      hasOfferStatusRef.current = true;
      setOfferStatus(data);
      setStatusError(null);
      if (!emailDirtyRef.current) {
        setSendEmailInput(data.recipientEmail || "");
      }
      if (!nameDirtyRef.current) {
        setSendNameInput(data.recipientName || "");
      }
    } catch {
      if (seq !== offerStatusSeqRef.current || controller.signal.aborted) return;
      setStatusError("Status da oferta contratual indisponível no momento.");
    } finally {
      if (seq === offerStatusSeqRef.current) {
        setStatusLoading(false);
        setStatusRefreshing(false);
      }
    }
  }, [tenantId]);

  useEffect(() => {
    offerStatusAbortRef.current?.abort();
    offerStatusSeqRef.current += 1;
    hasOfferStatusRef.current = false;
    emailDirtyRef.current = false;
    nameDirtyRef.current = false;
    setOfferStatus(null);
    setStatusError(null);
    setSendEmailInput("");
    setSendNameInput("");
    setError(null);
    setGenerated(null);
    setCopiedKey(null);
    setSendMessage(null);
    void loadOfferStatus();

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void loadOfferStatus({ background: true });
      }
    };
    const handleCentralSync = (event: Event) => {
      const detail = (event as CustomEvent<{ scopes?: string[]; scope?: string }>).detail;
      const scopes = Array.isArray(detail?.scopes) ? detail.scopes : detail?.scope ? [detail.scope] : ["all"];
      if (scopes.some(s => s === "all" || s === "billing" || s === "tenants")) {
        void loadOfferStatus({ background: true });
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("koma:super-admin-sync", handleCentralSync);
    return () => {
      offerStatusSeqRef.current += 1;
      offerStatusAbortRef.current?.abort();
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("koma:super-admin-sync", handleCentralSync);
    };
  }, [tenantId, loadOfferStatus]);

  const handleSendOrResendOffer = async () => {
    if (!canManage || sendBusy || sendInFlightRef.current) return;
    sendInFlightRef.current = true;
    setSendBusy(true);
    setError(null);
    setSendMessage(null);
    try {
      const res = await superAdminFetch(`/api/super-admin/contracts/offer/${encodeURIComponent(tenantId)}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient_email: sendEmailInput.trim() || null,
          recipient_name: sendNameInput.trim() || null,
          allow_test: Boolean(isTestAccount),
          reason: "Reenvio/atualização de destinatário da oferta contratual pelo Restaurante 360",
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body?.detail || "Não foi possível enfileirar o envio.");
      }
      hasOfferStatusRef.current = true;
      emailDirtyRef.current = false;
      nameDirtyRef.current = false;
      setOfferStatus(body as ContractOfferStatusPayload);
      setStatusError(null);
      setSendMessage("Comunicação enfileirada para envio automático por e-mail.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao enfileirar comunicação.");
    } finally {
      sendInFlightRef.current = false;
      setSendBusy(false);
    }
  };

  const handlePaymentMethodChange = (next: "pix" | "") => {
    setPaymentMethodType(next);
    if (next === "" && requiresPaymentForAutoRelease && autoReleaseOnAccept) {
      setAutoReleaseOnAccept(false);
    }
  };

  const handleAutoReleaseChange = (checked: boolean) => {
    setAutoReleaseOnAccept(checked);
    if (checked && requiresPaymentForAutoRelease && paymentMethodType === "") {
      setPaymentMethodType("pix");
    }
  };

  const handleGenerate = async () => {
    if (!canManage || busy || generateInFlightRef.current) return;
    generateInFlightRef.current = true;
    setBusy(true);
    setError(null);
    setCopiedKey(null);
    try {
      const result = await onGenerateInvite({
        billing_cycle: billingCycle,
        payment_method_type: paymentMethodType === "pix" ? "pix" : null,
        auto_release_on_accept: autoReleaseOnAccept,
      });
      setGenerated(result);
      void loadOfferStatus({ background: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível gerar o link de aceite.");
    } finally {
      generateInFlightRef.current = false;
      setBusy(false);
    }
  };

  const copyText = async (text: string, key: "link" | "whatsapp") => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(current => (current === key ? null : current)), 2500);
    } catch {
      setError("Não foi possível copiar automaticamente; copie o link no campo abaixo.");
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-zinc-800 bg-koma-page p-4 text-xs text-koma-muted">
      {statusLoading && !offerStatus && (
        <div role="status" className="rounded-lg border border-zinc-800 bg-koma-card p-3 text-[11px] text-koma-muted">
          Carregando status da oferta contratual…
        </div>
      )}
      {!statusLoading && statusError && !offerStatus && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-koma-card p-3 text-[11px] text-amber-300">
          <span>{statusError}</span>
          <button
            type="button"
            onClick={() => void loadOfferStatus()}
            className="inline-flex items-center gap-1 rounded border border-zinc-700 px-2 py-1 text-[11px] font-semibold text-koma-foreground hover:border-[#00b894] cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" /> Tentar novamente
          </button>
        </div>
      )}
      {offerStatus && (
        <div className="rounded-lg border border-zinc-800 bg-koma-card p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Mail className="h-4 w-4 text-[#00b894]" />
              <span className="font-bold text-koma-foreground">{OFFER_STATUS_LABEL[offerStatus.offerStatus]}</span>
              {offerStatus.asaasSyncStatus !== "not_applicable" && (
                <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${
                  offerStatus.asaasSyncStatus === "asaas_customer_linked"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                }`}>
                  {ASAAS_STATUS_LABEL[offerStatus.asaasSyncStatus]}
                  {offerStatus.providerCustomerId ? ` (${offerStatus.providerCustomerId})` : ""}
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={statusRefreshing}
              onClick={() => void loadOfferStatus({ background: true })}
              className="inline-flex items-center gap-1 text-[11px] text-koma-muted hover:text-koma-foreground cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`h-3 w-3 ${statusRefreshing ? "animate-spin" : ""}`} />
              {statusRefreshing ? "Atualizando…" : "Atualizar"}
            </button>
          </div>
          {statusError && (
            <p role="status" className="text-[11px] text-amber-300">
              {statusError} Mantendo último estado confirmado.
            </p>
          )}
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
            {offerStatus.protocol && <span>Protocolo: <strong className="text-koma-foreground">{offerStatus.protocol}</strong></span>}
            {offerStatus.acceptedAt && <span>Aceito em: {new Date(offerStatus.acceptedAt).toLocaleString("pt-BR")}</span>}
            {offerStatus.lastSentAt && <span>Último envio: {new Date(offerStatus.lastSentAt).toLocaleString("pt-BR")}</span>}
            {offerStatus.lastError && <span className="text-rose-400">Erro: {offerStatus.lastError}</span>}
            <span>Lembretes: 24h ({offerStatus.reminders?.sent24h ? "enviado" : "pendente"}) · 72h ({offerStatus.reminders?.sent72h ? "enviado" : "pendente"})</span>
          </div>
          {!hasLinkedContract && offerStatus.offerStatus !== "accepted" && canManage && (
            <div className="grid gap-2 pt-1 sm:grid-cols-[1fr_1fr_auto]">
              <input
                type="text"
                placeholder="Nome do responsável"
                value={sendNameInput}
                onChange={e => { nameDirtyRef.current = true; setSendNameInput(e.target.value); }}
                className="min-h-9 rounded-lg border border-zinc-700 bg-koma-page px-2.5 text-xs text-koma-foreground"
              />
              <input
                type="email"
                placeholder="E-mail autorizado"
                value={sendEmailInput}
                onChange={e => { emailDirtyRef.current = true; setSendEmailInput(e.target.value); }}
                className="min-h-9 rounded-lg border border-zinc-700 bg-koma-page px-2.5 text-xs text-koma-foreground"
              />
              <button
                type="button"
                disabled={sendBusy}
                onClick={() => void handleSendOrResendOffer()}
                className="min-h-9 rounded-lg border border-zinc-700 bg-koma-page px-3 font-semibold text-koma-foreground hover:border-[#00b894] cursor-pointer disabled:opacity-50"
              >
                {sendBusy ? "Enviando..." : offerStatus.offerStatus === "invite_sent" || offerStatus.offerStatus === "send_failed" ? "Reenviar e-mail" : "Enviar por e-mail"}
              </button>
            </div>
          )}
          {sendMessage && <p className="text-[11px] font-semibold text-emerald-400">{sendMessage}</p>}
          {offerStatus.history && offerStatus.history.length > 0 && (
            <details className="text-[11px]">
              <summary className="cursor-pointer text-koma-muted">Histórico de envios ({offerStatus.history.length})</summary>
              <ul className="mt-1 space-y-1 text-[10px]">
                {offerStatus.history.map(item => (
                  <li key={item.id} className="font-mono">
                    {item.status} · {item.id} {item.sentAt ? `· ${new Date(item.sentAt).toLocaleString("pt-BR")}` : ""} {item.lastError ? `· ${item.lastError}` : ""}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {!hasLinkedContract && !canManage && (
        <p
          role="status"
          data-testid="contract-invite-readonly-notice"
          className="rounded-lg border border-zinc-800 bg-koma-card px-3 py-2 text-[11px] text-koma-muted"
        >
          Visualização somente leitura: seu perfil não possui permissão comercial para enviar ou gerar convites de aceite.
        </p>
      )}

      {!hasLinkedContract && canManage && (<>
      <div className="flex items-start gap-2">
        <FileSignature className="mt-0.5 h-4 w-4 shrink-0 text-[#00b894]" />
        <div>
          <p className="font-bold text-koma-foreground">Link único de aceite (alternativa de suporte)</p>
          <p className="mt-0.5 leading-relaxed">
            O envio normal ocorre por e-mail e direto no painel do restaurante. Use o link abaixo apenas como alternativa de suporte.
          </p>
        </div>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="text-[11px] font-semibold text-koma-secondary">Ciclo comercial</span>
          <select
            aria-label="Ciclo do link de aceite"
            value={billingCycle}
            onChange={event => setBillingCycle(event.target.value === "anual" ? "anual" : "mensal")}
            className="min-h-[44px] w-full rounded-lg border border-zinc-700 bg-koma-card px-3 py-2 text-xs text-koma-foreground"
          >
            <option value="mensal">Mensal</option>
            <option value="anual">Anual</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-semibold text-koma-secondary">Meio de cobrança SaaS</span>
          <select
            aria-label="Meio de cobrança do link de aceite"
            value={paymentMethodType}
            onChange={event => handlePaymentMethodChange(event.target.value === "pix" ? "pix" : "")}
            className="min-h-[44px] w-full rounded-lg border border-zinc-700 bg-koma-card px-3 py-2 text-xs text-koma-foreground"
          >
            <option value="pix">Pix (pronto para auto-liberação)</option>
            <option value="">Definir depois (vincular somente contrato)</option>
          </select>
        </label>
      </div>

      <label className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-800 bg-koma-card p-3">
        <input
          type="checkbox"
          checked={autoReleaseOnAccept}
          onChange={event => handleAutoReleaseChange(event.target.checked)}
          className="mt-0.5 h-4 w-4 accent-[#00b894]"
        />
        <span className="text-xs leading-relaxed text-koma-foreground">
          Liberar operação comercial e iniciar os 7 dias de trial automaticamente após o aceite
        </span>
      </label>

      {autoReleaseOnAccept && (
        <p className={configurationComplete ? "text-[11px] text-emerald-300" : "text-[11px] text-amber-300"}>
          {configurationComplete
            ? "Implantação essencial 4/4 concluída: assim que o cliente aceitar, o QA será encerrado e a loja entrará em trial ativo."
            : "Ainda há etapas essenciais pendentes: o aceite vinculará o contrato e encerrará o QA, e o trial iniciará somente ao concluir os 4 itens."}
        </p>
      )}

      <button
        type="button"
        disabled={busy}
        onClick={() => void handleGenerate()}
        className="min-h-[44px] w-full sm:w-auto rounded-lg bg-[#00b894] px-4 py-2 text-xs font-black text-black disabled:opacity-50"
      >
        {busy ? "Gerando link…" : ctaLabel}
      </button>

      {error && (
        <p className="rounded-lg border border-rose-800/50 bg-rose-950/25 px-3 py-2 text-rose-300" role="alert">
          {error}
        </p>
      )}

      {generated?.inviteUrl && (
        <div className="space-y-2.5 rounded-xl border border-emerald-800/50 bg-emerald-950/20 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] font-bold text-emerald-300">Link único pronto (válido por 72h):</p>
            <span className="rounded-full border border-emerald-700/50 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
              {generated.autoReleaseOnAccept ? "Auto-liberação ativa" : "Somente vínculo"} · {generated.paymentMethodType === "pix" ? "Pix" : "Sem meio definido"}
            </span>
          </div>
          <input
            readOnly
            aria-label="Link único de aceite contratual"
            value={generated.inviteUrl}
            onFocus={event => event.currentTarget.select()}
            className="w-full rounded-lg border border-zinc-700 bg-koma-card px-2.5 py-2 font-mono text-[11px] text-koma-foreground"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void copyText(generated.inviteUrl, "link")}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-[#00b894] px-3 py-2 text-xs font-black text-black"
            >
              {copiedKey === "link" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedKey === "link" ? "Copiado" : "Copiar link"}
            </button>
            <a
              href={generated.inviteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-emerald-700 bg-koma-card px-3 py-2 text-xs font-bold text-emerald-200"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Abrir aceite
            </a>
            <button
              type="button"
              onClick={() =>
                void copyText(
                  `Olá! Segue o link único para aceite dos termos do KÔMA (${tenantName}): ${generated.inviteUrl}`,
                  "whatsapp",
                )
              }
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-zinc-700 bg-koma-card px-3 py-2 text-xs font-bold text-koma-secondary hover:text-koma-foreground"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              {copiedKey === "whatsapp" ? "Texto copiado" : "Copiar p/ WhatsApp"}
            </button>
          </div>
        </div>
      )}
      </>)}
    </div>
  );
}
