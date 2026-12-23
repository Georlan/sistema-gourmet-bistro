import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const frontendLegal = readFileSync('src/legal/legalContentV38.ts', 'utf8');
const frontendEvidence = readFileSync('src/legal/legalEvidence.ts', 'utf8');
const backendLegal = readFileSync('backend/app/legal_config.py', 'utf8');

function capture(source: string, pattern: RegExp, label: string): string {
  const match = source.match(pattern);
  assert.ok(match?.[1], `não encontrou ${label}`);
  return match[1];
}

test('frontend e backend publicam a mesma versão e evidência jurídica', () => {
  const frontendVersion = capture(frontendLegal, /LEGAL_VERSION = '([^']+)'/, 'versão frontend');
  const backendVersion = capture(backendLegal, /LEGAL_VERSION = "([^"]+)"/, 'versão backend');
  const frontendCommit = capture(frontendEvidence, /LEGAL_SOURCE_COMMIT = '([0-9a-f]{40})'/, 'commit frontend');
  const backendCommit = capture(backendLegal, /LEGAL_SOURCE_COMMIT = "([0-9a-f]{40})"/, 'commit backend');
  const frontendBlob = capture(frontendEvidence, /LEGAL_SOURCE_BLOB_SHA = '([0-9a-f]{40})'/, 'blob frontend');
  const backendBlob = capture(backendLegal, /LEGAL_SOURCE_BLOB_SHA = "([0-9a-f]{40})"/, 'blob backend');

  assert.equal(backendVersion, frontendVersion);
  assert.equal(backendCommit, frontendCommit);
  assert.equal(backendBlob, frontendBlob);
});

test('proveniência aponta para o snapshot 3.8 real e congelado no commit informado', () => {
  const commit = capture(frontendEvidence, /LEGAL_SOURCE_COMMIT = '([0-9a-f]{40})'/, 'commit');
  const blob = capture(frontendEvidence, /LEGAL_SOURCE_BLOB_SHA = '([0-9a-f]{40})'/, 'blob');
  const bytes = readFileSync('src/legal/legalContentV38.ts');
  const actualBlob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  assert.equal(blob, actualBlob);
  const frozen = execFileSync('git', ['show', `${commit}:src/legal/legalContentV38.ts`]);
  assert.deepEqual(frozen, bytes);
});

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
