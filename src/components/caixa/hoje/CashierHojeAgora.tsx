import React from 'react';
import { ArrowRight, Wallet, Store, ClipboardList, MessageSquare } from 'lucide-react';
import type { OnlineAvailabilityState } from '../../../domain/onlineAvailability';
import type { DeliveryOrderView } from '../orders/cashierWorkspaceTypes';

interface Props {
  onlineMenu?: boolean;
  store?: (OnlineAvailabilityState & {opening: string | null; pauseStartedAt?: string | null; pauseActor?: string | null}) | null;
  nowTimestamp?: number;
  shiftOperator?: string;
  queueOldestMinutes?: number;
  chatHealth?: 'idle'|'loading'|'healthy'|'degraded';
  unreadCount?: number;
  unreadAgeLabel?: string | null;
  waitingConversations?: number | null;
  waitingSince?: number | null;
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

function durationLabel(minutes: number | undefined) {
  if (minutes === undefined || !Number.isFinite(minutes) || minutes < 0) return undefined;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return hours > 0 ? `${hours}h${remainder ? ` ${Math.floor(remainder)}min` : ''}` : `${Math.floor(minutes)} min`;
}

/** One command, four independently confirmed operational domains. */
export function CashierHojeAgora({
  onlineMenu, store, nowTimestamp, shiftOperator, queueOldestMinutes,
  chatHealth, unreadCount, unreadAgeLabel, waitingConversations, waitingSince,
  shiftState, shiftDurationMinutes, forgottenShift, queueState, pendingOrders,
  onNavigate, canNavigate = () => true, onRetry, onOpenShift,
}: Props) {
  const duration = durationLabel(shiftDurationMinutes);
  const counts = new Map<Channel, number>();
  for (const order of pendingOrders) {
    const channel = channelFor(order);
    counts.set(channel, (counts.get(channel) ?? 0) + 1);
  }
  const age = (iso: string | number | null | undefined) => {
    const timestamp = typeof iso === 'string' ? Date.parse(iso) : iso;
    return timestamp != null && nowTimestamp != null && timestamp <= nowTimestamp ? durationLabel((nowTimestamp-timestamp)/60000) : undefined;
  };
  const paused = store?.status === 'pausada';
  const pauseAge = age(store?.pauseStartedAt);
  const queueAge = durationLabel(queueOldestMinutes);
  const waitingAge = age(waitingSince);
  const chatReady = chatHealth === 'healthy';
  const waitingKnown = chatReady && waitingConversations != null;
  const queueReady = queueState === 'loaded';
  const failed = shiftState === 'error' || queueState === 'error' || chatHealth === 'degraded';
  const action = paused && canNavigate('online_pedidos') ? {label:'Reabrir loja',text:'Loja pausada',run:()=>onNavigate('online_pedidos')}
    : shiftState === 'closed' && canNavigate('caixa_turno_atual') && (!store || store.status === 'aberta' || (queueReady && pendingOrders.length>0))
      ? {label:'Abrir caixa',text:'Abra o caixa para receber pedidos',run:onOpenShift ?? (()=>onNavigate('caixa_turno_atual'))}
    : shiftState === 'open' && queueReady && pendingOrders.length>0 && canNavigate('vendas_pedidos')
      ? {label:'Atender agora',text:'Pedidos aguardando aceite',run:()=>onNavigate('hoje_fila')}
    : chatReady && ((waitingConversations ?? 0)>0 || (unreadCount ?? 0)>0) && canNavigate('hoje_conversas')
      ? {label:'Atender agora',text:waitingKnown && waitingConversations!>0?'Conversas aguardando resposta':'Mensagens não lidas',run:()=>onNavigate('hoje_conversas')}
    : forgottenShift && shiftState === 'open' && canNavigate('caixa_turno_atual')
      ? {label:'Revisar turno',text:'Caixa aberto há mais de um dia',run:()=>onNavigate('caixa_turno_atual')}
    : failed ? {label:'Tentar novamente',text:'Alguns estados não puderam ser confirmados',run:onRetry} : null;
  const card = (name: string, icon:React.ReactNode, value:string, detail:React.ReactNode, tone='text-koma-foreground', target?:string, ariaLabel?:string) => {
    const children=<><span className="flex items-center gap-1.5 text-xs font-semibold text-koma-secondary">{icon}{name}</span><strong className={`block mt-1 text-sm sm:text-lg leading-tight tabular-nums ${tone}`}>{value}</strong>{detail && <div className="mt-1 text-xs leading-snug text-koma-secondary">{detail}</div>}</>;
    const styles="min-w-0 min-h-[76px] px-3 py-2 text-left [overflow-wrap:anywhere]";
    return target && canNavigate(target) ? <button type="button" aria-label={ariaLabel} className={styles+' hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-[-2px]'} onClick={()=>onNavigate(target)}>{children}</button> : <article className={styles} aria-label={ariaLabel}>{children}</article>;
  };
  return <section className="min-w-0 overflow-hidden rounded-lg border border-koma-border bg-koma-panel" aria-labelledby="hoje-agora-title">
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-koma-border px-3 py-2">
      <div className="min-w-0"><h3 id="hoje-agora-title" className="text-xs font-semibold text-koma-secondary">Agora</h3>
        <p className="text-sm font-bold text-koma-foreground">{action?.text ?? 'Situação da operação'}</p></div>
      {action && <button type="button" className="koma-workspace-primary inline-flex min-h-11 items-center gap-2 px-3 py-2 text-sm font-semibold" onClick={action.run}>{action.label}<ArrowRight size={16} aria-hidden="true"/></button>}
    </header>
    <div className="grid grid-cols-2 gap-px bg-koma-border md:grid-cols-4 [&>*]:bg-koma-panel">
      {card('Loja',<Store size={15} aria-hidden="true"/>,onlineMenu ? store?.label ?? 'A confirmar' : 'Canal indisponível',
        paused ? <>{store?.pauseReason || 'Motivo não informado'}<br/>{pauseAge ? 'Há '+pauseAge : 'Início não informado'} · {store?.pauseActor ?? 'Operador não informado'}</>
          : store?.opening ? 'Abre às '+store.opening : onlineMenu&&!store?'Estado indisponível':null,
        paused?'text-koma-warning-text':store?.status==='aberta'?'text-koma-success-text':store?.status==='bloqueada_assinatura'?'text-koma-danger-text':undefined,
        onlineMenu?'online_pedidos':undefined)}
      {card('Caixa',<Wallet size={15} aria-hidden="true"/>,shiftState==='open'?'Caixa aberto':shiftState==='closed'?'Caixa fechado':shiftState==='loading'?'Carregando':'A confirmar',
        shiftState==='open'?<>{duration?'Aberto há '+duration:'Horário não informado'}{shiftOperator?' · '+shiftOperator:''}</>:null,
        forgottenShift&&shiftState==='open'?'text-koma-warning-text':shiftState==='open'?'text-koma-success-text':undefined,'caixa_turno_atual')}
      {card('Fila',<ClipboardList size={15} aria-hidden="true"/>,queueReady?`${pendingOrders.length} aguardando aceite`:queueState==='loading'?'Carregando':'A confirmar',
        queueReady?(pendingOrders.length ? <>{queueAge&&<>Mais antigo há {queueAge}<br/></>}{channels.filter(channel=>counts.has(channel)).map(channel=>`${channel} ${counts.get(channel)}`).join(' · ')}</>:'Fila de aceite vazia'):null,
        queueReady&&pendingOrders.length?'text-koma-warning-text':undefined,shiftState==='open'?(pendingOrders.length?'hoje_fila':'vendas_pedidos'):undefined,
        queueReady&&pendingOrders.length===0?'Nenhum pedido aguardando aceite':undefined)}
      {card('Conversas',<MessageSquare size={15} aria-hidden="true"/>,waitingKnown?`${waitingConversations} aguardando resposta`:chatReady?`${unreadCount??0} mensagens não lidas`:chatHealth==='loading'?'Carregando':(chatHealth==='degraded'&&(unreadCount??0)>0)?`${unreadCount} mensagens não lidas · última leitura`:'A confirmar',
        chatReady ? <>{waitingKnown?`${unreadCount??0} mensagens não lidas`:'Espera por resposta não confirmada'}{waitingAge&&<> · Última mensagem sem resposta há {waitingAge}</>}{!waitingAge&&unreadAgeLabel&&<> · {unreadAgeLabel}</>}</>:chatHealth==='degraded'?'Contagem desatualizada':null,
        chatReady&&((waitingConversations??0)>0||(unreadCount??0)>0)?'text-koma-warning-text':undefined,'hoje_conversas')}
    </div>
  </section>;
}
