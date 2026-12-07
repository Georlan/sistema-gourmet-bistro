import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeDurationMs,
  parseArgs,
  runAuthenticatedContinuityCheck,
  runPassiveAvailabilitySample,
} from '../scripts/mcp-continuity-soak.mjs';

test('parseArgs and computeDurationMs honor --follow-up-days and --soak-hours accurately', () => {
  const preflight = parseArgs(['node', 'script.mjs', '--preflight']);
  assert.equal(preflight.mode, 'availability');
  assert.equal(computeDurationMs(preflight), 0);

  const soak24h = parseArgs(['node', 'script.mjs', '--authenticated-continuity', '--soak-hours', '24']);
  assert.equal(soak24h.mode, 'authenticated_continuity');
  assert.equal(computeDurationMs(soak24h), 24 * 3600 * 1000);

  const follow7d = parseArgs(['node', 'script.mjs', '--authenticated-continuity', '--follow-up-days', '7']);
  assert.equal(follow7d.mode, 'authenticated_continuity');
  assert.equal(follow7d.followUpDays, 7);
  assert.equal(computeDurationMs(follow7d), 7 * 24 * 3600 * 1000);
});

test('availability and authenticated_continuity modes remain strictly separated and verify OAuth refresh', async () => {
  let creds: Record<string, unknown> | null = {
    access_token: 'expired-access-1',
    refresh_token: 'valid-refresh-1',
  };
  let refreshedCalls = 0;

  const mockFetch = async (url: string | URL | Request, init: RequestInit = {}) => {
    const target = String(url);
    if (target.endsWith('/health/ready')) {
      return Response.json({ status: 'ok', database: 'healthy', commit: 'abc123' });
    }
    if (target.endsWith('/.well-known/oauth-protected-resource/mcp')) {
      return new Response(
        JSON.stringify({
          resource: 'https://api.example.invalid/mcp',
          authorization_servers: ['https://oauth.example.invalid'],
          scopes_supported: ['mcp:ops:read'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', 'x-koma-mcp-catalog-version': '2026-12-mcp-v2' } },
      );
    }
    if (target === 'https://oauth.example.invalid/.well-known/oauth-authorization-server') {
      return Response.json({
        issuer: 'https://oauth.example.invalid',
        token_endpoint: 'https://oauth.example.invalid/token',
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (target === 'https://oauth.example.invalid/token') {
      refreshedCalls += 1;
      return Response.json({
        access_token: 'fresh-access-2',
        refresh_token: 'fresh-refresh-2',
        expires_in: 600,
      });
    }
    if (target.endsWith('/mcp')) {
      const headers = (init.headers ?? {}) as Record<string, string>;
      const auth = headers.Authorization || headers.authorization || '';
      if (!auth) return new Response(null, { status: 401 });
      if (auth === 'Bearer expired-access-1') {
        return new Response(null, {
          status: 401,
          headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' },
        });
      }
      assert.equal(auth, 'Bearer fresh-access-2');
      const body = JSON.parse(String(init.body || '{}'));
      if (body.method === 'tools/list') {
        const tools = Array.from({ length: 21 }, (_, idx) => ({ name: `ops_tool_${idx + 1}` }));
        return Response.json({ jsonrpc: '2.0', id: 1, result: { tools } });
      }
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: {
          isError: false,
          structuredContent: { status: 'normal', catalog_version: '2026-12-mcp-v2' },
        },
      });
    }
    return new Response(null, { status: 404 });
  };

  const passive = await runPassiveAvailabilitySample('https://api.example.invalid', { fetchImpl: mockFetch });
  assert.equal(passive.mode, 'availability');
  assert.equal(passive.unauthenticated_mcp_challenge.expected_401, true);
  assert.equal(passive.protected_resource.catalog_version, '2026-12-mcp-v2');

  const store = {
    async get() { return creds; },
    async set(next: Record<string, unknown>) { creds = next; },
    async clear() { creds = null; },
  };
  const cont = await runAuthenticatedContinuityCheck({
    baseUrl: 'https://api.example.invalid',
    clientId: 'chatgpt',
    tokenStore: store,
    fetchImpl: mockFetch,
    expectedMinTools: 21,
    sleep: async () => {},
  });
  assert.equal(cont.mode, 'authenticated_continuity');
  assert.equal(cont.ok, true);
  assert.equal(cont.refresh_occurred, true);
  assert.equal(refreshedCalls, 1);
  assert.equal(cont.tools_count, 21);
  assert.equal(cont.keep_alives_sent, 0);
  assert.equal(cont.secrets_present, false);
  assert.equal(JSON.stringify(cont).includes('fresh-access-2'), false);
  assert.equal(JSON.stringify(cont).includes('fresh-refresh-2'), false);
});
