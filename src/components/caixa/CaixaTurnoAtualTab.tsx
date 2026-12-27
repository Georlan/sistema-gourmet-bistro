import { openPixReceipts } from './payments/pixNavigation';
import { PixReceiptsLink } from './payments/PixReceiptsLink';
import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  DollarSign,
  History,
  Lock,
  ReceiptText,
  RotateCcw,
  WalletCards,
} from 'lucide-react';
import { CaixaAtividadeRecente, CaixaTurnoResumo } from '../../types';
import { normalizeOperationalTimestamp } from '../../domain';
import { CashShiftActionArt } from './CashShiftActionArt';
import { formatBackendDateTime } from '../../utils/dateTime';
import { formatShiftDuration } from './shift/formatShiftDuration';
import { KomaCompactEmptyState } from '../shared/KomaCompactEmptyState';
import { EstornoModal } from './EstornoModal';

interface CaixaTurnoAtualTabProps {
  turnoResumo: CaixaTurnoResumo | null;
  isLoading: boolean;
  pendingPaymentsCount: number;
  pendingPaymentsTotal: number;
  onNavigateToFechamento: () => void;
  onNavigateToMovimentacoes: () => void;
  onNavigateToPendingPayments: () => void;
  onOpenSangriaModal: () => void;
  onOpenSuprimentoModal: () => void;
  onOpenNovoTurnoModal?: () => void;
  onRefundSuccess?: () => Promise<void> | void;
  hasError?: boolean;
  onRetry?: () => void | Promise<unknown>;
}

const currencyFormatter = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const timeFormatter = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
});

const formatCurrency = (value: number) => currencyFormatter.format(Number(value) || 0);

const activityLabel: Record<string, string> = {
  recebimento: 'Venda recebida',
  suprimento: 'Dinheiro adicionado',
  sangria: 'Dinheiro retirado',
  estorno: 'Devolução ao cliente',
};

const paymentMethodLabel: Record<string, string> = {
  dinheiro: 'Dinheiro',
  pix: 'Pix',
  cartao: 'Cartão',
  cartao_credito: 'Crédito',
  cartao_debito: 'Débito',
};

const CaixaSummarySkeleton = () => (
  <div className="space-y-4" aria-busy="true" aria-label="Carregando resumo do caixa">
    <div className="h-14 animate-pulse rounded-[18px] border border-koma-border bg-koma-panel" />
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {[0, 1, 2, 3].map(item => (
        <div key={item} className="h-24 animate-pulse rounded-[18px] border border-koma-border bg-koma-panel" />
      ))}
    </div>
    <div className="grid gap-3 xl:grid-cols-[minmax(0,1.65fr)_minmax(280px,0.75fr)]">
      <div className="h-72 animate-pulse rounded-[18px] border border-koma-border bg-koma-panel" />
      <div className="h-72 animate-pulse rounded-[18px] border border-koma-border bg-koma-panel" />
    </div>
  </div>
);

const ActivityIcon = ({ type }: { type: string }) => {
  if (type === 'suprimento') return <ArrowDownRight size={15} />;
  if (type === 'sangria') return <ArrowUpRight size={15} />;
  if (type === 'estorno') return <RotateCcw size={15} />;
  return <ReceiptText size={15} />;
};

const ActivityRow = ({ activity, onRefund }: { activity: CaixaAtividadeRecente; onRefund?: (paymentId: string) => void }) => {
  const isOutflow = activity.tipo === 'sangria' || activity.tipo === 'estorno';
  const timestamp = normalizeOperationalTimestamp(activity.criado_em);
  const date = timestamp !== null ? new Date(timestamp) : null;
  const validDate = date !== null && !Number.isNaN(date.getTime());
  const method = activity.metodo ? paymentMethodLabel[activity.metodo] || activity.metodo : null;
  const refundPaymentId = activity.tipo === 'recebimento' && activity.id.startsWith('pagamento:')
    ? activity.id.slice('pagamento:'.length)
    : null;

  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-t border-[#202522] px-4 py-3 first:border-t-0 sm:px-5">
      <span className={`flex h-9 w-9 items-center justify-center rounded-xl border ${
        isOutflow
          ? 'border-rose-300 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300'
          : 'border-emerald-300 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
      }`}>
        <ActivityIcon type={activity.tipo} />
      </span>
      <span className="min-w-0">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <strong className="truncate text-sm text-koma-foreground">
            {activityLabel[activity.tipo] || activity.descricao}
          </strong>
          <span className="text-xs text-koma-muted">{validDate ? timeFormatter.format(date!) : '—'}</span>
        </span>
        <span className="mt-0.5 block truncate text-sm text-koma-muted">
          {activity.origem}{method ? ` · ${method}` : ''}{activity.operador_nome ? ` · ${activity.operador_nome}` : ''}
        </span>
      </span>
      <span className="flex flex-col items-end gap-1">
        <strong className={`whitespace-nowrap text-sm tabular-nums ${isOutflow ? 'text-rose-800 dark:text-rose-300' : 'text-emerald-800 dark:text-emerald-300'}`}>
          {isOutflow ? '−' : '+'} {formatCurrency(activity.valor)}
        </strong>
        {refundPaymentId && onRefund && (
          <button type="button" onClick={() => onRefund(refundPaymentId)} className="cash-refund" aria-label={`Devolver pagamento de ${activity.origem}`}><RotateCcw size={14} aria-hidden="true" /> Devolver</button>
        )}
      </span>
    </li>
  );
};

export const CaixaTurnoAtualTab: React.FC<CaixaTurnoAtualTabProps> = ({
  turnoResumo,
  isLoading,
  pendingPaymentsCount,
  pendingPaymentsTotal,
  onNavigateToFechamento,
  onNavigateToMovimentacoes,
  onNavigateToPendingPayments,
  onOpenSangriaModal,
  onOpenSuprimentoModal,
  onOpenNovoTurnoModal,
  onRefundSuccess,
  hasError = false,
  onRetry,
}) => {
  const [refundPaymentId, setRefundPaymentId] = useState<string | null>(null);

  if (!turnoResumo) {
    if (hasError && !isLoading) {
      return (
        <section role="alert" className="rounded-[18px] border border-koma-danger-border bg-koma-panel px-5 py-10 text-center animate-fade-in">
          <AlertCircle size={24} className="mx-auto text-koma-danger-text" aria-hidden="true" />
          <h2 className="mt-3 text-sm font-bold text-koma-foreground">Não foi possível carregar o resumo do turno</h2>
          <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-koma-muted">
            Confira a conexão e tente sincronizar novamente antes de registrar movimentações ou fechar o caixa.
          </p>
          {onRetry && (
            <button
              type="button"
              onClick={() => void onRetry()}
              className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-5 py-2.5 text-sm font-bold text-koma-foreground hover:bg-koma-card cursor-pointer"
            >
              Tentar novamente
            </button>
          )}
        </section>
      );
    }
    return <CaixaSummarySkeleton />;
  }

  const isTurnoAberto = turnoResumo.status === 'aberto';
  const isTurnoEsquecido = isTurnoAberto && (
    turnoResumo.tempo_aberto_minutos > 1440 || turnoResumo.turno_esquecido === true
  );
  const digitalTotal = turnoResumo.total_pix + turnoResumo.total_cartao;
  const activities = [...(turnoResumo.atividades_recentes || [])].sort((a, b) => (normalizeOperationalTimestamp(b.criado_em) || 0) - (normalizeOperationalTimestamp(a.criado_em) || 0)).slice(0, 8);

  if (!isTurnoAberto) {
    return (
      <section className="rounded-lg border border-koma-border bg-koma-panel">
        <KomaCompactEmptyState icon={<Lock size={22} />}
          title="Caixa fechado" titleAs="h2" description="Informe o dinheiro inicial para abrir o caixa."
          action={onOpenNovoTurnoModal && <button type="button" onClick={onOpenNovoTurnoModal} className="koma-workspace-primary mt-2">
            <DollarSign size={14} aria-hidden="true" /> Abrir caixa
          </button>} />
        <p className="flex flex-wrap items-center justify-center gap-x-3 px-4 text-sm text-koma-secondary">
          Consulte o histórico e as pendências de outros turnos. <PixReceiptsLink />
        </p>
      </section>
    );
  }

  const metrics = [
    {
      label: 'Dinheiro esperado no caixa',
      value: turnoResumo.saldo_esperado_dinheiro,
      help: 'Saldo inicial + recebimentos + entradas − retiradas',
      icon: Banknote,
    },
    {
      label: 'Vendas recebidas',
      value: turnoResumo.total_vendas,
      help: `${turnoResumo.total_pedidos_pagos} ${turnoResumo.total_pedidos_pagos === 1 ? 'conta recebida' : 'contas recebidas'}`,
      icon: ReceiptText,
    },
    {
      label: 'Recebido no Pix e cartões',
      value: digitalTotal,
      help: '',
      breakdown: [{label:'Pix',value:turnoResumo.total_pix},{label:'Cartões',value:turnoResumo.total_cartao}],
      icon: WalletCards,
    },
  ];

  const currentShiftPixPendingCount = turnoResumo?.pendencias_financeiras_turno_atual_count ?? 0;
  const previousShiftPixPendingCount = turnoResumo?.pendencias_financeiras_anteriores_count ?? 0;

  const notices = [
    ...(isTurnoEsquecido
      ? [
          {
            title: 'Turno aberto há mais de 24 horas',
            description: 'Confira os valores e encerre o turno anterior antes de continuar.',
            action: 'Conferir e fechar caixa',
            onClick: onNavigateToFechamento,
          },
        ]
      : []),
    ...(pendingPaymentsCount > 0
      ? [
          {
            title: 'Há pagamentos para confirmar',
            description: `${pendingPaymentsCount} ${pendingPaymentsCount === 1 ? 'pagamento' : 'pagamentos'} · ${formatCurrency(pendingPaymentsTotal)} para conferir.`,
            action: 'Conferir pagamentos',
            onClick: onNavigateToPendingPayments,
          },
        ]
      : []),
    ...(currentShiftPixPendingCount > 0
      ? [
          {
            title: 'Pendências de Pix do turno',
            description: `${currentShiftPixPendingCount} em aberto · ${formatCurrency(Number(turnoResumo?.pendencias_financeiras_turno_atual_total ?? 0))} em conferência. O fechamento pode exigir confirmação ou cancelamento.`,
            action: 'Ver em Recebimentos Pix',
            onClick: () => openPixReceipts({ period: 'shift' }),
          },
        ]
      : []),
    ...(previousShiftPixPendingCount > 0
      ? [
          {
            title: 'Pendências de Pix de turnos anteriores',
            description: `${previousShiftPixPendingCount} em revisão. A troca de recebedor pode ficar bloqueada.`,
            action: 'Ver em Recebimentos Pix',
            onClick: () => openPixReceipts(),
          },
        ]
      : []),
  ];

  return (
    <div className="cash-register space-y-4 text-left animate-fade-in" aria-live="polite" aria-busy={isLoading}>
      <section className="flex flex-col gap-3 rounded-[18px] border border-koma-border bg-koma-panel p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3 px-1">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-300 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300">
            <CashShiftActionArt kind="cash" />
          </span>
          <div className="min-w-0">
            <h2 className="cash-register__title text-koma-success-text">Caixa aberto</h2>
            <p className="mt-0.5 text-xs text-koma-muted break-words"><span className="block">{turnoResumo.operador_nome || 'Turno atual'}</span>{turnoResumo.aberto_em && <span className="block">Aberto em {formatBackendDateTime(turnoResumo.aberto_em)}</span>}{formatShiftDuration(turnoResumo.tempo_aberto_minutos)&&<span className="block">Aberto há {formatShiftDuration(turnoResumo.tempo_aberto_minutos)}</span>}</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end">
          <button type="button" onClick={onOpenSuprimentoModal} className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-sm font-bold text-emerald-800 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 hover:border-emerald-500/50 transition-all cursor-pointer shadow-xs">
            <CashShiftActionArt kind="add" /> Adicionar dinheiro
          </button>
          <button type="button" onClick={onOpenSangriaModal} className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-sm font-bold text-rose-800 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:border-rose-500/50 transition-all cursor-pointer shadow-xs">
            <CashShiftActionArt kind="withdraw" /> Retirar dinheiro
          </button>
          <button type="button" onClick={onNavigateToFechamento} className="col-span-2 sm:col-span-1 inline-flex items-center justify-center gap-2 rounded-xl cash-shift-close px-4 py-2.5 sm:py-2 text-sm font-bold motion-safe:transition-colors cursor-pointer">
            <Lock size={17} aria-hidden="true" /> Fechar caixa
          </button>
        </div>
      </section>

      <section className="cash-register__metrics grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3">
        {metrics.map(metric => (
          <article key={metric.label} className="min-w-0 first:col-span-2 sm:first:col-span-1 rounded-[16px] border border-koma-border bg-koma-panel p-3 sm:rounded-[18px] sm:p-4">
            <span className="flex items-center gap-2 text-xs font-semibold text-koma-muted">
              <metric.icon size={13} className="text-emerald-800 dark:text-emerald-300" /> {metric.label}
            </span>
            <strong className="mt-2 block text-base font-bold tabular-nums text-koma-foreground sm:text-xl">{formatCurrency(metric.value)}</strong>
            {metric.breakdown ? <dl className="mt-2 space-y-1 text-xs text-koma-muted">{metric.breakdown.map(part=><div key={part.label} className="flex flex-wrap items-baseline justify-between gap-x-2"><dt>{part.label}</dt><dd className="font-medium text-koma-foreground tabular-nums [overflow-wrap:anywhere]">{formatCurrency(part.value)}</dd></div>)}</dl> : <span className="mt-1 block text-xs leading-relaxed text-koma-muted">{metric.help}</span>}
          </article>
        ))}
      </section>

      <p className="flex flex-wrap items-center justify-between gap-x-3 text-sm text-koma-secondary">
        O Pix do turno inclui pagamentos no caixa e online, após devoluções. Só o dinheiro entra na gaveta.
        <PixReceiptsLink shift label="Recebimentos Pix do turno" />
      </p>

      <section className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[repeat(12,minmax(0,1fr))]">
        <article className="overflow-hidden rounded-lg border border-koma-border bg-koma-panel xl:col-span-8">
          <header className="flex items-center justify-between gap-3 border-b border-koma-border px-4 py-3 sm:px-5">
            <div className="flex items-center gap-2">
              <History size={15} className="text-emerald-800 dark:text-emerald-300" />
              <div>
                <h3 className="text-sm font-bold text-koma-foreground">Movimentações recentes</h3>
                <p className="mt-0.5 text-xs text-koma-muted">O que entrou, saiu ou foi devolvido neste turno</p>
              </div>
            </div>
            <button type="button" onClick={onNavigateToMovimentacoes} className="shrink-0 text-xs font-bold text-emerald-800 dark:text-emerald-300 transition-colors hover:text-[#7becce]">Ver movimentações</button>
          </header>
          {activities.length > 0 ? (
            <ul>{activities.map(activity => <ActivityRow key={activity.id} activity={activity} onRefund={setRefundPaymentId} />)}</ul>
          ) : (
            <KomaCompactEmptyState icon={<History size={22} />}
              title="O turno ainda não teve movimentações" titleAs="p"
              description="Vendas recebidas, devoluções, entradas e retiradas aparecerão aqui." />
          )}
        </article>

        <div className="space-y-3 xl:col-span-4">
          <article className="rounded-[18px] border border-koma-border bg-koma-panel p-4">
            <div className="flex items-center gap-2 border-b border-koma-border pb-3">
              <Banknote size={15} className="text-emerald-800 dark:text-emerald-300" />
              <h3 className="text-sm font-semibold text-koma-secondary">Dinheiro no caixa</h3>
            </div>
            <dl className="mt-3 space-y-2.5 text-sm">
              <div className="flex justify-between gap-3 text-koma-subtle"><dt>Saldo inicial</dt><dd className="shrink-0 whitespace-nowrap tabular-nums text-koma-foreground">{formatCurrency(turnoResumo.saldo_inicial)}</dd></div>
              <div className="flex justify-between gap-3 text-koma-subtle"><dt>Recebido em dinheiro, após devoluções</dt><dd className={`shrink-0 whitespace-nowrap tabular-nums ${turnoResumo.total_dinheiro < 0 ? 'text-koma-danger-text' : 'text-koma-foreground'}`}>{turnoResumo.total_dinheiro >= 0 ? '+' : '−'} {formatCurrency(Math.abs(turnoResumo.total_dinheiro))}</dd></div>
              <div className="flex justify-between gap-3 text-koma-subtle"><dt>Dinheiro adicionado</dt><dd className="shrink-0 whitespace-nowrap tabular-nums text-koma-foreground">+ {formatCurrency(turnoResumo.total_suprimentos)}</dd></div>
              <div className="flex justify-between gap-3 text-koma-subtle"><dt>Dinheiro retirado</dt><dd className="shrink-0 whitespace-nowrap tabular-nums text-koma-foreground">− {formatCurrency(turnoResumo.total_sangrias)}</dd></div>
              <div className="flex items-end justify-between gap-3 border-t border-koma-border pt-3"><dt className="font-bold text-koma-secondary">Esperado no caixa</dt><dd className="text-base font-bold tabular-nums text-emerald-800 dark:text-emerald-300">{formatCurrency(turnoResumo.saldo_esperado_dinheiro)}</dd></div>
            </dl>
          </article>

          {notices.map(notice => <article key={notice.title} className="rounded-[18px] border border-koma-border bg-koma-card p-4">
            <div className="flex items-start gap-3">
              <AlertCircle size={17} className="mt-0.5 shrink-0 text-koma-subtle" />
              <div><h3 className="text-sm font-bold text-koma-foreground">{notice.title}</h3>
                <p className="mt-1 text-xs text-koma-muted">{notice.description}</p>
                <button type="button" onClick={notice.onClick} className={`mt-2 inline-flex min-h-11 items-center text-sm font-bold ${notice.onClick===onNavigateToFechamento?"cash-shift-close-link":"text-emerald-800 dark:text-emerald-300"}`}>{notice.action}</button>
              </div>
            </div>
          </article>)}
        </div>
      </section>

      {refundPaymentId && (
        <EstornoModal
          initialPaymentId={refundPaymentId}
          onClose={() => setRefundPaymentId(null)}
          onSuccess={onRefundSuccess || (() => undefined)}
        />
      )}
    </div>
  );
};
