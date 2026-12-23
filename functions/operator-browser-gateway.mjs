// First-party transport for the allowlisted operator-browser pilot.
const PATHS = new Map([
  ['/api/operator-browser/login', '/api/operator-browser/login'],
  ['/api/operator-browser/resume', '/api/operator-browser/resume'],
  ['/api/operator-browser/forget', '/api/operator-browser/forget'],
]);
const cookieName = '__Host-koma-operator-browser';
const limit = 8192;

function unavailable(status) {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * @param {Request} request
 * @param {{enabled?: boolean, appOrigin?: string, apiOrigin?: string, edgeKey?: string, upstream?: typeof fetch}} options
 */
export async function forwardOperatorBrowser(request, { enabled, appOrigin, apiOrigin, edgeKey, upstream = fetch } = {}) {
  const url = new URL(request.url);
  const path = PATHS.get(url.pathname);
  if (!enabled || !path || !edgeKey || url.origin !== appOrigin || url.search) return unavailable(404);
  if (request.method !== 'POST' || request.headers.get('origin') !== appOrigin) return unavailable(403);
  const isForget = path.endsWith('/forget');
  if (!isForget && !/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) return unavailable(415);
  const input = isForget ? null : request.body?.getReader();
  const chunks = [];
  let size = 0;
  try {
    if (input) {
      while (true) {
        const { value, done } = await input.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) return unavailable(413);
        chunks.push(value);
      }
    }
  } catch {
    return unavailable(400);
  } finally {
    if (input && size > limit) await input.cancel().catch(() => {});
    input?.releaseLock();
  }
  const headers = new Headers({ origin: appOrigin, 'X-Koma-Operator-Edge': edgeKey });
  const connectingIp = request.headers.get('cf-connecting-ip') || '';
  if (/^[0-9A-Fa-f:.]{2,45}$/.test(connectingIp)) headers.set('X-Koma-Operator-Client-IP', connectingIp);
  if (!isForget) headers.set('Content-Type', 'application/json');
  const selected = (request.headers.get('cookie') || '').split(';')
    .map(v => v.trim()).filter(v => v.startsWith(cookieName + '='));
  if (selected.length === 1 && /^[a-zA-Z0-9_-]{43}$/.test(selected[0].slice(cookieName.length + 1))) headers.set('Cookie', selected[0]);
  try {
    const result = await upstream(new URL(path, apiOrigin), {
      method: 'POST', headers, body: isForget ? null : new Blob(chunks),
      // Workers only support follow/manual. Never follow a redirect with the
      // edge credential or the browser cookie; the response guard rejects 3xx.
      redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(3000),
    });
    if (result.status < 200 || (result.status >= 300 && result.status < 400)) return unavailable(502);
    const responseHeaders = new Headers({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    if (result.headers.get('content-type')?.includes('application/json')) responseHeaders.set('Content-Type', 'application/json');
    const setCookies = result.headers.getSetCookie?.() || (result.headers.get('Set-Cookie') ? [result.headers.get('Set-Cookie')] : []);
    for (const cookie of setCookies) {
      if (cookie.startsWith(cookieName + '=') && /;\s*HttpOnly(?:;|$)/i.test(cookie)
          && /;\s*Secure(?:;|$)/i.test(cookie) && !/;\s*Domain=/i.test(cookie)
          && /;\s*Path=\/(?:;|$)/i.test(cookie) && /;\s*SameSite=Lax(?:;|$)/i.test(cookie)) responseHeaders.append('Set-Cookie', cookie);
    }
    if (result.status === 204) return new Response(null, { status: 204, headers: responseHeaders });
    if (!responseHeaders.has('Content-Type')) return unavailable(502);
    return new Response(result.body, { status: result.status, headers: responseHeaders });
  } catch {
    return unavailable(502);
  }
}
