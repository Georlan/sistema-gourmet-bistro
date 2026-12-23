import {
  operationalEntitlementEnabled,
  type SubscriptionEntitlements,
  type SubscriptionFeatureId,
} from '../../../config/subscriptionPlans';
import {
  KOMA_NAVIGATE_GO_EVENT,
  PENDING_DEEP_LINK_KEY,
  capturePendingDeepLink,
  clearPendingDeepLink,
  consumePendingDeepLink,
  isValidDeepLinkSyntax,
  parseDeepLinkGoSyntax,
  peekPendingDeepLink,
  stripGoParamFromUrl,
} from '../../../utils/deepLinkStorage';
import {
  CASHIER_SIDEBAR_GROUPS,
  isCashierNavigationActive,
  isCashierSetupTargetAllowed,
  normalizeCashierNavigationState,
  normalizeCashierTargetForEntitlements,
  type CashierNavigationTarget,
} from './cashierNavigation';

export {
  KOMA_NAVIGATE_GO_EVENT,
  PENDING_DEEP_LINK_KEY,
  capturePendingDeepLink,
  clearPendingDeepLink,
  consumePendingDeepLink,
  peekPendingDeepLink,
  stripGoParamFromUrl,
};

export const CASHIER_DEEP_LINK_ROLES = new Set(['admin', 'gerente', 'caixa']);

export const DEEP_LINK_ROLE_RESTRICTION: Readonly<Record<string, readonly string[]>> = {
  assinatura_contrato_documentos: ['admin', 'gerente'],
  config_implantacao: ['admin', 'gerente'],
};

export interface DeepLinkCatalogEntry {
  id: string;
  label: string;
  parentId: string | null;
  target: CashierNavigationTarget;
  requiredFeatures: readonly SubscriptionFeatureId[];
  requiredAnyFeatures?: readonly SubscriptionFeatureId[];
  requiresEntitlementCheck: boolean;
}

function buildDeepLinkCatalog(): ReadonlyMap<string, DeepLinkCatalogEntry> {
  const entries = new Map<string, DeepLinkCatalogEntry>();
  for (const group of CASHIER_SIDEBAR_GROUPS) {
    for (const parent of group.items) {
      const parentFeatures: SubscriptionFeatureId[] = parent.requiredFeature ? [parent.requiredFeature] : [];
      entries.set(parent.id, {
        id: parent.id,
        label: parent.label,
        parentId: null,
        target: parent.target,
        requiredFeatures: parentFeatures,
        requiresEntitlementCheck: parentFeatures.length > 0,
      });

      for (const child of parent.children ?? []) {
        // Excluir entradas com action mutante (ex.: vendas_novo_pedido -> open-counter)
        // garante que abrir um link nunca execute alteração de estado.
        if (child.action) continue;
        const childFeatures = [...parentFeatures];
        if (child.requiredFeature && !childFeatures.includes(child.requiredFeature)) {
          childFeatures.push(child.requiredFeature);
        }
        entries.set(child.id, {
          id: child.id,
          label: child.label,
          parentId: parent.id,
          target: child.target,
          requiredFeatures: childFeatures,
          requiredAnyFeatures: child.requiredAnyFeatures,
          requiresEntitlementCheck:
            childFeatures.length > 0
            || Boolean(child.requiredAnyFeatures?.length)
            || child.id === 'vendas_cozinha',
        });
      }
    }
  }
  return entries;
}

const DEEP_LINK_CATALOG = buildDeepLinkCatalog();

const DEEP_LINK_ALIASES: Readonly<Record<string, string>> = {
  online_bloqueios: 'clientes_bloqueios',
};

function resolveCanonicalDeepLinkId(id: string): string {
  const normalized = id.trim().toLowerCase();
  return DEEP_LINK_ALIASES[normalized] ?? normalized;
}

export function isValidDeepLinkId(id: string | null | undefined): id is string {
  if (!isValidDeepLinkSyntax(id)) return false;
  return DEEP_LINK_CATALOG.has(resolveCanonicalDeepLinkId(id));
}

export function getDeepLinkCatalogEntry(id: string | null | undefined): DeepLinkCatalogEntry | undefined {
  if (!isValidDeepLinkId(id)) return undefined;
  return DEEP_LINK_CATALOG.get(resolveCanonicalDeepLinkId(id));
}

export function listAllowedDeepLinkIds(): string[] {
  return [...DEEP_LINK_CATALOG.keys()];
}

export interface SupportDeepLinkEntry {
  id: string;
  label: string;
  groupLabel: string;
  parentId: string | null;
  path: string;
  fullUrl: string;
  whatsappText: string;
}

const SUPPORT_BASE_URL = 'https://app.komafood.com.br';

export function buildSupportDeepLinkPath(id: string | null | undefined): string | null {
  return isValidDeepLinkId(id) ? `/ir/${id.trim().toLowerCase()}` : null;
}

/**
 * Returns the full canonical deep-link catalog for Super Admin search/copy,
 * derived directly from CASHIER_SIDEBAR_GROUPS and excluding mutating actions.
 */
export function listAllowedDeepLinkEntries(): SupportDeepLinkEntry[] {
  const results: SupportDeepLinkEntry[] = [];
  const seen = new Set<string>();

  for (const group of CASHIER_SIDEBAR_GROUPS) {
    for (const parent of group.items) {
      if (!seen.has(parent.id) && DEEP_LINK_CATALOG.has(parent.id)) {
        seen.add(parent.id);
        const path = buildSupportDeepLinkPath(parent.id);
        if (!path) continue;
        const fullUrl = `${SUPPORT_BASE_URL}${path}`;
        results.push({
          id: parent.id,
          label: parent.label,
          groupLabel: group.category,
          parentId: null,
          path,
          fullUrl,
          whatsappText: `Para acessar "${parent.label}" direto no KÔMA (usando sua sessão), abra: ${fullUrl}`,
        });
      }

      for (const child of parent.children ?? []) {
        if (child.action || seen.has(child.id) || !DEEP_LINK_CATALOG.has(child.id)) continue;
        seen.add(child.id);
        const path = buildSupportDeepLinkPath(child.id);
        if (!path) continue;
        const fullUrl = `${SUPPORT_BASE_URL}${path}`;
        results.push({
          id: child.id,
          label: `${parent.label} -> ${child.label}`,
          groupLabel: group.category,
          parentId: parent.id,
          path,
          fullUrl,
          whatsappText: `Para ir direto em "${child.label}" no KÔMA (usando sua sessão), abra: ${fullUrl}`,
        });
      }
    }
  }

  return results;
}

export function parseDeepLinkGoParam(search: string): string | null {
  const syntaxValid = parseDeepLinkGoSyntax(search);
  return syntaxValid && isValidDeepLinkId(syntaxValid) ? syntaxValid : null;
}

export type DeepLinkDeniedReason = 'invalid' | 'role' | 'entitlement' | 'onboarding_blocked';

export interface DeepLinkResolution {
  allowed: boolean;
  id?: string;
  label?: string;
  target?: CashierNavigationTarget;
  requiresSetupMode?: boolean;
  reason?: DeepLinkDeniedReason;
}

export function resolveDeepLinkTarget(
  goId: string | null | undefined,
  ctx: {
    role?: string | null;
    entitlements?: SubscriptionEntitlements;
    isSetupMode?: boolean;
    isOnboardingPending?: boolean;
  },
): DeepLinkResolution {
  const entry = getDeepLinkCatalogEntry(goId);
  if (!entry) {
    return { allowed: false, reason: 'invalid' };
  }

  const normalizedRole = String(ctx.role || '').trim().toLowerCase();
  if (!CASHIER_DEEP_LINK_ROLES.has(normalizedRole)) {
    return { allowed: false, reason: 'role' };
  }
  const restrictedRoles = DEEP_LINK_ROLE_RESTRICTION[entry.id];
  if (restrictedRoles && !restrictedRoles.includes(normalizedRole)) {
    return { allowed: false, reason: 'role' };
  }

  if (ctx.isOnboardingPending || ctx.isSetupMode) {
    if (!isCashierSetupTargetAllowed(entry.target.tab, entry.target.subTab)) {
      return { allowed: false, reason: 'onboarding_blocked' };
    }
  }

  for (const feature of entry.requiredFeatures) {
    if (!operationalEntitlementEnabled(ctx.entitlements, feature)) {
      return { allowed: false, reason: 'entitlement' };
    }
  }
  if (entry.requiredAnyFeatures?.length) {
    const anyEnabled = entry.requiredAnyFeatures.some((feature) =>
      operationalEntitlementEnabled(ctx.entitlements, feature),
    );
    if (!anyEnabled) {
      return { allowed: false, reason: 'entitlement' };
    }
  }

  const normalizedTarget = normalizeCashierTargetForEntitlements(entry.target, ctx.entitlements);
  if (
    normalizedTarget.tab !== entry.target.tab
    || (normalizedTarget.subTab !== entry.target.subTab && entry.id !== 'vendas_cozinha')
  ) {
    return { allowed: false, reason: 'entitlement' };
  }

  return {
    allowed: true,
    id: entry.id,
    label: entry.label,
    target: normalizedTarget,
    requiresSetupMode: Boolean(ctx.isOnboardingPending),
  };
}

/**
 * Resolves the canonical navigation ID for the current tab/subTab state.
 * Shared by deep linking and CustomerSupportWidget contextual reporting.
 */
export function resolveCurrentCashierNavigationId(
  activeTab: string | null | undefined,
  activeSubTab: string | null | undefined,
): string | null {
  const state = normalizeCashierNavigationState(activeTab, activeSubTab);
  const parents = CASHIER_SIDEBAR_GROUPS.flatMap((group) => group.items);

  for (const parent of parents) {
    for (const child of parent.children ?? []) {
      if (!child.navigationHidden && isCashierNavigationActive(child.id, state.tab, state.subTab)) {
        return child.id;
      }
    }
  }
  for (const parent of parents) {
    for (const child of parent.children ?? []) {
      if (child.navigationHidden && isCashierNavigationActive(child.id, state.tab, state.subTab)) {
        return child.id;
      }
    }
  }
  for (const parent of parents) {
    if (isCashierNavigationActive(parent.id, state.tab, state.subTab)) {
      return parent.id;
    }
  }
  return null;
}

export const WHATSAPP_SUPPORT_DEEP_LINKS: ReadonlyArray<{
  id: string;
  label: string;
  path: string;
}> = [
  { id: 'online_entrega', label: 'Entrega do Cardápio Online' },
  { id: 'online_pagamentos', label: 'Pagamentos do Cardápio Online' },
  { id: 'online_pedidos', label: 'Horários e regras de pedido' },
  { id: 'online_perfil', label: 'Loja e aparência' },
  { id: 'online_divulgacao', label: 'Divulgação e QR Code' },
  { id: 'cardapio_produtos', label: 'Produtos do Cardápio' },
  { id: 'cardapio_complementos', label: 'Complementos e opcionais' },
  { id: 'cardapio_promocoes', label: 'Promoções e vitrine' },
  { id: 'config_impressao', label: 'Impressão' },
  { id: 'config_mesas', label: 'Mesas do salão' },
  { id: 'config_integracoes', label: 'Integrações (PagBank / Mercado Pago / WhatsApp)' },
  { id: 'caixa_turno_atual', label: 'Turno atual do Caixa' },
  { id: 'vendas_pedidos', label: 'Painel de pedidos' },
].map(({ id, label }) => {
  const path = buildSupportDeepLinkPath(id);
  if (!path) throw new Error(`Unknown official support destination: ${id}`);
  return { id, label, path };
});
