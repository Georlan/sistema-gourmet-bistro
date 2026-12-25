import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronRight,
  Pause,
  Play,
  Plus,
  Store,
  Wallet,
} from 'lucide-react';
import type { OnlineAvailabilityState } from '../../../domain/onlineAvailability';
import { formatShiftDuration } from '../shift/formatShiftDuration';
import { invalidateOnlineOrdersControlCache } from '../online-menu/onlineOrdersControlClient';

export type StoreInfo = (OnlineAvailabilityState & {
  opening: string | null;
  pauseStartedAt?: string | null;
  pauseActor?: string | null;
}) | null;

export interface CashierHojeAgoraProps {
  onlineMenu?: boolean;
  store?: StoreInfo;
  apiBaseUrl?: string;
  authorization?: string;
  nowTimestamp?: number;
  shiftOperator?: string;
  shiftCashBalance?: number;
  shiftState: 'open' | 'closed' | 'loading' | 'error';
  shiftDurationMinutes?: number;
  forgottenShift: boolean;
  pendingAcceptanceCount?: number;
  queueOldestMinutes?: number;
  chatHealth?: 'idle' | 'loading' | 'healthy' | 'degraded';
  waitingConversations?: number | null;
  waitingSince?: number | null;
  onNavigate: (navigationId: string) => void;
  canNavigate?: (navigationId: string) => boolean;
  onRetry: () => void;
  onOpenShift?: () => void;
  onNewOrder?: () => void;
  hideInlineStoreToggle?: boolean;
}

type ExceptionItem = {
  tone: 'amber' | 'wine';
  text: string;
  actionLabel?: string;
  onAction?: () => void;
};

/** Flat command surface: one priority exception, a separately confirmed old
 * conversation when present, store, cash shift and one primary emerald action.
 * The topbar owns unread counts; a confirmed waiting age is not an unread count.
 */
export function CashierHojeAgora({
  onlineMenu = false,
  store,
  apiBaseUrl,
  authorization,
  nowTimestamp,
  shiftState,
  shiftOperator,
  shiftCashBalance,
  shiftDurationMinutes,
  forgottenShift,
  pendingAcceptanceCount = 0,
  queueOldestMinutes,
  chatHealth,
  waitingConversations,
  waitingSince,
  onNavigate,
  canNavigate = () => true,
  onRetry,
  onOpenShift,
  onNewOrder,
  hideInlineStoreToggle = false,
}: CashierHojeAgoraProps) {
  const [storeBusy, setStoreBusy] = useState(false);
  const [optimisticPaused, setOptimisticPaused] = useState<boolean | null>(null);
  const [undoState, setUndoState] = useState<{ previousPaused: boolean; message: string } | null>(null);
  const [storeError, setStoreError] = useState<string | null>(null);
  const storeSeqRef = useRef(0);

  const serverPaused = store?.status === 'pausada';
  useEffect(() => {
    if (optimisticPaused !== null && store && serverPaused === optimisticPaused) {
      setOptimisticPaused(null);
    }
  }, [optimisticPaused, serverPaused, store]);
  const paused = optimisticPaused ?? serverPaused;
  const duration = formatShiftDuration(shiftDurationMinutes);
  const waitingMinutes = chatHealth === 'healthy' && waitingSince != null && nowTimestamp != null && Number.isFinite(waitingSince) && waitingSince <= nowTimestamp ? (nowTimestamp - waitingSince) / 60000 : null;
  const waitingAge = waitingMinutes != null && waitingMinutes >= 4 ? formatShiftDuration(waitingMinutes) : undefined;

  const pauseAge = (() => {
    const raw = store?.pauseStartedAt;
    const ts = typeof raw === 'string' ? Date.parse(raw) : raw;
    if (ts == null || !Number.isFinite(ts) || nowTimestamp == null || ts > nowTimestamp) return undefined;
    return formatShiftDuration((nowTimestamp - ts) / 60000);
  })();

  const canToggleStore = Boolean(onlineMenu && apiBaseUrl && canNavigate('online_pedidos'));

  const toggleStore = async (nextPaused: boolean, isUndo = false) => {
    if (!apiBaseUrl) return;
    const seq = ++storeSeqRef.current;
    setStoreBusy(true);
    setStoreError(null);
    const prevPaused = paused;
    setOptimisticPaused(nextPaused);
    try {
      const endpoint = nextPaused ? '/api/online-orders/pause' : '/api/online-orders/resume';
      const body = nextPaused
        ? JSON.stringify({ reason: 'Pausa manual', duration_minutes: null })
        : JSON.stringify({ reason: 'Reabertura manual' });
      const res = await fetch(`${apiBaseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authorization ? { Authorization: authorization } : {}),
        },
        body,
      });
      if (!res.ok) throw new Error('STORE_TOGGLE_FAILED');
      if (seq !== storeSeqRef.current) return;
      invalidateOnlineOrdersControlCache();
      window.dispatchEvent(new CustomEvent('koma_online_order_control_updated'));
      if (isUndo) {
        setUndoState(null);
      } else {
        setUndoState({
          previousPaused: prevPaused,
          message: nextPaused ? 'Loja pausada' : 'Loja reaberta',
        });
      }
    } catch {
      if (seq !== storeSeqRef.current) return;
      setOptimisticPaused(null);
      setStoreError('Não foi possível atualizar o estado da loja.');
    } finally {
      if (seq === storeSeqRef.current) setStoreBusy(false);
    }
  };

  // Single primary emerald button (never duplicated with exception action destination)
  const primary =
    paused && canNavigate('online_pedidos')
      ? {
          label: 'Reabrir loja',
          dest: 'online_pedidos',
          icon: <Play size={16} aria-hidden="true" />,
          run: () => (canToggleStore ? void toggleStore(false) : onNavigate('online_pedidos')),
        }
      : shiftState === 'closed' && canNavigate('caixa_turno_atual')
        ? {
            label: 'Abrir caixa',
            dest: 'caixa_turno_atual',
            icon: <Wallet size={16} aria-hidden="true" />,
            run: onOpenShift ?? (() => onNavigate('caixa_turno_atual')),
          }
        : shiftState === 'error'
          ? {
              label: 'Tentar novamente',
              dest: 'retry',
              icon: null,
              run: onRetry,
            }
          : forgottenShift && shiftState === 'open' && canNavigate('caixa_turno_atual')
            ? {
                label: 'Revisar turno',
                dest: 'caixa_turno_atual',
                icon: <Wallet size={16} aria-hidden="true" />,
                run: () => onNavigate('caixa_turno_atual'),
              }
            : onNewOrder
              ? {
                  label: 'Novo pedido',
                  dest: 'new_order',
                  icon: <Plus size={16} aria-hidden="true" />,
                  run: onNewOrder,
                }
              : canNavigate('vendas_pedidos')
                ? {
                    label: pendingAcceptanceCount > 0 && (queueOldestMinutes ?? 0) >= 4 ? 'Revisar fila' : 'Ver pedidos',
                    dest: 'vendas_pedidos',
                    icon: null,
                    run: () => onNavigate(pendingAcceptanceCount > 0 && (queueOldestMinutes ?? 0) >= 4 ? 'hoje_fila' : 'vendas_pedidos'),
                  }
                : null;

  // Deterministic 0 or 1 exception item (zero pixels when absent)
  const exception: ExceptionItem | null = (() => {
    if (pendingAcceptanceCount > 0 && (queueOldestMinutes ?? 0) >= 4) {
      const ageLabel = queueOldestMinutes != null ? ` · ${pendingAcceptanceCount > 1 ? 'mais antigo ' : ''}há ${formatShiftDuration(queueOldestMinutes) ?? `${Math.round(queueOldestMinutes)} min`}` : '';
      return {
        tone: (queueOldestMinutes ?? 0) >= 5 ? 'wine' : 'amber',
        text: `${pendingAcceptanceCount} ${pendingAcceptanceCount === 1 ? 'pedido' : 'pedidos'} aguardando aceite${ageLabel}`,
        actionLabel: canNavigate('vendas_pedidos') && primary?.dest !== 'vendas_pedidos' ? 'Revisar fila' : undefined,
        onAction: canNavigate('vendas_pedidos') && primary?.dest !== 'vendas_pedidos' ? () => onNavigate('hoje_fila') : undefined,
      };
    }
    if (shiftState === 'closed' && (!store || store.status === 'aberta') && primary?.dest !== 'caixa_turno_atual') {
      return {
        tone: 'wine',
        text: 'Caixa fechado com loja aberta',
        actionLabel: canNavigate('caixa_turno_atual') ? 'Abrir caixa' : undefined,
        onAction: canNavigate('caixa_turno_atual') ? (onOpenShift ?? (() => onNavigate('caixa_turno_atual'))) : undefined,
      };
    }
    if (paused && primary?.dest !== 'online_pedidos') {
      return {
        tone: 'amber',
        text: "Loja pausada",
      };
    }
    if (forgottenShift && shiftState === 'open' && primary?.dest !== 'caixa_turno_atual') {
      return {
        tone: 'amber',
        text: `Caixa aberto há ${duration ?? 'mais de 24h'}`,
        actionLabel: canNavigate('caixa_turno_atual') ? 'Revisar' : undefined,
        onAction: canNavigate('caixa_turno_atual') ? () => onNavigate('caixa_turno_atual') : undefined,
      };
    }
    return null;
  })();

  const shiftException = exception?.text.startsWith('Caixa aberto há');
  const shiftMeta = [shiftException ? null : duration, shiftOperator].filter(Boolean).join(' · ');
  const pauseReason = store?.pauseReason === 'Pausa rápida pela tela Hoje' ? 'Pausa manual' : store?.pauseReason;
  const pauseDeadline = store?.pauseUntil ? Date.parse(store.pauseUntil) : NaN;
  const returnLabel = Number.isFinite(pauseDeadline)
    ? `Retorno previsto ${new Intl.DateTimeFormat('pt-BR', {dateStyle:'short',timeStyle:'short',timeZone:'America/Fortaleza'}).format(pauseDeadline)}`
    : store?.status === 'pausada' ? 'Sem hora de retorno' : null;
  const storeMeta = paused
    ? [pauseAge ? `Há ${pauseAge}` : null, pauseReason || null, store?.pauseActor ? `Por ${store.pauseActor}` : null, returnLabel].filter(Boolean).join(' · ')
    : store?.opening
      ? `Abre às ${store.opening}`
      : null;

  const storeButtonVisible = canToggleStore && !paused && !hideInlineStoreToggle;

  return (
    <div className="koma-hoje__col">
      {exception && (
        <div
          role="status"
          aria-live="polite"
          className={`koma-hoje__exception koma-hoje__stagger koma-hoje__stagger--1${
            exception.tone === 'wine' ? ' koma-hoje__exception--wine' : ''
          }`}
        >
          <span className="koma-hoje__exception-copy">
            <AlertTriangle size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
            <span className="koma-hoje__exception-text">{exception.text}</span>
          </span>
          {exception.actionLabel && exception.onAction && (
            <button type="button" className="koma-hoje__exception-action" onClick={exception.onAction}>
              {exception.actionLabel}
            </button>
          )}
        </div>
      )}

      {waitingAge && waitingConversations != null && waitingConversations > 0 && canNavigate('hoje_conversas') && (
        <div role="status" className="koma-hoje__exception">
          <span className="koma-hoje__exception-copy"><AlertTriangle size={16} aria-hidden="true"/><span className="koma-hoje__exception-text">{waitingConversations} {waitingConversations === 1 ? 'conversa aguardando' : 'conversas aguardando'} · {waitingConversations > 1 ? 'mais antiga ' : ''}há {waitingAge}</span></span>
          <button type="button" className="koma-hoje__exception-action" onClick={() => onNavigate('hoje_conversas')}>Atender</button>
        </div>
      )}
      <section
        aria-label="Estado da operação"
        className="koma-hoje__surface koma-hoje__stagger koma-hoje__stagger--2"
      >
        {/* Linha Loja */}
        <div className="koma-hoje__row">
          <Store size={18} className="koma-hoje__row-icon" aria-hidden="true" />
          <div className="koma-hoje__row-body">
            <div className="koma-hoje__row-head">
              <span className="koma-hoje__row-label">Loja</span>
              {!onlineMenu ? (
                <span className="koma-hoje__status-text koma-hoje__status-text--neutral">Indisponível</span>
              ) : paused ? (
                <span className="koma-hoje__pill koma-hoje__pill--warning">Pausada</span>
              ) : store?.status === 'aberta' ? (
                <span className="koma-hoje__status-text koma-hoje__status-text--open">Aberta</span>
              ) : (
                <span className="koma-hoje__status-text koma-hoje__status-text--neutral">
                  {store?.label ?? 'A confirmar'}
                </span>
              )}
            </div>
            {storeMeta && <span className="koma-hoje__row-meta">{storeMeta}</span>}
          </div>

          {storeButtonVisible && (
            <button
              type="button"
              className="koma-hoje__store-btn"
              disabled={storeBusy}
              onClick={() => void toggleStore(true)}
            >
              <Pause size={14} aria-hidden="true" />
              <span>Pausar loja</span>
            </button>
          )}
        </div>

        {/* Linha Caixa */}
        <button
          type="button"
          className="koma-hoje__row"
          onClick={() => onNavigate('caixa_turno_atual')}
          disabled={!canNavigate('caixa_turno_atual')}
        >
          <Wallet size={18} className="koma-hoje__row-icon" aria-hidden="true" />
          <div className="koma-hoje__row-body">
            <div className="koma-hoje__row-head">
              <span className="koma-hoje__row-label">Caixa</span>
              {shiftState === 'open' ? (
                <span className="koma-hoje__status-text koma-hoje__status-text--open">Aberto</span>
              ) : shiftState === 'closed' ? (
                <span className="koma-hoje__pill koma-hoje__pill--wine">Fechado</span>
              ) : shiftState === 'loading' ? (
                <span className="koma-hoje__status-text koma-hoje__status-text--neutral">Carregando</span>
              ) : (
                <span className="koma-hoje__status-text koma-hoje__status-text--neutral">A confirmar</span>
              )}
            </div>
            {shiftState === 'open' && shiftMeta && (
              <span className="koma-hoje__row-meta">{shiftMeta}</span>
            )}
            {shiftState === 'open' && typeof shiftCashBalance === 'number' && Number.isFinite(shiftCashBalance) && (
              <span className="koma-hoje__row-meta">Dinheiro esperado: {new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(shiftCashBalance)}</span>
            )}
          </div>
          <ChevronRight size={16} className="koma-hoje__row-icon" aria-hidden="true" />
        </button>

        {undoState && (
          <div className="koma-hoje__undo" role="status" aria-live="polite">
            <span>{undoState.message}</span>
            <button
              type="button"
              className="koma-hoje__undo-btn"
              disabled={storeBusy}
              onClick={() => void toggleStore(undoState.previousPaused, true)}
            >
              Desfazer
            </button>
          </div>
        )}
        {storeError && (
          <div className="koma-hoje__undo" role="alert">
            <span>{storeError}</span>
          </div>
        )}
      </section>

      {primary && (
        <div className="koma-hoje__stagger koma-hoje__stagger--3">
          <button
            type="button"
            className="koma-hoje__primary"
            disabled={storeBusy && primary.dest === 'online_pedidos'}
            onClick={primary.run}
          >
            {primary.icon}
            <span>{primary.label}</span>
          </button>
        </div>
      )}
    </div>
  );
}
