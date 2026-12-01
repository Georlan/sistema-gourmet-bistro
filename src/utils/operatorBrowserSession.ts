import { isOperationalAppHost } from '../domain/komaHost';

// First-party session is disabled in builds without the pilot flag.
export const operatorBrowserSessionEnabled = Boolean(import.meta.env.VITE_KOMA_BROWSER_SESSION_PILOT === '1'
  && typeof window !== 'undefined' && isOperationalAppHost()
  && !window.matchMedia('(display-mode: standalone)').matches
  && !(navigator as Navigator & { standalone?: boolean }).standalone);

const FORGET_PENDING = '@koma:operator-browser-forget-pending';

export async function operatorBrowserSessionResume(choice?: string): Promise<unknown> {
  try {
    if (localStorage.getItem(FORGET_PENDING)) {
      if (!await operatorBrowserSessionForget()) return null;
    }
  } catch { return null; }
  const response = await fetch('/api/operator-browser/resume', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(choice === undefined ? {} : { choice }),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) return null;
  return response.json();
}

export async function operatorBrowserSessionForget(): Promise<boolean> {
  try {
    localStorage.setItem(FORGET_PENDING, '1');
  } catch { /* Still attempt server revocation when storage is blocked. */ }
  try {
    const response = await fetch('/api/operator-browser/forget', {
      method: 'POST', credentials: 'same-origin', signal: AbortSignal.timeout(3000),
    });
    if (response.ok) {
      try { localStorage.removeItem(FORGET_PENDING); } catch { /* No marker to remove. */ }
    }
    return response.ok;
  } catch {
    return false;
  }
}
