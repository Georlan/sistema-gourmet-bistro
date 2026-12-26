import { buildTenantScopedStorageKey } from '../../../utils/tenantStorageScope';

export const ADVISORY_SNOOZE_MS = 24 * 60 * 60 * 1000;
export const ADVISORY_IDS = ['estoque_minimo', 'contas_pagar', 'contas_receber'] as const;

export function advisorySnoozeStorageKey(id: string, tenantId?: number | null): string | null {
  return buildTenantScopedStorageKey(`koma_hoje_advisory_snooze_until_${id}`, tenantId);
}

export function isAdvisorySnoozed(id: string, tenantId?: number | null, nowMs = Date.now()): boolean {
  const scopedKey = advisorySnoozeStorageKey(id, tenantId);
  if (!scopedKey || typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(scopedKey);
    if (!raw) return false;
    const until = Number(raw);
    return Number.isFinite(until) && until > nowMs;
  } catch {
    return false;
  }
}

export function snoozeAdvisory(id: string, tenantId?: number | null, nowMs = Date.now()): void {
  const scopedKey = advisorySnoozeStorageKey(id, tenantId);
  if (!scopedKey || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(scopedKey, String(nowMs + ADVISORY_SNOOZE_MS));
  } catch {
    // ignore
  }
}

export function readDismissedAdvisories(tenantId?: number | null): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const id of ADVISORY_IDS) {
    if (isAdvisorySnoozed(id, tenantId)) map[id] = true;
  }
  return map;
}
