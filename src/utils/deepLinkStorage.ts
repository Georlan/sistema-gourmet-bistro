export const PENDING_DEEP_LINK_KEY = 'koma_pending_go';
export const KOMA_NAVIGATE_GO_EVENT = 'koma:navigate-go';

const DEEP_LINK_ID_PATTERN = /^[a-z0-9_]{2,48}$/;

/**
 * Validates only the safe identifier syntax without importing UI icons or heavy modules.
 * Semantic authorization (whitelist, role, entitlements, onboarding) lives in cashierDeepLink.ts.
 */
export function isValidDeepLinkSyntax(value: string | null | undefined): value is string {
  return typeof value === 'string' && DEEP_LINK_ID_PATTERN.test(value.trim());
}

export function parseDeepLinkGoSyntax(search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('go');
    if (!raw) return null;
    const normalized = raw.trim().toLowerCase();
    return isValidDeepLinkSyntax(normalized) ? normalized : null;
  } catch {
    return null;
  }
}

export function hasDeepLinkGoParam(search: string): boolean {
  try {
    return new URLSearchParams(search).has('go');
  } catch {
    return false;
  }
}

// An explicit URL wins, even if invalid: never revive an older tab intent
// when the operator opened a different link.
export function isContextualSupportPath(pathname: string): boolean {
  return pathname === '/ir' || pathname.startsWith('/ir/');
}

export function parseSupportPath(pathname: string): string | null {
  return /^\/ir\/([a-z0-9_]{2,48})\/?$/.exec(pathname)?.[1] ?? null;
}

export function hasRequestedDeepLink(search: string, pathname = ''): boolean {
  return isContextualSupportPath(pathname) || hasDeepLinkGoParam(search);
}

export function readRequestedDeepLink(search: string, pathname = ''): string | null {
  if (isContextualSupportPath(pathname)) return parseSupportPath(pathname);
  return hasDeepLinkGoParam(search) ? parseDeepLinkGoSyntax(search) : peekPendingDeepLink();
}

/** Preserve only a contextual ID when the auth boundary sends the tab to login. */
export function operationalReauthenticationPath(search: string, pathname = ''): string {
  const pathId = parseSupportPath(pathname);
  if (pathId) return `/ir/${pathId}`;
  const params = new URLSearchParams({ view: 'caixa' });
  const go = readRequestedDeepLink(search, pathname);
  if (go) params.set('go', go);
  return `/?${params}`;
}

export function capturePendingDeepLink(search: string, pathname = ''): string | null {
  if (!hasRequestedDeepLink(search, pathname)) return peekPendingDeepLink();
  const parsed = readRequestedDeepLink(search, pathname);
  try {
    if (typeof sessionStorage === 'undefined') return parsed;
    if (parsed) {
      sessionStorage.setItem(PENDING_DEEP_LINK_KEY, parsed);
      return parsed;
    }
    sessionStorage.removeItem(PENDING_DEEP_LINK_KEY);
    return null;
  } catch {
    return parsed;
  }
}

export function peekPendingDeepLink(): string | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(PENDING_DEEP_LINK_KEY);
    const normalized = raw?.trim().toLowerCase() || '';
    return isValidDeepLinkSyntax(normalized) ? normalized : null;
  } catch {
    return null;
  }
}

export function consumePendingDeepLink(): string | null {
  const current = peekPendingDeepLink();
  clearPendingDeepLink();
  return current;
}

export function clearPendingDeepLink(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(PENDING_DEEP_LINK_KEY);
    }
  } catch {
    // Storage may be blocked in restricted browser contexts.
  }
}

export function stripGoParamFromUrl(): void {
  if (typeof window === 'undefined' || !window.location) return;
  try {
    const url = new URL(window.location.href);
    if (!hasRequestedDeepLink(url.search, url.pathname)) return;
    if (isContextualSupportPath(url.pathname)) url.pathname = '/';
    url.searchParams.delete('go');
    const nextSearch = url.searchParams.toString();
    const nextUrl = `${url.pathname}${nextSearch ? `?${nextSearch}` : ''}${url.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
  } catch {
    // Ignore invalid URL states.
  }
}
