import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('auditoria de contraste lê os tokens do Início mesmo com import de CSS', () => {
  const result = spawnSync(process.execPath, ['scripts/light_mode_contrast_check.mjs'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /hoje-wine-ink/);
  assert.match(result.stdout, /Modo claro e escuro aprovados/);
});
