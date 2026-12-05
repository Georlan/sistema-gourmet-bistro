import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('CLI saves private QA access on apply and reuses the same password and link on retry', () => {
  const directory = mkdtempSync(join(tmpdir(), 'koma-provision-'));
  const credentialsFile = join(directory, 'credentials.json');
  const qaToken = '73.synthetic_token_for_tests';
  const mockFetch = `
    globalThis.fetch = async (_url, request) => {
      const body = JSON.parse(request.body);
      return Response.json({
        id: '73',
        subdomain: 'forno-sintetico',
        admin: { email: 'forno-sintetico@koma.invalid' },
        activation: { temporaryAccessExpiresAt: '2099-01-01T00:00:00Z', token: body.admin_password },
        paths: { cashier: '/?view=caixa', publicMenu: '/c/forno-sintetico' },
        qa: {
          active: true,
          expiresAt: '2099-01-01T00:00:00Z',
          ...(body.recover_qa_link ? { qaMenuPath: '/c/forno-sintetico?qa_token=${qaToken}' } : {}),
          qaAccessToken: '${qaToken}',
        },
      });
    };
  `;
  const run = () => {
    const result = spawnSync(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(mockFetch),
      'scripts/koma-provision.mjs', '--stdin', '--apply', '--temporary-access',
      '--idempotency-key', 'test-retry', '--credentials-file', credentialsFile, '--json',
    ], {
      input: JSON.stringify({ subdomain: 'forno-sintetico', blueprint: {} }),
      encoding: 'utf8',
      env: { ...process.env, KOMA_PROVISIONING_API_TOKEN: 'synthetic-test-only' },
    });
    assert.equal(result.status, 0, result.stderr);
    const saved = JSON.parse(readFileSync(credentialsFile, 'utf8'));
    assert.equal(statSync(credentialsFile).mode & 0o777, 0o600);
    assert.ok(!result.stdout.includes(saved.password) && !result.stderr.includes(saved.password));
    assert.ok(!result.stdout.includes(qaToken) && !result.stderr.includes(qaToken));
    assert.equal(JSON.parse(result.stdout).urls.cashier, 'https://app.komafood.com.br/?view=caixa');
    return saved;
  };
  try {
    const first = run();
    assert.equal(first.restaurantId, '73');
    assert.equal(first.username, 'forno-sintetico@koma.invalid');
    assert.equal(first.qaMenuUrl, 'https://app.komafood.com.br/c/forno-sintetico#qa_token=' + qaToken);
    assert.deepEqual(run(), first);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
