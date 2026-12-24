/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../../../config/api';
import { snapshotFetch } from '../../../utils/snapshotFetch';
import './cashierChatAttention.css';
import {
  consumeCashierChatEvents,
  type CashierChatStreamSnapshot,
} from './cashierChatRealtime';

export type CashierChatHealth = 'idle' | 'loading' | 'healthy' | 'degraded';

export function oldestUnreadLabel(oldest: number | null, now: number): string | null {
  if (oldest === null || !Number.isFinite(oldest) || oldest > now) return null;
  const minutes = Math.floor((now - oldest) / 60000);
  if (!minutes) return 'Nova mensagem não lida';
  const duration = minutes < 60 ? `${minutes} min`
    : minutes < 1440 ? `${Math.floor(minutes / 60)} h`
    : `${Math.floor(minutes / 1440)} d`;
  return `Não lida mais antiga há ${duration}`;
}

function reportUnreadFailure(error: unknown) {
  console.warn('Falha ao atualizar não lidas do chat do Caixa:', error);
}

export function useCashierChat(apiBaseUrl: string, authorization: string) {
  const requestGeneration = useRef(0);
  const unreadRetryTimer = useRef<number | null>(null);
  const chatAudioCtxRef = useRef<AudioContext | null>(null);
  const chatAudioUnlockedRef = useRef(false);
  const soundedMessageIdsRef = useRef<Set<string>>(new Set());
  const realtimeSequenceRef = useRef(0);
  const [chatRealtimeEvent, setChatRealtimeEvent] = useState<CashierChatStreamSnapshot | null>(null);
  const [isChatDrawerOpen, setIsChatDrawerOpen] = useState(false);
  const [chatUnreadCount, setChatUnreadCount] = useState(0);
  const [oldestUnreadAt, setOldestUnreadAt] = useState<number | null>(null);
  const [waitingConversations,setWaitingConversations] = useState<number|null>(null);
  const [oldestWaitingAt,setOldestWaitingAt] = useState<number|null>(null);
  const [chatUnreadStatus, setChatUnreadStatus] = useState<CashierChatHealth>('idle');

  const playChatMessageAlert = useCallback(() => {
    if (localStorage.getItem('@koma:sound_enabled') === 'false' || !chatAudioUnlockedRef.current) return;

    try {
      if (!chatAudioCtxRef.current || chatAudioCtxRef.current.state === 'closed') {
        chatAudioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      const ctx = chatAudioCtxRef.current;
      if (ctx.state !== 'running') return;

      const t = ctx.currentTime;
      // Chat usa dois "toques" graves iguais, sem contorno melódico. A assinatura
      // fica deliberadamente distante dos alertas agudos de pedido/delivery.
      const notes = [
        { freq: 440.0, start: 0, dur: 0.06, vol: 0.24 },
        { freq: 440.0, start: 0.18, dur: 0.07, vol: 0.2 },
      ];

      notes.forEach(({ freq, start, dur, vol }) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t + start);
        gain.gain.setValueAtTime(0.001, t + start);
        gain.gain.exponentialRampToValueAtTime(vol, t + start + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.001, t + start + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t + start);
        osc.stop(t + start + dur + 0.025);
      });
    } catch {
      // Web Audio indisponível: o badge visual continua sendo a fonte de atenção.
    }
  }, []);

  const maybePlayChatMessageAlert = useCallback((data: Record<string, unknown> | null) => {
    if (data?.sender_type !== 'customer') return;
    const messageId = typeof data?.id === 'string' ? data.id : null;
    if (!messageId || soundedMessageIdsRef.current.has(messageId)) return;

    soundedMessageIdsRef.current.add(messageId);
    if (soundedMessageIdsRef.current.size > 200) {
      const oldest = soundedMessageIdsRef.current.values().next().value;
      if (oldest) soundedMessageIdsRef.current.delete(oldest);
    }
    playChatMessageAlert();
  }, [playChatMessageAlert]);

  const clearUnreadRetry = useCallback(() => {
    if (unreadRetryTimer.current === null) return;
    window.clearTimeout(unreadRetryTimer.current);
    unreadRetryTimer.current = null;
  }, []);

  const fetchUnread = useCallback(async () => {
    clearUnreadRetry();
    const generation = ++requestGeneration.current;
    if (!authorization) {
      setChatUnreadCount(0);
      setOldestUnreadAt(null);
      setWaitingConversations(null);setOldestWaitingAt(null);
      setChatUnreadStatus('idle');
      return;
    }

    setChatUnreadStatus((current) => current === 'idle' ? 'loading' : current);
    const base = apiBaseUrl || API_BASE_URL;
    const read = async (allowRetry: boolean) => {
      let transient = true;
      try {
        const response = await snapshotFetch(`${base}/api/caixa/conversas/unread-count`, {
          headers: { Authorization: authorization },
          cache: 'no-store',
        });
        transient = response.status === 408 || [502, 503, 504].includes(response.status);
        if (!response.ok) {
          throw new Error(`Unread count unavailable (${response.status}).`);
        }
        const data = await response.json();
        if (generation !== requestGeneration.current) return;
        const total = data?.active_unread ?? data?.total_unread;
        const first = data?.active_unread == null ? data?.oldest_unread_at : data.oldest_active_at;
        if (!Number.isSafeInteger(total) || total < 0) {
          throw new Error('Unread count returned an invalid payload.');
        }
        setChatUnreadCount(total);
        setOldestUnreadAt(total && typeof first === 'string'
          ? Date.parse(first) : null);
        const waiting = data?.active_waiting_conversations;
        const waitTime = typeof data?.oldest_waiting_at==='string'?Date.parse(data.oldest_waiting_at):null;
        setWaitingConversations(Number.isSafeInteger(waiting)&&waiting>=0?waiting:null);
        setOldestWaitingAt(waiting>0&&waitTime!==null&&Number.isFinite(waitTime)?waitTime:null);
        setChatUnreadStatus('healthy');
      } catch (error) {
        if (generation !== requestGeneration.current) return;
        // UNKNOWN nunca vira ZERO. Preserve o último total durante a recuperação.
        setChatUnreadStatus('degraded');
        if (allowRetry && transient && !document.hidden) {
          unreadRetryTimer.current = window.setTimeout(() => {
            unreadRetryTimer.current = null;
            if (generation === requestGeneration.current && !document.hidden) void read(false);
          }, 1500);
        } else {
          reportUnreadFailure(error);
        }
      }
    };
    await read(true);
  }, [apiBaseUrl, authorization, clearUnreadRetry]);

  useEffect(() => {
    const unlockChatAudio = () => {
      try {
        if (!chatAudioCtxRef.current || chatAudioCtxRef.current.state === 'closed') {
          chatAudioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
        }
        const ctx = chatAudioCtxRef.current;
        if (ctx.state === 'running') {
          chatAudioUnlockedRef.current = true;
          return;
        }
        void ctx.resume()
          .then(() => {
            chatAudioUnlockedRef.current = ctx.state === 'running';
          })
          .catch(() => {
            chatAudioUnlockedRef.current = false;
          });
      } catch {
        chatAudioUnlockedRef.current = false;
      }
    };

    window.addEventListener('pointerdown', unlockChatAudio, { passive: true });
    window.addEventListener('keydown', unlockChatAudio, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlockChatAudio);
      window.removeEventListener('keydown', unlockChatAudio);
    };
  }, []);

  useEffect(() => {
    if (!authorization) {
      setChatUnreadCount(0);
      setOldestUnreadAt(null);
      setWaitingConversations(null);setOldestWaitingAt(null);
      setChatUnreadStatus('idle');
      return;
    }

    // Não reaproveitar o último resumo enquanto outro operador ou loja entra.
    setChatUnreadCount(0);
    setOldestUnreadAt(null);
      setWaitingConversations(null);setOldestWaitingAt(null);
    setChatUnreadStatus('loading');
    setChatRealtimeEvent(null);
    setIsChatDrawerOpen(false);
    // Defer unread badge fetch slightly so it does not compete with critical
    // cashier bootstrap reads (tables/orders/config) when multiple stores open.
    const initialUnreadTimer = window.setTimeout(() => {
      if (!stopped) void fetchUnread();
    }, 350);
    const controller = new AbortController();
    const base = apiBaseUrl || API_BASE_URL;
    let fallbackInterval: number | null = null;
    let reconnectTimer: number | null = null;
    let stopped = false;
    let hasOpenedOnce = false;

    const stopFallback = () => {
      if (fallbackInterval !== null) {
        window.clearInterval(fallbackInterval);
        fallbackInterval = null;
      }
    };

    const startFallback = () => {
      if (fallbackInterval !== null) return;
      fallbackInterval = window.setInterval(() => {
        if (!document.hidden) void fetchUnread();
      }, 30000);
    };

    const connect = () => {
      if (stopped || controller.signal.aborted) return;
      void consumeCashierChatEvents({
        url: `${base}/api/caixa/conversas/events`,
        authorization,
        signal: controller.signal,
        onOpen: () => {
          const isReconnect = hasOpenedOnce;
          hasOpenedOnce = true;
          stopFallback();
          if (isReconnect) {
            void fetchUnread();
            realtimeSequenceRef.current += 1;
            setChatRealtimeEvent({
              event: 'reconnected',
              data: null,
              sequence: realtimeSequenceRef.current,
            });
          }
        },
        onEvent: ({ event, data }) => {
          if (event === 'connected') {
            realtimeSequenceRef.current += 1;
            setChatRealtimeEvent({ event: 'reconnected', data: null, sequence: realtimeSequenceRef.current });
          }
          if (event !== 'connected') {
            realtimeSequenceRef.current += 1;
            setChatRealtimeEvent({
              event,
              data,
              sequence: realtimeSequenceRef.current,
            });
          }
          if (event === 'new_message') {
            maybePlayChatMessageAlert(data);
          }
          // Uma resposta da equipe altera a espera, ainda que não altere a leitura.
          // Encerrar um pedido também pode remover não lidas da fila.
          const affectsCashierUnread = (
            event === 'new_message' && (data?.sender_type === 'customer' || data?.sender_type === 'staff')
          ) || (
            event === 'read_update' && data?.reader === 'staff'
          );
          if (affectsCashierUnread || event === 'status_changed') {
            void fetchUnread();
          }
        },
      }).catch((error) => {
        if (stopped || controller.signal.aborted) return;
        setChatUnreadStatus('degraded');
        reportUnreadFailure(error);
        startFallback();
        reconnectTimer = window.setTimeout(connect, 5000);
      });
    };

    connect();
    const handleVisibility = () => {
      if (!document.hidden) void fetchUnread();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleVisibility);

    return () => {
      stopped = true;
      window.clearTimeout(initialUnreadTimer);
      requestGeneration.current += 1;
      clearUnreadRetry();
      controller.abort();
      stopFallback();
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleVisibility);
    };
  }, [apiBaseUrl, authorization, clearUnreadRetry, fetchUnread, maybePlayChatMessageAlert]);

  useEffect(() => {
    const cleanTitle = document.title.replace(/^\(\d+\)\s*/, '');
    document.title = chatUnreadCount > 0
      ? `(${chatUnreadCount}) ${cleanTitle}`
      : cleanTitle;
    return () => {
      document.title = cleanTitle;
    };
  }, [chatUnreadCount]);

  return {
    isChatDrawerOpen,
    setIsChatDrawerOpen,
    chatUnreadCount,
    chatUnreadStatus,
    chatRealtimeEvent,
    oldestUnreadAt,
    waitingConversations,
    oldestWaitingAt,
    refreshChatUnreadCount: fetchUnread,
  };
}
