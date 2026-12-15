import { FUTURE_MODULES, commercialModuleStatus } from "../config/subscriptionPlans";
import type { ActionQueueItem } from "./SuperAdminOverviewTab";
import type { Tenant } from "./superAdminTypes";

export type EvolutionModuleContract = {
  id: string;
  name: string;
  statusLabel: string;
  available: boolean;
  purchasable: boolean;
  summary: string;
};

export type EvolutionFlagInput = {
  envFlag?: unknown;
  runtimeEnvironment?: string | null;
  storageValue?: string | null;
};

export function isEvolutionPreviewEnabled(input: EvolutionFlagInput = {}): boolean {
  const rawEnv =
    input.envFlag !== undefined
      ? input.envFlag
      : (import.meta as { env?: Record<string, unknown> }).env?.VITE_SA_EVOLUTION_PREVIEWS;
  if (String(rawEnv ?? "").toLowerCase() === "true") {
    return true;
  }
  const env = (input.runtimeEnvironment || "").trim().toLowerCase();
  if (env && env !== "production") {
    const stored =
      input.storageValue !== undefined
        ? input.storageValue
        : typeof window !== "undefined"
          ? (() => {
              try {
                return window.localStorage.getItem("koma_sa_evolution_preview");
              } catch {
                return null;
              }
            })()
          : null;
    return stored === "1" || stored === "true";
  }
  return false;
}

export function getB15ContractModules(): EvolutionModuleContract[] {
  return [FUTURE_MODULES.multi, FUTURE_MODULES.additional_brand].map(mod => ({
    id: mod.id,
    name: mod.name,
    statusLabel: commercialModuleStatus(mod),
    available: mod.available,
    purchasable: mod.purchasable,
    summary: mod.summary,
  }));
}

export const B15_PLANNED_CAPABILITIES = [
  {
    code: "B15.1",
    title: "Catálogo matriz e exceções locais",
    detail: "Publicação versionada por loja/marca mantendo preços, horários e disponibilidade locais.",
  },
  {
    code: "B15.2",
    title: "Visão consolidada e DRE por unidade",
    detail: "Comparativos entre lojas com segregação financeira e transferência rastreável de estoque.",
  },
  {
    code: "B15.3",
    title: "Governança e acesso do franqueador",
    detail: "Escopo por organização e loja; marca adicional nunca concede acesso implícito a outro tenant.",
  },
] as const;

export const B17_PLANNED_CAPABILITIES = [
  {
    code: "B17.1",
    title: "Inteligência gerencial explicável",
    detail: "Resumo diário com fonte real e detecção de anomalias de custo, margem e ruptura (B8).",
  },
  {
    code: "B17.2",
    title: "Assistente operacional com limites explícitos",
    detail: "Revisão de cardápio e diagnóstico em português reconhecendo quando faltam dados.",
  },
  {
    code: "B17.3",
    title: "Automação configurável com aprovação humana",
    detail: "Gatilho, condição e prévia auditável antes de agir; sem execução automática nem WhatsApp não oficial.",
  },
] as const;

export function summarizeRealOperationalSignals(
  tenants: Tenant[],
  actionQueue?: { items: ActionQueueItem[]; status: "loading" | "ready" | "unavailable" },
  tenantsAvailable = false,
) {
  const realTenants = tenantsAvailable
    ? tenants.filter(t => (t.accountType || "real") === "real")
    : null;
  const activeRealCount = realTenants
    ? realTenants.filter(t => t.status === "ACTIVE").length
    : null;
  const operatingRealCount = realTenants
    ? realTenants.filter(
        t => t.operationalStage === "operating" || Number(t.monthlyOrders || 0) > 0 || Boolean(t.lastActivity),
      ).length
    : null;
  const queueItems = actionQueue?.status === "ready" ? actionQueue.items : null;
  const criticalCount = queueItems
    ? queueItems.filter(item => item.severity === "critical" || item.severity === "high").length
    : null;

  return {
    tenantsAvailable,
    realTenantsCount: realTenants ? realTenants.length : null,
    activeRealCount,
    operatingRealCount,
    queueStatus: actionQueue?.status ?? "unavailable",
    queueItemsCount: queueItems ? queueItems.length : null,
    criticalOrHighCount: criticalCount,
  };
}
