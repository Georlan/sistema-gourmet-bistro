// Explicit client registration only; never infer authorization from a redirect
// host, a fetched CIMD document, or the caller's requested client_id.
export function authorizedClients(env) {
  const clients = env.MCP_CLIENTS_JSON ? JSON.parse(env.MCP_CLIENTS_JSON)
    : { [env.MCP_CLIENT_ID]: [env.MCP_REDIRECT_URI] };
  if (!clients || Array.isArray(clients) || typeof clients !== 'object' ||
      Object.keys(clients).length < 1 || Object.keys(clients).length > 16) throw new Error('Invalid client configuration');
  for (const [id, redirects] of Object.entries(clients)) {
    if (!id || id === 'undefined' || !Array.isArray(redirects) || !redirects.length || redirects.length > 8 ||
        redirects.some(uri => { try { const u = new URL(uri); return u.protocol !== 'https:' || u.username || u.password || u.hash; } catch { return true; } })) {
      throw new Error('Invalid client registration');
    }
  }
  return clients;
}
export const clientAllowed = (env, id, redirect) => {
  const clients = authorizedClients(env);
  return Object.hasOwn(clients, id) && (redirect === undefined || clients[id].includes(redirect));
};
