import assert from 'node:assert/strict';
import { createHash, randomBytes, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const issuer = 'https://issuer.example.com';
const client = 'https://client.example.com/oauth/metadata';
const callback = 'https://client.example.com/oauth/callback';
const resource = 'https://resource.example.com/mcp';
const scope = 'mcp:ops:read';
const allowedId = 73123; // Fictitious, configured just like the staging operator.
const s256 = value => createHash('sha256').update(value).digest('base64url');

for (const mode of ['legacy', 'durable-public', 'durable-jwt']) test(`OAuth lifecycle (${mode})`, async t => {
  const durable = mode !== 'legacy';
  const privateJwt = mode === 'durable-jwt';
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture-key', alg: 'RS256', use: 'sig' };
  const script = await build({ stdin: { resolveDir: process.cwd(), contents: `
    import worker, { OAuthState as State } from './worker.mjs';
    const realNow = Date.now;
    const clock = req => { const time = req.headers.get('x-fixture-time'); Date.now = time ? () => Number(time) : realNow; };
    export class OAuthState extends State {
      constructor(state, env) { super(state, env); const get = this.store.get.bind(this.store);
        this.store.get = (...args) => { if (this.failed) throw new Error('synthetic unavailable store'); return get(...args); }; }
      fetch(req) { clock(req); this.failed = req.headers.has('x-fixture-failure'); return super.fetch(req); }
    }
    export default { fetch(req, env, ctx) { clock(req); return worker.fetch(req, env, ctx); } };
  ` }, bundle: true, external: ['cloudflare:*'], format: 'esm', write: false });
  const serviceSecret = randomBytes(32).toString('hex');
  let accountId = allowedId;
  let challenge;
  let successfulConsents = 0;
  const options = {
    workers: [{
      config: {
        name: 'issuer',
        compatibilityDate: '2026-07-01',
        ...(durable ? { exports: { OAuthState: { type: 'durable-object', storage: 'sqlite' } } } : {}),
        compatibilityFlags: ['global_fetch_strictly_public'],
        manifest: {
          mainModule: 'worker.mjs',
          modules: { 'worker.mjs': { type: 'esm', contents: script.outputFiles[0].text } },
        },
        env: {
          ...(durable ? { OAUTH_AUTHORITY: { type: 'text', value: 'isolated-durable' },
              OAUTH_STATE: { type: 'durable-object', worker: 'issuer', exportName: 'OAuthState' } }
            : { OAUTH_KV: { type: 'kv', id: 'OAUTH_KV' } }),
          ISSUER: { type: 'text', value: issuer },
          RESOURCE: { type: 'text', value: resource },
          MCP_CLIENT_ID: { type: 'text', value: client },
          MCP_REDIRECT_URI: { type: 'text', value: callback },
          GITHUB_OPERATOR_ID: { type: 'text', value: String(allowedId) },
          GITHUB_CLIENT_ID: { type: 'text', value: 'fixture' },
          GITHUB_CLIENT_SECRET: { type: 'text', value: 'fixture' },
          INTROSPECTION_SECRET: { type: 'text', value: serviceSecret },
          ...(durable ? { GRANT_MAX_TTL_SECONDS: { type: 'text', value: '7200' } } : {}),
        },
      },
      dev: {
        outboundService: {
          type: 'fetcher',
          handler: async req => {
            if (req.url === 'https://client.example.com/jwks') return Response.json({ keys: [jwk] });
            if (req.url === client) return Response.json({ client_id: client, client_name: 'Workspace fixture',
              redirect_uris: [callback], token_endpoint_auth_method: privateJwt ? 'private_key_jwt' : 'none',
              ...(privateJwt ? { jwks_uri: 'https://client.example.com/jwks', token_endpoint_auth_signing_alg: 'RS256' } : {}), grant_types: ['authorization_code','refresh_token'] });
            if (req.url === 'https://github.com/login/oauth/access_token') {
              const body = new URLSearchParams(await req.text());
              assert.equal(s256(body.get('code_verifier')), challenge);
              assert.equal(body.get('redirect_uri'), issuer + '/github/callback');
              return Response.json({ access_token: 'fixture-github-token' });
            }
            assert.equal(req.url, 'https://api.github.com/user');
            assert.equal(req.headers.get('Authorization'), 'Bearer fixture-github-token');
            return Response.json({ id: accountId, login: 'same-name-on-both-accounts', type: 'User' });
          },
        },
      },
    }],
  };
  const mf = new Miniflare(options);
  t.after(() => mf.dispose());
  let now = Date.now();
  const dispatch = (path, init = {}) => mf.dispatchFetch(issuer + path, { redirect: 'manual', ...init, headers: { ...init.headers, 'x-fixture-time': String(now) } });
  const verifier = randomBytes(40).toString('base64url');
  const params = new URLSearchParams({ response_type: 'code', client_id: client, redirect_uri: callback,
    state: 'client-state', resource, scope, code_challenge_method: 'S256', code_challenge: s256(verifier) });
  async function consent(decision) {
    const page = await dispatch('/authorize?' + params);
    assert.equal(page.status, 200);
    const handle = (await page.text()).match(/name="handle" value="([^"]+)"/)[1];
    const cookie = page.headers.getSetCookie()[0].split(';')[0];
    return dispatch('/authorize', { method: 'POST', headers: { Cookie: cookie },
      body: new URLSearchParams({ decision, handle }) });
  }
  for (const change of [{ client_id: 'https://unregistered.example/client' }, { resource: resource + '/other' },
    { scope: scope + ' write' }, { code_challenge_method: 'plain' }, { redirect_uri: callback + '/other' }]) {
    const invalid = new URLSearchParams(params);
    for (const [key, value] of Object.entries(change)) invalid.set(key, value);
    const rejected = await dispatch('/authorize?' + invalid);
    assert.ok([400, 403].includes(rejected.status));
    assert.equal(rejected.headers.get('Location'), null);
  }
  const denied = await consent('deny');
  assert.equal(new URL(denied.headers.get('Location')).searchParams.get('error'), 'access_denied');
  async function login(id) {
    accountId = id;
    const step = await consent('approve');
    assert.equal(step.status, 303);
    const github = new URL(step.headers.get('Location'));
    assert.equal(github.origin, 'https://github.com');
    challenge = github.searchParams.get('code_challenge');
    const headers = { Cookie: step.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') };
    const result = await dispatch('/github/callback?' + new URLSearchParams({ code: 'fixture', state: github.searchParams.get('state') }), { headers });
    if (result.status === 303) successfulConsents++;
    return result;
  }
  assert.equal((await login(allowedId + 1)).status, 403);
  const admitted = await login(allowedId);
  assert.equal(admitted.status, 303);
  const result = new URL(admitted.headers.get('Location'));
  assert.equal(result.searchParams.get('iss'), issuer);
  function assertion() {
    const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const head = part({ alg: 'RS256', kid: 'fixture-key', typ: 'JWT' });
    const body = part({ iss: client, sub: client, aud: issuer + '/token', iat: Math.floor(now/1000),
      exp: Math.floor(now/1000)+60, jti: randomBytes(16).toString('hex') });
    const input = head + '.' + body;
    return input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url');
  }
  const tokenRequest = values => dispatch('/token', { method: 'POST', body: new URLSearchParams({client_id: client,
    ...(privateJwt ? { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion() } : {}), ...values}) });
  const exchange = await tokenRequest({grant_type:'authorization_code', redirect_uri: callback,
    code: result.searchParams.get('code'), code_verifier: verifier, resource});
  assert.equal(exchange.status, 200);
  let pair = await exchange.json();
  let receiptSource;
  assert.equal((await mf.dispatchFetch('https://wrong-issuer.example/token', { method: 'POST', body: 'grant_type=refresh_token' })).status, 404);
  assert.equal((await dispatch('/token', { method: 'POST', body: 'x'.repeat(16_385) })).status, 413);
  assert.equal(pair.expires_in, 600);
  const inspect = async key => {
    const reply = await dispatch('/introspect', {method:'POST', headers: {'Authorization': 'Bearer ' + key},
      body: new URLSearchParams({token:pair.access_token})});
    return reply;
  };
  assert.equal((await inspect('bad')).status,401);
  const claims = await (await inspect(serviceSecret)).json();
  assert.equal(claims.active,true);
  assert.equal(claims.sub,String(allowedId));
  assert.equal(claims.aud,resource);
  assert.equal(claims.scope,scope);
  if (!durable) {
    const siblings = await Promise.all(Array.from({ length: 4 }, () => tokenRequest({
      grant_type: 'refresh_token', refresh_token: pair.refresh_token, resource,
    }).then(async response => { assert.equal(response.status, 200); return response.json(); })));
    assert.equal(new Set(siblings.map(p => p.refresh_token)).size, 4, 'baseline returns divergent descendants');
    const retries = await Promise.all(siblings.map(p => tokenRequest({ grant_type: 'refresh_token', refresh_token: p.refresh_token, resource })));
    const rejected = retries.filter(r => r.status === 400).length;
    assert.ok(rejected > 0, 'at least one legitimate sibling is lost by KV rotation');
    t.diagnostic(`baseline concurrent refresh: 4 divergent responses, ${rejected}/4 descendant retries rejected`);
    pair = await retries.find(r => r.status === 200).json();
  }
  if (durable) {
    const refresh = async token => {
      receiptSource = token;
      const reply = await tokenRequest({ grant_type: 'refresh_token', refresh_token: token, resource });
      assert.equal(reply.status, 200);
      return reply.json();
    };
    // Two complete access lifetimes, with a single consent. Fixture clock only;
    // no production knob or clock header exists in the shipping Worker.
    for (let i = 0; i < 2; i++) {
      now += 601_000;
      assert.equal((await (await inspect(serviceSecret)).json()).active, false);
      const previous = pair.refresh_token;
      pair = await refresh(previous);
      assert.notEqual(pair.refresh_token, previous);
      assert.equal((await (await inspect(serviceSecret)).json()).active, true);
    }
    const retryToken = pair.refresh_token;
    const siblings = await Promise.all(Array.from({ length: 4 }, () => refresh(retryToken)));
    assert.equal(new Set(siblings.map(p => p.refresh_token)).size, 1, 'parallel refreshes must converge');
    pair = siblings[0];
    assert.equal((await tokenRequest({ token: 'synthetic-invalid', token_type_hint: 'refresh_token' })).status, 200);
    assert.equal((await refresh(retryToken)).refresh_token, pair.refresh_token, 'unknown revocation must not disrupt a valid receipt');
    if (privateJwt) {
      const bad = await tokenRequest({ grant_type:'refresh_token', refresh_token:retryToken, resource, client_assertion:'bad.signature.value' });
      assert.equal(bad.status, 401, 'a refresh receipt must never bypass JWT verification');
      const signed = assertion();
      const first = await tokenRequest({ grant_type:'refresh_token', refresh_token:retryToken, resource, client_assertion:signed });
      assert.equal(first.status, 200);
      const replay = await tokenRequest({ grant_type:'refresh_token', refresh_token:retryToken, resource, client_assertion:signed });
      assert.equal(replay.status, 401, 'JWT jti replay stays rejected even with a receipt');
    }
    // Loss of process memory must not lose authorizations.
    await mf.unsafeEvictDurableObject('issuer', 'OAuthState', { name: 'issuer-v1' });
    assert.equal((await (await inspect(serviceSecret)).json()).active, true);
    assert.equal((await refresh(retryToken)).refresh_token, pair.refresh_token, 'lost response survives eviction');
    // A new bundle with the same namespace and object identity keeps state.
    options.workers[0].config.manifest.modules['worker.mjs'].contents += '\n// redeployed fixture';
    await mf.setOptions(options);
    assert.equal((await refresh(retryToken)).refresh_token, pair.refresh_token, 'lost response survives redeploy');
    pair = await refresh(pair.refresh_token);
    assert.equal((await (await inspect(serviceSecret)).json()).active, true);
    now += 1_801_000;
    pair = await refresh(pair.refresh_token); // suspended for 30 minutes, still within idle lifetime
    now += 1_201_000;
    pair = await refresh(pair.refresh_token); // now beyond the original fixed 3600s, below absolute 7200s
    assert.equal((await (await inspect(serviceSecret)).json()).active, true);
    assert.equal(successfulConsents, 1);
    // Storage unavailability must not poison the live authorization.
    for (const path of ['/introspect', '/token']) {
      const values = path === '/token' ? { client_id: client, grant_type: 'refresh_token', refresh_token: pair.refresh_token, resource,
        ...(privateJwt ? { client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion() } : {}) }
        : { token: pair.access_token };
      const unavailable = await dispatch(path, { method: 'POST', headers: {
        ...(path === '/introspect' ? { Authorization: 'Bearer ' + serviceSecret } : {}), 'x-fixture-failure': '1',
      }, body: new URLSearchParams(values) });
      assert.equal(unavailable.status, 503);
      assert.equal(unavailable.headers.get('Retry-After'), '2');
    }
    pair = await refresh(pair.refresh_token);
    assert.equal((await (await inspect(serviceSecret)).json()).active, true);
    const times = [];
    for (let i = 0; i < 20; i++) {
      const started = performance.now();
      assert.equal((await (await inspect(serviceSecret)).json()).active, true);
      times.push(performance.now() - started);
    }
    times.sort((a, b) => a - b);
    t.diagnostic(`fixture introspection n=20 p50=${times[9].toFixed(2)}ms p95=${times[18].toFixed(2)}ms; two expiry refreshes=2/2; repeated consent=0`);

  }
  assert.equal((await tokenRequest({token:pair.refresh_token,token_type_hint:'refresh_token'})).status,200);
  assert.equal((await (await inspect(serviceSecret)).json()).active,false);
  const refused = await tokenRequest({grant_type:'refresh_token',refresh_token:pair.refresh_token,resource});
  assert.equal((await refused.json()).error,'invalid_grant');
  if (durable) {
    const receiptReplay = await tokenRequest({ grant_type:'refresh_token', refresh_token:receiptSource, resource });
    assert.equal((await receiptReplay.json()).error, 'invalid_grant', 'revocation must reject even a still-cached retry receipt');
  }
  if (durable) {
    const admitted = await login(allowedId);
    const result = new URL(admitted.headers.get('Location'));
    const fresh = await tokenRequest({grant_type:'authorization_code', redirect_uri: callback,
      code: result.searchParams.get('code'), code_verifier: verifier, resource});
    pair = await fresh.json();
    options.workers[0].config.env.GITHUB_OPERATOR_ID.value = String(allowedId + 1);
    await mf.setOptions(options);
    assert.equal((await (await inspect(serviceSecret)).json()).active, false);
    const changed = await tokenRequest({ grant_type: 'refresh_token', refresh_token: pair.refresh_token, resource });
    assert.equal((await changed.json()).error, 'invalid_grant');
    options.workers[0].config.env.GITHUB_OPERATOR_ID.value = String(allowedId);
    await mf.setOptions(options);
    assert.equal((await (await inspect(serviceSecret)).json()).active, false, 'revoked authority must not revive');
    const freshConsent = await login(allowedId);
    const freshCode = new URL(freshConsent.headers.get('Location')).searchParams.get('code');
    pair = await (await tokenRequest({grant_type:'authorization_code', redirect_uri: callback,
      code: freshCode, code_verifier: verifier, resource})).json();
    now += 7_201_000;
    assert.equal((await (await inspect(serviceSecret)).json()).active, false);
    const expired = await tokenRequest({ grant_type: 'refresh_token', refresh_token: pair.refresh_token, resource });
    assert.equal((await expired.json()).error, 'invalid_grant');
  }

});

test('multi-operator profiles, multi-client isolation, individual revocation, and 429 rate limiting', async t => {
  const script = await build({
    entryPoints: ['worker.mjs'],
    bundle: true,
    external: ['cloudflare:*'],
    format: 'esm',
    write: false,
  });
  const clientA = 'https://client-a.example.com/oauth/metadata';
  const callbackA = 'https://client-a.example.com/oauth/callback';
  const clientB = 'https://client-b.example.com/oauth/metadata';
  const callbackB = 'https://client-b.example.com/oauth/callback';
  const opFounder = 73123;
  const opSupport = 84201;
  const serviceSecret = randomBytes(24).toString('hex');
  let activeGithubUser = opFounder;
  let challenge;

  const options = {
    workers: [{
      config: {
        name: 'multi-op-issuer',
        compatibilityDate: '2026-07-01',
        compatibilityFlags: ['global_fetch_strictly_public'],
        exports: { OAuthState: { type: 'durable-object', storage: 'sqlite' } },
        manifest: {
          mainModule: 'worker.mjs',
          modules: { 'worker.mjs': { type: 'esm', contents: script.outputFiles[0].text } },
        },
        env: {
          OAUTH_AUTHORITY: { type: 'text', value: 'durable-production' },
          OAUTH_STATE: { type: 'durable-object', worker: 'multi-op-issuer', exportName: 'OAuthState' },
          ISSUER: { type: 'text', value: issuer },
          RESOURCE: { type: 'text', value: resource },
          MCP_CLIENTS_JSON: {
            type: 'text',
            value: JSON.stringify({ [clientA]: [callbackA], [clientB]: [callbackB] }),
          },
          GITHUB_OPERATORS_JSON: {
            type: 'text',
            value: JSON.stringify({
              [String(opFounder)]: { role: 'founder', scopes: ['mcp:ops:read'], allowed_tenants: '*' },
              [String(opSupport)]: { role: 'support', scopes: ['mcp:ops:read'], allowed_tenants: [3, 12] },
            }),
          },
          GITHUB_CLIENT_ID: { type: 'text', value: 'fixture' },
          GITHUB_CLIENT_SECRET: { type: 'text', value: 'fixture' },
          INTROSPECTION_SECRET: { type: 'text', value: serviceSecret },
          GRANT_IDLE_TTL_SECONDS: { type: 'text', value: '604800' },
          GRANT_MAX_TTL_SECONDS: { type: 'text', value: '2592000' },
          OAUTH_RATE_LIMIT_MAX: { type: 'text', value: '40' },
        },
      },
      dev: {
        outboundService: {
          type: 'fetcher',
          handler: async req => {
            if (req.url === clientA) {
              return Response.json({
                client_id: clientA, client_name: 'Client A', redirect_uris: [callbackA],
                token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'],
              });
            }
            if (req.url === clientB) {
              return Response.json({
                client_id: clientB, client_name: 'Client B', redirect_uris: [callbackB],
                token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'],
              });
            }
            if (req.url === 'https://github.com/login/oauth/access_token') {
              const body = new URLSearchParams(await req.text());
              assert.equal(s256(body.get('code_verifier')), challenge);
              return Response.json({ access_token: 'gh-token' });
            }
            assert.equal(req.url, 'https://api.github.com/user');
            return Response.json({ id: activeGithubUser, type: 'User' });
          },
        },
      },
    }],
  };

  const mf = new Miniflare(options);
  t.after(() => mf.dispose());
  const dispatch = (path, init = {}) => mf.dispatchFetch(issuer + path, { redirect: 'manual', ...init });

  async function issueFor(clientId, redirectUri, userId) {
    activeGithubUser = userId;
    const verifier = randomBytes(40).toString('base64url');
    const authParams = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri,
      state: 'st', resource, scope, code_challenge_method: 'S256', code_challenge: s256(verifier),
    });
    const page = await dispatch('/authorize?' + authParams);
    assert.equal(page.status, 200);
    const handle = (await page.text()).match(/name="handle" value="([^"]+)"/)[1];
    const cookie = page.headers.getSetCookie()[0].split(';')[0];
    const step = await dispatch('/authorize', {
      method: 'POST', headers: { Cookie: cookie }, body: new URLSearchParams({ decision: 'approve', handle }),
    });
    const gh = new URL(step.headers.get('Location'));
    challenge = gh.searchParams.get('code_challenge');
    const cbHeaders = { Cookie: step.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') };
    const done = await dispatch('/github/callback?' + new URLSearchParams({ code: 'ok', state: gh.searchParams.get('state') }), { headers: cbHeaders });
    const code = new URL(done.headers.get('Location')).searchParams.get('code');
    const tok = await dispatch('/token', {
      method: 'POST',
      body: new URLSearchParams({
        client_id: clientId, grant_type: 'authorization_code', redirect_uri: redirectUri, code, code_verifier: verifier, resource,
      }),
    });
    assert.equal(tok.status, 200);
    return tok.json();
  }

  const pairFounderA = await issueFor(clientA, callbackA, opFounder);
  const pairSupportB = await issueFor(clientB, callbackB, opSupport);

  const inspect = token => dispatch('/introspect', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + serviceSecret },
    body: new URLSearchParams({ token }),
  }).then(r => r.json());

  const claimsA = await inspect(pairFounderA.access_token);
  assert.equal(claimsA.active, true);
  assert.equal(claimsA.role, 'founder');
  assert.equal(claimsA.allowed_tenants, '*');

  const claimsB = await inspect(pairSupportB.access_token);
  assert.equal(claimsB.active, true);
  assert.equal(claimsB.role, 'support');
  assert.deepEqual(claimsB.allowed_tenants, [3, 12]);

  // Revoking client B individually must keep client A active
  options.workers[0].config.env.MCP_CLIENTS_JSON.value = JSON.stringify({ [clientA]: [callbackA] });
  await mf.setOptions(options);
  assert.equal((await inspect(pairFounderA.access_token)).active, true);
  assert.equal((await inspect(pairSupportB.access_token)).active, false);

  // Rate limit returns 429 with Retry-After and without WWW-Authenticate
  options.workers[0].config.env.OAUTH_RATE_LIMIT_MAX.value = '2';
  await mf.setOptions(options);
  const r1 = await dispatch('/token', { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.9' }, body: 'grant_type=refresh_token' });
  const r2 = await dispatch('/token', { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.9' }, body: 'grant_type=refresh_token' });
  const r3 = await dispatch('/token', { method: 'POST', headers: { 'CF-Connecting-IP': '198.51.100.9' }, body: 'grant_type=refresh_token' });
  assert.notEqual(r1.status, 429);
  assert.notEqual(r2.status, 429);
  assert.equal(r3.status, 429);
  assert.ok(r3.headers.get('Retry-After'));
  assert.equal(r3.headers.get('WWW-Authenticate'), null);
});

test('Authorize and callback return structured HTML diagnostic error pages without leaking secrets', async t => {
  const script = await build({
    entryPoints: ['worker.mjs'],
    bundle: true,
    external: ['cloudflare:*'],
    format: 'esm',
    write: false,
  });
  const mf = new Miniflare({
    workers: [{
      config: {
        name: 'auth-diag-test',
        compatibilityDate: '2026-07-01',
        compatibilityFlags: ['global_fetch_strictly_public'],
        exports: { OAuthState: { type: 'durable-object', storage: 'sqlite' } },
        manifest: {
          mainModule: 'worker.mjs',
          modules: { 'worker.mjs': { type: 'esm', contents: script.outputFiles[0].text } },
        },
        env: {
          OAUTH_AUTHORITY: { type: 'text', value: 'durable-production' },
          OAUTH_STATE: { type: 'durable-object', worker: 'auth-diag-test', exportName: 'OAuthState' },
          ISSUER: { type: 'text', value: issuer },
          RESOURCE: { type: 'text', value: resource },
          MCP_CLIENT_ID: { type: 'text', value: client },
          MCP_REDIRECT_URI: { type: 'text', value: callback },
          GITHUB_OPERATOR_ID: { type: 'text', value: String(allowedId) },
          GITHUB_CLIENT_ID: { type: 'text', value: 'fixture' },
          GITHUB_CLIENT_SECRET: { type: 'text', value: 'super-secret-gh' },
          INTROSPECTION_SECRET: { type: 'text', value: 'super-secret-introspect' },
        },
      },
      dev: {
        outboundService: {
          type: 'fetcher',
          handler: async req => {
            if (req.url === client) {
              return Response.json({
                client_id: client,
                client_name: 'ChatGPT',
                redirect_uris: [callback],
                token_endpoint_auth_method: 'none',
                grant_types: ['authorization_code', 'refresh_token'],
              });
            }
            return new Response('unexpected', { status: 500 });
          },
        },
      },
    }],
  });
  t.after(() => mf.dispose());

  // 1. Direct visit without parameters -> 400 with clear code=missing_parameters
  const direct = await mf.dispatchFetch(issuer + '/authorize');
  assert.equal(direct.status, 400);
  const directHtml = await direct.text();
  assert.match(direct.headers.get('Content-Type'), /text\/html/);
  assert.match(directHtml, /missing_parameters/);
  assert.equal(directHtml.includes('super-secret'), false);

  // 2. Unregistered client -> 403 unauthorized_client HTML
  const badClient = await mf.dispatchFetch(issuer + '/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: 'https://unknown.example/client', redirect_uri: callback,
    resource, scope, code_challenge_method: 'S256', code_challenge: s256('verifier-sample-1234567890'),
  }));
  assert.equal(badClient.status, 403);
  assert.match(await badClient.text(), /unauthorized_client/);

  // 3. Bad redirect_uri -> 400/403 (provider AuthorizationError when CIMD rejects or invalid_redirect_uri)
  const badRedir = await mf.dispatchFetch(issuer + '/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: client, redirect_uri: 'https://evil.example.com/cb',
    resource, scope, code_challenge_method: 'S256', code_challenge: s256('verifier-sample-1234567890'),
  }));
  assert.ok([400, 403].includes(badRedir.status));
  const redirBody = await badRedir.text();
  assert.match(redirBody, /Código diagnóstico:/);

  // 4. POST /authorize without handle or cookie -> 400 diagnostic page
  const missingHandle = await mf.dispatchFetch(issuer + '/authorize', {
    method: 'POST',
    body: new URLSearchParams({ decision: 'approve' }),
  });
  assert.equal(missingHandle.status, 400);
  assert.match(await missingHandle.text(), /missing_consent_handle/);

  const badHandle = await mf.dispatchFetch(issuer + '/authorize', {
    method: 'POST',
    body: new URLSearchParams({ decision: 'approve', handle: 'stale-or-missing-handle' }),
  });
  assert.equal(badHandle.status, 400);
  const badHandleHtml = await badHandle.text();
  assert.match(badHandleHtml, /oauth_invalid_request/);

  // 5. Accept: application/json returns structured error JSON
  const jsonDirect = await mf.dispatchFetch(issuer + '/authorize', {
    headers: { Accept: 'application/json' },
  });
  assert.equal(jsonDirect.status, 400);
  const jsonErr = await jsonDirect.json();
  assert.equal(jsonErr.error, 'missing_parameters');
});
