import { isEnrolledOperatorBrowser } from './operatorBrowserPilotEnrollment';
import { isOperationalAppHost, KOMA_OPERATOR_QA_HOST } from '../domain/komaHost';

// Keep every ordinary production profile on the existing login. The enrollment
// link only flips a non-secret, same-browser UI marker; the server authorizes
// tenant and role and still requires explicit trust on the first login.
function allowPilotThisBrowser() {
  if (KOMA_OPERATOR_QA_HOST && window.location.hostname === KOMA_OPERATOR_QA_HOST) return true;
  try { return isEnrolledOperatorBrowser('', window.localStorage); }
  catch { return false; }
}
const browserRolloutEnabled = import.meta.env.VITE_KOMA_BROWSER_SESSION_ROLLOUT === 'all';
export const operatorBrowserSessionEnabled = Boolean((browserRolloutEnabled || import.meta.env.VITE_KOMA_BROWSER_SESSION_PILOT === '1')
  && typeof window !== 'undefined' && isOperationalAppHost()
  && !window.matchMedia('(display-mode: standalone)').matches
  && !(navigator as Navigator & { standalone?: boolean }).standalone
  && (browserRolloutEnabled || allowPilotThisBrowser()));

const FORGET_PENDING = '@koma:operator-browser-forget-pending';

export async function operatorBrowserSessionResume(): Promise<unknown> {
  try {
    if (localStorage.getItem(FORGET_PENDING)) {
      if (!await operatorBrowserSessionForget()) return null;
    }
  } catch { return null; }
  const response = await fetch('/api/operator-browser/resume', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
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
