// Deterministic, non-secret state migration helpers between KV and Durable Object SQLite.
// Preserves original grant deadlines and rejects orphaned tokens to avoid resurrecting
// revoked authorizations across KV eventual consistency windows.

const encoder = new TextEncoder();
const DURABLE_PREFIXES = new Set(['grant', 'token', 'client', 'cimd']);

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(value)));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function keyPrefix(key) {
  return String(key || '').split(':')[0] || 'other';
}

export async function buildSanitizedManifest(entries) {
  const countsByPrefix = {};
  let minExpires = null;
  let maxExpires = null;
  const canonical = [];

  const sorted = [...entries].sort((a, b) => String(a.key).localeCompare(String(b.key)));
  for (const item of sorted) {
    const prefix = keyPrefix(item.key);
    countsByPrefix[prefix] = (countsByPrefix[prefix] || 0) + 1;
    if (typeof item.expiration === 'number' && Number.isFinite(item.expiration)) {
      minExpires = minExpires === null ? item.expiration : Math.min(minExpires, item.expiration);
      maxExpires = maxExpires === null ? item.expiration : Math.max(maxExpires, item.expiration);
    }
    canonical.push({
      prefix,
      keyHash: await sha256Hex(item.key),
      valueHash: await sha256Hex(item.value),
      expiration: item.expiration ?? null,
    });
  }

  const manifestSha256 = await sha256Hex(JSON.stringify(canonical));
  return {
    totalEntries: sorted.length,
    countsByPrefix,
    minExpires,
    maxExpires,
    manifestSha256,
  };
}

export async function reconcileKvSnapshot(entries, nowSec = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(entries)) throw new Error('Snapshot entries must be an array');

  const liveGrants = new Set();
  const candidates = [];
  let droppedExpired = 0;
  let droppedOrphanTokens = 0;
  let droppedTransient = 0;

  for (const raw of entries) {
    if (!raw || typeof raw.key !== 'string' || typeof raw.value !== 'string') {
      throw new Error('Invalid snapshot entry');
    }
    const expiration = raw.expiration === undefined ? null : raw.expiration;
    if (expiration !== null && (typeof expiration !== 'number' || !Number.isFinite(expiration))) {
      throw new Error('Invalid snapshot entry expiration');
    }
    if (expiration !== null && expiration <= nowSec) {
      droppedExpired++;
      continue;
    }
    const prefix = keyPrefix(raw.key);
    if (!DURABLE_PREFIXES.has(prefix)) {
      droppedTransient++;
      continue;
    }
    if (prefix === 'grant') {
      const parts = raw.key.split(':');
      if (parts.length < 3 || !parts[1] || !parts[2]) continue;
      liveGrants.add(`${parts[1]}:${parts[2]}`);
    }
    candidates.push({ key: raw.key, value: raw.value, expiration });
  }

  const retained = [];
  for (const entry of candidates) {
    if (keyPrefix(entry.key) === 'token') {
      const parts = entry.key.split(':');
      const grantRef = parts.length >= 4 ? `${parts[1]}:${parts[2]}` : '';
      if (!liveGrants.has(grantRef)) {
        droppedOrphanTokens++;
        continue;
      }
    }
    retained.push(entry);
  }

  const manifest = await buildSanitizedManifest(retained);
  return {
    entries: retained,
    dropped: {
      expired: droppedExpired,
      orphanTokens: droppedOrphanTokens,
      transient: droppedTransient,
    },
    manifest,
  };
}

export async function importSnapshotIntoDurableStore(
  store,
  reconciledEntries,
  nowSec = Math.floor(Date.now() / 1000),
  { atomic = true, hookPerEntry = null } = {},
) {
  const reconciled = await reconcileKvSnapshot(reconciledEntries, nowSec);
  if (atomic && typeof store.putBatch === 'function') {
    await store.putBatch(reconciled.entries, hookPerEntry);
  } else {
    for (const entry of reconciled.entries) {
      if (hookPerEntry) hookPerEntry(entry);
      const options = entry.expiration !== null ? { expiration: entry.expiration } : {};
      await store.put(entry.key, entry.value, options);
    }
  }
  return {
    imported: reconciled.entries.length,
    atomic: Boolean(atomic && typeof store.putBatch === 'function'),
    dropped: reconciled.dropped,
    manifest: reconciled.manifest,
  };
}

export async function verifyParity(sourceEntries, targetEntries, nowSec = Math.floor(Date.now() / 1000)) {
  const source = await reconcileKvSnapshot(sourceEntries, nowSec);
  const target = await reconcileKvSnapshot(targetEntries, nowSec);
  return {
    ok: source.manifest.manifestSha256 === target.manifest.manifestSha256,
    sourceManifest: source.manifest,
    targetManifest: target.manifest,
    dropped: source.dropped,
  };
}

export async function exportSnapshotFromDurableStore(store, nowSec = Math.floor(Date.now() / 1000)) {
  const all = [];
  for (const prefix of ['grant:', 'token:', 'client:', 'cimd:']) {
    let cursor = '';
    while (true) {
      const page = await store.list({ prefix, cursor, limit: 1000 });
      for (const item of page.keys) {
        const value = await store.get(item.name);
        if (typeof value === 'string') {
          all.push({
            key: item.name,
            value,
            expiration: typeof item.expiration === 'number' ? item.expiration : null,
          });
        }
      }
      if (page.list_complete || !page.cursor) break;
      cursor = page.cursor;
    }
  }
  const reconciled = await reconcileKvSnapshot(all, nowSec);
  return {
    entries: reconciled.entries,
    manifest: reconciled.manifest,
  };
}
