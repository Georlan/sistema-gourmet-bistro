import type { PresencialControl } from '../settings/usePresencialControl';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  Package,
  Printer,
  Users,
  X,
} from 'lucide-react';
import { useAvailabilityContext, useOnlineStatus } from '../online-menu/OnlineOrderEmergencyControl';
import { persistSharedReportPeriod } from '../../relatorios/useSharedReportPeriod';
import { FeatureErrorBoundary } from '../../shared/FeatureErrorBoundary';
import { invalidateOnlineOrdersControlCache } from '../online-menu/onlineOrdersControlClient';
import { CashierHojeAgora, type CashierHojeAgoraProps } from './CashierHojeAgora';
import { CashierHojeNumbers } from './CashierHojeNumbers';
import { CashierHojeGoal } from './CashierHojeGoal';
import type { ChartMetric } from './CashierHojeChart';
import { hasTodayFinance, useTodaySummary, type TodaySnapshotCache } from './useTodaySummary';
import type { TodayAlert } from './CashierHojeAlertas';
import './cashierHoje.css';

const CashierHojeChart = React.lazy(() =>
  import('./CashierHojeChart').then((m) => ({ default: m.CashierHojeChart })),
);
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
  presencialControl,hasPresencialPending,
  restaurantSlug,
  restaurantName,
  onOrderTypesUpdated,
  operationalAlerts,
  viewState,
  billingNoticeRef,
  pendingOrders = [],
  queueState,
  onNavigate,
  canNavigate = () => true,
  ...agora
}: Props) {
  const summary = useTodaySummary(apiBaseUrl, authorization, viewState?.snapshot);
  const finance = hasTodayFinance(summary.data) && hasAdvancedReports ? summary.data : null;
  const store = useOnlineStatus(finance?.corte_local);
  const availability = useAvailabilityContext();
  const workspaceRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const workspace = workspaceRef.current;
    const content = workspace?.closest<HTMLElement>('.cashier-content');
    if (!workspace || !content || !viewState) return;
    const mobile = window.matchMedia('(max-width: 1023px)').matches;
    const target = mobile ? window : content;
    const read = () => mobile ? window.scrollY : content.scrollTop;
    const desired = viewState.scrollTop ?? 0;
    let restoring = desired > 0;
    const cancelRestore = () => { restoring = false; };
    const restore = () => {
      if (!restoring) return;
      const maxScroll = mobile
        ? document.documentElement.scrollHeight - window.innerHeight
        : content.scrollHeight - content.clientHeight;
      target.scrollTo(0, Math.min(desired, Math.max(0, maxScroll)));
    };
    const save = () => { if (!restoring) viewState.scrollTop = read(); };
    const observer = new ResizeObserver(restore);
    observer.observe(workspace);
    const frame = window.requestAnimationFrame(restore);
    const timeout = window.setTimeout(() => { restore(); cancelRestore(); save(); }, 1000);
    target.addEventListener('scroll', save, {passive:true});
    target.addEventListener('wheel', cancelRestore, {passive:true});
    target.addEventListener('touchmove', cancelRestore, {passive:true});
    target.addEventListener('pointerdown', cancelRestore, {passive:true});
    return () => {
      observer.disconnect(); window.cancelAnimationFrame(frame); window.clearTimeout(timeout);
      target.removeEventListener('scroll', save); target.removeEventListener('wheel', cancelRestore); target.removeEventListener('touchmove', cancelRestore); target.removeEventListener('pointerdown', cancelRestore);
    };
  }, [viewState]);
  const initialLoading = !summary.data && summary.state === 'loading';
  const [channelBusy, setChannelBusy] = useState(false);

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
          actionLabel: 'Ver',
          destination: 'estoque_ingredientes',
        };
      }
      if (entry.id === 'contas_pagar' && canNavigate('relatorios_contas_financeiras')) {
        return {
          id: entry.id,
          fact: `${entry.quantidade} ${entry.quantidade === 1 ? 'conta' : 'contas'} a pagar hoje`,
          actionLabel: 'Ver',
          destination: 'relatorios_contas_financeiras',
        };
      }
      if (entry.id === 'contas_receber' && canNavigate('relatorios_contas_financeiras')) {
        return {
          id: entry.id,
          fact: `${entry.quantidade} ${entry.quantidade === 1 ? 'conta' : 'contas'} a receber hoje`,
          actionLabel: 'Ver',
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

  const shortcuts = useMemo(
    () =>
      [
        { id: 'cardapio_produtos', label: 'Cardápio', icon: BookOpen },
        { id: 'estoque_ingredientes', label: 'Estoque', icon: Package },
        { id: 'config_impressao', label: 'Impressão', icon: Printer },
        { id: 'permissoes_cargos', label: 'Equipe', icon: Users },
      ].filter((item) => canNavigate(item.id)),
    [canNavigate],
  );

  const [chartMetric, setChartMetric] = useState<ChartMetric>(
    viewState?.metric === 'pedidos' ? 'pedidos' : 'recebido',
  );
  const canToggleStore = Boolean(onlineMenu && apiBaseUrl && canNavigate('online_pedidos'));

  return (
    <div className="koma-hoje" ref={workspaceRef}>
      {finance?.corte_local && /^\d{4}-\d{2}-\d{2}/.test(finance.corte_local) && (
        <time className="koma-hoje__data" dateTime={finance.corte_local} title="Data do último resumo confirmado">{finance.corte_local.slice(8,10)}/{finance.corte_local.slice(5,7)}/{finance.corte_local.slice(0,4)}</time>
      )}
      <div className="koma-hoje__col">
        <CashierHojeAgora
          {...agora}
          onlineMenu={onlineMenu}
          store={store}
          apiBaseUrl={apiBaseUrl}
          authorization={authorization}
          pendingAcceptanceCount={queueState === 'loaded' ? pendingOrders.length : 0}
          onNavigate={onNavigate}
          canNavigate={canNavigate}
          hideInlineStoreToggle={onlineMenu}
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

        {shortcuts.length > 0 && (
          <section
            aria-label="Atalhos de chegada"
            className="koma-hoje__shortcuts koma-hoje__stagger koma-hoje__stagger--4"
          >
            {shortcuts.map(({ id, label, icon: Icon }) => (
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

        {advisory && (
          <div className="koma-hoje__advisory koma-hoje__stagger koma-hoje__stagger--4" role="status">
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

      <div className="koma-hoje__col koma-hoje__stagger koma-hoje__stagger--2">
        {finance && <CashierHojeNumbers data={finance} />}

        {initialLoading && hasAdvancedReports ? (
          <div
            role="status"
            aria-busy="true"
            aria-label="Carregando resumo do mês"
            className="koma-hoje__surface koma-hoje__chart-panel"
          >
            <div className="koma-hoje__skeleton-bar" style={{ width: '42%', height: 28 }} />
            <div className="koma-hoje__skeleton-bar" style={{ width: '100%', height: 156 }} />
          </div>
        ) : summary.state === 'error' && !finance?.mes ? (
          <div role="alert" className="koma-hoje__surface koma-hoje__chart-panel">
            <span className="koma-hoje__kpi-label">Não foi possível consultar o resumo do mês.</span>
            <button type="button" className="koma-hoje__store-btn" onClick={() => void summary.refresh()}>
              Tentar novamente
            </button>
          </div>
        ) : finance?.mes ? (
          <FeatureErrorBoundary label="Resumo do mês">
            <React.Suspense
              fallback={
                <div
                  role="status"
                  aria-busy="true"
                  aria-label="Carregando resumo do mês"
                  className="koma-hoje__surface koma-hoje__chart-panel"
                >
                  <div className="koma-hoje__skeleton-bar" style={{ width: '42%', height: 28 }} />
                  <div className="koma-hoje__skeleton-bar" style={{ width: '100%', height: 156 }} />
                </div>
              }
            >
              <CashierHojeChart
                month={finance.mes}
                cutoff={finance.corte_local}
                initialMetric={chartMetric}
                onMetricChange={(next) => {
                  setChartMetric(next);
                  if (viewState) viewState.metric = next;
                }}
              />
            </React.Suspense>
            {summary.state === 'error' && (
              <div className="koma-hoje__advisory" role="status">
                <span className="koma-hoje__advisory-fact">Falha ao atualizar. Exibindo última leitura.</span>
                <button
                  type="button"
                  className="koma-hoje__advisory-action"
                  onClick={() => void summary.refresh()}
                >
                  <span>Tentar novamente</span>
                </button>
              </div>
            )}
            {chartMetric === 'recebido' && (
              <CashierHojeGoal month={finance.mes} cutoff={finance.corte_local} />
            )}
          </FeatureErrorBoundary>
        ) : null}

        <React.Suspense fallback={null}>
          <CashierHojeGrowth
            restaurantSlug={restaurantSlug}
            restaurantName={restaurantName}
            onNavigate={onNavigate}
            canNavigate={canNavigate}
          />
        </React.Suspense>

        {canNavigate('relatorios_visao_geral') && (
          <button type="button" className="koma-hoje__reports-link" onClick={openReports}>
            <BarChart3 size={16} aria-hidden="true" />
            <span>Ver relatórios</span>
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
