import { useOnlineStatus } from '../online-menu/OnlineOrderEmergencyControl';
import { todayMoney } from './todayPresentation';
import React from 'react';
import { persistReceiptFocus, persistSharedReportPeriod } from '../../relatorios/useSharedReportPeriod';
import { FeatureErrorBoundary } from '../../shared/FeatureErrorBoundary';
import { CashierHojeAgora } from './CashierHojeAgora';
import { CashierHojeFinanceiro } from './CashierHojeFinanceiro';
import { CashierHojeAtivacao } from './CashierHojeAtivacao';
import { CashierHojeAlertas, resolveTodayAlert, type TodayAlert } from './CashierHojeAlertas';
import { hasTodayFinance, useTodaySummary } from './useTodaySummary';

// Keep operational Now/day KPIs eager. Start the lower analytical modules
// alongside the summary request, not after it resolves.
const loadMonth = () => import('./CashierHojeMes').then(module => ({ default: module.CashierHojeMes }));
const loadDistribution = () => import('./CashierHojeDistribuicao').then(module => ({ default: module.CashierHojeDistribuicao }));
const CashierHojeMes = React.lazy(loadMonth);
const CashierHojeDistribuicao = React.lazy(loadDistribution);

function AnalyticsPlaceholder({ label, className, distribution = false }: { label: string; className: string; distribution?: boolean }) {
  return <div role="status" aria-busy="true" aria-label={label} className={`min-w-0 space-y-2 ${className}`}>
    <div aria-hidden="true" className="h-7 w-36 rounded-sm bg-koma-raised" />
    <div aria-hidden="true" className="overflow-hidden rounded-lg border border-koma-border-subtle bg-koma-panel">
      {distribution ? <div className="divide-y divide-koma-border-subtle">{[0,1,2,3].map(i=><div key={i} className="flex items-center justify-between gap-3 px-3 py-3"><span className="h-3 w-24 rounded-sm bg-koma-raised"/><span className="h-3 w-16 rounded-sm bg-koma-raised"/></div>)}</div> :
        <><div className="grid grid-cols-3 divide-x divide-koma-border-subtle">{[0,1,2].map(i=><div key={i} className="min-h-20 space-y-2 p-3"><div className="h-3 w-4/5 rounded-sm bg-koma-raised"/><div className="h-5 w-full rounded-sm bg-koma-raised"/></div>)}</div>
        <div className="space-y-3 border-t border-koma-border-subtle p-3"><div className="h-4 w-32 rounded-sm bg-koma-raised"/><div className="h-5 rounded-sm bg-koma-raised"/><div className="h-40 sm:h-48 2xl:h-56 rounded-sm bg-koma-raised"/></div></>}
    </div>
  </div>;
}
const analyticsGrid = 'grid min-w-0 gap-4 xl:gap-6 xl:grid-cols-[minmax(0,1fr)_clamp(19rem,23vw,25rem)]';

type AgoraProps = React.ComponentProps<typeof CashierHojeAgora>;
type Props = AgoraProps & {
  apiBaseUrl: string;
  authorization: string;
  hasAdvancedReports: boolean;
  onlineMenu: boolean;
  operationalAlerts: TodayAlert[];
};

export function CashierHojeWorkspace({ hasAdvancedReports, apiBaseUrl, authorization, onlineMenu, operationalAlerts, ...agora }: Props) {
  const summary = useTodaySummary(apiBaseUrl, authorization);
  React.useEffect(() => {
    if (!hasAdvancedReports) return;
    void loadMonth().catch(() => null);
    void loadDistribution().catch(() => null);
  }, [hasAdvancedReports]);
  const finance = hasTodayFinance(summary.data) && hasAdvancedReports ? summary.data : null;
  const store = useOnlineStatus(finance?.corte_local);
  const initialLoading = (!summary.data && summary.state === 'loading') || agora.shiftState === 'loading' || agora.queueState === 'loading';
  const onReports = (monthly: boolean, detail = false) => {
    if (finance) {
      const date = finance.corte_local.slice(0, 10);
      persistSharedReportPeriod(monthly ? finance.mes?.inicio ?? date : date, date);
    }
    agora.onNavigate(detail ? 'relatorios_financeiro' : 'relatorios_visao_geral');
  };
  const alerts = [...operationalAlerts];
  for (const entry of summary.data?.alertas ?? []) {
    if (entry.id === 'estoque_minimo') alerts.push({ id: entry.id, title: `${entry.quantidade} ingredientes com estoque baixo`, severity: 'attention', action: 'estoque_ingredientes', actionLabel: 'Conferir estoque' });
    if (entry.id === 'contas_pagar') alerts.push({ id: entry.id, title: `${entry.quantidade} parcelas a pagar vencidas ou com vencimento hoje`, severity: 'attention', action: 'relatorios_contas_financeiras', actionLabel: 'Conferir contas' });
    if (entry.id === 'contas_receber') alerts.push({ id: entry.id, title: `${entry.quantidade} contas a receber vencidas ou com vencimento hoje`, severity: 'attention', action: 'relatorios_contas_financeiras', actionLabel: 'Conferir contas' });
  }
  const resolved = alerts.flatMap(alert => {
    const target = resolveTodayAlert(alert, agora.shiftState, agora.canNavigate);
    return target ? [target] : [];
  });
  const priority = (alert: TodayAlert) => alert.id === 'conversas' || alert.severity === 'critical';
  const month = finance?.mes;
  const goal = month?.meta?.valor;
  const showFinance = hasAdvancedReports && summary.data?.financeiro_disponivel !== false && !summary.data?.ativacao;
  return (
    <div className="cashier-today mx-auto min-w-0 max-w-[1560px] space-y-2 sm:space-y-3">
      {(onlineMenu || (month && goal && goal > 0)) ? <div className="flex min-h-11 items-center justify-between gap-2 text-xs sm:text-sm">
        {onlineMenu && <button type="button" disabled={!agora.canNavigate?.('online_pedidos')} onClick={() => agora.onNavigate('online_pedidos')}
          className="inline-flex min-h-11 items-center gap-2 font-semibold" title={store?.detail}>
          <span aria-hidden="true" className="size-2 rounded-full bg-koma-muted" style={{backgroundColor:store?.tokens.dot}}/>
          <span>Loja · {store?.opening ? 'Abre às ' + store.opening : store?.label ?? 'A confirmar'}</span>
          {store?.status === 'pausada' && store.pauseUntil && Number.isFinite(Date.parse(store.pauseUntil)) &&
            <span>até {new Date(store.pauseUntil).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit',timeZone:finance?.fuso})}</span>}
        </button>}
        {showFinance && !initialLoading && month && goal != null && goal > 0 && <button type="button"
          className="min-h-11 text-right tabular-nums text-koma-secondary" onClick={() => document.getElementById('hoje-goal')?.focus()}>
          <span className="inline">Mês </span><strong className="text-koma-foreground">{todayMoney(month.recebido)}</strong> <span className="block sm:ml-3 sm:inline">Meta {todayMoney(goal)} · {Math.floor(month.recebido / goal * 100)}%</span>
        </button>}
      </div> : null}
      <CashierHojeAgora {...agora} shiftState={initialLoading ? 'loading' : agora.shiftState} queueState={initialLoading ? 'loading' : agora.queueState} />
      {!initialLoading && <CashierHojeAlertas alerts={resolved.filter(priority)} onNavigate={agora.onNavigate} />}
      {!initialLoading && summary.data?.ativacao && <CashierHojeAtivacao data={summary.data.ativacao} onlineMenu={onlineMenu} onNavigate={agora.onNavigate} />}
      {showFinance && <CashierHojeFinanceiro readAt={summary.readAt} state={initialLoading ? 'loading' : summary.state} data={initialLoading ? null : finance} onRetry={() => void summary.refresh()} onReports={() => onReports(false)} />}
      {!initialLoading && <CashierHojeAlertas alerts={resolved.filter(alert => !priority(alert))} onNavigate={agora.onNavigate} />}
      {!initialLoading && summary.state === 'error' && !showFinance && <button type="button" onClick={() => void summary.refresh()} className="min-h-11 rounded-lg border border-koma-border-subtle px-3 text-sm text-koma-foreground">Não foi possível consultar a situação da loja. Tentar novamente</button>}
      {showFinance && initialLoading && <div className={analyticsGrid}><AnalyticsPlaceholder label="Carregando o mês" className="min-h-[360px]" /><AnalyticsPlaceholder label="Carregando origem e pagamento" className="min-h-[200px]" distribution /></div>}
      {showFinance && !initialLoading && finance?.mes && <div className={analyticsGrid}><FeatureErrorBoundary label="O mês"><React.Suspense fallback={<AnalyticsPlaceholder label="Carregando o mês" className="min-h-[360px]" />}><CashierHojeMes month={finance.mes} previous={finance.mes_anterior} cutoff={finance.corte_local} onReports={() => onReports(true)} /></React.Suspense></FeatureErrorBoundary>
        {finance.mes.origens && finance.mes.pagamentos && <FeatureErrorBoundary label="Origem e pagamento"><React.Suspense fallback={<AnalyticsPlaceholder label="Carregando origem e pagamento" className="min-h-[200px]" distribution />}><CashierHojeDistribuicao origins={finance.mes.origens} payments={finance.mes.pagamentos} onOpen={(kind, id) => { persistReceiptFocus({kind, id}); onReports(true, true); }} /></React.Suspense></FeatureErrorBoundary>}</div>}
    </div>
  );
}
