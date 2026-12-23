import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchOAuthAuthority } from './authority.mjs';

const ISSUER = 'https://issuer.example.test';
const request = (path = '/token') => new Request(ISSUER + path, { method: path === '/token' ? 'POST' : 'GET' });
const noFallback = () => assert.fail('unexpected legacy authority call');
const call = (req, env) => dispatchOAuthAuthority(req, env, noFallback).then(({ response }) => response);

async function assertUnavailable(response) {
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('Retry-After'), '2');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('WWW-Authenticate'), null);
  assert.deepEqual(await response.json(), { error: 'temporarily_unavailable' });
}

test('a Durable binding alone or alongside KV never switches the issuer', async () => {
  let accessed = 0;
  let legacyCalled = 0;
  const forbidden = { idFromName() { accessed++; throw new Error('unexpected access in fixture'); } };
  for (const env of [
    { OAUTH_STATE: forbidden },
    { OAUTH_STATE: forbidden, OAUTH_KV: {} },
    { OAUTH_AUTHORITY: 'isolated-durable', OAUTH_STATE: forbidden, OAUTH_KV: {} },
    { OAUTH_AUTHORITY: 'durable-production', OAUTH_STATE: forbidden, OAUTH_KV: {} },
    { OAUTH_AUTHORITY: 'isolated-durable', OAUTH_KV: {} },
    { OAUTH_AUTHORITY: 'unknown-mode', OAUTH_STATE: forbidden },
  ]) {
    const result = await dispatchOAuthAuthority(request(), { ...env, ISSUER }, async () => {
      legacyCalled++;
      return new Response(null, { status: 204 });
    });
    await assertUnavailable(result.response);
  }
  assert.equal(accessed, 0);
  assert.equal(legacyCalled, 0);
});

test('explicitly configured durable modes serve requests through the stable Durable authority', async () => {
  for (const mode of ['isolated-durable', 'durable-production']) {
    let invoked = 0;
    const OAUTH_STATE = {
      idFromName(name) { assert.equal(name, 'issuer-v1'); return name; },
      get(id) {
        assert.equal(id, 'issuer-v1');
        return { async fetch(req) {
          invoked++;
          assert.equal(new URL(req.url).pathname, '/.well-known/oauth-authorization-server');
          return Response.json({ issuer: ISSUER });
        } };
      },
    };
    const res = await call(request('/.well-known/oauth-authorization-server'),
      { ISSUER, OAUTH_AUTHORITY: mode, OAUTH_STATE });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { issuer: ISSUER });
    assert.equal(invoked, 1);
  }
});

test('transient unavailability does not signal revoked authorization and recovers without fallback', async () => {
  let available = false;
  let legacyCalled = 0;
  const OAUTH_STATE = {
    idFromName: name => name,
    get: () => ({ async fetch() {
      if (!available) throw new Error('synthetic transient transport failure');
      return new Response(null, { status: 204 });
    } }),
  };
  const env = { ISSUER, OAUTH_AUTHORITY: 'isolated-durable', OAUTH_STATE };
  const dispatch = () => dispatchOAuthAuthority(request(), env, async () => {
    legacyCalled++;
    return new Response(null, { status: 204 });
  });
  await assertUnavailable((await dispatch()).response);
  available = true;
  assert.equal((await dispatch()).response.status, 204);
  assert.equal(legacyCalled, 0);
});

test('an existing KV-only configuration remains valid without a new variable', async () => {
  let called = 0;
  const result = await dispatchOAuthAuthority(request(), { ISSUER, OAUTH_KV: {} }, async () => {
    called++;
    return new Response(null, { status: 204 });
  });
  assert.equal(result.storage, 'legacy_kv');
  assert.equal(result.fault, undefined);
  assert.equal(result.response.status, 204);
  assert.equal(called, 1);
});
