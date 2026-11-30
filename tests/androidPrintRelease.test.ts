import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { resolveAndroidPrintRelease, verifyAndroidRelease, androidPrintDownloadUrl, androidPrintUpdateAvailable, verifyAndroidApk } from '../src/components/printing/androidPrintRelease';

import official from '../src/components/printing/androidPrintPublishedRelease.json';

const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const apk = new Blob(['test only']);
const cert = 'f'.repeat(64);
const payload = { repository: 'Georlan/koma-print-distribution', asset: 'KOMA-Print-Android.apk',
  package: 'br.com.koma.print.app', source_sha: 'a'.repeat(40), tag: 'print-android-4-aaaaaaaaaaaa',
  sha256: createHash('sha256').update('test only').digest('hex'), certificate_sha256: cert,
  version: '1.3.0', version_code: 4 };
function signed(data: unknown) {
  const value = JSON.stringify(data);
  return JSON.stringify({ payload: value, signature: sign('sha256', Buffer.from(value), pair.privateKey).toString('base64') });
}
test('Android shows only a release with the pinned signer, package and exact asset, and checks the APK locally', async () => {
  const r = await verifyAndroidRelease(key, signed(payload), cert);
  assert.ok(r);
  assert.equal(androidPrintDownloadUrl(r), 'https://github.com/Georlan/koma-print-distribution/releases/download/print-android-4-aaaaaaaaaaaa/KOMA-Print-Android.apk');
  assert.equal(await verifyAndroidApk(apk, r), true);
  assert.equal(await verifyAndroidApk(new Blob(['changed']), r), false);
  for (const modified of [{ package: 'other' }, { repository: 'other/repo' }, { asset: 'debug.apk' },
    { tag: '../../x' }, { version_code: 3 }, { certificate_sha256: '1'.repeat(64) }]) {
    assert.equal(await verifyAndroidRelease(key, signed({ ...payload, ...modified }), cert), null);
  }
  assert.equal(await verifyAndroidRelease(key, signed(payload).replace('1.3.0', '1.3.1'), cert), null);
  assert.equal(await verifyAndroidRelease(key, signed(payload), undefined), null);
});
test('Android update never recommends downgrades or reinstalling a known current version', () => {
  assert.equal(androidPrintUpdateAvailable('1.1.0-android', '1.3.0'), true);
  assert.equal(androidPrintUpdateAvailable('1.3.0-android', '1.3.0'), false);
  assert.equal(androidPrintUpdateAvailable('1.10.0-android', '1.3.0'), false);
  assert.equal(androidPrintUpdateAvailable(undefined, '1.3.0'), null);
});

test('the packaged Android release is signed and environment overrides fail closed', async () => {
  const r = await resolveAndroidPrintRelease([], official);
  assert.ok(r);
  assert.equal(r.certificate_sha256, official.certificate);
  assert.match(androidPrintDownloadUrl(r), /print-android-[0-9]+-[a-f0-9]{12}\/KOMA-Print-Android\.apk$/);
  assert.equal(await resolveAndroidPrintRelease([key], official), null);
  assert.equal(await resolveAndroidPrintRelease(['', '', ''], official), null);
  assert.ok(await resolveAndroidPrintRelease([key, signed(payload), cert], official));
});
