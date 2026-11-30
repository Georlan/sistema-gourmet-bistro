import { useCallback, useEffect, useRef, useState } from 'react';
import { probeLocalAgent, queryLoopbackPermission, type LocalConnection } from './localAgentConnection';

/** Scope is the authenticated session: callbacks from a previous store are ignored. */
export function useLocalPrintAgent(scope: string, enabled = true) {
  const scopeRef = useRef(scope); scopeRef.current = scope;
  const permissionRef = useRef<PermissionStatus | null>(null);
  // Never discover this computer just because someone opened a tenant's settings.
  const explicitlyConnectedRef = useRef(false);
  const requestRef = useRef<AbortController | null>(null);
  const preferredPortRef = useRef(17654);
  const [snapshot, setSnapshot] = useState<LocalConnection & { scope: string }>({ scope, status: 'checking', identity: null });
  const publish = useCallback((next: LocalConnection) => {
    if (scopeRef.current !== scope) return;
    setSnapshot(previous => previous.scope === scope && previous.status === next.status
      && previous.identity?.agent_id === next.identity?.agent_id ? previous : { ...next, scope });
  }, [scope]);

  const refresh = useCallback(async (interactive = false) => {
    if (!enabled || scopeRef.current !== scope || requestRef.current) return null;
    explicitlyConnectedRef.current = true;
    const permission = permissionRef.current?.state || 'unsupported';
    if (permission === 'denied' || (permission === 'prompt' && !interactive)) {
      const status = permission === 'denied' ? 'permission_denied' : 'permission_prompt';
      publish({ status, identity: null });
      return status;
    }
    const controller = new AbortController(); requestRef.current = controller;
    if (interactive) publish({ status: 'checking', identity: null });
    try {
      const result = await probeLocalAgent({ permission, interactive, signal: controller.signal, preferredPort: preferredPortRef.current });
      if (requestRef.current !== controller || scopeRef.current !== scope) return null;
      // Permission may have changed while the browser prompt was visible.
      const current = permissionRef.current?.state;
      const next: LocalConnection = current === 'denied' ? { status: 'permission_denied', identity: null }
        : current === 'prompt' ? { status: 'permission_prompt', identity: null } : result;
      if (next.status === 'ready' && next.port) preferredPortRef.current = next.port;
      publish(next);
      return next.status;
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
    }
  }, [scope, publish, enabled]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let permission: PermissionStatus | null = null;
    const changed = () => {
      if (!active || scopeRef.current !== scope) return;
      if (permission?.state === 'denied' || permission?.state === 'prompt') {
        requestRef.current?.abort(); requestRef.current = null;
        publish({ status: permission.state === 'denied' ? 'permission_denied' : 'permission_prompt', identity: null });
      } else if (explicitlyConnectedRef.current) {
        // Re-check only after a deliberate attempt on this device.
        void refresh();
      } else {
        publish({ status: 'unavailable', identity: null });
      }
    };
    permissionRef.current = null;
    explicitlyConnectedRef.current = false;
    preferredPortRef.current = 17654;
    void (async () => {
      permission = await queryLoopbackPermission(navigator.permissions);
      if (!active || scopeRef.current !== scope) return;
      permissionRef.current = permission;
      permission?.addEventListener('change', changed);
      // Permission lookup is local browser state, not a network probe. The
      // user must explicitly choose to connect this computer.
      publish({
        status: permission?.state === 'denied' ? 'permission_denied'
          : permission?.state === 'prompt' ? 'permission_prompt' : 'unavailable',
        identity: null,
      });
    })();
    return () => {
      active = false;
      permission?.removeEventListener('change', changed);
      requestRef.current?.abort(); requestRef.current = null;
    };
  }, [scope, refresh, publish, enabled]);

  const connection: LocalConnection = !enabled ? { status: 'unavailable', identity: null }
    : snapshot.scope === scope ? snapshot : { status: 'checking', identity: null };
  return { ...connection, refresh, connect: () => refresh(true) };
}
