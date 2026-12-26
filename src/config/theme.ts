export type KomaTheme = 'dark' | 'light';

export type KomaTenantThemeApp = 'caixa' | 'garcom' | 'entregador' | 'smartpos';

export type KomaThemeScope =
  | { app: KomaTenantThemeApp; tenantId: number }
  | { app: 'super-admin' };

export interface KomaThemeChangedDetail {
  theme: KomaTheme;
  storageKey: string | null;
  scope: KomaThemeScope | null;
}

export interface ResolveThemeScopeOptions {
  pathname?: string;
  sessionStorage?: Pick<Storage, 'getItem'> | null;
  portalOverride?: 'caixa' | 'garcom';
  nowMs?: number;
}

/** Legacy global key retained only as a reference constant; never read or written by v2. */
export const KOMA_THEME_STORAGE_KEY = '@koma:theme';
export const KOMA_THEME_STORAGE_PREFIX_V2 = '@koma:theme:v2:';
export const KOMA_SUPER_ADMIN_THEME_STORAGE_KEY = '@koma:theme:v2:super-admin';
export const KOMA_THEME_CHANGED_EVENT = 'koma_theme_changed';
export const DEFAULT_KOMA_THEME: KomaTheme = 'dark';

const SUPPORT_SESSION_KEY = 'koma_support_session';
const COURIER_SESSION_TOKEN_KEY = 'koma_entregador_session_token';
const SMARTPOS_SESSION_KEY = 'koma_smartpos_session';
const ACTIVE_OPERATIONAL_PORTAL_KEY = 'koma_active_operational_portal';
const LOGGED_OUT_TAB_KEY = 'koma_operational_logged_out';

const TENANT_THEME_APPS = new Set<KomaTenantThemeApp>([
  'caixa',
  'garcom',
  'entregador',
  'smartpos',
]);

const memoryThemeStore = new Map<string, KomaTheme>();

export const isKomaTheme = (value: unknown): value is KomaTheme =>
  value === 'dark' || value === 'light';

const parsePositiveTenantId = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }
  return null;
};

const getSafeLocalStorage = (
  explicit?: Pick<Storage, 'getItem'> | Pick<Storage, 'setItem'> | null,
): Storage | Pick<Storage, 'getItem'> | Pick<Storage, 'setItem'> | null => {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== 'undefined') {
      return localStorage;
    }
  } catch {
    // localStorage can be blocked by browser privacy policy.
  }
  return null;
};

const getSafeSessionStorage = (
  explicit?: Pick<Storage, 'getItem'> | null,
): Pick<Storage, 'getItem'> | null => {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
    if (typeof sessionStorage !== 'undefined') {
      return sessionStorage;
    }
  } catch {
    // sessionStorage can be blocked by browser privacy policy.
  }
  return null;
};

const safeSessionGet = (
  storage: Pick<Storage, 'getItem'> | null,
  key: string,
): string | null => {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
};

const decodeBase64UrlJson = (segment: string): Record<string, unknown> | null => {
  try {
    const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    let decoded: string;
    if (typeof atob === 'function') {
      decoded = atob(padded);
    } else if (typeof Buffer !== 'undefined') {
      decoded = Buffer.from(padded, 'base64').toString('utf8');
    } else {
      return null;
    }
    const parsed: unknown = JSON.parse(decoded);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

const readJwtPayload = (token: string): Record<string, unknown> | null => {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2 || !parts[1]) return null;
  return decodeBase64UrlJson(parts[1]);
};

const isJwtExpired = (payload: Record<string, unknown> | null, nowMs: number): boolean => {
  if (!payload) return false;
  const expSeconds = Number(payload.exp);
  return Number.isFinite(expSeconds) && expSeconds > 0 && nowMs >= expSeconds * 1000;
};

const readOperatorScopeFromSession = (
  storage: Pick<Storage, 'getItem'> | null,
  portal: 'caixa' | 'garcom',
  nowMs: number,
): KomaThemeScope | null => {
  if (!storage) return null;
  if (safeSessionGet(storage, LOGGED_OUT_TAB_KEY)) return null;

  const raw = safeSessionGet(storage, `koma_operator_session_${portal}`);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as {
      token?: unknown;
      expiresAt?: unknown;
      user?: { id?: unknown; restaurante_id?: unknown };
    } | null;
    if (!parsed || typeof parsed.token !== 'string' || !parsed.token) return null;

    const aliasKey = portal === 'garcom' ? 'koma_waiter_token' : 'koma_caixa_token';
    const aliasToken = safeSessionGet(storage, aliasKey);
    if (aliasToken !== null && aliasToken !== parsed.token) return null;

    const jwtPayload = readJwtPayload(parsed.token);
    if (isJwtExpired(jwtPayload, nowMs)) return null;

    const expiresAt = Number(parsed.expiresAt);
    if (Number.isFinite(expiresAt) && expiresAt > 0 && nowMs >= expiresAt) return null;

    if (String(parsed.user?.id ?? '').startsWith('support:')) {
      return { app: 'super-admin' };
    }

    const tenantId = parsePositiveTenantId(parsed.user?.restaurante_id);
    if (!tenantId) return null;
    return { app: portal, tenantId };
  } catch {
    return null;
  }
};

export const resolveThemeStorageKey = (
  scope: KomaThemeScope | null | undefined,
): string | null => {
  if (!scope) return null;
  if (scope.app === 'super-admin') {
    return KOMA_SUPER_ADMIN_THEME_STORAGE_KEY;
  }
  if (!TENANT_THEME_APPS.has(scope.app)) return null;
  const tenantId = parsePositiveTenantId(scope.tenantId);
  if (!tenantId) return null;
  return `${KOMA_THEME_STORAGE_PREFIX_V2}${scope.app}:${tenantId}`;
};

export const resolveActiveOperationalThemeScope = (
  options?: ResolveThemeScopeOptions,
): KomaThemeScope | null => {
  const tabStorage = getSafeSessionStorage(options?.sessionStorage);
  const pathname = options?.pathname
    ?? (typeof window !== 'undefined' && window.location ? window.location.pathname : '');
  const nowMs = options?.nowMs ?? Date.now();

  if (pathname.startsWith('/super-admin') || Boolean(safeSessionGet(tabStorage, SUPPORT_SESSION_KEY))) {
    return { app: 'super-admin' };
  }

  if (pathname.startsWith('/entregador')) {
    const token = safeSessionGet(tabStorage, COURIER_SESSION_TOKEN_KEY);
    if (!token) return null;
    const payload = readJwtPayload(token);
    if (!payload || isJwtExpired(payload, nowMs)) return null;
    const tenantId = parsePositiveTenantId(payload.restaurante_id);
    return tenantId ? { app: 'entregador', tenantId } : null;
  }

  if (pathname.startsWith('/smartpos')) {
    const raw = safeSessionGet(tabStorage, SMARTPOS_SESSION_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as {
        token?: unknown;
        expiresAt?: unknown;
        user?: { restaurante_id?: unknown };
      } | null;
      if (!parsed || typeof parsed.token !== 'string' || !parsed.token) return null;
      const expiresAt = Number(parsed.expiresAt);
      if (Number.isFinite(expiresAt) && expiresAt > 0 && nowMs >= expiresAt) return null;
      const jwtPayload = readJwtPayload(parsed.token);
      if (isJwtExpired(jwtPayload, nowMs)) return null;
      const tenantId = parsePositiveTenantId(parsed.user?.restaurante_id);
      return tenantId ? { app: 'smartpos', tenantId } : null;
    } catch {
      return null;
    }
  }

  const portal = options?.portalOverride
    ?? (() => {
      const activePortal = safeSessionGet(tabStorage, ACTIVE_OPERATIONAL_PORTAL_KEY);
      return activePortal === 'caixa' || activePortal === 'garcom' ? activePortal : null;
    })();

  if (!portal) return null;
  return readOperatorScopeFromSession(tabStorage, portal, nowMs);
};

export const readScopedKomaTheme = (
  scope: KomaThemeScope | null | undefined,
  storage?: Pick<Storage, 'getItem'> | null,
): KomaTheme => {
  const storageKey = resolveThemeStorageKey(scope);
  if (!storageKey) return DEFAULT_KOMA_THEME;

  const targetStorage = getSafeLocalStorage(storage) as Pick<Storage, 'getItem'> | null;
  if (targetStorage) {
    try {
      const stored = targetStorage.getItem(storageKey);
      return isKomaTheme(stored) ? stored : DEFAULT_KOMA_THEME;
    } catch {
      // Fall through to in-memory fallback when storage access throws.
    }
  }

  const fallback = memoryThemeStore.get(storageKey);
  return isKomaTheme(fallback) ? fallback : DEFAULT_KOMA_THEME;
};

export const applyKomaTheme = (
  theme: KomaTheme,
  root?: HTMLElement | null,
): KomaTheme => {
  const target = root === undefined
    ? (typeof document !== 'undefined' ? document.documentElement : null)
    : root;
  try {
    target?.setAttribute('data-koma-theme', theme);
  } catch {
    // Ignore DOM errors in headless/restricted environments.
  }
  return theme;
};

const dispatchThemeChangedEvent = (detail: KomaThemeChangedDetail): void => {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    if (typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent<KomaThemeChangedDetail>(KOMA_THEME_CHANGED_EVENT, { detail }));
      return;
    }
    const fallbackEvent = new Event(KOMA_THEME_CHANGED_EVENT) as Event & { detail?: KomaThemeChangedDetail };
    fallbackEvent.detail = detail;
    window.dispatchEvent(fallbackEvent);
  } catch {
    // Ignore dispatch failures in restricted runtimes.
  }
};

export const persistScopedKomaTheme = (
  scope: KomaThemeScope | null | undefined,
  theme: KomaTheme,
  storage?: Pick<Storage, 'setItem'> | null,
): KomaTheme => {
  const storageKey = resolveThemeStorageKey(scope);
  if (storageKey) {
    memoryThemeStore.set(storageKey, theme);
    const targetStorage = getSafeLocalStorage(storage) as Pick<Storage, 'setItem'> | null;
    if (targetStorage) {
      try {
        targetStorage.setItem(storageKey, theme);
      } catch {
        // Keep in-memory fallback for this tab when localStorage is blocked.
      }
    }
  }

  applyKomaTheme(theme);
  dispatchThemeChangedEvent({
    theme,
    storageKey,
    scope: storageKey ? (scope ?? null) : null,
  });
  return theme;
};

export const resetKomaThemeToNeutral = (
  root?: HTMLElement | null,
): KomaTheme => {
  applyKomaTheme(DEFAULT_KOMA_THEME, root);
  dispatchThemeChangedEvent({
    theme: DEFAULT_KOMA_THEME,
    storageKey: null,
    scope: null,
  });
  return DEFAULT_KOMA_THEME;
};

export const syncScopedKomaTheme = (
  scope: KomaThemeScope | null | undefined,
  storage?: Pick<Storage, 'getItem'> | null,
  root?: HTMLElement | null,
): KomaTheme => {
  const storageKey = resolveThemeStorageKey(scope);
  const theme = storageKey ? readScopedKomaTheme(scope, storage) : DEFAULT_KOMA_THEME;
  applyKomaTheme(theme, root);
  dispatchThemeChangedEvent({
    theme,
    storageKey,
    scope: storageKey ? (scope ?? null) : null,
  });
  return theme;
};

export const initializeKomaTheme = (
  scope?: KomaThemeScope | null,
  storage?: Pick<Storage, 'getItem'> | null,
  root?: HTMLElement | null,
): KomaTheme => {
  const resolvedScope = scope === undefined ? resolveActiveOperationalThemeScope() : scope;
  return applyKomaTheme(readScopedKomaTheme(resolvedScope, storage), root);
};

export const readKomaTheme = (
  storage?: Pick<Storage, 'getItem'> | null,
): KomaTheme => readScopedKomaTheme(resolveActiveOperationalThemeScope(), storage);

export const persistKomaTheme = (
  theme: KomaTheme,
  storage?: Pick<Storage, 'setItem'> | null,
): KomaTheme => persistScopedKomaTheme(resolveActiveOperationalThemeScope(), theme, storage);

export const isMatchingThemeStorageEvent = (
  event: Pick<StorageEvent, 'key'>,
  activeStorageKey: string | null,
): boolean => activeStorageKey !== null && event.key === activeStorageKey;

export const isMatchingThemeChangedEvent = (
  event: Event,
  activeStorageKey: string | null,
): boolean => {
  if (activeStorageKey === null) return false;
  const detail = (event as CustomEvent<Partial<KomaThemeChangedDetail> | undefined>).detail;
  return detail?.storageKey === activeStorageKey;
};

export const clearMemoryKomaThemeStore = (): void => {
  memoryThemeStore.clear();
};

export const nextKomaTheme = (theme: KomaTheme): KomaTheme =>
  theme === 'dark' ? 'light' : 'dark';
