import { orderUpdateAffects } from '../../../utils/orderUpdate';
import clsx from 'clsx';
import '../navigation/cashierSidebarFooter.css';
import {
  AlertTriangle,
  ChevronRight,
  Loader2,
  RefreshCw,
  Store,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { API_BASE_URL } from '../../../config/api';
import {
  deriveOnlineAvailability,
  nextOpeningToday,
} from '../../../domain/onlineAvailability';
import { getOperatorAccessToken } from '../../../utils/authSession';
import {
  CARDAPIO_DIGITAL_CONFIG_UPDATED_EVENT,
  fetchCardapioDigitalConfig,
} from './cardapioDigitalConfigClient';
import {
  fetchOnlineOrdersControl,
  invalidateOnlineOrdersControlCache,
} from './onlineOrdersControlClient';

export type EffectiveChannel = {
  configured: boolean;
  effective: 'active' | 'disabled' | 'paused_with_store' | 'unavailable';
  reason?: string | null;
  available_for_configuration?: boolean;
};

type OperationalStatus = {
  effective_channels?: Record<string, EffectiveChannel>;
  tipos_pedido_ativos?: string[];
  paused: boolean;
  pause_reason: string | null;
  pause_until: string | null;
  pause_started_at?: string | null;
  pause_actor?: string | null;
  max_active_orders: number | null;
  auto_pause: boolean;
  auto_accept?: boolean;
  counts: {
    analise: number;
    pendente: number;
    producao: number;
    pronto: number;
    active: number;
  };
  capacity_ratio: number | null;
  level: 'normal' | 'high' | 'full' | 'paused';
};

type MenuScheduleSnapshot = {
  id?: number | null;
  slug?: string | null;
  status_override?: string | null;
  horarios_funcionamento?: unknown;
  origem_disponibilidade?: string | null;
  aceitando_pedidos?: boolean | null;
  delivery_ativo?: boolean | null;
};

export interface OnlineOrderEmergencyControlProps {
  mobile?: boolean;
  isWsConnected?: boolean;
  subscriptionBlocked?: boolean;
  onNavigateToSettings?: () => void;
}

/**
 * Indicador somente-leitura do estado único de disponibilidade na barra lateral.
 * Pausa, reabertura e aceite automático são editados apenas em Horários e pedidos.
 */
// One source for the rail, mobile menu and Hoje, including when the menu is closed.
function useAvailability(visibleOwner: boolean, isWsConnected: boolean, subscriptionBlocked: boolean) {
  const [pauseDeadlineReached, setPauseDeadlineReached] = useState(false);
  const [statusData, setStatusData] = useState<OperationalStatus | null>(null);
  const [menuConfig, setMenuConfig] = useState<MenuScheduleSnapshot | null>(null);
  const [authorized, setAuthorized] = useState(true);
  const [statusLoading, setStatusLoading] = useState(true);
  const loadFlightRef = useRef<Promise<void> | null>(null);
  const dirtyRef = useRef(false);
  const mountedRef = useRef(false);

  const loadStatus = useCallback((force = false): Promise<void> => {
    if (!force && loadFlightRef.current) return loadFlightRef.current;
    const requestToken = getOperatorAccessToken();
    const authorization = requestToken ? `Bearer ${requestToken}` : '';
    const flight = (async () => {
      try {
        const [result, configResult] = await Promise.all([
          fetchOnlineOrdersControl(API_BASE_URL, authorization, { force }),
          fetchCardapioDigitalConfig<MenuScheduleSnapshot>(API_BASE_URL, authorization, { force })
            .catch(() => null),
        ]);
        if (!mountedRef.current || getOperatorAccessToken() !== requestToken) return;
        if (configResult && typeof configResult === 'object') {
          setMenuConfig(configResult);
        }
        if (result.status === 401 || result.status === 403) {
          setAuthorized(false);
          return;
        }
        if (!result.ok || !result.payload) return;
        const payload = result.payload as OperationalStatus;
        if (!mountedRef.current || getOperatorAccessToken() !== requestToken) return;
        if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !payload.counts) return;
        setAuthorized(true);
        setStatusData(payload);
      } catch {
        // Indicador da lateral não deve derrubar o Caixa se a leitura falhar.
      } finally {
        if (mountedRef.current) setStatusLoading(false);
        loadFlightRef.current = null;
        if (dirtyRef.current && mountedRef.current) {
          dirtyRef.current = false;
          queueMicrotask(() => { void loadStatus(true); });
        }
      }
    })();
    loadFlightRef.current = flight;
    return flight;
  }, []);

  useEffect(() => {
    if (!visibleOwner) return;
    mountedRef.current = true;
    void loadStatus();
    let hintTimer: number | null = null;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      if (hintTimer === null) invalidateOnlineOrdersControlCache();
      if (hintTimer !== null) window.clearTimeout(hintTimer);
      hintTimer = window.setTimeout(() => {
        hintTimer = null;
        if (loadFlightRef.current) dirtyRef.current = true;
        else void loadStatus(false);
      }, 100);
    };
    const onOrdersUpdated = (event: Event) => {
      if (orderUpdateAffects(event, 'digital')) refresh();
    };
    window.addEventListener('koma_orders_updated', onOrdersUpdated);
    window.addEventListener('koma_online_order_control_updated', refresh);
    window.addEventListener(CARDAPIO_DIGITAL_CONFIG_UPDATED_EVENT, refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      mountedRef.current = false;
      if (hintTimer !== null) window.clearTimeout(hintTimer);
      window.removeEventListener('koma_orders_updated', onOrdersUpdated);
      window.removeEventListener('koma_online_order_control_updated', refresh);
      window.removeEventListener(CARDAPIO_DIGITAL_CONFIG_UPDATED_EVENT, refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [loadStatus, visibleOwner]);

  const statusReady = statusData !== null;
  useEffect(() => {
    if (!visibleOwner || !authorized || (isWsConnected && statusReady && !pauseDeadlineReached)) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadStatus(true);
    }, 30000);
    return () => window.clearInterval(interval);
  }, [isWsConnected, statusReady, pauseDeadlineReached, visibleOwner, authorized, loadStatus]);

  useEffect(() => {
    setPauseDeadlineReached(false);
    if (!visibleOwner || !statusData?.paused || !statusData.pause_until) return;
    const deadline = Date.parse(statusData.pause_until);
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(() => {
      setPauseDeadlineReached(true);
      if (document.visibilityState === 'visible') void loadStatus(true);
    }, Math.max(0, Math.min(2_147_483_647, deadline - Date.now())));
    return () => window.clearTimeout(timer);
  }, [visibleOwner, statusData?.paused, statusData?.pause_until, loadStatus]);

  const availability = useMemo(
    () =>
      deriveOnlineAvailability({
        subscriptionBlocked,
        paused: statusData?.paused,
        pauseReason: statusData?.pause_reason,
        pauseUntil: statusData?.pause_until,
        statusOverride: menuConfig?.status_override,
        horariosFuncionamento: menuConfig?.horarios_funcionamento,
        origemDisponibilidade: menuConfig?.origem_disponibilidade,
        aceitandoPedidos: typeof menuConfig?.aceitando_pedidos === 'boolean' ? menuConfig.aceitando_pedidos : null,
      }),
    [
      subscriptionBlocked,
      statusData?.paused,
      statusData?.pause_reason,
      statusData?.pause_until,
      menuConfig?.status_override,
      menuConfig?.horarios_funcionamento,
      menuConfig?.origem_disponibilidade,
      menuConfig?.aceitando_pedidos,
    ],
  );

  const applyStatusUpdate = useCallback((raw: Record<string, unknown>) => {
    if (!mountedRef.current || !raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    setAuthorized(true);
    setStatusData((current) => {
      const nextPaused = typeof raw.paused === 'boolean' ? raw.paused : (current?.paused ?? false);
      const nextCounts = (raw.counts && typeof raw.counts === 'object' && !Array.isArray(raw.counts))
        ? (raw.counts as OperationalStatus['counts'])
        : (current?.counts ?? { analise: 0, pendente: 0, producao: 0, pronto: 0, active: 0 });
      return {
        paused: nextPaused,
        effective_channels: (raw.effective_channels as OperationalStatus['effective_channels']) ?? current?.effective_channels,
        tipos_pedido_ativos: Array.isArray(raw.tipos_pedido_ativos) ? raw.tipos_pedido_ativos as string[] : current?.tipos_pedido_ativos,
        pause_reason: typeof raw.pause_reason === 'string' ? raw.pause_reason : (nextPaused ? (current?.pause_reason ?? null) : null),
        pause_until: typeof raw.pause_until === 'string' ? raw.pause_until : (nextPaused ? (current?.pause_until ?? null) : null),
        pause_started_at: typeof raw.pause_started_at === 'string' ? raw.pause_started_at : (nextPaused ? current?.pause_started_at : null),
        pause_actor: typeof raw.pause_actor === 'string' ? raw.pause_actor : (nextPaused ? current?.pause_actor : null),
        max_active_orders: typeof raw.max_active_orders === 'number' ? raw.max_active_orders : (current?.max_active_orders ?? null),
        auto_pause: typeof raw.auto_pause === 'boolean' ? raw.auto_pause : (current?.auto_pause ?? false),
        auto_accept: typeof raw.auto_accept === 'boolean' ? raw.auto_accept : current?.auto_accept,
        counts: nextCounts,
        capacity_ratio: typeof raw.capacity_ratio === 'number' ? raw.capacity_ratio : (current?.capacity_ratio ?? null),
        level: raw.level === 'high' || raw.level === 'full' || raw.level === 'paused' || raw.level === 'normal'
          ? raw.level
          : (nextPaused ? 'paused' : (current?.level ?? 'normal')),
      };
    });
  }, []);

  return { authorized, statusData, statusLoading, setStatusLoading, loadStatus, applyStatusUpdate, availability, menuConfig };
}

const Availability = React.createContext<ReturnType<typeof useAvailability> | null>(null);

export function AvailabilityProvider({enabled, isWsConnected, subscriptionBlocked, children}: React.PropsWithChildren<{
  enabled: boolean; isWsConnected: boolean; subscriptionBlocked: boolean;
}>) {
  const model = useAvailability(enabled, isWsConnected, subscriptionBlocked);
  return <Availability.Provider value={enabled ? model : null}>{children}</Availability.Provider>;
}

export function useAvailabilityContext() {
  return React.useContext(Availability);
}

export function useOnlineStatus(cutoff?: string) {
  const model = React.useContext(Availability);
  if (!model?.authorized || !model.statusData?.counts) return null;
  const opening = model.availability.status === 'fechada_horario' && model.menuConfig?.origem_disponibilidade === 'schedule'
    ? nextOpeningToday(model.menuConfig.horarios_funcionamento, cutoff) : null;
  return {...model.availability, opening, pauseStartedAt:model.statusData.pause_started_at, pauseActor:model.statusData.pause_actor, effectiveChannels:model.statusData.effective_channels, onlineOrderTypes:model.statusData.tipos_pedido_ativos};
}

export function OnlineOrderEmergencyControl({mobile = false, onNavigateToSettings}: OnlineOrderEmergencyControlProps) {
  const model = React.useContext(Availability);
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const update = () => setDesktop(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  if (!model?.authorized || desktop === mobile) return null;
  const {statusData, statusLoading, setStatusLoading, loadStatus, availability} = model;

  if (!statusData || !statusData.counts) {
    return (
      <button
        key="availability-loading"
        type="button"
        disabled={statusLoading}
        onClick={() => {
          if (!statusLoading) {
            setStatusLoading(true);
            void loadStatus(true);
          }
        }}
        className={clsx(
          'w-full rounded-xl border border-koma-border bg-koma-raised/45 px-3 py-2.5 text-left text-koma-muted transition',
          mobile ? '' : 'group-data-[collapsible=icon]:px-2',
        )}
        title={statusLoading ? 'Sincronizando cardápio online' : 'Tentar consultar cardápio online novamente'}
        data-cashier-tip={statusLoading ? 'Cardápio online · Sincronizando' : 'Cardápio online · Indisponível · Tentar novamente'}
        data-availability-unavailable={!statusLoading}
        aria-label={statusLoading ? 'Sincronizando cardápio online' : 'Estado do cardápio online indisponível. Tentar novamente'}
        id="online-orders-emergency-trigger"
        data-koma-theme="dark"
      >
        <div className="cashier-online-status__row flex items-center gap-2.5">
          <span className="cashier-store-dot cashier-online-status__unknown-dot size-2 shrink-0 rounded-full" aria-hidden="true"/>
          <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
            <small className="cashier-online-status__label">Cardápio online</small>
            <strong className="cashier-online-status__value">{statusLoading ? 'Sincronizando' : 'Indisponível'}</strong>
          </div>
          {statusLoading ? <Loader2 size={17} className="shrink-0 animate-spin" aria-hidden="true"/> : <RefreshCw size={17} className="shrink-0" aria-hidden="true"/>}
        </div>
      </button>
    );
  }

  const active = statusData.counts.active;
  const capacity = statusData.max_active_orders;
  const highDemand = statusData.level === 'high' || statusData.level === 'full';
  const countSummary = capacity ? `${active}/${capacity} ativos` : `${active} ativos`;

  return (
    <button
      key="availability-ready"
      type="button"
      onClick={() => onNavigateToSettings?.()}
      className={clsx(
        'cashier-footer-pause',
        mobile ? '' : 'group-data-[collapsible=icon]:px-2',
      )}
      style={{
        background: availability.tokens.background,
        borderColor: availability.tokens.border,
        color: availability.tokens.text,
      }}
      data-cashier-tip={`Loja · ${availability.label}`} title={`${availability.label} — gerenciar em Horários e pedidos`}
      aria-label={`Cardápio online: ${availability.label}. Ir para Horários e pedidos`}
      id="online-orders-emergency-trigger"
      data-koma-theme="dark"
      data-readonly="true"
      data-availability-status={availability.status}
      data-paused={statusData.paused}
      data-high-demand={highDemand}
    >
      <div className="cashier-online-status__row flex items-center gap-2.5">
        <Store size={20} strokeWidth={1.8} className="hidden group-data-[collapsible=icon]:block" aria-hidden="true" />
        <span className="cashier-store-dot size-2 shrink-0 rounded-full" style={{backgroundColor: availability.tokens.dot}} aria-hidden="true" />
        <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
          <small className="cashier-online-status__label">Cardápio online</small>
          <strong className="cashier-online-status__value">{availability.label}</strong>
          {highDemand && availability.status === 'aberta' && <small className="cashier-footer-pause__count">Alta demanda · {countSummary}</small>}
        </div>
        {highDemand && availability.status === 'aberta' ? (
          <AlertTriangle size={15} className="shrink-0 group-data-[collapsible=icon]:hidden" aria-hidden="true" />
        ) : (
          <ChevronRight size={15} className="shrink-0 group-data-[collapsible=icon]:hidden" aria-hidden="true" />
        )}
      </div>
    </button>
  );
}
