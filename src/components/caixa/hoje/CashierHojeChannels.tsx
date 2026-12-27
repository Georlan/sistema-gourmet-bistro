import { IfoodMerchantStatus } from './IfoodMerchantStatus';
import { PresencialControlRow } from '../settings/PresencialControlRow';
import type { PresencialControl } from '../settings/usePresencialControl';
import React, { useEffect, useRef, useState } from 'react';
import {
  Bike,
  ChevronRight,
  Globe,
  Pause,
  ShoppingBag,
  Store,
  UtensilsCrossed,
} from 'lucide-react';
import type { StoreInfo } from './CashierHojeAgora';
import type { EffectiveChannel } from '../online-menu/OnlineOrderEmergencyControl';
import { invalidateOnlineOrdersControlCache } from '../online-menu/onlineOrdersControlClient';

export type OrderChannelType = 'delivery' | 'retirada' | 'consumo_local';

export interface ChannelUndoState {
  label: string;
  previousTypes: OrderChannelType[];
  afterTypes: OrderChannelType[];
}

export function sameOrderTypeSet(
  a: readonly OrderChannelType[] | null | undefined,
  b: readonly OrderChannelType[] | null | undefined,
): boolean {
  if (!a || !b) return false;
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

export function reconcileChannelUndoWithServer(
  undo: ChannelUndoState | null,
  serverTypes: readonly OrderChannelType[] | null | undefined,
): ChannelUndoState | null {
  if (!undo || !serverTypes) return undo;
  return sameOrderTypeSet(undo.afterTypes, serverTypes) ? undo : null;
}

export function buildChannelUndoMutation(undo: ChannelUndoState): {
  target: OrderChannelType[];
  expected: OrderChannelType[];
} {
  return {
    target: [...undo.previousTypes],
    expected: [...undo.afterTypes],
  };
}

export interface IfoodChannelStatus {
  environment?: string;
  merchant_query_enabled?: boolean;
  state: string;
  activity_state?: string;
  merchant_name?: string | null;
  last_error?: string | null;
}

interface Props {
  onlineMenu: boolean;
  store: (NonNullable<StoreInfo> & { effectiveChannels?: Record<string, EffectiveChannel>; onlineOrderTypes?: string[] }) | null;
  activeOrderTypes?: readonly string[] | null;
  presencialControl?: PresencialControl;
  hasPresencialPending?: boolean;
  apiBaseUrl: string;
  authorization: string;
  canToggleStore: boolean;
  storeBusy: boolean;
  onToggleStore: (nextPaused: boolean) => void;
  onOrderTypesUpdated?: (nextTypes: OrderChannelType[]) => void;
  onStatusUpdate?: (payload: Record<string, unknown>) => void;
  onRefreshStatus?: () => Promise<void>;
  onNavigate: (navigationId: string) => void;
  canNavigate: (navigationId: string) => boolean;
}

const IFOOD_LABEL_MAP: Record<string, { label: string; tone: 'open' | 'warning' | 'wine' | 'neutral' }> = {
  conectado: { label: 'Conectado', tone: 'open' },
  ativo: { label: 'Conectado', tone: 'open' },
  aguardando_autorizacao: { label: 'Pendente', tone: 'warning' },
  pendente: { label: 'Pendente', tone: 'warning' },
  acao_necessaria: { label: 'Ação necessária', tone: 'wine' },
  erro: { label: 'Erro', tone: 'wine' },
};

const ORDER_CHANNEL_META: ReadonlyArray<{
  id: OrderChannelType;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
}> = [
  { id: 'delivery', label: 'Entrega', icon: Bike },
  { id: 'retirada', label: 'Retirada', icon: ShoppingBag },
  { id: 'consumo_local', label: 'Consumo no local online', icon: UtensilsCrossed },
];

/** Sales channels backed strictly by server authority, with flicker-free monotonic reconciliation. */
export function CashierHojeChannels({
  onlineMenu,
  store,
  presencialControl,hasPresencialPending=false,
  apiBaseUrl,
  authorization,
  canToggleStore,
  storeBusy,
  onToggleStore,
  onOrderTypesUpdated,
  onStatusUpdate,
  onRefreshStatus,
  onNavigate,
  canNavigate,
}: Props) {
  const [channel, setChannel] = useState<{ apiBaseUrl: string; authorization: string; value: IfoodChannelStatus } | null>(null);
  const ifood = channel?.apiBaseUrl === apiBaseUrl && channel.authorization === authorization ? channel.value : null;
  const [channelError, setChannelError] = useState<string | null>(null);
  const [optimisticTypes, setOptimisticTypes] = useState<OrderChannelType[] | null>(null);
  const [channelUndo, setChannelUndo] = useState<ChannelUndoState | null>(null);
  const inFlightRef = useRef(false);
  const pendingNextRef = useRef<{ target: OrderChannelType[]; expected?: OrderChannelType[] } | null>(null);
  const serverTypesRef = useRef<OrderChannelType[] | null>(null);
  const latestTypesRef = useRef<OrderChannelType[] | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const serverTypes = store?.onlineOrderTypes as OrderChannelType[] | undefined;
  const localTypes = optimisticTypes ?? serverTypes;

  useEffect(() => {
    if (serverTypes && !inFlightRef.current) {
      serverTypesRef.current = serverTypes;
      setChannelUndo((current) => {
        const nextUndo = reconcileChannelUndoWithServer(current, serverTypes);
        if (current && !nextUndo && undoTimerRef.current) {
          window.clearTimeout(undoTimerRef.current);
          undoTimerRef.current = null;
        }
        return nextUndo;
      });
    }
  }, [serverTypes]);

  useEffect(() => {
    latestTypesRef.current = localTypes ?? null;
  }, [localTypes]);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) window.clearTimeout(undoTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!apiBaseUrl || !authorization) return;
    const controller = new AbortController();
    fetch(`${apiBaseUrl}/api/integracoes/canais/ifood`, {
      headers: { Authorization: authorization },
      signal: controller.signal,
      cache: 'no-store',
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || !data?.connection) return;
        const conn = data.connection as IfoodChannelStatus;
        if (conn.state && conn.state !== 'nao_conectado' && conn.state !== 'not_connected') {
          setChannel({ apiBaseUrl, authorization, value: conn });
        } else {
          setChannel(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setChannel(null);
      });
    return () => controller.abort();
  }, [apiBaseUrl, authorization]);

  const flushOrderTypes = async () => {
    if (inFlightRef.current || !apiBaseUrl) return;
    inFlightRef.current = true;
    let lastConfirmedData: Record<string, unknown> | null = null;
    let lastConfirmedTypes: OrderChannelType[] | null = null;
    try {
      while (pendingNextRef.current) {
        const { target, expected: explicitExpected } = pendingNextRef.current;
        pendingNextRef.current = null;
        const expected = explicitExpected ?? serverTypesRef.current ?? serverTypes ?? target;
        if (sameOrderTypeSet(target, expected)) {
          continue;
        }
        const res = await fetch(`${apiBaseUrl}/api/online-orders/order-types`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            ...(authorization ? { Authorization: authorization } : {}),
          },
          body: JSON.stringify({ tipos_pedido_ativos: target, expected_types: expected }),
        });
        if (!res.ok) {
          throw new Error(
            res.status === 409
              ? 'Os canais mudaram. Atualize e tente novamente.'
              : 'Não foi possível salvar a alteração do canal.',
          );
        }
        const data = await res.json();
        const confirmed = Array.isArray(data.tipos_pedido_ativos)
          ? (data.tipos_pedido_ativos as OrderChannelType[])
          : target;
        serverTypesRef.current = confirmed;
        lastConfirmedData = data;
        lastConfirmedTypes = confirmed;
      }
      if (lastConfirmedData) {
        onStatusUpdate?.(lastConfirmedData);
      }
      if (lastConfirmedTypes) {
        onOrderTypesUpdated?.(lastConfirmedTypes);
      }
      setOptimisticTypes(null);
      invalidateOnlineOrdersControlCache();
      window.dispatchEvent(new CustomEvent('koma_online_order_control_updated'));
    } catch (error) {
      pendingNextRef.current = null;
      setOptimisticTypes(null);
      setChannelUndo(null);
      setChannelError(error instanceof Error ? error.message : 'Não foi possível salvar a alteração do canal.');
      await onRefreshStatus?.();
    } finally {
      inFlightRef.current = false;
    }
  };

  const scheduleOrderTypes = (
    next: OrderChannelType[],
    previous: OrderChannelType[],
    undoLabel: string | null,
    explicitExpected?: OrderChannelType[],
  ) => {
    if (!apiBaseUrl || next.length === 0) return;
    if (!serverTypesRef.current && serverTypes) {
      serverTypesRef.current = serverTypes;
    }
    latestTypesRef.current = next;
    pendingNextRef.current = { target: next, expected: explicitExpected };
    setOptimisticTypes(next);
    setChannelError(null);
    if (undoTimerRef.current) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setChannelUndo(undoLabel ? { label: undoLabel, previousTypes: previous, afterTypes: next } : null);
    if (undoLabel) {
      undoTimerRef.current = window.setTimeout(() => setChannelUndo(null), 6000);
    }
    void flushOrderTypes();
  };

  const toggleOrderType = (channelId: OrderChannelType, channelLabel: string) => {
    const current = latestTypesRef.current ?? serverTypes;
    if (!apiBaseUrl || !current || store?.effectiveChannels?.[channelId]?.available_for_configuration !== true) return;
    const isCurrentlyActive = current.includes(channelId);
    const next = isCurrentlyActive ? current.filter((id) => id !== channelId) : [...current, channelId];
    if (next.length === 0) return;
    const actionText = isCurrentlyActive ? `${channelLabel} desligado.` : `${channelLabel} ligado.`;
    scheduleOrderTypes(next, current, actionText);
  };

  const paused = store?.status === 'pausada';
  const showOnline = onlineMenu;
  const showIfood = Boolean(ifood && canNavigate('config_integracoes'));

  if (!showOnline && !showIfood && !presencialControl) return null;

  const ifoodMeta = ifood ? IFOOD_LABEL_MAP[ifood.state] ?? { label: 'Configurado', tone: 'neutral' as const } : null;

  return (
    <section
      aria-label="Canais de venda"
      className="koma-hoje__surface koma-hoje__stagger koma-hoje__stagger--4"
    >
      <div className="koma-hoje__section-head">
        <span className="koma-hoje__section-title">Canais de venda</span>
      </div>

      {presencialControl&&<PresencialControlRow control={presencialControl} hasPending={hasPresencialPending} onOpenPending={canNavigate('vendas_salao')?()=>onNavigate('vendas_salao'):undefined}/>}
      {showOnline && (
        <div className="koma-hoje__row koma-hoje__row--compact">
          <Globe size={16} className="koma-hoje__row-icon" aria-hidden="true" />
          <div className="koma-hoje__row-body">
            <div className="koma-hoje__row-head">
              <span className="koma-hoje__row-label">Cardápio online</span>
              {paused ? (
                <span className="koma-hoje__pill koma-hoje__pill--warning">Pausado</span>
              ) : store?.status === 'aberta' ? (
                <span className="koma-hoje__status-text koma-hoje__status-text--open">Ativo</span>
              ) : (
                <span className="koma-hoje__status-text koma-hoje__status-text--neutral">
                  {store?.label ?? 'A confirmar'}
                </span>
              )}
            </div>
          </div>
          {canToggleStore && !paused ? (
            <button
              type="button"
              className="koma-hoje__channel-btn"
              disabled={storeBusy}
              onClick={() => onToggleStore(true)}
            >
              <Pause size={13} aria-hidden="true" />
              <span>Pausar</span>
            </button>
          ) : !canToggleStore && canNavigate('online_pedidos') ? (
            <button
              type="button"
              className="koma-hoje__channel-btn"
              onClick={() => onNavigate('online_pedidos')}
            >
              <span>Abrir</span>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      )}

      {showOnline &&
        ORDER_CHANNEL_META.map(({ id, label, icon: Icon }) => {
          const channel = store?.effectiveChannels?.[id];
          const verified = typeof channel?.available_for_configuration === 'boolean';
          const configuredActive = optimisticTypes
            ? optimisticTypes.includes(id)
            : Boolean(channel?.configured);
          const isLastActive = configuredActive && localTypes?.length === 1;
          const status = !verified
            ? undefined
            : optimisticTypes
              ? configuredActive
                ? paused
                  ? 'paused_with_store'
                  : 'active'
                : 'disabled'
              : channel?.effective;
          const rowHint =
            id === 'consumo_local'
              ? 'Só pedidos pelo cardápio online. Salão e garçom não mudam.'
              : verified && !channel?.available_for_configuration
                ? 'Desativado nas modalidades da loja'
                : undefined;
          return (
            <div key={id} className="koma-hoje__row koma-hoje__row--compact" data-channel={id} title={rowHint}>
              <Icon size={16} className="koma-hoje__row-icon" aria-hidden="true" />
              <div className="koma-hoje__row-body">
                <div className="koma-hoje__row-head">
                  <span className="koma-hoje__row-label">{label}</span>
                  {status === 'paused_with_store' ? (
                    <span className="koma-hoje__pill koma-hoje__pill--warning">Pausado com a loja</span>
                  ) : status === 'active' ? (
                    <span className="koma-hoje__status-text koma-hoje__status-text--open">Ativo</span>
                  ) : (
                    <span className="koma-hoje__status-text koma-hoje__status-text--neutral">
                      {status === 'disabled' ? 'Desligado' : status === 'unavailable' ? 'Indisponível' : 'A confirmar'}
                    </span>
                  )}
                </div>
                {status === 'unavailable' && channel?.reason && <span className="koma-hoje__row-meta">{channel.reason}</span>}
              </div>
              {canToggleStore && verified && channel?.available_for_configuration && status !== 'paused_with_store' && (
                <button
                  type="button"
                  className="koma-hoje__channel-btn"
                  disabled={!localTypes || isLastActive}
                  title={isLastActive ? 'Mantenha ao menos 1 canal ativo' : rowHint}
                  aria-pressed={configuredActive}
                  onClick={() => toggleOrderType(id, label)}
                >
                  <span>{configuredActive ? 'Desligar' : 'Ligar'}</span>
                </button>
              )}
            </div>
          );
        })}

      {channelUndo && (
        <div className="koma-hoje__undo" role="status">
          <span>{channelUndo.label}</span>
          <button
            type="button"
            className="koma-hoje__undo-btn"
            onClick={() => {
              const { target, expected } = buildChannelUndoMutation(channelUndo);
              const curr = latestTypesRef.current ?? serverTypes ?? expected;
              scheduleOrderTypes(target, curr, null, expected);
            }}
          >
            Desfazer
          </button>
        </div>
      )}

      {channelError && (
        <div className="koma-hoje__undo" role="alert">
          <span>{channelError}</span>
        </div>
      )}

      {showIfood && ifood && ifoodMeta && (
        <button
          type="button"
          className="koma-hoje__row koma-hoje__row--compact"
          onClick={() => onNavigate('config_integracoes')}
        >
          <Store size={16} className="koma-hoje__row-icon" aria-hidden="true" />
          <div className="koma-hoje__row-body">
            <div className="koma-hoje__row-head">
              <span className="koma-hoje__row-label">iFood</span>
              {ifoodMeta.tone === 'open' ? (
                <span className="koma-hoje__status-text koma-hoje__status-text--open">{ifoodMeta.label}</span>
              ) : ifoodMeta.tone === 'warning' ? (
                <span className="koma-hoje__pill koma-hoje__pill--warning">{ifoodMeta.label}</span>
              ) : ifoodMeta.tone === 'wine' ? (
                <span className="koma-hoje__pill koma-hoje__pill--wine">{ifoodMeta.label}</span>
              ) : (
                <span className="koma-hoje__status-text koma-hoje__status-text--neutral">{ifoodMeta.label}</span>
              )}
            </div>
            {(ifood.last_error || ifood.merchant_name) && (
              <span className="koma-hoje__row-meta">{ifood.last_error ?? ifood.merchant_name}</span>
            )}
          </div>
          <ChevronRight size={16} className="koma-hoje__row-icon" aria-hidden="true" />
        </button>
      )}
      {showIfood && ifood?.environment === 'test' && ifood.merchant_query_enabled && (
        <IfoodMerchantStatus apiBaseUrl={apiBaseUrl} authorization={authorization} />
      )}
      {showIfood && ifood?.state === 'conectado' && !(ifood.environment === 'test' && ifood.merchant_query_enabled) && (
        <p className="px-3 pb-2 text-sm text-koma-muted">Disponibilidade no Portal do Parceiro. Pausar o cardápio próprio não pausa o iFood.</p>
      )}
    </section>
  );
}
