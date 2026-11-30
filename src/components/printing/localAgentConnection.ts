/** Read-only discovery of the existing companion. Never pairs or prints. */
export interface LocalAgentIdentity {
  status: string;
  service: string;
  agent_id: string;
  adapter?: string;
  platform?: string;
}

export type LocalConnectionStatus = 'checking' | 'ready' | 'permission_prompt' | 'permission_denied' | 'unavailable';
export interface LocalConnection {
  status: LocalConnectionStatus;
  identity: LocalAgentIdentity | null;
  port?: number;
}
type PermissionQuery = Pick<Permissions, 'query'>;

export async function queryLoopbackPermission(api: PermissionQuery | undefined): Promise<PermissionStatus | null> {
  if (!api) return null;
  // New Chromium separates this computer from LAN devices. The older combined
  // name remains a fallback; LAN permission alone does not grant loopback.
  for (const name of ['loopback-network', 'local-network-access']) {
    try { return await api.query({ name: name as PermissionName }); }
    catch { /* Legacy browsers keep their existing discovery contract. */ }
  }
  return null;
}

export async function probeLocalAgent({ permission, interactive = false, signal,
  fetcher = fetch, timeoutMs = interactive ? 30_000 : 450, preferredPort = 17654,
}: {
  permission: PermissionState | 'unsupported';
  interactive?: boolean;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  preferredPort?: number;
}): Promise<LocalConnection> {
  if (permission === 'denied') return { status: 'permission_denied', identity: null };
  if (permission === 'prompt' && !interactive) return { status: 'permission_prompt', identity: null };
  if (signal?.aborted) return { status: 'unavailable', identity: null };
  const controllers = new Set<AbortController>();
  const ports = Array.from({ length: 11 }, (_, index) => 17654 + index);
  const preferred = ports.includes(preferredPort) ? preferredPort : 17654;
  let settled = false;
  let found!: (value: { identity: LocalAgentIdentity; port: number } | null) => void;
  const firstIdentity = new Promise<{ identity: LocalAgentIdentity; port: number } | null>(resolve => {
    found = value => { if (!settled) { settled = true; resolve(value); } };
  });
  const cancelled = () => found(null);
  signal?.addEventListener('abort', cancelled, { once: true });
  const attempt = async (port: number) => {
    const controller = new AbortController();
    controllers.add(controller);
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timeout = setTimeout(abort, timeoutMs);
    try {
      const options: RequestInit & { targetAddressSpace: 'loopback' } = {
        signal: controller.signal, cache: 'no-store', targetAddressSpace: 'loopback',
      };
      const response = await fetcher(`http://127.0.0.1:${port}/agent/identity`, options);
      if (!response.ok) return null;
      const data = await response.json();
      if (controller.signal.aborted || signal?.aborted || data?.service !== 'koma-print-agent'
        || data.status !== 'ready' || typeof data.agent_id !== 'string' || !data.agent_id.trim()) return null;
      found({ identity: data as LocalAgentIdentity, port });
      return data as LocalAgentIdentity;
    } catch { return null; }
    finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      controllers.delete(controller);
    }
  };
  // Give the last verified port (or the canonical port) a short head start.
  // A healthy common installation needs only one GET. Fall back to all legacy
  // ports when necessary, without waiting for an unrelated hung local service.
  let primaryDone = false;
  let fallbackStarted = false;
  let fallbackDone = false;
  const finishIfExhausted = () => {
    if (primaryDone && fallbackDone) found(null);
  };
  const fallback = () => {
    if (settled || fallbackStarted) return;
    fallbackStarted = true;
    void Promise.all(ports.filter(port => port !== preferred).map(attempt)).then(() => {
      fallbackDone = true;
      finishIfExhausted();
    });
  };
  // Do not race a browser permission prompt with ten additional requests.
  const fallbackTimer = permission === 'prompt' ? undefined : setTimeout(fallback, 150);
  void attempt(preferred).then(identity => {
    primaryDone = true;
    if (!identity) fallback();
    finishIfExhausted();
  });
  const discovered = await firstIdentity;
  if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
  signal?.removeEventListener('abort', cancelled);
  for (const controller of controllers) controller.abort();
  if (signal?.aborted || !discovered) return { status: 'unavailable', identity: null };
  return { status: 'ready', ...discovered };
}
