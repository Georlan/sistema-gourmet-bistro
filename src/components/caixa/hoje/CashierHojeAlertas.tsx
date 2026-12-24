import React from 'react';
import { ArrowRight } from 'lucide-react';
export type OperationAlert = { id: 'estoque_minimo' | 'contas_pagar' | 'contas_receber'; quantidade: number };
export type TodayAlert = { id: string; title: string; action: string; actionLabel?: string; severity: 'attention' | 'critical'; impact?: string };

export function resolveTodayAlert(alert: TodayAlert, shift: 'open' | 'closed' | 'loading' | 'error', canNavigate: (id: string) => boolean = () => true): TodayAlert | null {
  if (!canNavigate(alert.action)) return null;
  if (alert.action === 'vendas_pedidos' && shift !== 'open') {
    return canNavigate('caixa_turno_atual') ? {...alert, action:'caixa_turno_atual', actionLabel:'Conferir turno', impact:'O turno precisa estar aberto para operar a fila.'} : null;
  }
  if (alert.action === 'vendas_pedidos') return {...alert, actionLabel:'Conferir pedidos',
    impact:alert.id==='integracao'?'Disponibilidade desconhecida. Confira antes de avançar.':'O cliente ainda aguarda a confirmação.'};
  if (alert.id === 'acerto_entregas') return {...alert, impact:'O repasse ainda precisa de conferência.'};
  if (alert.id === 'contas_pagar') return {...alert, impact:'Confira o saldo antes de pagar.'};
  if (alert.id === 'contas_receber') return {...alert, impact:'Os valores ainda estão em aberto.'};
  if (alert.id === 'estoque_minimo') return {...alert, impact:'Revise a necessidade de reposição.'};
  return alert;
}

export function CashierHojeAlertas({ alerts, onNavigate }: { alerts: TodayAlert[]; onNavigate: (id: string) => void }) {
  if (!alerts.length) return null;
  return <section aria-label={alerts.some(a=>a.id === 'conversas' || a.severity === 'critical') ? 'Prioridades' : 'Atenção agora'} className="divide-y divide-koma-border overflow-hidden rounded-lg border border-koma-border bg-koma-panel">
    {alerts.map(alert => <button key={alert.id} type="button" onClick={() => onNavigate(alert.action)} className="flex min-h-11 w-full flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 text-left text-sm hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--koma-focus-ring)]">
      <span className={`shrink-0 inline-flex items-center gap-1.5 before:size-2 before:rounded-full before:bg-current text-[11px] font-bold ${alert.severity === 'critical' ? 'text-koma-danger-text' : 'text-koma-warning-text'}`}>{alert.severity === 'critical' ? 'Crítico' : 'Atenção'}</span>
      <span className="min-w-0 flex-1 text-xs font-semibold sm:text-sm text-koma-foreground">{alert.title}{alert.impact && <span className="hidden sm:block font-normal text-koma-secondary">{alert.impact}</span>}</span>
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-koma-secondary"><span>{alert.actionLabel ?? 'Ver detalhe'}</span> <ArrowRight size={15} aria-hidden="true" /></span>
    </button>)}
  </section>;
}
