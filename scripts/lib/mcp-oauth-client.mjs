// Official OAuth 2.1 + PKCE S256 MCP HTTP client for KÔMA-controlled agents and scripts.
// Implements RFC 9728 discovery, singleflight refresh on 401, and backoff without
// discarding credentials on transient 429/503 responses.
import { createHash, randomBytes } from 'node:crypto';

export function buildPkcePair() {
  const verifier = randomBytes(40).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge, method: 'S256' };
}

export function parseRetryAfterMs(headerValue, fallbackMs = 2000) {
  if (!headerValue) return fallbackMs;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(60_000, Math.max(50, Math.round(seconds * 1000)));
  }
  return fallbackMs;
}

export class McpOAuthReconnectError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = 'McpOAuthReconnectError';
    this.code = code;
    this.status = status;
  }
}

export class KomaMcpOAuthClient {
  constructor({
    resourceUrl,
    clientId,
    fetchImpl = fetch,
    tokenStore,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    maxTransientRetries = 2,
    protocolVersion = '2026-07-28',
  }) {
    this.resourceUrl = String(resourceUrl);
    this.clientId = String(clientId);
    this.fetchImpl = fetchImpl;
    this.tokenStore = tokenStore;
    this.sleep = sleep;
    this.maxTransientRetries = maxTransientRetries;
    this.protocolVersion = protocolVersion;
    this._refreshPromise = null;
    this._issuerMetadata = null;
  }

  async discover() {
    if (this._issuerMetadata) return this._issuerMetadata;
    const url = new URL(this.resourceUrl);
    const protectedResourceUrl = `${url.origin}/.well-known/oauth-protected-resource${url.pathname}`;
    const prRes = await this.fetchImpl(protectedResourceUrl, { method: 'GET' });
    if (!prRes.ok) {
      throw new McpOAuthReconnectError('discovery_failed', `Protected resource metadata HTTP ${prRes.status}`, prRes.status);
    }
    const pr = await prRes.json();
    const issuer = pr.authorization_servers?.[0];
    if (!issuer) {
      throw new McpOAuthReconnectError('discovery_failed', 'Missing authorization_servers in metadata');
    }
    const asRes = await this.fetchImpl(`${String(issuer).replace(/\/+$/, '')}/.well-known/oauth-authorization-server`, { method: 'GET' });
    if (!asRes.ok) {
      throw new McpOAuthReconnectError('issuer_discovery_failed', `Authorization server metadata HTTP ${asRes.status}`, asRes.status);
    }
    this._issuerMetadata = await asRes.json();
    return this._issuerMetadata;
  }

  async refreshAccessToken() {
    if (this._refreshPromise) return this._refreshPromise;
    this._refreshPromise = (async () => {
      const current = await this.tokenStore.get();
      if (!current?.refresh_token) {
        throw new McpOAuthReconnectError('reauth_required', 'No refresh_token available');
      }
      const meta = await this.discover();
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: current.refresh_token,
        client_id: this.clientId,
        resource: this.resourceUrl,
      });

      for (let attempt = 0; attempt <= this.maxTransientRetries; attempt++) {
        const res = await this.fetchImpl(meta.token_endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        });
        if (res.status === 200) {
          const nextPair = await res.json();
          const merged = {
            ...current,
            ...nextPair,
            refresh_token: nextPair.refresh_token || current.refresh_token,
            updated_at: Date.now(),
          };
          await this.tokenStore.set(merged);
          return merged;
        }
        if (res.status === 429 || res.status === 503) {
          if (attempt < this.maxTransientRetries) {
            await this.sleep(parseRetryAfterMs(res.headers.get('Retry-After')));
            continue;
          }
          throw new McpOAuthReconnectError('issuer_unavailable', `Token endpoint HTTP ${res.status}`, res.status);
        }
        const errPayload = await res.json().catch(() => ({}));
        if (errPayload.error === 'invalid_grant' || res.status === 400 || res.status === 401) {
          await this.tokenStore.clear?.();
          throw new McpOAuthReconnectError('reauth_required', errPayload.error_description || 'Refresh grant rejected', res.status);
        }
        throw new McpOAuthReconnectError('refresh_failed', `Unexpected token HTTP ${res.status}`, res.status);
      }
    })();
    try {
      return await this._refreshPromise;
    } finally {
      this._refreshPromise = null;
    }
  }

  async callMcp(method, params = {}) {
    let creds = await this.tokenStore.get();
    if (!creds?.access_token) {
      if (creds?.refresh_token) {
        creds = await this.refreshAccessToken();
      } else {
        throw new McpOAuthReconnectError('reauth_required', 'Missing OAuth credentials');
      }
    }

    let refreshedOnce = false;
    for (let attempt = 0; attempt <= this.maxTransientRetries + 1; attempt++) {
      const res = await this.fetchImpl(this.resourceUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.access_token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'Mcp-Protocol-Version': this.protocolVersion,
          'Mcp-Method': method,
          ...(params?.name ? { 'Mcp-Name': String(params.name) } : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              protocolVersion: this.protocolVersion,
              clientCapabilities: {},
              ...(params?._meta || {}),
            },
          },
        }),
      });

      if (res.status === 200) {
        return res.json();
      }
      if (res.status === 401 && !refreshedOnce) {
        refreshedOnce = true;
        creds = await this.refreshAccessToken();
        continue;
      }
      if (res.status === 403) {
        throw new McpOAuthReconnectError('insufficient_scope', 'Access denied due to insufficient scope', 403);
      }
      if (res.status === 429 || res.status === 503) {
        if (attempt < this.maxTransientRetries) {
          await this.sleep(parseRetryAfterMs(res.headers.get('Retry-After')));
          continue;
        }
        throw new McpOAuthReconnectError('temporarily_unavailable', `MCP returned HTTP ${res.status}`, res.status);
      }
      throw new McpOAuthReconnectError('mcp_http_error', `MCP HTTP ${res.status}`, res.status);
    }
  }
}
