import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const frontendEvidence = readFileSync('src/legal/legalEvidence.ts', 'utf8');
const backendLegal = readFileSync('backend/app/legal_config.py', 'utf8');

function capture(source: string, pattern: RegExp, label: string): string {
  const match = source.match(pattern);
  assert.ok(match?.[1], `não encontrou ${label}`);
  return match[1];
}

for (const [suffix, version, path] of [
  ['V38', '3.8', 'src/legal/legalContentV38.ts'],
  ['V381', '3.8.1', 'src/legal/legalContentV381.ts'],
] as const) {
  test(`snapshot PF ${version}: versão e comprovante frontend/backend congelados`, () => {
    const frontendVersion = capture(readFileSync(path, 'utf8'), /LEGAL_VERSION = '([^']+)'/, 'versão frontend');
    const backendTuple = new RegExp(`_PF_BUNDLE_${suffix} = \\(\\s*"([^"]+)",\\s*"([0-9a-f]{40})",\\s*"([0-9a-f]{40})"`).exec(backendLegal);
    assert.ok(backendTuple);
    const commit = capture(frontendEvidence, new RegExp(`LEGAL_SOURCE_COMMIT_${suffix} = '([0-9a-f]{40})'`), 'commit frontend');
    const blob = capture(frontendEvidence, new RegExp(`LEGAL_SOURCE_BLOB_SHA_${suffix} = '([0-9a-f]{40})'`), 'blob frontend');
    assert.deepEqual([frontendVersion, commit, blob], backendTuple.slice(1,4));
    const bytes = readFileSync(path);
    const actual = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
    assert.equal(actual,blob);
    assert.deepEqual(execFileSync('git',['show',`${commit}:${path}`]),bytes);
  });
}

test('snapshot 3.7 permanece congelado e imutável para proveniência histórica', () => {
  const historicalCommit = '03427cae3ff5ee38c177d90b02fb9b2cbe7e9904';
  const historicalBlob = 'ef71bf434db62906db0d0430a1afbbd08b634347';
  const bytes = readFileSync('src/legal/legalContentV37.ts');
  const actualBlob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  assert.equal(historicalBlob, actualBlob);
  const frozen = execFileSync('git', ['show', `${historicalCommit}:src/legal/legalContentV37.ts`]);
  assert.deepEqual(frozen, bytes);
});

test('snapshot 3.5 permanece congelado e imutável para proveniência histórica', () => {
  const historicalCommit = '59f1024523c66c814c403425aac993e0fab9cd15';
  const historicalBlob = '5abbaf4325c2c4531c31b9e6f910dc6c97b045bb';
  const bytes = readFileSync('src/legal/legalContentV35.ts');
  const actualBlob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  assert.equal(historicalBlob, actualBlob);
  const frozen = execFileSync('git', ['show', `${historicalCommit}:src/legal/legalContentV35.ts`]);
  assert.deepEqual(frozen, bytes);
});

test('snapshot 3.4 permanece congelado e imutável para proveniência histórica', () => {
  const historicalCommit = '95f1cae2af41bb5b09181c141ee460df534f619c';
  const historicalBlob = 'd425a9e803cab0be0ed787c7c658677d5ae4cfdc';
  const bytes = readFileSync('src/legal/legalContentV34.ts');
  const actualBlob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  assert.equal(historicalBlob, actualBlob);
  const frozen = execFileSync('git', ['show', `${historicalCommit}:src/legal/legalContentV34.ts`]);
  assert.deepEqual(frozen, bytes);
});

test('snapshot 3.6 permanece congelado e imutável para proveniência histórica', () => {
  const historicalCommit = 'c52acb2ed6652fe4ebfaadccd76c0cb5d2b44703';
  const historicalBlob = 'e04f39191df88b845bf10c43ae26b18de5af751b';
  const bytes = readFileSync('src/legal/legalContentV36.ts');
  const actualBlob = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  assert.equal(historicalBlob, actualBlob);
  const frozen = execFileSync('git', ['show', historicalCommit + ':src/legal/legalContentV36.ts']);
  assert.deepEqual(frozen, bytes);
});
