import { PresencialControlRow } from '../settings/PresencialControlRow';
import type { PresencialControl } from '../settings/usePresencialControl';
import React, { useEffect, useRef, useState } from 'react';
import {
  Bike,
  ChevronRight,
  Globe,
  Pause,
  Play,
  ShoppingBag,
  Store,
  UtensilsCrossed,
} from 'lucide-react';
import type { StoreInfo } from './CashierHojeAgora';
import type { EffectiveChannel } from '../online-menu/OnlineOrderEmergencyControl';
import { invalidateOnlineOrdersControlCache } from '../online-menu/onlineOrdersControlClient';

export type OrderChannelType = 'delivery' | 'retirada' | 'consumo_local';

export interface IfoodChannelStatus {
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
  ativo: { label: 'Ativo', tone: 'open' },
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
  const [ifood, setIfood] = useState<IfoodChannelStatus | null>(null);
  const [channelError, setChannelError] = useState<string | null>(null);
  const [channelBusy, setChannelBusy] = useState(false);
  const busyRef = useRef(false);
  const localTypes = store?.onlineOrderTypes;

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
          setIfood(conn);
        } else {
          setIfood(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setIfood(null);
      });
    return () => controller.abort();
  }, [apiBaseUrl, authorization]);

  const toggleOrderType = async (channelId: OrderChannelType) => {
    if (!apiBaseUrl || busyRef.current || !localTypes || store?.effectiveChannels?.[channelId]?.available_for_configuration !== true) return;
    const next = localTypes.includes(channelId)
      ? localTypes.filter((id) => id !== channelId) : [...localTypes, channelId];
    if (next.length === 0) return;
    busyRef.current = true;
    setChannelBusy(true);
    setChannelError(null);
    try {
      const res = await fetch(`${apiBaseUrl}/api/online-orders/order-types`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(authorization ? { Authorization: authorization } : {}),
        },
        body: JSON.stringify({ tipos_pedido_ativos: next, expected_types: localTypes }),
      });
      if (!res.ok) throw new Error(res.status === 409 ? 'Os canais mudaram. Atualize e tente novamente.' : 'Não foi possível salvar a alteração do canal.');
      const data = await res.json();
      onStatusUpdate?.(data);
      if (Array.isArray(data.tipos_pedido_ativos)) onOrderTypesUpdated?.(data.tipos_pedido_ativos);
    } catch (error) {
      setChannelError(error instanceof Error ? error.message : 'Não foi possível salvar a alteração do canal.');
      await onRefreshStatus?.();
    } finally {
      invalidateOnlineOrdersControlCache();
      window.dispatchEvent(new CustomEvent('koma_online_order_control_updated'));
      busyRef.current = false;
      setChannelBusy(false);
    }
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
          const configuredActive = Boolean(channel?.configured);
          const isLastActive = configuredActive && localTypes?.length === 1;
          const status = verified ? channel?.effective : undefined;
          return (
            <div key={id} className="koma-hoje__row koma-hoje__row--compact" data-channel={id}>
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
                {id==='consumo_local'&&<span className="koma-hoje__row-meta">Só pedidos pelo cardápio online. Salão e garçom não mudam.</span>}
                {status === 'unavailable' && channel?.reason && <span className="koma-hoje__row-meta">{channel.reason}</span>}
                {verified && !channel?.available_for_configuration && <span className="koma-hoje__row-meta">Desativado nas modalidades da loja</span>}
              </div>
              {canToggleStore && verified && channel?.available_for_configuration && (
                <button
                  type="button"
                  className="koma-hoje__channel-btn"
                  disabled={channelBusy || !localTypes || isLastActive}
                  title={isLastActive ? 'Mantenha ao menos 1 canal ativo' : undefined}
                  aria-pressed={configuredActive}
                  onClick={() => void toggleOrderType(id)}
                >
                  <span>{configuredActive ? 'Desligar' : 'Ligar'}</span>
                </button>
              )}
            </div>
          );
        })}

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
    </section>
  );
}
