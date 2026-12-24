import React from 'react';
import { ArrowRight, Clock3, Wallet } from 'lucide-react';
import type { DeliveryOrderView } from '../orders/cashierWorkspaceTypes';

interface Props {
  shiftState: 'open' | 'closed' | 'loading' | 'error';
  shiftDurationMinutes?: number;
  forgottenShift: boolean;
  queueState: 'loaded' | 'loading' | 'error';
  pendingOrders: readonly Pick<DeliveryOrderView, 'origemOperacional' | 'canal' | 'sourceChannel' | 'partner'>[];
  onNavigate: (navigationId: string) => void;
  canNavigate?: (navigationId: string) => boolean;
  onRetry: () => void;
  onOpenShift?: () => void;
}

const channels = ['Cardápio online', 'Balcão e caixa', 'iFood', '99Food', 'Keeta', 'WhatsApp', 'SmartPOS', 'Salão', 'Outros'] as const;
type Channel = typeof channels[number];

function channelFor(order: Props['pendingOrders'][number]): Channel {
  if (order.partner === 'ifood' || order.sourceChannel === 'ifood') return 'iFood';
  if (order.partner === '99food' || order.sourceChannel === '99food') return '99Food';
  if (order.partner === 'keeta' || order.sourceChannel === 'keeta') return 'Keeta';
  if (order.sourceChannel === 'whatsapp') return 'WhatsApp';
  if (order.origemOperacional === 'cardapio') return 'Cardápio online';
  if (order.origemOperacional === 'caixa') return 'Balcão e caixa';
  if (order.origemOperacional === 'garcom') return 'Salão';
  if (order.origemOperacional === 'smartpos' || order.canal === 'smartpos') return 'SmartPOS';
  return 'Outros';
}

const actionClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-koma-border-strong bg-koma-raised px-3 py-2 text-sm font-semibold text-koma-foreground hover:bg-koma-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]';

function durationLabel(minutes: number | undefined) {
  if (minutes === undefined || !Number.isFinite(minutes) || minutes < 0) return undefined;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return hours > 0 ? `${hours}h${remainder ? ` ${Math.floor(remainder)}min` : ''}` : `${Math.floor(minutes)} min`;
}

/** Uses the existing authoritative shift and complete first-acceptance queue; no extra request or polling. */
export function CashierHojeAgora({ shiftState, shiftDurationMinutes, forgottenShift, queueState, pendingOrders, onNavigate, canNavigate = () => true, onRetry, onOpenShift }: Props) {
  const failed = shiftState === 'error' || queueState === 'error';
  const loading = shiftState === 'loading' || queueState === 'loading';
  const duration = durationLabel(shiftDurationMinutes);
  const counts = new Map<Channel, number>();
  for (const order of pendingOrders) {
    const channel = channelFor(order);
    counts.set(channel, (counts.get(channel) ?? 0) + 1);
  }

  return (
    <section className="min-w-0 space-y-2" aria-labelledby="hoje-agora-title">
      <h3 id="hoje-agora-title" className="sr-only">Agora</h3>
      {failed ? (
        <div role="alert" className="min-h-36 rounded-lg border border-koma-border bg-koma-panel p-4">
          <p className="text-sm font-semibold text-koma-foreground">Não foi possível confirmar o caixa e os pedidos.</p>
          <p className="mt-1 text-sm text-koma-secondary">Confira a conexão e atualize a leitura.</p>
          <button type="button" className={`${actionClass} mt-3`} onClick={onRetry}>Tentar novamente</button>
        </div>
      ) : loading ? (
        <div role="status" aria-label="Carregando caixa e pedidos" aria-busy="true" className="grid grid-cols-2 divide-x divide-koma-border rounded-lg border border-koma-border bg-koma-panel"><span className="sr-only">Carregando caixa e pedidos…</span>{[0,1].map(key => <div aria-hidden="true" key={key} className="space-y-2 p-4"><div className="h-3 w-2/3 rounded bg-koma-raised"/><div className="h-5 w-full max-w-32 rounded bg-koma-raised"/></div>)}</div>
      ) : (
        <>
          {forgottenShift && shiftState === 'open' && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-koma-warning-border bg-koma-panel p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-koma-warning-text"><Clock3 size={18} aria-hidden="true" /> O caixa está aberto há mais de um dia.</p>
              <button type="button" className={actionClass} onClick={() => onNavigate('caixa_turno_atual')}>Revisar turno</button>
            </div>
          )}
          <div className={`grid min-w-0 overflow-hidden rounded-lg border border-koma-border bg-koma-panel divide-y divide-koma-border md:divide-x md:divide-y-0 md:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]`}>
            <article className={`flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-4`}>
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm font-bold text-koma-foreground"><Wallet size={16} aria-hidden="true" /> {shiftState === 'open' ? 'Caixa aberto' : 'Caixa fechado'}</p>
                {shiftState === 'open' && duration && <p className="text-xs text-koma-secondary">Aberto há {duration}</p>}
              </div>
              {shiftState === 'open' && canNavigate('caixa_turno_atual') && <button type="button" className={actionClass} onClick={() => onNavigate('caixa_turno_atual')}>Ver caixa <ArrowRight size={15} aria-hidden="true" /></button>}
            </article>
            <article className="min-w-0 px-3 py-2 sm:px-4 sm:py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  {pendingOrders.length > 0 && <p className="text-xs font-medium text-koma-secondary">Pedidos aguardando aceite</p>}
                  <p className={pendingOrders.length ? "text-lg font-bold tabular-nums text-koma-foreground" : "text-sm font-medium text-koma-secondary"} aria-label={pendingOrders.length ? undefined : 'Nenhum pedido aguardando aceite'}>{pendingOrders.length ? pendingOrders.length : 'Fila de aceite vazia'}</p>
                </div>
                {shiftState === 'open' && canNavigate('vendas_pedidos') ? <button type="button" className={actionClass} onClick={() => onNavigate('vendas_pedidos')}>Ver pedidos <ArrowRight size={15} aria-hidden="true" /></button> : shiftState === 'closed' && canNavigate('caixa_turno_atual') ? <button type="button" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--koma-action-bg)] px-3 py-2 text-sm font-semibold text-[var(--koma-action-text)] hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]" onClick={onOpenShift ?? (() => onNavigate('caixa_turno_atual'))}>Abrir caixa <ArrowRight size={15} aria-hidden="true" /></button> : null}
              </div>
              {pendingOrders.length > 0 && (
                <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-koma-border pt-2 text-sm text-koma-secondary">
                  {channels.filter(channel => counts.has(channel)).map(channel => <li key={channel}>{channel} <strong className="ml-1 tabular-nums text-koma-foreground">{counts.get(channel)}</strong></li>)}
                </ul>
              )}
            </article>
          </div>
        </>
      )}
    </section>
  );
}
