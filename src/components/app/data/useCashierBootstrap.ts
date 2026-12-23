import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../../../config/api';
import { snapshotFetch } from '../../../utils/snapshotFetch';
import { orderUpdateAffects } from '../../../utils/orderUpdate';
import { isPendingDeliveryComanda } from '../../caixa/orders/deliveryOrderProjection';
export type DigitalBootstrap = { active: unknown[]; pending: unknown[] };

/** Read the digital snapshot alongside salon bootstrap, then hand
 * ownership to the mounted cashier. Retain hints received before that handoff. */
export function useCashierBootstrap(scope: string, enabled: boolean, getHeaders: () => Record<string, string>) {
  const [snapshot, setSnapshot] = useState<{ scope: string; data?: DigitalBootstrap } | null>(null);
  const handoffReady = useRef(false);
  const refreshAfterMount = useRef(false);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const consume = useCallback(() => {
    if (scopeRef.current !== scope) return;
    handoffReady.current = true;
    if (refreshAfterMount.current) {
      refreshAfterMount.current = false;
      window.dispatchEvent(new CustomEvent('koma_orders_updated', { detail: { resources: ['digital'] } }));
    }
  }, [scope]);
  const headersRef = useRef(getHeaders);
  headersRef.current = getHeaders;
  useEffect(() => {
    if (!enabled || !scope) return;
    handoffReady.current = false;
    const controller = new AbortController();
    refreshAfterMount.current = false;
    let published = false;
    let reading = false;
    let dirty = false;
    const read = async () => {
      if (published) { refreshAfterMount.current = true; return; }
      if (reading) { dirty = true; return; }
      reading = true;
      setSnapshot(null);
      try {
        // Publish by the second read even in a continuous burst. The mounted
        // owner reconciles hints that arrived during this last read or render.
        for (let attempt = 0; attempt < 2; attempt++) {
          dirty = false;
          let data: DigitalBootstrap | undefined;
          try {
            const headers = headersRef.current();
            const response = await snapshotFetch(`${API_BASE_URL}/comandas/delivery/ativos`, { headers, signal: controller.signal });
            if (!response.ok) throw new Error('DIGITAL_BOOTSTRAP_HTTP');
            const active = await response.json();
            if (!Array.isArray(active)) throw new Error('DIGITAL_BOOTSTRAP_PAYLOAD');
            data = { active, pending: active.filter(isPendingDeliveryComanda) };
          } catch {
            // The mounted digital owner provides its error state and recovery.
          }
          if (controller.signal.aborted) return;
          if (dirty && attempt === 0) continue;
          published = true;
          refreshAfterMount.current = dirty && Boolean(data);
          setSnapshot({ scope, data });
          return;
        }
      } finally { reading = false; }
    };
    const onUpdate = (event: Event) => {
      if (!handoffReady.current && orderUpdateAffects(event, 'digital')) void read();
    };
    window.addEventListener('koma_orders_updated', onUpdate);
    void read();
    return () => {
      handoffReady.current = false;
      controller.abort();
      window.removeEventListener('koma_orders_updated', onUpdate);
    };
  }, [scope, enabled]);
  return { consume, ready: !enabled || snapshot?.scope === scope, data: snapshot?.scope === scope ? snapshot.data : undefined };
}
