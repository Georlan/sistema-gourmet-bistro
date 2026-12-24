import React from 'react';
import { persistReceiptFocus, persistSharedReportPeriod } from '../../relatorios/useSharedReportPeriod';
import { FeatureErrorBoundary } from '../../shared/FeatureErrorBoundary';
import { CashierHojeAgora } from './CashierHojeAgora';
import { CashierHojeFinanceiro } from './CashierHojeFinanceiro';
import { CashierHojeAtivacao } from './CashierHojeAtivacao';
import { CashierHojeAlertas, type TodayAlert } from './CashierHojeAlertas';
import { hasTodayFinance, useTodaySummary } from './useTodaySummary';

// Keep operational Now/day KPIs eager. Start the lower analytical modules
// alongside the summary request, not after it resolves.
const loadMonth = () => import('./CashierHojeMes').then(module => ({ default: module.CashierHojeMes }));
const loadDistribution = () => import('./CashierHojeDistribuicao').then(module => ({ default: module.CashierHojeDistribuicao }));
const CashierHojeMes = React.lazy(loadMonth);
const CashierHojeDistribuicao = React.lazy(loadDistribution);

function AnalyticsPlaceholder({ label, className }: { label: string; className: string }) {
  return <div role="status" aria-label={label} className={`min-w-0 rounded-lg border border-koma-border bg-koma-panel p-3 ${className}`}>
    <div aria-hidden="true" className="h-4 w-32 rounded-sm bg-koma-raised" />
    <div aria-hidden="true" className="mt-4 h-12 rounded-sm bg-koma-raised" />
  </div>;
}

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
  const initialLoading = (!summary.data && summary.state === 'loading') || agora.shiftState === 'loading' || agora.queueState === 'loading';
  const onReports = (monthly: boolean, detail = false) => {
    if (finance) {
      const date = finance.corte_local.slice(0, 10);
      persistSharedReportPeriod(monthly ? finance.mes?.inicio ?? date : date, date);
    }
    agora.onNavigate(detail ? 'relatorios_financeiro' : 'relatorios_visao_geral');
  };
  const alerts = [...operationalAlerts];
  if (summary.state === 'loaded') for (const entry of summary.data?.alertas ?? []) {
    if (entry.id === 'estoque_minimo') alerts.push({ id: entry.id, title: `${entry.quantidade} ingredientes com estoque baixo`, severity: 'attention', action: 'estoque_ingredientes' });
    if (entry.id === 'contas_pagar') alerts.push({ id: entry.id, title: `${entry.quantidade} parcelas a pagar vencidas ou com vencimento hoje`, severity: 'attention', action: 'relatorios_contas_financeiras' });
    if (entry.id === 'contas_receber') alerts.push({ id: entry.id, title: `${entry.quantidade} contas a receber vencidas ou com vencimento hoje`, severity: 'attention', action: 'relatorios_contas_financeiras' });
  }
  const showFinance = hasAdvancedReports && summary.data?.financeiro_disponivel !== false && !summary.data?.ativacao;
  return (
    <div className="mx-auto min-w-0 max-w-[1320px] space-y-3 sm:space-y-4">
      <CashierHojeAgora {...agora} shiftState={initialLoading ? 'loading' : agora.shiftState} queueState={initialLoading ? 'loading' : agora.queueState} />
      {!initialLoading && <CashierHojeAlertas alerts={alerts.filter(alert => agora.canNavigate?.(alert.action) !== false)} onNavigate={agora.onNavigate} />}
      {!initialLoading && summary.data?.ativacao && <CashierHojeAtivacao data={summary.data.ativacao} onlineMenu={onlineMenu} onNavigate={agora.onNavigate} />}
      {showFinance && <CashierHojeFinanceiro state={initialLoading ? 'loading' : summary.state} data={initialLoading ? null : finance} onRetry={() => void summary.refresh()} onReports={() => onReports(false)} />}
      {!initialLoading && summary.state === 'error' && !showFinance && !summary.data && <button type="button" onClick={() => void summary.refresh()} className="min-h-11 rounded-lg border border-koma-border px-3 text-sm text-koma-foreground">Não foi possível consultar a situação da loja. Tentar novamente</button>}
      {showFinance && !initialLoading && finance?.mes && <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.85fr)_minmax(260px,1fr)]"><FeatureErrorBoundary label="O mês"><React.Suspense fallback={<AnalyticsPlaceholder label="Carregando o mês" className="min-h-[360px]" />}><CashierHojeMes month={finance.mes} previous={finance.mes_anterior} cutoff={finance.corte_local} onReports={() => onReports(true)} /></React.Suspense></FeatureErrorBoundary>
        {finance.mes.origens && finance.mes.pagamentos && <FeatureErrorBoundary label="Origem e pagamento"><React.Suspense fallback={<AnalyticsPlaceholder label="Carregando origem e pagamento" className="min-h-[200px]" />}><CashierHojeDistribuicao origins={finance.mes.origens} payments={finance.mes.pagamentos} onOpen={(kind, id) => { persistReceiptFocus({kind, id}); onReports(true, true); }} /></React.Suspense></FeatureErrorBoundary>}</div>}
    </div>
  );
}
