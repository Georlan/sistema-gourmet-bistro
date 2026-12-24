import React from 'react';
import { CashierHojeAgora } from './CashierHojeAgora';
import { CashierHojeMes } from './CashierHojeMes';
import { CashierHojeFinanceiro } from './CashierHojeFinanceiro';
import { useTodaySummary } from './useTodaySummary';

type AgoraProps = React.ComponentProps<typeof CashierHojeAgora>;
type Props = AgoraProps & { apiBaseUrl: string; authorization: string; hasAdvancedReports: boolean };

function HojeComRecebimentos({ apiBaseUrl, authorization, ...agora }: Omit<Props, 'hasAdvancedReports'>) {
  const finance = useTodaySummary(apiBaseUrl, authorization);
  // First paint is coordinated; known snapshots remain visible during refresh.
  const initialLoading = (!finance.data && finance.state === 'loading') || agora.shiftState === 'loading' || agora.queueState === 'loading';
  return (
    <div className="min-w-0 space-y-4">
      <CashierHojeAgora {...agora} shiftState={initialLoading ? 'loading' : agora.shiftState} queueState={initialLoading ? 'loading' : agora.queueState} />
      <CashierHojeFinanceiro state={initialLoading ? 'loading' : finance.state} data={initialLoading ? null : finance.data} onRetry={() => void finance.refresh()} onReports={() => agora.onNavigate('relatorios_visao_geral')} />
      {!initialLoading && finance.data?.mes && <CashierHojeMes month={finance.data.mes} previous={finance.data.mes_anterior} onReports={() => agora.onNavigate('relatorios_visao_geral')} />}
    </div>
  );
}

export function CashierHojeWorkspace({ hasAdvancedReports, apiBaseUrl, authorization, ...agora }: Props) {
  if (!hasAdvancedReports) return <CashierHojeAgora {...agora} />;
  return <HojeComRecebimentos {...agora} apiBaseUrl={apiBaseUrl} authorization={authorization} />;
}
