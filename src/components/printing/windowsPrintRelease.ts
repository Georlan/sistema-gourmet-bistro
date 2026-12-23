import published from "./windowsPrintPublishedRelease.json";

/** Signed, version-specific distribution metadata. No arbitrary remote commands. */
export interface WindowsPrintRelease {
  version: string;
  source_sha: string;
  sha256: string;
  repository: string;
  tag: string;
  asset: 'KOMA-print-agent.zip';
}

export type ReleaseConfig = { repository?: string; publicKey?: string; envelope?: string };

// The checked-in pin is public trust data for an already published release.
// Never combine a partly configured deployment override with that trust data.
export function resolveWindowsPrintReleaseConfig(override: ReleaseConfig): ReleaseConfig {
  if (Object.values(override).some(value => value !== undefined)) return override;
  return { repository: published.repository, publicKey: published.publicKey, envelope: JSON.stringify(published.envelope) };
}

const repoPattern = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/;
const tagPattern = /^print-agent-[0-9]+-[a-f0-9]{12}$/;
const versionPattern = /^20\d{2}\.\d{2}\.\d{2}\.\d+$/;
const shaPattern = /^[a-f0-9]{64}$/;
const sourcePattern = /^[a-f0-9]{40}$/;

export function compareWindowsPrintVersions(installed: string | undefined, offered: string): -1 | 0 | 1 | null {
  if (!installed || !versionPattern.test(installed) || !versionPattern.test(offered)) return null;
  const left = installed.split('.').map(Number);
  const right = offered.split('.').map(Number);
  if (![...left, ...right].every(Number.isSafeInteger)) return null;
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

export async function verifyWindowsPrintRelease(config: ReleaseConfig, cryptoApi: Crypto = globalThis.crypto): Promise<WindowsPrintRelease | null> {
  if (!config.repository || !repoPattern.test(config.repository) || config.repository.toLowerCase() === 'georlan/sistema-gourmet-bistro'
    || !config.publicKey || !config.envelope || !cryptoApi?.subtle) return null;
  try {
    const envelope = JSON.parse(config.envelope);
    if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') return null;
    const key = await cryptoApi.subtle.importKey('spki', decodeBase64(config.publicKey),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if (key.algorithm.name !== 'RSASSA-PKCS1-v1_5' || (key.algorithm as RsaKeyAlgorithm).modulusLength < 2048) return null;
    const valid = await cryptoApi.subtle.verify('RSASSA-PKCS1-v1_5', key,
      decodeBase64(envelope.signature), new TextEncoder().encode(envelope.payload));
    if (!valid) return null;
    const payload = JSON.parse(envelope.payload);
    if (payload.repository !== config.repository || payload.asset !== 'KOMA-print-agent.zip'
      || typeof payload.tag !== 'string' || !tagPattern.test(payload.tag)
      || typeof payload.version !== 'string' || !versionPattern.test(payload.version)
      || typeof payload.sha256 !== 'string' || !shaPattern.test(payload.sha256)
      || typeof payload.source_sha !== 'string' || !sourcePattern.test(payload.source_sha)
      || !payload.tag.endsWith(payload.source_sha.slice(0, 12))) return null;
    return { version: payload.version, source_sha: payload.source_sha, sha256: payload.sha256,
      repository: payload.repository, tag: payload.tag, asset: payload.asset };
  } catch {
    return null;
  }
}

export function windowsPrintDownloadUrl(release: WindowsPrintRelease): string {
  return `https://github.com/${release.repository}/releases/download/${release.tag}/${release.asset}`;
}

/** Check the selected local ZIP without uploading it or executing its contents. */
export async function verifyWindowsPrintPackage(file: Blob, release: WindowsPrintRelease, cryptoApi: Crypto = globalThis.crypto): Promise<boolean> {
  // Keep the check bounded even if the operator accidentally chooses another file.
  if (!cryptoApi?.subtle || !shaPattern.test(release.sha256) || file.size === 0 || file.size > 128 * 1024 * 1024) return false;
  try {
    const digest = await cryptoApi.subtle.digest('SHA-256', await file.arrayBuffer());
    const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    return actual === release.sha256;
  } catch {
    return false;
  }
}
