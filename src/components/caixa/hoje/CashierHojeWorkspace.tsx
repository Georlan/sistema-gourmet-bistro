import type { PresencialControl } from '../settings/usePresencialControl';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  ChefHat,
  ClipboardList,
  Plus,
  Wallet,
  X,
} from 'lucide-react';
import { useAvailabilityContext, useOnlineStatus } from '../online-menu/OnlineOrderEmergencyControl';
import { persistSharedReportPeriod } from '../../relatorios/useSharedReportPeriod';
import { FeatureErrorBoundary } from '../../shared/FeatureErrorBoundary';
import { invalidateOnlineOrdersControlCache } from '../online-menu/onlineOrdersControlClient';
import { CashierHojeAgora, type CashierHojeAgoraProps } from './CashierHojeAgora';
import { CashierHojeWaiting, formatMonthOneLiner } from './CashierHojeWaiting';
import { hasTodayFinance, useTodaySummary, type TodaySnapshotCache } from './useTodaySummary';
import type { TodayAlert } from './CashierHojeAlertas';
import './cashierHoje.css';

const CashierHojeChannels = React.lazy(() =>
  import('./CashierHojeChannels').then((m) => ({ default: m.CashierHojeChannels })),
);
const CashierHojeGrowth = React.lazy(() =>
  import('./CashierHojeGrowth').then((m) => ({ default: m.CashierHojeGrowth })),
);

export type TodayViewState = {
  snapshot: TodaySnapshotCache;
  metric?: 'recebido' | 'pedidos' | 'ticket';
  selected?: string | null;
  scrollTop?: number;
};

type Props = Omit<CashierHojeAgoraProps, 'store' | 'pendingAcceptanceCount'> & {
  viewState?: TodayViewState;
  billingNoticeRef?: React.Ref<HTMLDivElement>;
  apiBaseUrl: string;
  authorization: string;
  hasAdvancedReports: boolean;
  onlineMenu: boolean;
  activeOrderTypes?: readonly string[] | null;
  presencialControl?: PresencialControl;
  hasPresencialPending?: boolean;
  restaurantSlug?: string | null;
  restaurantName?: string | null;
  onOrderTypesUpdated?: (nextTypes: ('delivery' | 'retirada' | 'consumo_local')[]) => void;
  operationalAlerts: TodayAlert[];
  pendingOrders?: readonly unknown[];
  queueState?: 'loaded' | 'loading' | 'error';
  chatHealth?: 'idle' | 'loading' | 'healthy' | 'degraded';
  unreadCount?: number;
  unreadAgeLabel?: string | null;
  waitingConversations?: number | null;
  waitingSince?: number | null;
};

type AdvisoryItem = {
  id: string;
  fact: string;
  actionLabel: string;
  destination: string;
};

const ADVISORY_SNOOZE_MS = 24 * 60 * 60 * 1000;

function snoozeStorageKey(id: string): string {
  return `koma_hoje_advisory_snooze_until_${id}`;
}

function isAdvisorySnoozed(id: string): boolean {
  try {
    const raw = window.localStorage.getItem(snoozeStorageKey(id));
    if (!raw) return false;
    const until = Number(raw);
    return Number.isFinite(until) && until > Date.now();
  } catch {
    return false;
  }
}

function emitAdvisoryEvent(action: 'impression' | 'click' | 'dismiss', ruleId: string) {
  try {
    const ph = (window as unknown as { posthog?: { capture?: (e: string, p: Record<string, string>) => void } }).posthog;
    ph?.capture?.('koma_hoje_advisory', { action, rule_id: ruleId });
  } catch {
    // telemetry never breaks operational UI
  }
}

export function CashierHojeWorkspace({
  hasAdvancedReports,
  apiBaseUrl,
  authorization,
  onlineMenu,
  activeOrderTypes,
  presencialControl,
  hasPresencialPending,
  restaurantSlug,
  restaurantName,
  onOrderTypesUpdated,
  operationalAlerts,
  viewState,
  billingNoticeRef,
  pendingOrders = [],
  queueState,
  unreadCount,
  unreadAgeLabel,
  onNavigate,
  canNavigate = () => true,
  ...agora
}: Props) {
  const summary = useTodaySummary(apiBaseUrl, authorization, viewState?.snapshot);
  const finance = hasTodayFinance(summary.data) && hasAdvancedReports ? summary.data : null;
  const availability = useAvailabilityContext();
  const store = useOnlineStatus(finance?.corte_local);
  const initialLoading = !summary.data && summary.state === 'loading';
  const [channelBusy, setChannelBusy] = useState(false);
  const workspaceRef = useRef<HTMLDivElement>(null);

  // Preserve scroll position on browser Back/Forward return to Início.
  useLayoutEffect(() => {
    const scroller = workspaceRef.current?.closest<HTMLElement>('.cashier-content');
    if (!scroller || !viewState) return;
    const isMobile = window.matchMedia('(max-width: 1023px)').matches;
    const readScroll = () => (isMobile ? window.scrollY : scroller.scrollTop);
    const applyScroll = (top: number) => {
      if (isMobile) window.scrollTo(0, top);
      else scroller.scrollTop = top;
    };
    const target = viewState.scrollTop ?? 0;
    let restoring = target > 0;
    const save = () => {
      if (!restoring) viewState.scrollTop = readScroll();
    };
    const restore = () => {
      if (!restoring) return;
      applyScroll(target);
      if (Math.abs(readScroll() - target) <= 2) {
        restoring = false;
        observer.disconnect();
      }
    };
    const observer = new ResizeObserver(restore);
    if (restoring && workspaceRef.current) {
      observer.observe(workspaceRef.current);
      restore();
    }
    const stopRestore = () => {
      restoring = false;
      observer.disconnect();
      save();
    };
    const scrollTarget: EventTarget = isMobile ? window : scroller;
    scrollTarget.addEventListener('scroll', save, { passive: true });
    scrollTarget.addEventListener('pointerdown', stopRestore, { passive: true });
    scrollTarget.addEventListener('wheel', stopRestore, { passive: true });
    return () => {
      observer.disconnect();
      scrollTarget.removeEventListener('scroll', save);
      scrollTarget.removeEventListener('pointerdown', stopRestore);
      scrollTarget.removeEventListener('wheel', stopRestore);
    };
  }, [viewState]);

  const [dismissedIds, setDismissedIds] = useState<Record<string, boolean>>(() => {
    const map: Record<string, boolean> = {};
    for (const id of ['estoque_minimo', 'contas_pagar', 'contas_receber']) {
      if (isAdvisorySnoozed(id)) map[id] = true;
    }
    return map;
  });

  const advisory: AdvisoryItem | null = useMemo(() => {
    const fromSummary = summary.data?.alertas ?? [];
    for (const entry of fromSummary) {
      if (dismissedIds[entry.id]) continue;
      if (entry.id === 'estoque_minimo' && canNavigate('estoque_ingredientes')) {
        return {
          id: entry.id,
          fact: `${entry.quantidade} ${entry.quantidade === 1 ? 'ingrediente' : 'ingredientes'} com estoque baixo`,
          actionLabel: 'Conferir estoque',
          destination: 'estoque_ingredientes',
        };
      }
      if (entry.id === 'contas_pagar' && canNavigate('relatorios_contas_financeiras')) {
        return {
          id: entry.id,
          fact: `${entry.quantidade} ${entry.quantidade === 1 ? 'conta' : 'contas'} a pagar hoje`,
          actionLabel: 'Conferir contas',
          destination: 'relatorios_contas_financeiras',
        };
      }
      if (entry.id === 'contas_receber' && canNavigate('relatorios_contas_financeiras')) {
        return {
          id: entry.id,
          fact: `${entry.quantidade} ${entry.quantidade === 1 ? 'conta' : 'contas'} a receber hoje`,
          actionLabel: 'Conferir contas',
          destination: 'relatorios_contas_financeiras',
        };
      }
    }
    return null;
  }, [summary.data?.alertas, dismissedIds, canNavigate]);

  const lastImpressionRef = useRef<string | null>(null);
  useEffect(() => {
    if (advisory && lastImpressionRef.current !== advisory.id) {
      lastImpressionRef.current = advisory.id;
      emitAdvisoryEvent('impression', advisory.id);
    }
  }, [advisory]);

  const dismissAdvisory = (id: string) => {
    emitAdvisoryEvent('dismiss', id);
    setDismissedIds((prev) => ({ ...prev, [id]: true }));
    try {
      window.localStorage.setItem(snoozeStorageKey(id), String(Date.now() + ADVISORY_SNOOZE_MS));
    } catch {
      // ignore
    }
  };

  const toggleOnlineChannel = async (nextPaused: boolean) => {
    if (!apiBaseUrl || channelBusy) return;
    setChannelBusy(true);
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
      if (!res.ok) throw new Error('CHANNEL_TOGGLE_FAILED');
      invalidateOnlineOrdersControlCache();
      window.dispatchEvent(new CustomEvent('koma_online_order_control_updated'));
    } catch {
      // silent revert handled by authoritative provider
    } finally {
      setChannelBusy(false);
    }
  };

  const openReports = () => {
    if (finance) {
      const date = finance.corte_local.slice(0, 10);
      persistSharedReportPeriod(finance.mes?.inicio ?? date, date);
    }
    onNavigate('relatorios_visao_geral');
  };

  // Shift operational shortcuts only (no Impressão / Equipe cadastro shortcuts).
  const shiftShortcuts = useMemo(
    () =>
      [
        { id: 'vendas_pedidos', label: 'Pedidos', icon: ClipboardList },
        { id: 'vendas_cozinha', label: 'Cozinha', icon: ChefHat },
        { id: 'caixa_turno_atual', label: 'Caixa', icon: Wallet },
        { id: 'vendas_novo_pedido', label: 'Novo pedido', icon: Plus },
        { id: 'cardapio_produtos', label: 'Cardápio', icon: BookOpen },
      ].filter((item) => canNavigate(item.id)),
    [canNavigate],
  );

  const canToggleStore = Boolean(onlineMenu && apiBaseUrl && canNavigate('online_pedidos'));
  const pendingCount = queueState === 'loaded' ? pendingOrders.length : 0;

  return (
    <div className="koma-hoje" ref={workspaceRef}>
      {finance?.corte_local && /^\d{4}-\d{2}-\d{2}/.test(finance.corte_local) && (
        <time className="koma-hoje__data" dateTime={finance.corte_local} title="Data do último resumo confirmado">
          {finance.corte_local.slice(8, 10)}/{finance.corte_local.slice(5, 7)}/{finance.corte_local.slice(0, 4)}
        </time>
      )}

      {/* Coluna esquerda: Faixa de chegada + Esperando por você + Canais de venda + Atalhos de turno */}
      <div className="koma-hoje__col">
        <CashierHojeAgora
          {...agora}
          onlineMenu={onlineMenu}
          store={store}
          apiBaseUrl={apiBaseUrl}
          authorization={authorization}
          pendingAcceptanceCount={pendingCount}
          onNavigate={onNavigate}
          canNavigate={canNavigate}
          hideInlineStoreToggle={onlineMenu}
        />

        <CashierHojeWaiting
          pendingAcceptanceCount={pendingCount}
          queueOldestMinutes={agora.queueOldestMinutes}
          unreadCount={unreadCount}
          waitingConversations={agora.waitingConversations}
          waitingSince={agora.waitingSince}
          unreadAgeLabel={unreadAgeLabel}
          nowTimestamp={agora.nowTimestamp}
          store={store}
          alerts={summary.data?.alertas}
          onNavigate={onNavigate}
          canNavigate={canNavigate}
        />

        <React.Suspense fallback={null}>
          <CashierHojeChannels
            onlineMenu={onlineMenu}
            store={store}
            activeOrderTypes={activeOrderTypes}
            presencialControl={presencialControl}
            hasPresencialPending={hasPresencialPending}
            apiBaseUrl={apiBaseUrl}
            authorization={authorization}
            canToggleStore={canToggleStore}
            storeBusy={channelBusy}
            onToggleStore={(nextPaused) => void toggleOnlineChannel(nextPaused)}
            onOrderTypesUpdated={onOrderTypesUpdated}
            onStatusUpdate={availability?.applyStatusUpdate}
            onRefreshStatus={availability ? () => availability.loadStatus(true) : undefined}
            onNavigate={onNavigate}
            canNavigate={canNavigate}
          />
        </React.Suspense>

        {shiftShortcuts.length > 0 && (
          <section
            aria-label="Atalhos de turno"
            className="koma-hoje__shortcuts koma-hoje__stagger koma-hoje__stagger--4"
          >
            {shiftShortcuts.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                className="koma-hoje__shortcut-btn"
                onClick={() => onNavigate(id)}
              >
                <Icon size={15} aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </section>
        )}

        <div ref={billingNoticeRef} className="koma-hoje__billing-slot" />
      </div>

      {/* Coluna direita: Novidades e dicas no espaço nobre + Dica acionável + Mês em 1 linha */}
      <div className="koma-hoje__col koma-hoje__stagger koma-hoje__stagger--2">
        <FeatureErrorBoundary label="Novidades e dicas">
          <React.Suspense fallback={null}>
            <CashierHojeGrowth
              restaurantSlug={restaurantSlug}
              restaurantName={restaurantName}
              onNavigate={onNavigate}
              canNavigate={canNavigate}
            />
          </React.Suspense>
        </FeatureErrorBoundary>

        {advisory && (
          <div className="koma-hoje__advisory koma-hoje__stagger koma-hoje__stagger--3" role="status">
            <span className="koma-hoje__advisory-fact">{advisory.fact}</span>
            <button
              type="button"
              className="koma-hoje__advisory-action"
              onClick={() => {
                emitAdvisoryEvent('click', advisory.id);
                onNavigate(advisory.destination);
              }}
            >
              <span>{advisory.actionLabel}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="koma-hoje__advisory-dismiss"
              aria-label="Dispensar aviso"
              onClick={() => dismissAdvisory(advisory.id)}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Mês em uma linha (sem gráfico, sem barra de meta, sem Recebido hoje/Contas/Ticket) */}
        {initialLoading && hasAdvancedReports ? (
          <div
            role="status"
            aria-busy="true"
            aria-label="Carregando resumo do mês"
            className="koma-hoje__surface koma-hoje__month-line"
          >
            <div className="koma-hoje__skeleton-bar" style={{ width: '58%', height: 18 }} />
          </div>
        ) : summary.state === 'error' && !finance?.mes ? (
          <div role="alert" className="koma-hoje__surface koma-hoje__month-line">
            <span className="koma-hoje__month-line-text">Não foi possível consultar o mês.</span>
            <button type="button" className="koma-hoje__channel-btn" onClick={() => void summary.refresh()}>
              Tentar novamente
            </button>
          </div>
        ) : finance?.mes ? (
          <section aria-label="Resumo do mês" className="koma-hoje__surface koma-hoje__month-line">
            <span className="koma-hoje__month-line-text">
              {formatMonthOneLiner(finance.mes, finance.corte_local)}
              {summary.state === 'error' ? ' · Falha ao atualizar. Exibindo última leitura.' : ''}
            </span>
            {summary.state === 'error' && (
              <button type="button" className="koma-hoje__channel-btn" onClick={() => void summary.refresh()}>
                Tentar novamente
              </button>
            )}
            {canNavigate('relatorios_visao_geral') && (
              <button type="button" className="koma-hoje__month-line-link" onClick={openReports}>
                <BarChart3 size={15} aria-hidden="true" />
                <span>Ver relatórios</span>
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            )}
          </section>
        ) : canNavigate('relatorios_visao_geral') ? (
          <button type="button" className="koma-hoje__reports-link" onClick={openReports}>
            <BarChart3 size={16} aria-hidden="true" />
            <span>Ver relatórios</span>
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
