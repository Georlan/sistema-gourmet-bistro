import { getOperatorSession } from './authSession';

export function normalizeTenantId(value: unknown): number | null {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

export function resolveActiveTenantId(explicitTenantId?: number | null): number | null {
  const explicit = normalizeTenantId(explicitTenantId);
  if (explicit !== null) return explicit;
  const session = getOperatorSession('caixa') ?? getOperatorSession();
  return normalizeTenantId(session?.user?.restaurante_id);
}

/**
 * Returns a tenant-scoped storage key (`<baseKey>:tenant:<id>`), or `null`
 * when no authenticated tenant scope is known so callers never fall back to a
 * shared cross-tenant global key.
 */
export function buildTenantScopedStorageKey(
  baseKey: string,
  explicitTenantId?: number | null,
): string | null {
  const tenantId = resolveActiveTenantId(explicitTenantId);
  if (tenantId === null) return null;
  return `${baseKey}:tenant:${tenantId}`;
}

export function clearScopedStoragePrefixes(
  storage: Storage | null,
  prefixes: readonly string[],
  tenantId?: number | null,
): void {
  if (!storage) return;
  const normalizedTenant = normalizeTenantId(tenantId);
  for (const prefix of prefixes) {
    try {
      if (storage.getItem(prefix) !== null) storage.removeItem(prefix);
    } catch {
      /* Storage may be blocked. */
    }
    if (normalizedTenant !== null) {
      const scoped = `${prefix}:tenant:${normalizedTenant}`;
      try {
        if (storage.getItem(scoped) !== null) storage.removeItem(scoped);
      } catch {
        /* Storage may be blocked. */
      }
    }
  }
  try {
    if (typeof storage.length !== 'number' || typeof storage.key !== 'function') return;
    for (let i = storage.length - 1; i >= 0; i -= 1) {
      const key = storage.key(i);
      if (!key) continue;
      if (prefixes.some((prefix) => key === prefix || key.startsWith(`${prefix}:`))) {
        storage.removeItem(key);
      }
    }
  } catch {
    /* Storage enumeration may be blocked. */
  }
}
