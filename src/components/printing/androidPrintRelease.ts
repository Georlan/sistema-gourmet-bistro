export const ANDROID_PRINT_PACKAGE = 'br.com.koma.print.app';
const repository = 'Georlan/koma-print-distribution';
const asset = 'KOMA-Print-Android.apk';
const hash = /^[0-9a-f]{64}$/;
const version = /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/;

export type AndroidRelease = { version: string; version_code: number; sha256: string; tag: string; certificate_sha256: string };

export async function verifyAndroidRelease(publicKey?: string, envelope?: string, certificate?: string): Promise<AndroidRelease | null> {
  if (!publicKey || !envelope || !certificate || !hash.test(certificate) || !globalThis.crypto?.subtle) return null;
  try {
    const { payload, signature } = JSON.parse(envelope);
    if (typeof payload !== 'string' || typeof signature !== 'string') return null;
    const decode = (value: string) => Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
    const key = await crypto.subtle.importKey('spki', decode(publicKey),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if ((key.algorithm as RsaKeyAlgorithm).modulusLength < 2048
      || !await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(signature), new TextEncoder().encode(payload))) return null;
    const p = JSON.parse(payload);
    if (p.repository !== repository || p.asset !== asset || p.package !== ANDROID_PRINT_PACKAGE
      || p.certificate_sha256 !== certificate || typeof p.sha256 !== 'string' || !hash.test(p.sha256)
      || typeof p.version !== 'string' || !version.test(p.version)
      || !Number.isInteger(p.version_code) || p.version_code < 4 || p.version_code > 2100000000
      || typeof p.source_sha !== 'string' || !/^[0-9a-f]{40}$/.test(p.source_sha)
      || p.tag !== `print-android-${p.version_code}-${p.source_sha.slice(0, 12)}`) return null;
    return { version: p.version, version_code: p.version_code, sha256: p.sha256, tag: p.tag, certificate_sha256: p.certificate_sha256 };
  } catch {
    return null;
  }
}

/** Ignore the packaged pin if any deployment override is supplied. Partial overrides fail closed. */
export function resolveAndroidPrintRelease(
  inputs: readonly [key?: string, envelope?: string, certificate?: string],
  published: { publicKey: string; envelope: { payload: string; signature: string }; certificate: string },
): Promise<AndroidRelease | null> {
  return inputs.some(value => value !== undefined)
    ? verifyAndroidRelease(...inputs)
    : verifyAndroidRelease(published.publicKey, JSON.stringify(published.envelope), published.certificate);
}

export function androidPrintDownloadUrl(release: AndroidRelease): string {
  return `https://github.com/${repository}/releases/download/${release.tag}/${asset}`;
}

export function androidPrintUpdateAvailable(installed: string | undefined, latest: string): boolean | null {
  const clean = installed?.replace(/-android$/, '');
  if (!clean || !version.test(clean) || !version.test(latest)) return null;
  const a = clean.split('.').map(Number);
  const b = latest.split('.').map(Number);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

export async function verifyAndroidApk(file: Blob, release: AndroidRelease): Promise<boolean> {
  if (!crypto?.subtle || file.size < 1 || file.size > 64 * 1024 * 1024) return false;
  try {
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    return actual === release.sha256;
  } catch {
    return false;
  }
}
