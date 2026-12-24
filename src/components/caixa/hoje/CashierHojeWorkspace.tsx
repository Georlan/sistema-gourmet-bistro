import { useOnlineStatus } from '../online-menu/OnlineOrderEmergencyControl';
import React from 'react';
import { persistReceiptFocus, persistSharedReportPeriod } from '../../relatorios/useSharedReportPeriod';
import { FeatureErrorBoundary } from '../../shared/FeatureErrorBoundary';
import { CashierHojeAgora } from './CashierHojeAgora';
import { CashierHojeAlertas, resolveTodayAlert, type TodayAlert } from './CashierHojeAlertas';
import { hasTodayFinance, useTodaySummary, type TodaySnapshotCache } from './useTodaySummary';

// Keep the operational command eager; financial modules start only on Hoje
// alongside the summary request, with geometry preserved while they resolve.
const loadFinance = () => import('./CashierHojeFinanceiro');
const CashierHojeFinanceiro = React.lazy(() => loadFinance().then(m => ({default:m.CashierHojeFinanceiro})));
const Pacing = React.lazy(() => loadFinance().then(m => ({default:m.Pacing})));
const loadGoal = () => import('../../relatorios/MonthlyGoal').then(m => ({default:m.MonthlyGoal}));
const MonthlyGoal = React.lazy(loadGoal);
const CashierHojeAtivacao = React.lazy(() => import('./CashierHojeAtivacao').then(m=>({default:m.CashierHojeAtivacao})));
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
// Mirror the compact goal: amount/status, bullet, comparisons and daily rates.
function GoalPlaceholder() {
  return <div role="status" aria-label="Carregando meta" aria-busy="true" className="min-h-[244px] space-y-3 p-3">
    <div aria-hidden="true" className="flex items-center justify-between gap-2"><span className="h-6 w-36 rounded bg-koma-raised"/><span className="h-4 w-20 rounded bg-koma-raised"/></div>
    <div aria-hidden="true" className="h-3 w-44 rounded bg-koma-raised"/>
    <div aria-hidden="true" className="h-6 rounded-sm bg-koma-raised"/>
    <div aria-hidden="true" className="h-3 w-4/5 rounded bg-koma-raised"/>
    <div aria-hidden="true" className="h-3 w-2/3 rounded bg-koma-raised"/>
    <div aria-hidden="true" className="grid grid-cols-2 gap-3 border-t border-koma-border pt-2">{[0,1,2,3].map(i=><div key={i} className="space-y-1"><span className="block h-3 w-20 rounded bg-koma-raised"/><span className="block h-4 w-24 rounded bg-koma-raised"/></div>)}</div>
  </div>;
}
const analyticsGrid = 'grid min-w-0 gap-4 xl:gap-6 xl:grid-cols-[minmax(0,1fr)_clamp(19rem,23vw,25rem)]';

type AgoraProps = React.ComponentProps<typeof CashierHojeAgora>;
export type TodayViewState = { snapshot: TodaySnapshotCache; metric?: 'recebido'|'pedidos'|'ticket'; selected?: string|null; scrollTop?:number };
type Props = AgoraProps & {
  viewState?: TodayViewState;
  apiBaseUrl: string;
  authorization: string;
  hasAdvancedReports: boolean;
  onlineMenu: boolean;
  operationalAlerts: TodayAlert[];
};

export function CashierHojeWorkspace({ hasAdvancedReports, apiBaseUrl, authorization, onlineMenu, operationalAlerts, viewState, ...agora }: Props) {
  const summary = useTodaySummary(apiBaseUrl, authorization, viewState?.snapshot);
  const root=React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(()=>{
    const scroller=root.current?.closest<HTMLElement>('.cashier-content');
    if(!scroller||!viewState)return;
    const target = viewState.scrollTop ?? 0;
    let restoring = target>0;
    const save=()=>{if(!restoring)viewState.scrollTop=scroller.scrollTop};
    const restore=()=>{
      if(!restoring)return;
      scroller.scrollTop=target;
      if(scroller.scrollTop>=target-1){restoring=false;observer.disconnect();}
    };
    const observer=new ResizeObserver(restore);
    if(restoring){observer.observe(root.current!);restore();}
    const stopRestore=()=>{restoring=false;observer.disconnect();save();};
    scroller.addEventListener('scroll',save,{passive:true});
    scroller.addEventListener('pointerdown',stopRestore,{passive:true});
    scroller.addEventListener('wheel',stopRestore,{passive:true});
    scroller.addEventListener('keydown',stopRestore);
    return ()=>{observer.disconnect();scroller.removeEventListener('scroll',save);scroller.removeEventListener('pointerdown',stopRestore);scroller.removeEventListener('wheel',stopRestore);scroller.removeEventListener('keydown',stopRestore);};
  },[viewState]);
  React.useEffect(() => {
    if (!hasAdvancedReports) return;
    void loadFinance().catch(() => null);
    void loadGoal().catch(() => null);
    void loadMonth().catch(() => null);
    void loadDistribution().catch(() => null);
  }, [hasAdvancedReports]);
  const finance = hasTodayFinance(summary.data) && hasAdvancedReports ? summary.data : null;
  const store = useOnlineStatus(finance?.corte_local);
  const initialLoading = !summary.data && summary.state === 'loading';
  const onReports = (monthly: boolean, detail = false) => {
    if (finance) {
      const date = finance.corte_local.slice(0, 10);
      persistSharedReportPeriod(monthly ? finance.mes?.inicio ?? date : date, date);
    }
    agora.onNavigate(detail ? 'relatorios_financeiro' : 'relatorios_visao_geral');
  };
  const alerts = operationalAlerts.filter(alert => alert.id !== 'conversas' && alert.id !== 'aceite_atrasado');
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
    <div ref={root} className="cashier-today mx-auto min-w-0 max-w-[1560px] space-y-2 sm:space-y-3">
      <CashierHojeAgora {...agora} onlineMenu={onlineMenu} store={store} />
      {!initialLoading && <CashierHojeAlertas alerts={resolved.filter(priority)} onNavigate={agora.onNavigate} />}
      {!initialLoading && summary.data?.ativacao && <React.Suspense fallback={<div role='status' aria-label='Carregando ativação' className='h-28 rounded-lg border border-koma-border bg-koma-panel'/>}><CashierHojeAtivacao data={summary.data.ativacao} onlineMenu={onlineMenu} onNavigate={agora.onNavigate} /></React.Suspense>}
      {showFinance && <div className="grid min-w-0 gap-3 xl:grid-cols-2 xl:items-start">
        <FeatureErrorBoundary label="Hoje"><React.Suspense fallback={<section aria-label="Hoje"><h3 className="mb-2 text-lg font-bold">Hoje</h3><div role="status" aria-label="Carregando recebimentos" aria-busy="true" className="h-44 rounded-lg border border-koma-border bg-koma-panel p-3"><div className="h-4 w-32 rounded bg-koma-raised"/><div className="mt-3 h-8 w-44 rounded bg-koma-raised"/><div className="mt-4 h-8 w-full rounded bg-koma-raised"/></div></section>}><CashierHojeFinanceiro readAt={summary.readAt} state={summary.state} data={finance} storeClosed={store?.status === 'fechada_horario' || store?.status === 'pausada'} opening={store?.opening} onRetry={() => void summary.refresh()} onReports={() => onReports(false)} /></React.Suspense></FeatureErrorBoundary>
        {(month || initialLoading) && <section aria-labelledby="hoje-goal-heading" id="hoje-goal" tabIndex={-1} className="min-w-0 space-y-2">
          <header className="flex min-h-11 items-center justify-between gap-2"><h3 id="hoje-goal-heading" className="text-lg sm:text-xl font-bold tracking-tight text-koma-foreground">O mês · Meta</h3></header>
          <div className={`overflow-hidden rounded-lg border border-koma-border bg-koma-panel ${initialLoading || (goal && goal>0) ? 'min-h-[244px]' : ''}`}>
            {initialLoading ? <GoalPlaceholder/> : month && goal && goal>0 ? <FeatureErrorBoundary label="Meta"><React.Suspense fallback={<GoalPlaceholder/>}><MonthlyGoal month={month} cutoff={finance!.corte_local} previous={finance?.mes_anterior} compact/></React.Suspense></FeatureErrorBoundary> : <p className="p-3 text-sm text-koma-secondary">Defina uma meta de recebimentos em Relatórios para acompanhar o ritmo.</p>}
          </div>
        </section>}
      </div>}
      {showFinance && finance && store?.status!=='fechada_horario' && store?.status!=='pausada' && <FeatureErrorBoundary label="Ritmo do dia"><React.Suspense fallback={<div role="status" aria-label="Carregando curva" aria-busy="true" className="h-32"/>}><Pacing data={finance}/></React.Suspense></FeatureErrorBoundary>}
      {!initialLoading && <CashierHojeAlertas alerts={resolved.filter(alert => !priority(alert))} onNavigate={agora.onNavigate} />}
      {!initialLoading && summary.state === 'error' && !showFinance && <button type="button" onClick={() => void summary.refresh()} className="min-h-11 rounded-lg border border-koma-border-subtle px-3 text-sm text-koma-foreground">Não foi possível consultar a situação da loja. Tentar novamente</button>}
      {showFinance && initialLoading && <div className={analyticsGrid}><AnalyticsPlaceholder label="Carregando o mês" className="min-h-[360px]" /><AnalyticsPlaceholder label="Carregando origem e pagamento" className="min-h-[200px]" distribution /></div>}
      {showFinance && !initialLoading && finance?.mes && <div className={analyticsGrid}><FeatureErrorBoundary label="O mês"><React.Suspense fallback={<AnalyticsPlaceholder label="Carregando o mês" className="min-h-[360px]" />}><CashierHojeMes month={finance.mes} previous={finance.mes_anterior} cutoff={finance.corte_local} viewState={viewState} onReports={() => onReports(true)} /></React.Suspense></FeatureErrorBoundary>
        {finance.mes.origens && finance.mes.pagamentos && <FeatureErrorBoundary label="Origem e pagamento"><React.Suspense fallback={<AnalyticsPlaceholder label="Carregando origem e pagamento" className="min-h-[200px]" distribution />}><CashierHojeDistribuicao origins={finance.mes.origens} payments={finance.mes.pagamentos} onOpen={(kind, id) => { persistReceiptFocus({kind, id}); onReports(true, true); }} /></React.Suspense></FeatureErrorBoundary>}</div>}
    </div>
  );
}
