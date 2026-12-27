import React from 'react';
import {
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  ClipboardList,
  MessageSquare,
  Package,
  ReceiptText,
} from 'lucide-react';
import { formatShiftDuration } from '../shift/formatShiftDuration';
import type { TodayOperation } from './CashierHojeFinanceiro';
import type { StoreInfo } from './CashierHojeAgora';
import type { OperationAlert } from './CashierHojeAlertas';

const MONTH_NAMES_PT = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
] as const;

const wholeMoneyFmt = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const centsMoneyFmt = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatExactMoney(value: number): string {
  return Number.isInteger(value) ? wholeMoneyFmt.format(value) : centsMoneyFmt.format(value);
}

export function formatMonthOneLiner(
  month: { recebido: number; inicio?: string; meta?: { valor: number; percentual?: number } | null },
  cutoff?: string,
): string {
  const iso = month.inicio || cutoff || '';
  const monthIdx = Number(iso.slice(5, 7)) - 1;
  const monthName = MONTH_NAMES_PT[monthIdx] ?? 'Mês';
  const received = formatExactMoney(month.recebido);
  const goalVal = month.meta?.valor ?? 0;
  if (Number.isFinite(goalVal) && goalVal > 0) {
    const pct = Math.round((month.recebido / goalVal) * 100);
    return `${monthName}: ${received} de ${formatExactMoney(goalVal)} · ${pct}%`;
  }
  return `${monthName}: ${received}`;
}

interface WaitingItem {
  id: string;
  icon: React.ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>;
  label: string;
  detail?: string;
  tone: 'warning' | 'wine' | 'neutral';
  destination: string;
}

interface Props {
  pendingAcceptanceCount: number;
  queueOldestMinutes?: number;
  unreadCount?: number;
  waitingConversations?: number | null;
  waitingSince?: number | null;
  unreadAgeLabel?: string | null;
  nowTimestamp?: number;
  store?: StoreInfo;
  alerts?: readonly OperationAlert[];
  pixReview?: TodayOperation['pix_review'];
  onNavigate: (navigationId: string) => void;
  canNavigate: (navigationId: string) => boolean;
}

/** Actionable pending items with age and 1-click destination. Zero decorative counters. */
export function CashierHojeWaiting({
  pendingAcceptanceCount,
  queueOldestMinutes,
  unreadCount = 0,
  waitingConversations,
  waitingSince,
  unreadAgeLabel,
  nowTimestamp,
  store,
  alerts = [],
  pixReview,
  onNavigate,
  canNavigate,
}: Props) {
  const items: WaitingItem[] = [];

  if (pendingAcceptanceCount > 0 && canNavigate('vendas_pedidos')) {
    const age = queueOldestMinutes != null ? formatShiftDuration(queueOldestMinutes) : undefined;
    items.push({
      id: 'pending-orders',
      icon: ClipboardList,
      label: `${pendingAcceptanceCount} ${pendingAcceptanceCount === 1 ? 'pedido aguardando aceite' : 'pedidos aguardando aceite'}`,
      detail: age ? `Mais antigo há ${age}` : undefined,
      tone: (queueOldestMinutes ?? 0) >= 5 ? 'wine' : 'warning',
      destination: 'hoje_fila',
    });
  }

  if (pixReview && pixReview.count > 0 && canNavigate('caixa_pix_online')) {
    const { current_count: current, previous_count: previous, oldest_at: oldest } = pixReview;
    const age = oldest && nowTimestamp != null
      ? formatShiftDuration((nowTimestamp - Date.parse(oldest)) / 60000)
      : undefined;
    items.unshift({
      id: 'pix-review',
      icon: ReceiptText,
      label: `Recebimentos Pix · ${pixReview.count} para conferir`,
      detail: [
        current > 0 && `${current} no turno atual`,
        previous > 0 && `${previous} ${previous === 1 ? 'anterior' : 'anteriores'}`,
        age && `Mais antiga há ${age}`,
      ].filter(Boolean).join(' · '),
      tone: 'neutral',
      destination: 'caixa_pix_online',
    });
  }

  const convCount = Math.max(unreadCount, waitingConversations ?? 0);
  if (convCount > 0 && canNavigate('hoje_conversas')) {
    const waitingAge =
      waitingSince != null && nowTimestamp != null && Number.isFinite(waitingSince) && waitingSince <= nowTimestamp
        ? formatShiftDuration((nowTimestamp - waitingSince) / 60000)
        : undefined;
    items.push({
      id: 'unread-chat',
      icon: MessageSquare,
      label:
        unreadCount > 0
          ? `${unreadCount} ${unreadCount === 1 ? 'mensagem não lida' : 'mensagens não lidas'}`
          : `${convCount} ${convCount === 1 ? 'conversa aguardando' : 'conversas aguardando'}`,
      detail: waitingAge ? `Há ${waitingAge}` : unreadAgeLabel ?? undefined,
      tone: 'warning',
      destination: 'hoje_conversas',
    });
  }

  for (const entry of alerts) {
    if (entry.id === 'estoque_minimo' && canNavigate('estoque_ingredientes')) {
      items.push({
        id: 'stock-low',
        icon: Package,
        label: `${entry.quantidade} ${entry.quantidade === 1 ? 'ingrediente em estoque crítico' : 'ingredientes em estoque crítico'}`,
        tone: 'warning',
        destination: 'estoque_ingredientes',
      });
    } else if (entry.id === 'contas_pagar' && canNavigate('relatorios_contas_financeiras')) {
      items.push({
        id: 'bills-pay',
        icon: ReceiptText,
        label: `${entry.quantidade} ${entry.quantidade === 1 ? 'conta a pagar hoje' : 'contas a pagar hoje'}`,
        tone: 'warning',
        destination: 'relatorios_contas_financeiras',
      });
    } else if (entry.id === 'contas_receber' && canNavigate('relatorios_contas_financeiras')) {
      items.push({
        id: 'bills-recv',
        icon: AlertTriangle,
        label: `${entry.quantidade} ${entry.quantidade === 1 ? 'conta a receber hoje' : 'contas a receber hoje'}`,
        tone: 'neutral',
        destination: 'relatorios_contas_financeiras',
      });
    }
  }

  if (store?.opening && canNavigate('online_pedidos')) {
    items.push({
      id: 'next-opening',
      icon: CalendarClock,
      label: `Próxima abertura às ${store.opening}`,
      tone: 'neutral',
      destination: 'online_pedidos',
    });
  }

  if (items.length === 0) return null;

  return (
    <section
      aria-label="Esperando por você"
      className="koma-hoje__surface koma-hoje__stagger koma-hoje__stagger--2"
    >
      <div className="koma-hoje__section-head">
        <span className="koma-hoje__section-title">Esperando por você</span>
      </div>

      {items.map(({ id, icon: Icon, label, detail, tone, destination }) => (
        <button
          key={id}
          type="button"
          className="koma-hoje__row koma-hoje__row--compact"
          onClick={() => onNavigate(destination)}
        >
          <Icon size={16} className="koma-hoje__row-icon" aria-hidden="true" />
          <div className="koma-hoje__row-body">
            <div className="koma-hoje__row-head">
              <span className="koma-hoje__row-label">{label}</span>
              {tone === 'wine' ? (
                <span className="koma-hoje__pill koma-hoje__pill--wine">Urgente</span>
              ) : tone === 'warning' ? (
                <span className="koma-hoje__pill koma-hoje__pill--warning">Pendente</span>
              ) : null}
            </div>
            {detail && <span className="koma-hoje__row-meta">{detail}</span>}
          </div>
          <ChevronRight size={16} className="koma-hoje__row-icon" aria-hidden="true" />
        </button>
      ))}
    </section>
  );
}
