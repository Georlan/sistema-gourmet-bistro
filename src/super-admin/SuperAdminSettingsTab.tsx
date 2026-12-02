import React, { useRef, useState } from "react";
import { Bell, ShieldCheck } from "lucide-react";
import { superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import type { TelegramHealthStatus } from "./superAdminTypes";

export function SuperAdminSettingsTab() {
  const [telegramHealth, setTelegramHealth] = useState<TelegramHealthStatus | null>(null);
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [checkingTelegram, setCheckingTelegram] = useState(false);
  const checking = useRef(false);

  const checkTelegram = async () => {
    if (checking.current) return;
    checking.current = true;
    setCheckingTelegram(true);
    setTelegramHealth(null);
    setTelegramError(null);
    try {
      const response = await superAdminFetch("/api/super-admin/telegram/health");
      if (!response.ok) throw new Error("Diagnóstico indisponível");
      setTelegramHealth(await response.json());
    } catch (error) {
      setTelegramError("Diagnóstico não confirmado. " + superAdminErrorMessage(error));
    } finally {
      checking.current = false;
      setCheckingTelegram(false);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex items-center justify-between border-b border-koma-border pb-3">
          <h3 className="flex items-center gap-2 text-sm font-bold text-koma-foreground">
            <Bell className="h-4 w-4 text-koma-warning-text" aria-hidden="true" /> Diagnóstico Telegram
          </h3>
          <span className="flex items-center gap-1.5 text-[11px] font-semibold text-koma-muted">
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: "currentColor" }} aria-hidden="true" />
            {telegramHealth?.status === "verified" ? "Verificado" : "Não verificado"}
          </span>
        </div>

        <div className="space-y-3 text-xs">
          <p className="text-koma-muted">
            Consulta o bot, o destino e a participação pelo backend. Nenhuma mensagem é enviada.
          </p>
          {telegramHealth && (
            <div className="space-y-2 rounded-xl border border-koma-border bg-koma-page p-3">
              <strong className={telegramHealth.status === "verified" ? "text-koma-success-text" : "text-koma-secondary"}>
                {telegramHealth.status === "verified"
                  ? "Bot e destino verificados"
                  : telegramHealth.status === "unavailable"
                    ? "Consulta rejeitada / acesso indisponível"
                    : telegramHealth.status === "not_configured"
                      ? "Não configurado"
                      : "Não verificado"}
              </strong>
              <p>{telegramHealth.detail}</p>
              <p className="text-koma-muted">Verificado em {new Date(telegramHealth.checked_at).toLocaleString("pt-BR")}</p>
              <p className="text-koma-muted">Entrega de mensagens: não testada.</p>
            </div>
          )}
          {telegramError && (
            <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">
              {telegramError}
            </p>
          )}
          <button type="button" onClick={() => void checkTelegram()} disabled={checkingTelegram} className="sa-btn-primary text-xs">
            {checkingTelegram ? "Verificando…" : "Verificar Telegram"}
          </button>
        </div>
      </div>

      <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex items-center justify-between border-b border-koma-border pb-3">
          <h3 className="flex items-center gap-2 text-sm font-bold text-koma-foreground">
            <ShieldCheck className="h-4 w-4" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
            Notificações operacionais sanitizadas (Slack & Agentes)
          </h3>
          <span className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-0.5 text-[10px] font-bold text-koma-secondary">
            Zero PII
          </span>
        </div>
        <div className="space-y-2 text-xs text-koma-muted">
          <p>
            Webhooks operacionais configurados no servidor (<code className="font-mono text-koma-secondary">KOMA_OPS_SLACK_WEBHOOK_URL</code>) enviam apenas eventos estruturados sem e-mails, telefones, CPFs, segredos ou tokens.
          </p>
          <p>
            Credenciais e segredos permanecem exclusivamente nas variáveis de ambiente do servidor, nunca armazenados ou exibidos nesta interface.
          </p>
        </div>
      </div>
    </div>
  );
}

export default SuperAdminSettingsTab;
