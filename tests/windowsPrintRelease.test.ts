import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { compareWindowsPrintVersions, resolveWindowsPrintReleaseConfig, verifyWindowsPrintRelease, verifyWindowsPrintPackage, windowsPrintDownloadUrl } from '../src/components/printing/windowsPrintRelease';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const release = {
  version: '2026.11.24.1',
  source_sha: 'b3364d032105438fb444f942a141a6eec59d25ba',
  sha256: 'a'.repeat(64),
  repository: 'Georlan/koma-print-test',
  tag: 'print-agent-1-b3364d032105',
  asset: 'KOMA-print-agent.zip',
};
function envelope(value: object, signer = privateKey) {
  const payload = JSON.stringify(value);
  return JSON.stringify({ payload, signature: sign('sha256', Buffer.from(payload), signer).toString('base64') });
}
const config = { repository: release.repository, publicKey: key, envelope: envelope(release) };

test('only signed approved version-specific Windows metadata unlocks download', async () => {
  const verified = await verifyWindowsPrintRelease(config);
  assert.deepEqual(verified, release);
  assert.equal(windowsPrintDownloadUrl(verified!), 'https://github.com/Georlan/koma-print-test/releases/download/print-agent-1-b3364d032105/KOMA-print-agent.zip');
});

test('absent config, invalid signature, untrusted repo and malformed data fail closed', async () => {
  const altered = JSON.parse(config.envelope);
  altered.payload = JSON.stringify({ ...release, sha256: 'b'.repeat(64) });
  for (const candidate of [
    {}, { ...config, envelope: JSON.stringify(altered) },
    { ...config, repository: 'Other/repo' },
    { ...config, envelope: envelope({ ...release, tag: 'latest' }) },
    { ...config, envelope: envelope({ ...release, asset: 'other.exe' }) },
    { ...config, envelope: envelope({ ...release, repository: 'Georlan/sistema-gourmet-bistro' }), repository: 'Georlan/sistema-gourmet-bistro' },
    { ...config, envelope: envelope({ ...release, tag: 'print-agent-1-deadbeefdead' }) },
    { ...config, envelope: envelope({ ...release, sha256: 'bad' }) },
    { ...config, envelope: 'not-json' },
    { ...config, publicKey: 'not-a-key' },
  ]) assert.equal(await verifyWindowsPrintRelease(candidate), null);
});

test('local package verification checks actual bytes against the signed digest', async () => {
  const bytes = 'test ZIP bytes';
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const verified = await verifyWindowsPrintRelease({ ...config, envelope: envelope({ ...release, sha256 }) });
  assert.ok(verified);
  assert.equal(await verifyWindowsPrintPackage(new Blob([bytes]), verified), true);
  assert.equal(await verifyWindowsPrintPackage(new Blob([bytes + 'tampered']), verified), false);
  assert.equal(await verifyWindowsPrintPackage(new Blob([]), verified), false);
});

test('default is the signed official pin; partial or explicitly disabled overrides fail closed', async () => {
  const official = await verifyWindowsPrintRelease(resolveWindowsPrintReleaseConfig({}));
  assert.ok(official);
  assert.equal(official.repository, 'Georlan/koma-print-distribution');
  assert.equal(await verifyWindowsPrintRelease(resolveWindowsPrintReleaseConfig({ repository: '' })), null);
  assert.equal(await verifyWindowsPrintRelease(resolveWindowsPrintReleaseConfig({ repository: config.repository })), null);
  assert.deepEqual(await verifyWindowsPrintRelease(resolveWindowsPrintReleaseConfig(config)), release);
});

test('version check compares numeric components and never asserts an unrecognized upgrade', () => {
  assert.equal(compareWindowsPrintVersions('2026.11.24.2', '2026.11.24.10'), -1);
  assert.equal(compareWindowsPrintVersions('2026.12.01.1', '2026.11.29.1'), 1);
  assert.equal(compareWindowsPrintVersions('2026.11.24.1', '2026.11.24.1'), 0);
  assert.equal(compareWindowsPrintVersions('2026.11.24.1-beta', '2026.11.24.1'), null);
  assert.equal(compareWindowsPrintVersions(undefined, '2026.11.24.1'), null);
  assert.equal(compareWindowsPrintVersions('2026.11.24.9999999999999999999999', '2026.11.24.1'), null);
});
