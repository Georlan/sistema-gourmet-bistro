function unavailable() {
  return Response.json({ error: 'temporarily_unavailable' }, { status: 503,
    headers: { 'Cache-Control': 'no-store', 'Retry-After': '2' } });
}

function authorityMode(env) {
  const requested = env.OAUTH_AUTHORITY ?? 'legacy-kv';
  const hasKv = Boolean(env.OAUTH_KV);
  const hasDurable = Boolean(env.OAUTH_STATE);
  if (requested === 'legacy-kv' && hasKv && !hasDurable) return 'legacy_kv';
  if ((requested === 'isolated-durable' || requested === 'durable-production') && hasDurable && !hasKv) return 'durable';
  // Never fall back silently or run with dual-write split authority.
  return 'invalid_config';
}

export async function dispatchOAuthAuthority(request, env, legacyFetch) {
  const storage = authorityMode(env);
  if (storage === 'invalid_config') return { response: unavailable(), storage, fault: 'authority_config' };
  try {
    const response = storage === 'durable'
      ? await env.OAUTH_STATE.get(env.OAUTH_STATE.idFromName('issuer-v1')).fetch(request)
      : await legacyFetch();
    return { response, storage };
  } catch {
    // Transport failure is not revocation. Never retry against another store.
    return { response: unavailable(), storage, fault: 'authority_transport' };
  }
}
