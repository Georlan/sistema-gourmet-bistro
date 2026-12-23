import assert from 'node:assert/strict';
import test from 'node:test';
import { KomaMcpOAuthClient, McpOAuthReconnectError, buildPkcePair } from '../scripts/lib/mcp-oauth-client.mjs';

test('buildPkcePair generates S256 verifier and challenge', () => {
  const pair = buildPkcePair();
  assert.equal(pair.method, 'S256');
  assert.ok(pair.verifier.length >= 43);
  assert.ok(pair.challenge.length >= 43);
  assert.notEqual(pair.verifier, pair.challenge);
});

test('KomaMcpOAuthClient refreshes once across concurrent 401 calls and preserves tokens across 503/429', async () => {
  let state = { access_token: 'expired-1', refresh_token: 'rt-1' };
  const store = {
    async get() { return state; },
    async set(next) { state = next; },
    async clear() { state = null; },
  };
  let refreshCalls = 0;
  let transient503Remaining = 1;
  let transient429Remaining = 1;

  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    if (url.endsWith('/.well-known/oauth-protected-resource/mcp')) {
      return Response.json({ resource: 'https://api.example/mcp', authorization_servers: ['https://auth.example'] });
    }
    if (url.endsWith('/.well-known/oauth-authorization-server')) {
      return Response.json({ issuer: 'https://auth.example', token_endpoint: 'https://auth.example/token' });
    }
    if (url === 'https://auth.example/token') {
      refreshCalls++;
      return Response.json({ access_token: 'fresh-2', refresh_token: 'rt-2', expires_in: 600 });
    }
    if (url === 'https://api.example/mcp') {
      const auth = (init.headers as Record<string, string> | undefined)?.Authorization;
      if (auth === 'Bearer expired-1') {
        return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' } });
      }
      if (transient503Remaining > 0) {
        transient503Remaining--;
        return new Response(null, { status: 503, headers: { 'Retry-After': '0' } });
      }
      if (transient429Remaining > 0) {
        transient429Remaining--;
        return new Response(null, { status: 429, headers: { 'Retry-After': '0' } });
      }
      return Response.json({ jsonrpc: '2.0', id: 1, result: { structuredContent: { ok: true } } });
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const client = new KomaMcpOAuthClient({
    resourceUrl: 'https://api.example/mcp',
    clientId: 'https://client.example/meta',
    fetchImpl,
    tokenStore: store,
    sleep: async () => {},
    maxTransientRetries: 3,
  });

  const [r1, r2] = await Promise.all([
    client.callMcp('tools/call', { name: 'ops_get_system_health', arguments: {} }),
    client.callMcp('tools/call', { name: 'ops_get_product_contract', arguments: {} }),
  ]);
  assert.equal(r1.result.structuredContent.ok, true);
  assert.equal(r2.result.structuredContent.ok, true);
  assert.equal(refreshCalls, 1);
  assert.equal(state.access_token, 'fresh-2');
  assert.equal(state.refresh_token, 'rt-2');
});

test('KomaMcpOAuthClient does not loop on 403 insufficient_scope and clears on invalid_grant', async () => {
  let state = { access_token: 'tok-ok', refresh_token: 'rt-1' };
  const store = {
    async get() { return state; },
    async set(next) { state = next; },
    async clear() { state = null; },
  };
  let mcpCalls = 0;
  const client = new KomaMcpOAuthClient({
    resourceUrl: 'https://api.example/mcp',
    clientId: 'https://client.example/meta',
    tokenStore: store,
    sleep: async () => {},
    fetchImpl: async (url: string) => {
      if (url.endsWith('/.well-known/oauth-protected-resource/mcp')) {
        return Response.json({ resource: 'https://api.example/mcp', authorization_servers: ['https://auth.example'] });
      }
      if (url.endsWith('/.well-known/oauth-authorization-server')) {
        return Response.json({ issuer: 'https://auth.example', token_endpoint: 'https://auth.example/token' });
      }
      if (url === 'https://auth.example/token') {
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      mcpCalls++;
      return new Response(null, { status: 403 });
    },
  });

  await assert.rejects(
    () => client.callMcp('tools/list'),
    err => err instanceof McpOAuthReconnectError && err.code === 'insufficient_scope',
  );
  assert.equal(mcpCalls, 1);
  assert.ok(state);

  await assert.rejects(
    () => client.refreshAccessToken(),
    err => err instanceof McpOAuthReconnectError && err.code === 'reauth_required',
  );
  assert.equal(state, null);
});
