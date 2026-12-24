import { useEffect } from 'react';
import type { CaixaPanelProps } from '../cashierContracts';

type Props = Pick<CaixaPanelProps, 'isWsConnected' | 'onInitialDigitalSnapshotConsumed'> & {
  hasInitialDigitalSnapshot: boolean;
  activeTab: string;
  needsCouriers: boolean;
  motoboysLoadState?: 'idle' | 'loading' | 'loaded' | 'error';
  fetchTurno: () => Promise<void>;
  fetchDeliveryOrders: () => Promise<void>;
  fetchMotoboys: () => Promise<void>;
  fetchConfiguracoes: () => Promise<void>;
};

/** Owns realtime state, effects and actions; composition supplies only cross-feature dependencies. */
export function useCashierRealtime({
  isWsConnected,
  onInitialDigitalSnapshotConsumed,
  hasInitialDigitalSnapshot,
  activeTab,
  needsCouriers,
  motoboysLoadState = 'idle',
  fetchTurno,
  fetchDeliveryOrders,
  fetchMotoboys,
  fetchConfiguracoes,
}: Props) {
  useEffect(() => {
    fetchTurno();
    if (!hasInitialDigitalSnapshot) fetchDeliveryOrders();
    fetchConfiguracoes();
    onInitialDigitalSnapshotConsumed?.();
  }, []);

  useEffect(() => {
    if (needsCouriers && motoboysLoadState === 'idle') {
      void fetchMotoboys();
    }
  }, [needsCouriers, motoboysLoadState]);

  // Browsers can suspend timers and socket delivery while the cashier tab is in
  // the background without immediately marking the WebSocket as disconnected.
  // Reconcile once when the operator comes back instead of waiting for another
  // socket invalidation or introducing a second polling loop.
  useEffect(() => {
    if (activeTab !== 'operacao' && activeTab !== 'inicio') return;

    let lastResumeRefreshAt = 0;
    const reconcileOnResume = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastResumeRefreshAt < 750) return;
      lastResumeRefreshAt = now;
      void Promise.allSettled([fetchTurno(), fetchDeliveryOrders()]);
    };

    // App owns the digital invalidation on network recovery, even if WS stalls.
    const resumeShift = () => {
      if (document.hidden) return;
      lastResumeRefreshAt = Date.now();
      void fetchTurno();
    };
    window.addEventListener('focus', reconcileOnResume);
    window.addEventListener('pageshow', reconcileOnResume);
    window.addEventListener('online', resumeShift);
    document.addEventListener('visibilitychange', reconcileOnResume);
    return () => {
      window.removeEventListener('focus', reconcileOnResume);
      window.removeEventListener('pageshow', reconcileOnResume);
      window.removeEventListener('online', resumeShift);
      document.removeEventListener('visibilitychange', reconcileOnResume);
    };
  }, [activeTab]);

  // Orders/tables fallback belongs to App; this timer refreshes only cashier resources.
  // Contingência apenas quando o WebSocket estiver indisponível. Com a conexão
  // saudável, os eventos são a fonte de verdade e não há polling concorrente.
  useEffect(() => {
    if (isWsConnected || (activeTab !== 'operacao' && activeTab !== 'inicio')) return;
    const refreshIfVisible = () => {
      if (!document.hidden && navigator.onLine) {
        fetchTurno();
        fetchDeliveryOrders();
      }
    };
    const interval = setInterval(refreshIfVisible, 12000);
    return () => clearInterval(interval);
  }, [isWsConnected, activeTab]);

  return {};
}
