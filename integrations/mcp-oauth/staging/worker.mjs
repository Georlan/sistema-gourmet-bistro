import { grantProperties, renewalLifetime } from './lifetime.mjs';
import { clientAllowed } from './clients.mjs';
import { DurableStore } from './durable-store.mjs';
import { dispatchOAuthAuthority } from './authority.mjs';
import { operatorAllowed, operatorProfile, operatorsConfigured } from './operators.mjs';
import { exportSnapshotFromDurableStore, importSnapshotIntoDurableStore, reconcileKvSnapshot, verifyParity } from './migration.mjs';
import { AuthorizationError, OAuthError, OAuthAuthorizationServer, KOMA_AUTHENTICATED_REFRESH_PATCH } from '@cloudflare/workers-oauth-provider';
import { introspect } from '../introspect.mjs';
import { githubAccount, startGitHub } from './github.mjs';

if (KOMA_AUTHENTICATED_REFRESH_PATCH !== 1) throw new Error('Missing authenticated refresh hook');
const scope = 'mcp:ops:read';
const escape = (value) => String(value).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const encoder = new TextEncoder();

function error(status, headers = {}) {
  const result = new Headers(headers);
  result.set('Cache-Control', 'no-store');
  return new Response(null, { status, headers: result });
}

function safeOriginHost(rawUri) {
  try { return new URL(String(rawUri || '')).host; }
  catch { return null; }
}

function authorizeErrorPage(req, status, code, title, detail, headers = {}) {
  const out = new Headers(headers);
  out.set('Cache-Control', 'no-store');
  out.set('Referrer-Policy', 'no-referrer');
  const accept = (req?.headers?.get('Accept') || '').toLowerCase();
  if (accept.includes('application/json') && !accept.includes('text/html')) {
    return Response.json({ error: code, title, detail }, { status, headers: out });
  }
  out.set('Content-Type', 'text/html; charset=utf-8');
  return new Response(`<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<title>${escape(title)} — KÔMA OAuth</title>
<body style="font-family:system-ui,sans-serif;max-width:600px;margin:48px auto;padding:0 16px;color:#111827">
<h1 style="font-size:20px;margin-bottom:8px">${escape(title)}</h1>
<p style="font-size:14px;line-height:1.5;color:#374151">${escape(detail)}</p>
<p style="font-size:12px;color:#6b7280;margin-top:16px">Código diagnóstico: <code>${escape(code)}</code> (HTTP ${status})</p>
</body></html>`, { status, headers: out });
}

function logAuthorizeRejection(req, status, reason, extra = {}) {
  const url = new URL(req.url);
  console.info(JSON.stringify({
    event: 'oauth_authorize_rejected',
    status,
    reason,
    method: req.method,
    path: url.pathname,
    has_client_id: url.searchParams.has('client_id'),
    has_redirect_uri: url.searchParams.has('redirect_uri'),
    has_resource: url.searchParams.has('resource'),
    has_scope: url.searchParams.has('scope'),
    has_code_challenge: url.searchParams.has('code_challenge'),
    code_challenge_method: url.searchParams.get('code_challenge_method') || null,
    redirect_host: safeOriginHost(url.searchParams.get('redirect_uri')),
    has_cookie: Boolean(req.headers.get('Cookie')),
    ...extra,
  }));
}

function rateLimited(retryAfter = 5) {
  return Response.json(
    { error: 'rate_limit_exceeded' },
    { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(retryAfter) } },
  );
}

const rateBuckets = new Map();
function checkRateLimit(request, env, path) {
  const configured = Number(env.OAUTH_RATE_LIMIT_MAX ?? 120);
  if (!Number.isSafeInteger(configured) || configured <= 0) return null;
  const max = path === '/introspect' ? Math.max(configured * 4, 600) : configured;
  const now = Date.now();
  const windowMs = 60_000;
  const caller = request.headers.get('CF-Connecting-IP') || 'local';
  const bucketKey = `${path}:${caller}`;
  let bucket = rateBuckets.get(bucketKey);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + windowMs };
    if (rateBuckets.size > 512) rateBuckets.clear();
    rateBuckets.set(bucketKey, bucket);
  }
  bucket.count++;
  if (bucket.count > max) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    return rateLimited(retryAfter);
  }
  return null;
}

async function authorize(req, env, oauth) {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    const clientId = url.searchParams.get('client_id');
    const redirectParam = url.searchParams.get('redirect_uri');
    const responseType = url.searchParams.get('response_type');
    if (!clientId && !redirectParam && !responseType) {
      logAuthorizeRejection(req, 400, 'missing_parameters');
      return authorizeErrorPage(
        req,
        400,
        'missing_parameters',
        'Fluxo OAuth deve ser iniciado pelo conector',
        'Esta rota /authorize não pode ser aberta diretamente sem parâmetros OAuth 2.1 (client_id, response_type, redirect_uri, code_challenge e resource). Volte ao conector (ChatGPT/Dot/CLI) e inicie a conexão por lá.',
      );
    }
    if (!clientId || !redirectParam || !responseType) {
      logAuthorizeRejection(req, 400, 'incomplete_oauth_request');
      return authorizeErrorPage(
        req,
        400,
        'incomplete_oauth_request',
        'Parâmetros OAuth incompletos',
        'A requisição de autorização chegou sem client_id, response_type ou redirect_uri.',
      );
    }
    if (!clientAllowed(env, clientId)) {
      logAuthorizeRejection(req, 403, 'unauthorized_client');
      return authorizeErrorPage(
        req,
        403,
        'unauthorized_client',
        'Cliente OAuth não autorizado',
        'O identificador do cliente não está na lista de clientes autorizados do KÔMA MCP.',
      );
    }
    const auth = await oauth.parseAuthRequest(req);
    if (!clientAllowed(env, auth.clientId, auth.redirectUri)) {
      logAuthorizeRejection(req, 403, 'invalid_redirect_uri');
      return authorizeErrorPage(
        req,
        403,
        'invalid_redirect_uri',
        'Redirect URI não autorizado',
        'A URL de retorno informada não corresponde às URIs registradas para este cliente.',
      );
    }
    if (auth.resource !== env.RESOURCE || url.searchParams.get('resource') !== env.RESOURCE) {
      logAuthorizeRejection(req, 403, 'invalid_resource');
      return authorizeErrorPage(
        req,
        403,
        'invalid_resource',
        'Recurso MCP inválido',
        'O parâmetro resource não corresponde ao endpoint protegido configurado para o KÔMA MCP.',
      );
    }
    if (auth.scope.length !== 1 || auth.scope[0] !== scope) {
      logAuthorizeRejection(req, 403, 'invalid_scope');
      return authorizeErrorPage(
        req,
        403,
        'invalid_scope',
        'Escopo OAuth inválido',
        'Somente o escopo de leitura mcp:ops:read é suportado.',
      );
    }
    if (auth.codeChallengeMethod !== 'S256' || !auth.codeChallenge) {
      logAuthorizeRejection(req, 403, 'invalid_pkce');
      return authorizeErrorPage(
        req,
        403,
        'invalid_pkce',
        'PKCE S256 obrigatório',
        'O cliente não apresentou code_challenge válido com método S256.',
      );
    }
    const { handle, headers } = await oauth.beginConsent(auth);
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Referrer-Policy', 'no-referrer');
    return new Response(`<!doctype html><html lang="pt-BR"><meta charset="utf-8">
<title>Autorizar KÔMA Engenharia</title><h1>Autorizar leitura operacional do KÔMA neste agente?</h1>
<p>Saúde, implantação e catálogo, sem escrita. Permissão: mcp:ops:read. Destino: ${escape(new URL(auth.redirectUri).host)}.</p>
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${escape(handle)}">
<button name="decision" value="approve">Continuar com GitHub</button>
<button name="decision" value="deny">Cancelar</button></form></html>`, { headers });
  }
  if (req.method !== 'POST') return error(405, { Allow: 'GET, POST' });
  const form = await req.formData();
  const handle = String(form.get('handle') || '');
  if (!handle) {
    logAuthorizeRejection(req, 400, 'missing_consent_handle');
    return authorizeErrorPage(
      req,
      400,
      'missing_consent_handle',
      'Sessão de consentimento ausente',
      'O formulário de autorização foi enviado sem o identificador de consentimento ou os cookies de sessão estão bloqueados neste navegador.',
    );
  }
  if (form.get('decision') !== 'approve') {
    const denied = await oauth.denyConsent(req, handle);
    return new Response(null, { status: 303, headers: denied.headers });
  }
  return startGitHub(env, oauth, await oauth.approveConsent(req, handle));
}

async function handleMigrationAdmin(req, env, store) {
  if (!env.MIGRATION_SECRET) return error(404);
  if (req.method !== 'POST') return error(405, { Allow: 'POST' });
  const authorization = req.headers.get('Authorization') || '';
  const digest = value => crypto.subtle.digest('SHA-256', encoder.encode(value));
  if (!crypto.subtle.timingSafeEqual(await digest(authorization), await digest('Bearer ' + env.MIGRATION_SECRET))) {
    return error(401);
  }
  const payload = await req.json();
  const action = String(payload?.action || '');
  const nowSec = Math.floor(Date.now() / 1000);
  if (action === 'status') {
    const maintenance = typeof store.getMaintenanceMode === 'function'
      ? await store.getMaintenanceMode()
      : { enabled: false, reason: null, updatedAt: null };
    const exported = await exportSnapshotFromDurableStore(store, nowSec);
    return Response.json({ ok: true, maintenance, manifest: exported.manifest }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (action === 'freeze') {
    const maintenance = typeof store.setMaintenanceMode === 'function'
      ? await store.setMaintenanceMode(true, payload?.reason || 'kv_to_do_cutover')
      : { enabled: true, reason: 'kv_to_do_cutover' };
    return Response.json({ ok: true, maintenance }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (action === 'unfreeze') {
    const maintenance = typeof store.setMaintenanceMode === 'function'
      ? await store.setMaintenanceMode(false, null)
      : { enabled: false, reason: null };
    return Response.json({ ok: true, maintenance }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (action === 'export-manifest') {
    const exported = await exportSnapshotFromDurableStore(store, nowSec);
    return Response.json({ ok: true, manifest: exported.manifest }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (action === 'export-snapshot') {
    const exported = await exportSnapshotFromDurableStore(store, nowSec);
    return Response.json({ ok: true, ...exported }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (action === 'import-entries') {
    const imported = await importSnapshotIntoDurableStore(store, payload?.entries, nowSec);
    return Response.json({ ok: true, ...imported }, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (action === 'verify-manifest') {
    const current = await exportSnapshotFromDurableStore(store, nowSec);
    const parity = await verifyParity(Array.isArray(payload?.entries) ? payload.entries : [], current.entries, nowSec);
    return Response.json({
      ok: parity.ok,
      current: parity.targetManifest,
      expected: parity.sourceManifest,
      dropped: parity.dropped,
    }, { headers: { 'Cache-Control': 'no-store' } });
  }
  return Response.json({ error: 'invalid_action' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
}

export const issuer = {
  async fetch(req, env, ctx) {
    if (![env.ISSUER, env.RESOURCE, (env.MCP_CLIENTS_JSON || env.MCP_CLIENT_ID), (env.MCP_CLIENTS_JSON || env.MCP_REDIRECT_URI), env.GITHUB_CLIENT_ID,
          env.GITHUB_CLIENT_SECRET, operatorsConfigured(env), env.INTROSPECTION_SECRET, env.OAUTH_KV].every(Boolean)) return error(503);
    const url = new URL(req.url);
    if (url.origin !== env.ISSUER) return error(404);
    const server = new OAuthAuthorizationServer({
      issuer: env.ISSUER, resources: [env.RESOURCE], scopesSupported: [scope],
      authorizeEndpoint: '/authorize', tokenEndpoint: '/token', accessTokenTTL: 600,
      refreshTokenTTL: 3600, clientIdMetadataDocumentEnabled: true,
      // Re-check the configured authority on every exchange, including refresh.
      // A valid grant never requires another upstream login until expiry/revocation.
      tokenExchangeCallback: (grant) => {
        if (!clientAllowed(env, grant.clientId) || !operatorAllowed(env, grant.userId, grant.scope) ||
            grant.resource !== env.RESOURCE || grant.scope.length !== 1 || grant.scope[0] !== scope ||
            (grant.props?.redirectUri && !clientAllowed(env, grant.clientId, grant.props.redirectUri))) {
          throw new OAuthError('invalid_grant', { description: 'Authorization no longer valid' });
        }
        const renewal = renewalLifetime(env, grant.props);
        if (renewal === null) throw new OAuthError('invalid_grant', { description: 'Authorization expired' });
        return renewal;
      },
      authenticatedRefreshCallback: env.AUTHENTICATED_REFRESH
        ? (body, client, _env, rotate) => env.AUTHENTICATED_REFRESH(body, client, rotate,
          token => server.validateToken(env.RESOURCE, token, env))
        : undefined,
      onError: ({ code, internal }) => console.info(JSON.stringify({
        event: 'oauth_error', code, category: internal?.category, reason: internal?.reason,
      })),
    });
    const oauth = server.getOAuthApi(env);
    try {
      if (url.pathname === '/introspect') {
        return await introspect(
          req,
          env,
          server,
          grant => operatorAllowed(env, grant.userId, grant.scope) && clientAllowed(env, grant.clientId, grant.props?.redirectUri),
          grant => {
            const profile = operatorProfile(env, grant.userId);
            return profile ? { role: profile.role, allowed_tenants: profile.allowedTenants } : {};
          },
        );
      }
      if (url.pathname === '/authorize') return await authorize(req, env, oauth);
      if (url.pathname === '/github/callback') {
        if (req.method !== 'GET') return error(405, { Allow: 'GET' });
        const { request, data, headers } = await oauth.finishUpstream(req);
        const code = url.searchParams.get('code');
        if (!code || url.searchParams.has('error')) {
          logAuthorizeRejection(req, 403, 'upstream_callback_error', { has_upstream_error: url.searchParams.has('error') });
          return authorizeErrorPage(
            req,
            403,
            'upstream_callback_error',
            'Retorno do GitHub recusado ou cancelado',
            'O login com o GitHub foi cancelado ou retornou sem código de autorização válido.',
            headers,
          );
        }
        const subject = await githubAccount(env, code, data.verifier);
        if (!subject || !clientAllowed(env, request.clientId, request.redirectUri) ||
            request.resource !== env.RESOURCE) {
          logAuthorizeRejection(req, 403, 'operator_or_binding_denied');
          return authorizeErrorPage(
            req,
            403,
            'operator_or_binding_denied',
            'Operador não autorizado',
            'A conta autenticada no GitHub não está habilitada para este servidor MCP do KÔMA.',
            headers,
          );
        }
        const grant = await oauth.completeAuthorization({
          request, userId: subject, scope: [scope], metadata: {}, props: grantProperties(env, request.redirectUri),
        });
        headers.set('Location', grant.redirectTo);
        return new Response(null, { status: 303, headers });
      }
      return await server.fetch(req, env, ctx);
    } catch (err) {
      if (err instanceof AuthorizationError) {
        logAuthorizeRejection(req, 400, 'oauth_authorization_error', {
          provider_code: err.code || 'invalid_request',
          has_redirect_to: Boolean(err.redirectTo),
        });
        return authorizeErrorPage(
          req,
          400,
          `oauth_${err.code || 'invalid_request'}`,
          'Falha na requisição OAuth do conector',
          `O provedor OAuth rejeitou a solicitação (${err.code || 'invalid_request'}). Se o erro ocorreu após aprovar ou ao usar voltar no navegador, reinicie a conexão no conector garantindo cookies primários habilitados.`,
        );
      }
      console.info(JSON.stringify({ event: 'oauth_unavailable', reason: 'issuer_failure' }));
      return Response.json({ error: 'temporarily_unavailable' }, { status: 503,
        headers: { 'Cache-Control': 'no-store', 'Retry-After': '2' } });
    }
  },
};

// One authority for this small issuer. Serializing the complete
// provider operation prevents read/modify/write rotation races across isolates.
// Namespace and object name are deployment invariants, not release identifiers.
export class OAuthState {
  constructor(state, env) {
    this.ctx = state;
    this.env = { ...env, OAUTH_KV: new DurableStore(state.storage) };
    this.store = this.env.OAUTH_KV;
    this.env.AUTHENTICATED_REFRESH = (body, client, rotate, validate) => this.refresh(body, client, rotate, validate);
    this.tail = Promise.resolve();
    this.queued = 0;
  }
  async fetch(request) {
    if (this.queued >= 32) return error(503, { 'Retry-After': '2' });
    this.queued++;
    const operation = this.tail.then(() => this.process(request)).catch(() =>
      Response.json({ error: 'temporarily_unavailable' }, { status: 503,
        headers: { 'Cache-Control': 'no-store', 'Retry-After': '2' } }));
    this.tail = operation.then(() => {}, () => {});
    try { return (await operation).clone(); }
    finally { this.queued--; }
  }
  async process(request) {
    const url = new URL(request.url);
    if (url.pathname === '/admin/migration') {
      return handleMigrationAdmin(request, this.env, this.store);
    }
    if (['/authorize', '/token', '/github/callback'].includes(url.pathname)) {
      const maint = await this.store.getMaintenanceMode();
      if (maint?.enabled) {
        return Response.json(
          { error: 'temporarily_unavailable', reason: 'migration_freeze' },
          { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '5' } },
        );
      }
    }
    return issuer.fetch(request, this.env, this.ctx);
  }
  async refresh(body, client, rotate, validate) {
    // Called only AFTER standard client authentication and JWT replay validation.
    // Fresh private_key_jwt assertions for the same refresh converge too.
    const bytes = new TextEncoder().encode(JSON.stringify([
      client.clientId, body.refresh_token, body.resource, body.scope,
    ]));
    const hash = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', value)), b => b.toString(16).padStart(2, '0')).join('');
    const group = await hash(new TextEncoder().encode(JSON.stringify([client.clientId, String(body.refresh_token).split(':').slice(0, 2)])));
    const prefix = 'receipt:' + group + ':';
    const key = prefix + await hash(bytes);
    // A 15s encrypted retry receipt makes a lost/late refresh response safe,
    // including after eviction. A successful next rotation invalidates old receipts for that grant.
    // Revocation is rechecked through the provider before every receipt reply.
    const config = JSON.stringify([this.env.ISSUER, this.env.RESOURCE,
      this.env.GITHUB_OPERATOR_ID, this.env.GITHUB_OPERATORS_JSON, this.env.MCP_CLIENTS_JSON,
      this.env.MCP_CLIENT_ID, this.env.MCP_REDIRECT_URI,
      this.env.GRANT_IDLE_TTL_SECONDS, this.env.GRANT_MAX_TTL_SECONDS]);
    const cryptoKey = await crypto.subtle.importKey('raw',
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(this.env.INTROSPECTION_SECRET + config)),
      { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    if (key) {
      const receipt = await this.store.get(key, { type: 'json' });
      if (receipt) {
        try {
          const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(receipt.iv) },
            cryptoKey, new Uint8Array(receipt.cipher));
          const result = JSON.parse(new TextDecoder().decode(clear));
          const active = await validate(JSON.parse(result.body).access_token);
          if (active && active.expiresAt > Date.now() / 1000 && operatorAllowed(this.env, active.userId, active.scope) &&
              clientAllowed(this.env, active.clientId, active.props?.redirectUri)) {
            return new Response(result.body, { status: 200, headers: result.headers });
          }
        } catch { /* changed configuration/secret: revalidate with the provider */ }
      }
    }
    const response = await rotate();
    if (response.status === 200) {
      this.store.clearReceipts(prefix);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const clear = JSON.stringify({ body: await response.clone().text(), headers: [...response.headers] });
      const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, new TextEncoder().encode(clear));
      await this.store.put(key, JSON.stringify({ iv: [...iv], cipher: [...new Uint8Array(cipher)] }), { expirationTtl: 15 });
    }
    return response;
  }
  async alarm() { await this.store.cleanup(); }
}

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).origin !== env.ISSUER) return error(404);
    const path = new URL(request.url).pathname;
    if (!['/authorize', '/github/callback', '/token', '/introspect', '/admin/migration',
      '/.well-known/oauth-authorization-server', '/.well-known/openid-configuration'].includes(path)) return error(404);
    const limited = checkRateLimit(request, env, path);
    if (limited) return limited;
    const started = performance.now();
    let flow;
    if (request.method === 'POST') {
      const reader = request.body?.getReader();
      const chunks = [];
      let size = 0;
      const maxBody = path === '/admin/migration' ? 131_072 : 16_384;
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > maxBody) { await reader.cancel(); return error(413); }
          chunks.push(value);
        }
      }
      const body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
      request = new Request(request, { body });
      if (path === '/token') {
        const form = new URLSearchParams(new TextDecoder().decode(body));
        const requested = form.get('grant_type');
        flow = ['authorization_code', 'refresh_token'].includes(requested) ? requested : (form.has('token') ? 'revocation' : 'unknown');
      }
    }
    const { response, storage, fault } = await dispatchOAuthAuthority(request, env, () => issuer.fetch(request, env, ctx));
    if (fault) console.info(JSON.stringify({ event: 'oauth_unavailable', reason: fault }));
    console.info(JSON.stringify({ event: 'oauth_request', endpoint: path, status: response.status,
      flow, request_id: /^[a-f0-9]{32}$/.test(request.headers.get('X-MCP-Request-ID') || '') ? request.headers.get('X-MCP-Request-ID') : undefined,
      duration_ms: Math.round((performance.now() - started) * 100) / 100, storage }));
    return response;
  },
};
