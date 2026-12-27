import { connectionLabel } from '../payments/PixConnectionLink';
import type { PresencialControl } from '../settings/usePresencialControl';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  ChefHat,
  Plus,
  Wallet,
  X,
} from 'lucide-react';
import { useAvailabilityContext, useOnlineStatus } from '../online-menu/OnlineOrderEmergencyControl';
import { persistSharedReportPeriod } from '../../relatorios/useSharedReportPeriod';
import { resolveActiveTenantId } from '../../../utils/tenantStorageScope';
import { FeatureErrorBoundary } from '../../shared/FeatureErrorBoundary';
import { invalidateOnlineOrdersControlCache } from '../online-menu/onlineOrdersControlClient';
import { CashierHojeAgora, type CashierHojeAgoraProps } from './CashierHojeAgora';
import { CashierHojeWaiting } from './CashierHojeWaiting';
import { readDismissedAdvisories, snoozeAdvisory } from './hojeStorage';
import { useInicioAnalyticsState } from './useInicioAnalyticsState';
import { hasTodayFinance, useTodaySummary, type TodaySnapshotCache } from './useTodaySummary';
import type { TodayAlert } from './CashierHojeAlertas';
import './cashierHoje.css';

const CashierHojeChannels = React.lazy(() =>
  import('./CashierHojeChannels').then((m) => ({ default: m.CashierHojeChannels })),
);
const CashierHojeAnalytics = React.lazy(() =>
  import('./CashierHojeAnalytics').then((m) => ({ default: m.CashierHojeAnalytics })),
);
const CashierInicioInsights = React.lazy(() =>
  import('./CashierInicioInsights').then((m) => ({ default: m.CashierInicioInsights })),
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
  restaurantId?: number | null;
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
  restaurantId,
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
  const effectiveTenantId = resolveActiveTenantId(restaurantId);
  const summary = useTodaySummary(apiBaseUrl, authorization, viewState?.snapshot);
  const finance = hasTodayFinance(summary.data) && hasAdvancedReports ? summary.data : null;
  const analytics = useInicioAnalyticsState(apiBaseUrl, authorization, hasAdvancedReports, finance?.corte_local, finance ? summary.readAt : undefined);
  const availability = useAvailabilityContext();
  const store = useOnlineStatus(finance?.corte_local);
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

  const [dismissedIds, setDismissedIds] = useState<Record<string, boolean>>(
    () => readDismissedAdvisories(effectiveTenantId),
  );

  useEffect(() => {
    setDismissedIds(readDismissedAdvisories(effectiveTenantId));
  }, [effectiveTenantId]);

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
    snoozeAdvisory(id, effectiveTenantId);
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
    persistSharedReportPeriod(analytics.query.inicio, analytics.query.fim, effectiveTenantId);
    onNavigate('relatorios_visao_geral');
  };

  // Shift operational shortcuts only (no Impressão / Equipe cadastro shortcuts).
  const shiftShortcuts = useMemo(
    () =>
      [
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
    <div className="koma-hoje koma-hoje--analytics koma-hoje--panorama" ref={workspaceRef}>
      {/* Leitura geral: período e métricas; detalhamento sob demanda */}
      <div className="koma-hoje__col koma-hoje__col--main">
        <FeatureErrorBoundary label="Gráficos e indicadores">
          <React.Suspense
            fallback={
              hasAdvancedReports ? (
                <div className="koma-inicio__overview-loading" aria-busy="true" aria-label="Carregando panorama"><div /><div /><div /></div>
              ) : null
            }
          >
            <CashierHojeAnalytics
              apiBaseUrl={apiBaseUrl}
              authorization={authorization}
              hasAdvancedReports={hasAdvancedReports}
              summaryCutoff={finance?.corte_local}
              summaryRevision={finance ? summary.readAt : undefined}
              onOpenReports={openReports}
              canOpenReports={canNavigate('relatorios_visao_geral')}
              slot="all"
              sharedState={analytics}
            />
          </React.Suspense>
        </FeatureErrorBoundary>

        {!hasAdvancedReports && canNavigate('relatorios_visao_geral') && (
          <button type="button" className="koma-hoje__reports-link" onClick={openReports}>
            <BarChart3 size={16} aria-hidden="true" />
            <span>Ver relatórios</span>
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Apoio operacional e produtos no mesmo recorte do panorama */}
      <div className="koma-hoje__col koma-hoje__col--ops">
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

        {shiftShortcuts.length > 0 && (
          <section
            aria-label="Atalhos de turno"
            className="koma-hoje__shortcuts koma-hoje__stagger koma-hoje__stagger--2"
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

        {summary.state === 'loaded' && summary.data?.pix_connection && !summary.data.pix_review?.count && canNavigate('caixa_pix_online') && (
          <button type="button" className="flex min-h-11 flex-wrap items-center gap-x-3 text-left text-sm text-koma-secondary"
            onClick={() => onNavigate('caixa_pix_online')}>
            <span className="font-bold text-koma-foreground underline underline-offset-4">Recebimentos Pix</span>
            {connectionLabel(summary.data.pix_connection)}
          </button>
        )}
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
          pixReview={summary.state === 'loaded' ? summary.data?.pix_review : undefined}
          onNavigate={onNavigate}
          canNavigate={canNavigate}
        />

        <FeatureErrorBoundary label="Produtos e próximos passos">
          <React.Suspense fallback={<div className="koma-inicio__products-loading" aria-busy="true" aria-label="Carregando produtos" />}>
            <CashierInicioInsights apiBaseUrl={apiBaseUrl} authorization={authorization} hasAdvancedReports={hasAdvancedReports}
              restaurantId={effectiveTenantId} query={analytics.query} revision={finance ? summary.readAt : undefined} activation={summary.data?.ativacao}
              onlineMenu={onlineMenu} canNavigate={canNavigate} onNavigate={onNavigate} />
          </React.Suspense>
        </FeatureErrorBoundary>

        <details className="koma-inicio__channels">
          <summary className="koma-inicio__channels-summary">Gerenciar canais</summary>
        <React.Suspense fallback={<div className="koma-hoje__surface" aria-busy="true" />}>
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
        </details>

        <div ref={billingNoticeRef} className="koma-hoje__billing-slot" />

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


      </div>
    </div>
  );
}
