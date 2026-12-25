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

export type OrderChannelType = 'delivery' | 'retirada' | 'consumo_local';

export interface IfoodChannelStatus {
  state: string;
  activity_state?: string;
  merchant_name?: string | null;
  last_error?: string | null;
}

interface Props {
  onlineMenu: boolean;
  store: StoreInfo;
  activeOrderTypes?: readonly string[] | null;
  apiBaseUrl: string;
  authorization: string;
  canToggleStore: boolean;
  storeBusy: boolean;
  onToggleStore: (nextPaused: boolean) => void;
  onOrderTypesUpdated?: (nextTypes: OrderChannelType[]) => void;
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
  affectedByStorePause: boolean;
  icon: React.ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
}> = [
  { id: 'delivery', label: 'Entrega', affectedByStorePause: true, icon: Bike },
  { id: 'retirada', label: 'Retirada', affectedByStorePause: true, icon: ShoppingBag },
  { id: 'consumo_local', label: 'Consumo no local', affectedByStorePause: false, icon: UtensilsCrossed },
];

const DEFAULT_ORDER_TYPES: OrderChannelType[] = ['delivery', 'retirada', 'consumo_local'];

function normalizeOrderTypes(raw?: readonly string[] | null): OrderChannelType[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_ORDER_TYPES;
  const filtered = raw.filter(
    (v): v is OrderChannelType => v === 'delivery' || v === 'retirada' || v === 'consumo_local',
  );
  return filtered.length > 0 ? filtered : DEFAULT_ORDER_TYPES;
}

function sameTypeSet(a: readonly OrderChannelType[], b: readonly OrderChannelType[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item) => b.includes(item));
}

/** Sales channels backed strictly by server authority, with flicker-free monotonic reconciliation. */
export function CashierHojeChannels({
  onlineMenu,
  store,
  activeOrderTypes,
  apiBaseUrl,
  authorization,
  canToggleStore,
  storeBusy,
  onToggleStore,
  onOrderTypesUpdated,
  onNavigate,
  canNavigate,
}: Props) {
  const [ifood, setIfood] = useState<IfoodChannelStatus | null>(null);
  const serverTypes = normalizeOrderTypes(activeOrderTypes);
  const [localTypes, setLocalTypes] = useState<OrderChannelType[]>(serverTypes);
  const [channelError, setChannelError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const inFlightCountRef = useRef(0);
  const lastConfirmedRef = useRef<OrderChannelType[]>(serverTypes);

  // Sync external server updates ONLY when no local mutation is in flight.
  useEffect(() => {
    const normalized = normalizeOrderTypes(activeOrderTypes);
    lastConfirmedRef.current = normalized;
    if (inFlightCountRef.current === 0) {
      setLocalTypes((prev) => (sameTypeSet(prev, normalized) ? prev : normalized));
    }
  }, [activeOrderTypes]);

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
    if (!apiBaseUrl) return;
    const isActive = localTypes.includes(channelId);
    const next = isActive
      ? localTypes.filter((id) => id !== channelId)
      : [...localTypes, channelId];
    if (next.length === 0) return;

    const seq = ++requestSeqRef.current;
    inFlightCountRef.current += 1;
    setChannelError(null);
    setLocalTypes(next);

    try {
      const res = await fetch(`${apiBaseUrl}/api/online-orders/order-types`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(authorization ? { Authorization: authorization } : {}),
        },
        body: JSON.stringify({ tipos_pedido_ativos: next }),
      });
      if (!res.ok) throw new Error('ORDER_TYPES_UPDATE_FAILED');
      const data = (await res.json()) as { tipos_pedido_ativos?: string[] };
      const confirmed = Array.isArray(data.tipos_pedido_ativos)
        ? normalizeOrderTypes(data.tipos_pedido_ativos)
        : next;
      // Ignore stale responses if the operator already clicked again.
      if (seq !== requestSeqRef.current) return;
      lastConfirmedRef.current = confirmed;
      setLocalTypes(confirmed);
      onOrderTypesUpdated?.(confirmed);
    } catch {
      if (seq !== requestSeqRef.current) return;
      setLocalTypes(lastConfirmedRef.current);
      setChannelError('Não foi possível salvar a alteração do canal.');
    } finally {
      inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
    }
  };

  const paused = store?.status === 'pausada';
  const showOnline = onlineMenu;
  const showIfood = Boolean(ifood && canNavigate('config_integracoes'));

  if (!showOnline && !showIfood) return null;

  const ifoodMeta = ifood ? IFOOD_LABEL_MAP[ifood.state] ?? { label: 'Configurado', tone: 'neutral' as const } : null;

  return (
    <section
      aria-label="Canais de venda"
      className="koma-hoje__surface koma-hoje__stagger koma-hoje__stagger--4"
    >
      <div className="koma-hoje__section-head">
        <span className="koma-hoje__section-title">Canais de venda</span>
      </div>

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
            {paused && store?.pauseReason && (
              <span className="koma-hoje__row-meta">{store.pauseReason}</span>
            )}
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
        ORDER_CHANNEL_META.map(({ id, label, affectedByStorePause, icon: Icon }) => {
          const configuredActive = localTypes.includes(id);
          const pausedWithStore = paused && affectedByStorePause && configuredActive;
          const isLastActive = configuredActive && localTypes.length === 1;
          return (
            <div key={id} className="koma-hoje__row koma-hoje__row--compact" data-channel={id}>
              <Icon size={16} className="koma-hoje__row-icon" aria-hidden="true" />
              <div className="koma-hoje__row-body">
                <div className="koma-hoje__row-head">
                  <span className="koma-hoje__row-label">{label}</span>
                  {pausedWithStore ? (
                    <span className="koma-hoje__pill koma-hoje__pill--warning">Pausado com a loja</span>
                  ) : configuredActive ? (
                    <span className="koma-hoje__status-text koma-hoje__status-text--open">Ativo</span>
                  ) : (
                    <span className="koma-hoje__status-text koma-hoje__status-text--neutral">Desligado</span>
                  )}
                </div>
              </div>
              {canToggleStore && !pausedWithStore && (
                <button
                  type="button"
                  className="koma-hoje__channel-btn"
                  disabled={isLastActive}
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
