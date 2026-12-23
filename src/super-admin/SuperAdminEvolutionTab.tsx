import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Lock,
  Network,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import {
  B15_PLANNED_CAPABILITIES,
  B17_PLANNED_CAPABILITIES,
  getB15ContractModules,
  isEvolutionPreviewEnabled,
  summarizeRealOperationalSignals,
} from "./evolutionContract";
import type { ActionQueueItem } from "./SuperAdminOverviewTab";
import type { Tenant } from "./superAdminTypes";

type EvolutionSection = "networks" | "suggestions";

interface SuperAdminEvolutionTabProps {
  tenants: Tenant[];
  tenantsAvailable?: boolean;
  tenantsStatus?: "loading" | "ready" | "refreshing" | "error";
  runtimeEnvironment: string | null;
  actionQueue?: { items: ActionQueueItem[]; status: "loading" | "ready" | "unavailable" };
  onNavigateToArea?: (area: "restaurants" | "overview" | "incidents") => void;
}

export function SuperAdminEvolutionTab({
  tenants,
  tenantsAvailable = false,
  tenantsStatus = "loading",
  runtimeEnvironment,
  actionQueue,
  onNavigateToArea,
}: SuperAdminEvolutionTabProps) {
  const [section, setSection] = useState<EvolutionSection>("networks");
  const previewEnabled = useMemo(
    () => isEvolutionPreviewEnabled({ runtimeEnvironment }),
    [runtimeEnvironment],
  );
  const b15Modules = useMemo(() => getB15ContractModules(), []);
  const signals = useMemo(
    () => summarizeRealOperationalSignals(tenants, actionQueue, tenantsAvailable),
    [tenants, actionQueue, tenantsAvailable],
  );
  const tenantSignalFallback =
    tenantsStatus === "error" ? "Cadastro de restaurantes indisponível" : "Consultando restaurantes…";

  return (
    <div className="space-y-5" data-testid="superadmin-evolution-tab">
      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="font-display text-lg font-bold text-koma-foreground">
              Redes & Sugestões operacionais
            </h2>
            <p className="mt-1 text-xs text-koma-muted">
              Separa o que já opera com auditoria real das evoluções B15/B17 condicionadas à homologação futura.
            </p>
          </div>

          <div
            className="inline-flex flex-wrap gap-1.5 rounded-xl border border-koma-border bg-koma-panel p-1"
            role="tablist"
            aria-label="Focos de evolução da Central"
          >
            <button
              type="button"
              role="tab"
              aria-selected={section === "networks"}
              onClick={() => setSection("networks")}
              className={`sa-focus-ring inline-flex min-h-11 items-center gap-2 rounded-lg px-3.5 text-xs font-bold transition-colors ${
                section === "networks"
                  ? "bg-koma-raised text-koma-foreground shadow-sm"
                  : "text-koma-muted hover:text-koma-foreground"
              }`}
            >
              <Network className="h-4 w-4" aria-hidden="true" />
              Redes (multi-unidades · B15)
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === "suggestions"}
              onClick={() => setSection("suggestions")}
              className={`sa-focus-ring inline-flex min-h-11 items-center gap-2 rounded-lg px-3.5 text-xs font-bold transition-colors ${
                section === "suggestions"
                  ? "bg-koma-raised text-koma-foreground shadow-sm"
                  : "text-koma-muted hover:text-koma-foreground"
              }`}
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Sugestões operacionais (B17)
            </button>
          </div>
        </div>
      </div>

      {section === "networks" ? (
        <section className="space-y-4" aria-label="Redes e multi-unidades B15">
          <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full border border-koma-success-border bg-koma-success-bg px-2.5 py-0.5 text-[11px] font-bold text-koma-success-text">
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    Operacional hoje
                  </span>
                  <span className="sa-tabular text-xs font-semibold text-koma-muted">
                    {signals.realTenantsCount !== null
                      ? `${signals.realTenantsCount} restaurante(s) real(is) cadastrado(s)`
                      : tenantSignalFallback}
                  </span>
                </div>
                <h3 className="font-display text-base font-bold text-koma-foreground">
                  Vínculo de rede e acesso entre unidades por gestor
                </h3>
                <p className="text-xs leading-relaxed text-koma-secondary">
                  O cadastro de rede e a autorização explícita de troca entre unidades com motivo obrigatório já operam na ficha de cada loja em{" "}
                  <strong className="text-koma-foreground">Restaurantes → Abrir 360° → Equipe</strong>, preservando IDs e isolamento de dados.
                </p>
              </div>
              {onNavigateToArea && (
                <button
                  type="button"
                  onClick={() => onNavigateToArea("restaurants")}
                  className="sa-btn-secondary shrink-0 text-xs"
                >
                  Abrir Restaurantes
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-koma-border bg-koma-card p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full border border-koma-warning-border bg-koma-warning-bg px-2.5 py-0.5 text-[11px] font-bold text-koma-warning-text">
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    Em planejamento · não comprável
                  </span>
                </div>
                <h3 className="font-display mt-2 text-base font-bold text-koma-foreground">
                  Prévia B15 · Gestão consolidada de redes, franquias e marcas
                </h3>
                <p className="mt-1 text-xs text-koma-muted">
                  Estado lido do contrato canônico (<code className="font-mono">product-contract.json</code>). Sem cobrança, ativação ou ampliação de permissões nesta área.
                </p>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {b15Modules.map(mod => (
                <div key={mod.id} className="rounded-xl border border-koma-border bg-koma-page p-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="text-sm text-koma-foreground">{mod.name}</strong>
                    <span className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-0.5 text-[11px] font-semibold text-koma-secondary">
                      {mod.statusLabel}
                    </span>
                  </div>
                  <p className="mt-2 text-koma-secondary">{mod.summary}</p>
                  <p className="mt-2 text-[11px] text-koma-muted">
                    Disponível para contratação: <strong className="text-koma-foreground">{mod.purchasable ? "Sim" : "Não"}</strong>
                  </p>
                </div>
              ))}
            </div>

            {previewEnabled ? (
              <div
                className="space-y-3 rounded-xl border border-koma-info-border bg-koma-info-bg p-4 text-xs"
                data-testid="b15-evolution-preview"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-koma-info-text">
                    Prévia estrutural (somente leitura · flag QA ativa)
                  </strong>
                  <span className="rounded-full border border-koma-info-border bg-koma-card px-2.5 py-0.5 text-[10px] font-bold text-koma-info-text">
                    Sem gravação ou ativação
                  </span>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  {B15_PLANNED_CAPABILITIES.map(cap => (
                    <div key={cap.code} className="rounded-xl border border-koma-border bg-koma-card p-3">
                      <span className="font-mono text-[10px] font-bold text-koma-muted">{cap.code}</span>
                      <p className="mt-1 font-bold text-koma-foreground">{cap.title}</p>
                      <p className="mt-1 text-[11px] text-koma-secondary">{cap.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div
                className="rounded-xl border border-koma-border bg-koma-page p-4 text-xs text-koma-muted"
                data-testid="b15-evolution-locked"
              >
                <p className="font-semibold text-koma-foreground">
                  Prévia estrutural protegida por flag neste ambiente
                </p>
                <p className="mt-1">
                  A visão consolidada multi-unidades depende de homologação futura da fase B15 (catálogo matriz, DRE consolidado com segregação e governança de rede).
                </p>
              </div>
            )}

            <details className="rounded-xl border border-koma-border bg-koma-page p-3.5 text-xs">
              <summary className="cursor-pointer font-semibold text-koma-foreground">
                Escopo previsto e regras de segurança B15
              </summary>
              <ul className="mt-2.5 space-y-1.5 text-koma-secondary">
                {B15_PLANNED_CAPABILITIES.map(cap => (
                  <li key={cap.code}>
                    <strong className="font-mono text-koma-foreground">{cap.code}</strong> — {cap.title}: {cap.detail}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        </section>
      ) : (
        <section className="space-y-4" aria-label="Sugestões operacionais B17">
          <div className="rounded-2xl border border-koma-border bg-koma-card p-5 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full border border-koma-success-border bg-koma-success-bg px-2.5 py-0.5 text-[11px] font-bold text-koma-success-text">
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    Triagem determinística ativa
                  </span>
                  <span className="sa-tabular text-xs font-semibold text-koma-muted">
                    {signals.queueStatus === "ready"
                      ? `${signals.queueItemsCount ?? 0} sinal(is) na fila do dia`
                      : "Fila do dia não consultada nesta visão"}
                  </span>
                </div>
                <h3 className="font-display text-base font-bold text-koma-foreground">
                  Sinais operacionais reais (sem automação autônoma)
                </h3>
                <p className="text-xs leading-relaxed text-koma-secondary">
                  As sugestões de ação disponíveis hoje vêm diretamente da fila operacional real (<strong className="text-koma-foreground">Hoje</strong>) e da{" "}
                  <strong className="text-koma-foreground">Central de Incidentes</strong>, sempre exigindo decisão humana e motivo auditado.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {onNavigateToArea && (
                  <>
                    <button
                      type="button"
                      onClick={() => onNavigateToArea("overview")}
                      className="sa-btn-secondary text-xs"
                    >
                      Ver fila em Hoje
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigateToArea("incidents")}
                      className="sa-btn-secondary text-xs"
                    >
                      Abrir Incidentes
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="sa-kpi-strip">
              <div className="sa-kpi-cell">
                <span className="text-xs text-koma-muted">Restaurantes reais</span>
                <strong className="sa-tabular font-display mt-1 block text-xl font-bold text-koma-foreground">
                  {signals.realTenantsCount ?? "—"}
                </strong>
                <span className="text-[11px] text-koma-subtle">
                  {signals.operatingRealCount !== null ? `${signals.operatingRealCount} operando` : tenantSignalFallback}
                </span>
              </div>
              <div className="sa-kpi-cell">
                <span className="text-xs text-koma-muted">Fila de ação hoje</span>
                <strong className="sa-tabular font-display mt-1 block text-xl font-bold text-koma-foreground">
                  {signals.queueItemsCount ?? "—"}
                </strong>
                <span className="text-[11px] text-koma-subtle">Fonte: overview-action-queue</span>
              </div>
              <div className="sa-kpi-cell">
                <span className="text-xs text-koma-muted">Prioridade alta/crítica</span>
                <strong className="sa-tabular font-display mt-1 block text-xl font-bold text-koma-foreground">
                  {signals.criticalOrHighCount ?? "—"}
                </strong>
                <span className="text-[11px] text-koma-subtle">Exige revisão humana</span>
              </div>
              <div className="sa-kpi-cell">
                <span className="text-xs text-koma-muted">Execução automática</span>
                <strong className="font-display mt-1 block text-xl font-bold text-koma-muted">
                  Desligada
                </strong>
                <span className="text-[11px] text-koma-subtle">Auditoria com motivo</span>
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-koma-border bg-koma-card p-5 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-koma-warning-border bg-koma-warning-bg px-2.5 py-0.5 text-[11px] font-bold text-koma-warning-text">
                <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                Planejado (B17) · indisponível e não comprável
              </span>
            </div>
            <div>
              <h3 className="font-display text-base font-bold text-koma-foreground">
                Prévia B17 · Inteligência operacional e automação assistida
              </h3>
              <p className="mt-1 text-xs text-koma-muted">
                Nenhuma sugestão sintética ou disparo automático é executado. Qualquer automação futura exige prévia, aprovação explícita, idempotência e trilha auditável.
              </p>
            </div>

            {previewEnabled ? (
              <div
                className="space-y-3 rounded-xl border border-koma-info-border bg-koma-info-bg p-4 text-xs"
                data-testid="b17-evolution-preview"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-koma-info-text">
                    Prévia estrutural (somente leitura · flag QA ativa)
                  </strong>
                  <span className="rounded-full border border-koma-info-border bg-koma-card px-2.5 py-0.5 text-[10px] font-bold text-koma-info-text">
                    Sem ativação ou disparo
                  </span>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  {B17_PLANNED_CAPABILITIES.map(cap => (
                    <div key={cap.code} className="rounded-xl border border-koma-border bg-koma-card p-3">
                      <span className="font-mono text-[10px] font-bold text-koma-muted">{cap.code}</span>
                      <p className="mt-1 font-bold text-koma-foreground">{cap.title}</p>
                      <p className="mt-1 text-[11px] text-koma-secondary">{cap.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div
                className="rounded-xl border border-koma-border bg-koma-page p-4 text-xs text-koma-muted"
                data-testid="b17-evolution-locked"
              >
                <p className="font-semibold text-koma-foreground">
                  Prévia estrutural protegida por flag neste ambiente
                </p>
                <p className="mt-1">
                  Sugestões assistidas por IA, previsão de demanda/compras e automações configuráveis seguem fora de produção até homologação específica.
                </p>
              </div>
            )}

            <details className="rounded-xl border border-koma-border bg-koma-page p-3.5 text-xs">
              <summary className="cursor-pointer font-semibold text-koma-foreground">
                Diretrizes e restrições previstas (B17)
              </summary>
              <ul className="mt-2.5 space-y-1.5 text-koma-secondary">
                {B17_PLANNED_CAPABILITIES.map(cap => (
                  <li key={cap.code}>
                    <strong className="font-mono text-koma-foreground">{cap.code}</strong> — {cap.title}: {cap.detail}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        </section>
      )}
    </div>
  );
}

export default SuperAdminEvolutionTab;
