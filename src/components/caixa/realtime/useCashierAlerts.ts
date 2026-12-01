import { useCallback, useEffect, useRef, useState } from 'react';
import { isCashierTableOrder } from '../../../domain/cashierOrderProjection';
import { deriveFinancialState } from '../../../domain/operationalState';
import type { Order } from '../../../types';
import type { DeliveryOrderView } from '../orders/cashierWorkspaceTypes';

type Props = {
  orders: Order[];
  deliveryOrders: DeliveryOrderView[];
  pendingAcceptanceOrders: DeliveryOrderView[];
  hasDeliverySnapshot?: boolean;
  restaurantId?: number;
};

/** Owns alerts state, effects and actions; composition supplies only cross-feature dependencies. */
export function useCashierAlerts({ orders, deliveryOrders, pendingAcceptanceOrders, hasDeliverySnapshot = true, restaurantId }: Props) {
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioUnlockedRef = useRef(false);
  const lastDigitalAlertAtRef = useRef<number | null>(null);
  const [audioReady, setAudioReady] = useState(false);

  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    return localStorage.getItem('@koma:sound_enabled') !== 'false';
  });

  const playOrderAlert = useCallback(
    (type: 'new_order' | 'bill_requested' | 'delivery_pending' | 'test' = 'new_order') => {
      if (type !== 'test' && (!soundEnabled || !audioUnlockedRef.current)) return;
      if (type === 'delivery_pending') {
        const now = performance.now();
        if (lastDigitalAlertAtRef.current !== null && now - lastDigitalAlertAtRef.current < 250) return;
        lastDigitalAlertAtRef.current = now;
      }
      try {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') {
          if (type !== 'test') return;
          void ctx.resume().then(() => {
            audioUnlockedRef.current = ctx.state === 'running';
            setAudioReady(audioUnlockedRef.current);
          }).catch(() => {
            audioUnlockedRef.current = false;
            setAudioReady(false);
          });
        } else if (ctx.state === 'running') {
          audioUnlockedRef.current = true;
          setAudioReady(true);
        }
        const t = ctx.currentTime;

        if (type === 'new_order') {
          // Um único bipe curto confirma um novo pedido.
          const notes = [{ freq: 783.99, start: 0, dur: 0.18, vol: 0.34 }];
          notes.forEach(({ freq, start, dur, vol }) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(freq, t + start);
            gain.gain.setValueAtTime(0.001, t + start);
            gain.gain.exponentialRampToValueAtTime(vol, t + start + 0.03);
            gain.gain.exponentialRampToValueAtTime(0.001, t + start + dur);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(t + start);
            osc.stop(t + start + dur + 0.05);
          });
        } else if (type === 'bill_requested') {
          const notes = [
            { freq: 1046.5, start: 0, dur: 0.14, vol: 0.35 },
            { freq: 783.99, start: 0.14, dur: 0.28, vol: 0.4 },
          ];
          notes.forEach(({ freq, start, dur, vol }) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(freq, t + start);
            gain.gain.setValueAtTime(0.001, t + start);
            gain.gain.exponentialRampToValueAtTime(vol, t + start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, t + start + dur);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(t + start);
            osc.stop(t + start + dur + 0.05);
          });
        } else if (type === 'delivery_pending' || type === 'test') {
          const notes = [
            { freq: 880, start: 0, dur: 0.15, vol: 0.64 },
            { freq: 1318.51, start: 0.18, dur: 0.16, vol: 0.71 },
            { freq: 1046.5, start: 0.37, dur: 0.23, vol: 0.66 },
          ];
          notes.forEach(({ freq, start, dur, vol }) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(freq, t + start);
            gain.gain.setValueAtTime(0.001, t + start);
            gain.gain.exponentialRampToValueAtTime(vol, t + start + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.001, t + start + dur);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(t + start);
            osc.stop(t + start + dur + 0.05);
          });
        }
      } catch {
        /* audio context unavailable */
      }
    },
    [soundEnabled]
  );

  const activateAudio = useCallback(async () => {
    try {
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const ready = ctx.state === 'running';
      audioUnlockedRef.current = ready;
      setAudioReady(ready);
      if (!ready) return false;

      setSoundEnabled(true);
      localStorage.setItem('@koma:sound_enabled', 'true');
      playOrderAlert('test');
      return true;
    } catch {
      audioUnlockedRef.current = false;
      setAudioReady(false);
      return false;
    }
  }, [playOrderAlert]);

  const toggleSound = () => {
    if (soundEnabled) {
      setSoundEnabled(false);
      localStorage.setItem('@koma:sound_enabled', 'false');
      return;
    }
    void activateAudio();
  };

  useEffect(() => {
    let disposed = false;
    const unlock = () => {
      try {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'running') {
          audioUnlockedRef.current = true;
          setAudioReady(true);
          return;
        }
        void ctx.resume().then(() => {
          if (disposed) return;
          audioUnlockedRef.current = ctx.state === 'running';
          setAudioReady(audioUnlockedRef.current);
        }).catch(() => {
          if (disposed) return;
          audioUnlockedRef.current = false;
          setAudioReady(false);
        });
      } catch {
        audioUnlockedRef.current = false;
        setAudioReady(false);
      }
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      disposed = true;
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      audioUnlockedRef.current = false;
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => {});
    };
  }, []);

  // Pedidos presenciais e digitais têm donos de alerta separados. Assim um
  // pedido online nunca toca como pedido de mesa e depois toca de novo como digital.
  const isInitialOrdersMountRef = useRef(true);
  const prevOrdersSignatureRef = useRef({ itemsCount: 0, billRequestedCount: 0 });

  useEffect(() => {
    const active = orders.filter(
      (o) =>
        !String(o.id || '').startsWith('temp-') &&
        o.status !== 'fechada' &&
        o.status !== 'cancelado' &&
        isCashierTableOrder(o)
    );
    const itemsCount = active.reduce((sum, o) => sum + (o.itens ? o.itens.length : 0), 0);
    const billRequestedCount = active.filter(
      (o) =>
        deriveFinancialState([o, { statusComanda: (o as any).status_comanda }], {
          hasPendingPayment: (o as any).contaPedida === true,
        }) === 'AWAITING_PAYMENT'
    ).length;

    if (isInitialOrdersMountRef.current) {
      isInitialOrdersMountRef.current = false;
      prevOrdersSignatureRef.current = { itemsCount, billRequestedCount };
      return;
    }

    const prev = prevOrdersSignatureRef.current;
    if (billRequestedCount > prev.billRequestedCount) {
      playOrderAlert('bill_requested');
    } else if (itemsCount > prev.itemsCount) {
      playOrderAlert('new_order');
    }

    prevOrdersSignatureRef.current = { itemsCount, billRequestedCount };
  }, [orders, playOrderAlert]);

  const knownDigitalOrderIdsRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    knownDigitalOrderIdsRef.current = null;
    lastDigitalAlertAtRef.current = null;
  }, [restaurantId]);

  // Ignore initial hydration and status changes. A new online order in the
  // live snapshot also sounds if it goes straight to the Kanban.
  useEffect(() => {
    if (!hasDeliverySnapshot) return;
    const incoming = [...deliveryOrders, ...pendingAcceptanceOrders];
    const known = knownDigitalOrderIdsRef.current;
    if (known === null) {
      knownDigitalOrderIdsRef.current = new Set(incoming.map(order => String(order.id)));
      return;
    }
    const pendingIds = new Set(pendingAcceptanceOrders.map(order => String(order.id)));
    let hasArrival = false;
    for (const order of incoming) {
      const id = String(order.id);
      if (known.has(id)) continue;
      known.add(id);
      if (pendingIds.has(id) || order.status === 'pendente' || order.status === 'analise'
        || (order.origemOperacional === 'cardapio'
        && (order.status === 'aceito' || order.status === 'producao'))) hasArrival = true;
    }
    if (hasArrival) playOrderAlert('delivery_pending');
  }, [deliveryOrders, pendingAcceptanceOrders, hasDeliverySnapshot, restaurantId, playOrderAlert]);

  // The queue has one repeat timer, never one timer per order. It stops
  // once the last pending order leaves, the sound is muted, or Caixa unmounts.
  const hasPending = pendingAcceptanceOrders.length > 0;
  useEffect(() => {
    if (!hasDeliverySnapshot || !soundEnabled || !audioReady || !hasPending) return;
    playOrderAlert('delivery_pending');
    const timer = window.setInterval(() => playOrderAlert('delivery_pending'), 4000);
    return () => window.clearInterval(timer);
  }, [hasDeliverySnapshot, hasPending, soundEnabled, audioReady, restaurantId, playOrderAlert]);

  return { soundEnabled, audioReady, activateAudio, toggleSound, playOrderAlert };
}
