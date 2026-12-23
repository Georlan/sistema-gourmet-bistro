// Finite idle + absolute lifetime, opt-in for NEW grants in isolated staging.
// Defaults preserve the existing one-hour binding. No runtime policy change
// may retroactively extend a grant authorized under an earlier policy.
export function lifetime(env) {
  const idle = Number(env.GRANT_IDLE_TTL_SECONDS ?? 3600);
  const absolute = Number(env.GRANT_MAX_TTL_SECONDS ?? 3600);
  if (![idle, absolute].every(n => Number.isSafeInteger(n) && n >= 60 && n <= 2_592_000) || idle > absolute) {
    throw new Error('Invalid finite grant lifetime');
  }
  return { idle, absolute };
}
export function grantProperties(env, redirectUri) {
  const policy = lifetime(env);
  return { redirectUri, idleTTL: policy.idle, bindingExpiresAt: Math.floor(Date.now() / 1000) + policy.absolute };
}
export function renewalLifetime(env, props) {
  if (!props?.bindingExpiresAt) return; // legacy grants keep their original expiry
  const policy = lifetime(env);
  const remaining = props.bindingExpiresAt - Math.floor(Date.now() / 1000);
  const ttl = Math.min(props.idleTTL, policy.idle, policy.absolute, remaining);
  if (ttl < 60) return null; // provider's minimum storage TTL; never extend expiry
  return { accessTokenTTL: Math.min(600, ttl), refreshTokenTTL: ttl, refreshTokenIdleTTL: ttl };
}
