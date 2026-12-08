import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientAllowed, authorizedClients } from './clients.mjs';
import { grantProperties, lifetime, renewalLifetime } from './lifetime.mjs';
import { authorizedOperators, operatorAllowed, operatorProfile } from './operators.mjs';

test('explicit clients preserve exact redirect and never authorize a fetched client implicitly', () => {
  const env = { MCP_CLIENTS_JSON: JSON.stringify({ one: ['https://one.example/callback'], two: ['https://two.example/callback'] }) };
  assert.equal(clientAllowed(env, 'one', 'https://one.example/callback'), true);
  assert.equal(clientAllowed(env, 'two', 'https://two.example/callback'), true);
  assert.equal(clientAllowed(env, 'one', 'https://two.example/callback'), false);
  assert.equal(clientAllowed(env, 'three'), false);
  assert.equal(clientAllowed(env, '__proto__'), false);
  assert.throws(() => authorizedClients({ MCP_CLIENTS_JSON: '[]' }));
  assert.throws(() => authorizedClients({ MCP_CLIENTS_JSON: '{"one":["https://user:pass@example.com/callback"]}' }));
});

test('finite idle renewal never moves the absolute authorization deadline', () => {
  assert.deepEqual(lifetime({}), { idle: 3600, absolute: 3600 });
  const env = { GRANT_IDLE_TTL_SECONDS: '3600', GRANT_MAX_TTL_SECONDS: '7200' };
  const properties = grantProperties(env, 'https://one.example/callback');
  const originalNow = Date.now;
  const now = properties.bindingExpiresAt - 7200;
  try {
    Date.now = () => (now + 4000) * 1000;
    const renewed = renewalLifetime(env, properties);
    assert.equal(renewed.refreshTokenIdleTTL, 3200);
    assert.equal(properties.bindingExpiresAt, now + 7200);
    Date.now = () => (now + 7201) * 1000;
    assert.equal(renewalLifetime(env, properties), null);
    assert.equal(renewalLifetime(env, {}), undefined); // preserve legacy fixed expiry
  } finally { Date.now = originalNow; }
  assert.throws(() => lifetime({ GRANT_MAX_TTL_SECONDS: 'Infinity' }));
  assert.throws(() => lifetime({ GRANT_IDLE_TTL_SECONDS: '7200' }));
});

test('multi-operator registry validates immutable IDs, roles, scopes, and tenant bounds', () => {
  const legacyEnv = { GITHUB_OPERATOR_ID: '129700145' };
  assert.deepEqual(operatorProfile(legacyEnv, '129700145'), {
    role: 'founder',
    scopes: ['mcp:ops:read'],
    allowedTenants: '*',
  });
  assert.equal(operatorAllowed(legacyEnv, '999'), false);

  const multiEnv = {
    GITHUB_OPERATORS_JSON: JSON.stringify({
      '129700145': { role: 'founder', scopes: ['mcp:ops:read'], allowed_tenants: '*' },
      '777': { role: 'support', scopes: ['mcp:ops:read'], allowed_tenants: [3, 12] },
    }),
  };
  assert.equal(operatorAllowed(multiEnv, '777', 'mcp:ops:read'), true);
  assert.deepEqual(operatorProfile(multiEnv, '777'), {
    role: 'support',
    scopes: ['mcp:ops:read'],
    allowedTenants: [3, 12],
  });
  assert.equal(operatorAllowed(multiEnv, '777', 'mcp:ops:write'), false);
  assert.equal(operatorAllowed(multiEnv, '__proto__'), false);
  assert.throws(() => authorizedOperators({ GITHUB_OPERATORS_JSON: '{"1":{"role":"root"}}' }));
  assert.throws(() => authorizedOperators({ GITHUB_OPERATORS_JSON: '{"1":{"role":"support","allowed_tenants":[0]}}' }));
});
