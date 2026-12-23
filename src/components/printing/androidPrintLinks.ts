import { ANDROID_PRINT_PACKAGE } from './androidPrintRelease';

export const ANDROID_PRINT_HANDOFF_PATH = '/conectar-impressora';
export const PRINT_SETTINGS_PATH = '/?go=config_impressao';

export function isAndroidPrintClient(browser?: Pick<Navigator, 'userAgent'> & { userAgentData?: { platform?: string } }): boolean {
  return Boolean(browser && (browser.userAgentData?.platform === 'Android' || /Android/i.test(browser.userAgent)));
}

export function androidPrintIntent(origin: string, action: 'pair' | 'start', query?: URLSearchParams): string {
  const fallback = new URL(ANDROID_PRINT_HANDOFF_PATH, origin).href;
  return `intent://${action}${query ? '?' + query.toString() : ''}#Intent;scheme=koma-print;package=${ANDROID_PRINT_PACKAGE};S.browser_fallback_url=${encodeURIComponent(fallback)};end`;
}

export function androidPrintResumeIntent(origin: string, tenant: number): string {
  return androidPrintIntent(origin, 'start', new URLSearchParams({ tenant: String(tenant) }));
}

export function androidPrintHandoff(origin: string, tenant: number, code: string): string {
  const url = new URL(ANDROID_PRINT_HANDOFF_PATH, origin);
  // A fragment is not transmitted to the page server. Never include the
  // grant in the query, install fallback, persistent storage or analytics.
  url.hash = new URLSearchParams({ tenant: String(tenant), code }).toString();
  return url.href;
}

export function readAndroidPrintHandoff(hash: string, backend: string): URLSearchParams | null {
  if (!hash || hash.length > 4600) return null;
  const data = new URLSearchParams(hash.slice(1));
  const tenant = data.get('tenant') ?? '';
  const code = data.get('code') ?? '';
  if (!/^[1-9]\d{0,9}$/.test(tenant) || code.length < 40 || code.length > 1500) return null;
  // The API is deployment configuration, never authority supplied by the QR.
  return new URLSearchParams({ backend, tenant, code });
}
