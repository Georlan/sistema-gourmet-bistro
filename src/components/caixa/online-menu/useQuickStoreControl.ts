import { useCallback, useEffect, useRef, useState } from 'react';

type Action = 'pause' | 'resume';
type Request = { scope: string; action: Action };

/** Navigation-only intent: no operational write, no persistent storage. */
export function useQuickStoreControl(scope: string, active: boolean) {
  const [request, setRequest] = useState<Request | null>(null);
  const currentRef = useRef({ scope, active, request });
  currentRef.current = { scope, active, request };

  const requestQuickStoreControl = (action: Action) => setRequest({ scope, action });
  const consumeQuickStoreControl = useCallback((action: Action) => {
    const current = currentRef.current;
    if (!current.active || current.request?.scope !== current.scope || current.request.action !== action) return false;
    current.request = null;
    setRequest(null);
    return true;
  }, []);

  useEffect(() => {
    if (request && (request.scope !== scope || !active)) setRequest(null);
  }, [scope, active, request]);

  return {
    quickStoreControl: active && request?.scope === scope ? request.action : null,
    requestQuickStoreControl,
    consumeQuickStoreControl,
  };
}
