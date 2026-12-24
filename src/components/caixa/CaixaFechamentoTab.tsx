import React, { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardCheck,
  CreditCard,
  DollarSign,
  Lock,
  ReceiptText,
  Smartphone,
  Printer,
  AlertTriangle,
} from 'lucide-react';
import { CaixaTurnoResumo, FechamentoCaixaResult } from '../../types';
import { imprimirComprovanteFechamento } from '../../config/caixaService';
import { formatBackendDateTime } from '../../utils/dateTime';
import { KomaCompactEmptyState } from '../shared/KomaCompactEmptyState';
import { MoneyInput } from '../MoneyInput';
import { buildWhatsAppShiftReceipt, shareDigitalReceipt } from './digital-receipt/digitalReceipt';

interface CaixaFechamentoTabProps {
  isTurnoAberto: boolean;
  fechamentoResult: FechamentoCaixaResult | null;
  turnoResumo: CaixaTurnoResumo | null;
  pendingPaymentsCount: number;
  pendingPaymentsTotal: number;
  onConfirmFechamento: (payload: {
    declarado_dinheiro: number;
    declarado_cartao: number;
    declarado_pix: number;
    observacao: string;
  }) => Promise<void>;
  onOpenNovoTurnoModal?: () => void;
  onNavigateToPendingPayments?: () => void;
  onNavigateToOpenComandas?: () => void;
  onNavigateToPaymentIntegrations?: () => void;
  hasPrinting?: boolean;
  restaurantName?: string;
}

const money = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
});

const formatMoney = (value: number) => money.format(Number(value) || 0);

interface CountFieldProps {
  id: string;
  label: string;
  help: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  value: number | '';
  expected: number;
  required?: boolean;
  allowNegative?: boolean;
  hideExpected?: boolean;
  automatic?: boolean;
  onChange: (value: number | '') => void;
}

const CountField: React.FC<CountFieldProps> = ({
  id,
  label,
  help,
  icon: Icon,
  value,
  expected,
  required,
  allowNegative = false,
  hideExpected = false,
  automatic = false,
  onChange,
}) => {
  const difference = value === '' ? null : Number(value) - expected;
  const isExact = difference !== null && Math.abs(difference) < 0.01;

  return (
    <div className="closing-count-field min-w-0 rounded-2xl border border-koma-border bg-koma-panel p-4 transition-colors focus-within:border-koma-accent">
      <div className="closing-count-field__header flex min-w-0 items-start justify-between gap-3">
        <label htmlFor={id} className="flex min-w-0 items-center gap-2 text-xs font-bold uppercase tracking-[0.12em] text-koma-secondary">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-emerald-300 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300">
            <Icon size={15} />
          </span>
          <span className="min-w-0">{label}{required ? <span className="ml-1 text-emerald-800 dark:text-emerald-300">*</span> : null}</span>
        </label>
        {automatic && (
          <span className="rounded-full border border-emerald-300 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 px-2 py-1 text-xs font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
            Automático
          </span>
        )}
      </div>
      <label htmlFor={id} className="mt-3 flex w-full min-w-0 items-center rounded-xl border border-koma-border bg-koma-input px-3 focus-within:border-koma-accent">
        <span className="text-sm font-semibold text-koma-muted">R$</span>
        <MoneyInput
          id={id}
          required={required}
          placeholder="0,00"
          value={value}
          onValueChange={onChange}
          allowNegative={allowNegative}
          selectOnFocus
          className="min-w-0 flex-1 bg-transparent px-2 py-3 text-lg font-semibold tabular-nums text-koma-foreground outline-none placeholder:text-koma-muted"
        />
      </label>
      <div className="mt-2 flex min-w-0 flex-wrap items-start justify-between gap-2 text-xs">
        <span className="min-w-0 leading-relaxed text-koma-muted">{help}</span>
        <span className={clsx(
          'shrink-0 font-semibold tabular-nums',
          hideExpected || difference === null ? 'text-koma-muted' : isExact ? 'text-emerald-800 dark:text-emerald-300' : 'text-rose-800 dark:text-rose-300',
        )}>
          {hideExpected
            ? 'Esperado não exibido'
            : difference === null
              ? 'Informe para comparar'
              : isExact
                ? 'Confere'
                : `${difference > 0 ? '+' : ''}${formatMoney(difference)}`}
        </span>
      </div>
    </div>
  );
};

export const CaixaFechamentoTab: React.FC<CaixaFechamentoTabProps> = ({
  isTurnoAberto,
  fechamentoResult,
  turnoResumo,
  pendingPaymentsCount,
  pendingPaymentsTotal,
  onConfirmFechamento,
  onOpenNovoTurnoModal,
  onNavigateToPendingPayments,
  onNavigateToOpenComandas,
  onNavigateToPaymentIntegrations,
  hasPrinting = true,
  restaurantName = 'KÔMA',
}) => {
  const [closingMode, setClosingMode] = useState<'rapida' | 'cega'>('rapida');
  const [cardAutomatic, setCardAutomatic] = useState(true);
  const [pixAutomatic, setPixAutomatic] = useState(true);
  const [declaradoDinheiro, setDeclaradoDinheiro] = useState<number | ''>('');
  const [declaradoCartao, setDeclaradoCartao] = useState<number | ''>('');
  const [declaradoPix, setDeclaradoPix] = useState<number | ''>('');
  const [observacao, setObservacao] = useState('');
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const openAccountsCount = turnoResumo?.comandas_abertas_count ?? 0;
  const currentShiftPixPendingCount = turnoResumo?.pendencias_financeiras_turno_atual_count ?? 0;
  const currentShiftPixPendingTotal = Number(turnoResumo?.pendencias_financeiras_turno_atual_total ?? 0);
  const previousShiftPixPendingCount = turnoResumo?.pendencias_financeiras_anteriores_count ?? 0;
  const totalPixPendingAmount = Number(turnoResumo?.pendencias_financeiras_total ?? 0);
  const hasBlockingPending = pendingPaymentsCount > 0 || openAccountsCount > 0 || currentShiftPixPendingCount > 0;
  const expectedCash = Number(turnoResumo?.saldo_esperado_dinheiro || 0);
  const expectedCard = Number(turnoResumo?.total_cartao || 0);
  const expectedPix = Number(turnoResumo?.total_pix || 0);
  const expectedTotal = expectedCash + expectedCard + expectedPix;
  const hasMissingDeclarations = [declaradoDinheiro, declaradoCartao, declaradoPix].some((value) => value === '');
  const declaredTotal = useMemo(
    () => Number(declaradoDinheiro || 0) + Number(declaradoCartao || 0) + Number(declaradoPix || 0),
    [declaradoCartao, declaradoDinheiro, declaradoPix],
  );
  const liveDifference = declaredTotal - expectedTotal;
  const isDivergent = closingMode === 'rapida' && !hasMissingDeclarations && Math.abs(liveDifference) >= 0.01;

  useEffect(() => {
    setClosingMode('rapida');
    setCardAutomatic(true);
    setPixAutomatic(true);
    setDeclaradoDinheiro('');
    setDeclaradoCartao(expectedCard);
    setDeclaradoPix(expectedPix);
    setObservacao('');
    setShowConfirmModal(false);
    setErrorMsg(null);
  }, [turnoResumo?.turno_id]);

  useEffect(() => {
    if (closingMode === 'rapida' && cardAutomatic) setDeclaradoCartao(expectedCard);
  }, [cardAutomatic, closingMode, expectedCard]);

  useEffect(() => {
    if (closingMode === 'rapida' && pixAutomatic) setDeclaradoPix(expectedPix);
  }, [closingMode, expectedPix, pixAutomatic]);

  const handleModeChange = (mode: 'rapida' | 'cega') => {
    setClosingMode(mode);
    setErrorMsg(null);
    setObservacao('');
    setDeclaradoDinheiro('');
    if (mode === 'rapida') {
      setCardAutomatic(true);
      setPixAutomatic(true);
      setDeclaradoCartao(expectedCard);
      setDeclaradoPix(expectedPix);
    } else {
      setCardAutomatic(false);
      setPixAutomatic(false);
      setDeclaradoCartao('');
      setDeclaradoPix('');
    }
  };

  const handlePreSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMsg(null);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorMsg('Sem conexão com a internet. Reconecte antes de fechar o caixa.');
      return;
    }
    if (hasMissingDeclarations) {
      setErrorMsg('Confira os três meios de pagamento antes de continuar.');
      return;
    }
    if (hasBlockingPending) {
      setErrorMsg('Resolva as contas e confirmações pendentes antes de fechar o turno.');
      return;
    }
    if (isDivergent && !observacao.trim()) {
      setErrorMsg('Há uma diferença nos valores. Informe o motivo antes de continuar.');
      return;
    }
    setShowConfirmModal(true);
  };

  const handleExecuteFechamento = async () => {
    if (isSubmitting) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setErrorMsg('Sem conexão com a internet. Reconecte antes de confirmar o fechamento.');
      setShowConfirmModal(false);
      return;
    }
    try {
      setIsSubmitting(true);
      setErrorMsg(null);
      await onConfirmFechamento({
        declarado_dinheiro: Number(declaradoDinheiro || 0),
        declarado_cartao: Number(declaradoCartao || 0),
        declarado_pix: Number(declaradoPix || 0),
        observacao: observacao.trim(),
      });
      setShowConfirmModal(false);
    } catch (error: unknown) {
      setErrorMsg(error instanceof Error ? error.message : 'Não foi possível fechar o caixa.');
      setShowConfirmModal(false);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePrintComprovante = async () => {
    if (!fechamentoResult || isPrinting) return;
    try {
      setIsPrinting(true);
      setErrorMsg(null);
      await imprimirComprovanteFechamento(fechamentoResult.turno_id);
    } catch (error: unknown) {
      setErrorMsg(error instanceof Error ? error.message : 'Erro ao enfileirar o comprovante de fechamento.');
    } finally {
      setIsPrinting(false);
    }
  };

  const [shareSuccess, setShareSuccess] = useState(false);

  const handleShareComprovante = async () => {
    if (!turnoResumo && !fechamentoResult) return;
    const resumoData = turnoResumo || {
      turno_id: fechamentoResult?.turno_id,
      aberto_por_nome: 'Caixa',
      total_vendas: (fechamentoResult?.esperado_dinheiro || 0) + (fechamentoResult?.esperado_cartao || 0) + (fechamentoResult?.esperado_pix || 0),
      totais_por_metodo: {
        dinheiro: fechamentoResult?.esperado_dinheiro,
        cartao_debito: fechamentoResult?.esperado_cartao,
        pix: fechamentoResult?.esperado_pix,
      },
      saldo_inicial: 0,
      total_suprimentos: 0,
      total_sangrias: 0,
      saldo_dinheiro_gaveta: fechamentoResult?.declarado_dinheiro || 0,
    };
    const text = buildWhatsAppShiftReceipt(resumoData as any, restaurantName);
    await shareDigitalReceipt({
      text,
      onSuccess: () => {
        setShareSuccess(true);
        setTimeout(() => setShareSuccess(false), 2500);
      },
      onError: () => {
        setErrorMsg('Não foi possível compartilhar o fechamento.');
      },
    });
  };

  if (!isTurnoAberto && fechamentoResult) {
    const difference = fechamentoResult.diferenca_total;
    const isExact = Math.abs(difference) < 0.01;
    const isSurplus = difference > 0;
    const rows = [
      ['Dinheiro', fechamentoResult.esperado_dinheiro, fechamentoResult.declarado_dinheiro, fechamentoResult.diferenca_dinheiro],
      ['Cartões', fechamentoResult.esperado_cartao, fechamentoResult.declarado_cartao, fechamentoResult.diferenca_cartao],
      ['Pix', fechamentoResult.esperado_pix, fechamentoResult.declarado_pix, fechamentoResult.diferenca_pix],
    ] as const;

    return (
      <div className="cash-register cashier-fluid-view closing-workspace grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(280px,.5fr)]">
        <section className="cashier-fluid-panel overflow-hidden rounded-3xl border border-koma-border bg-koma-panel">
          <header className="flex flex-col gap-4 border-b border-koma-border p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-emerald-300 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 size={22} />
              </span>
              <div>
                <h2 className="text-base font-bold text-koma-foreground">Caixa fechado</h2>
                <p className="mt-0.5 text-sm text-koma-muted">
                  Caixa #{fechamentoResult.turno_id} · {fechamentoResult.fechado_por_nome} · {formatBackendDateTime(fechamentoResult.fechado_em)}
                </p>
              </div>
            </div>
            <span className="w-fit rounded-full border border-koma-border-subtle bg-koma-panel px-3 py-1 text-xs font-bold uppercase tracking-wider text-koma-secondary">
              Conferência concluída
            </span>
          </header>

          <div className="px-2 py-5 sm:px-5">
            {errorMsg && (
              <div className="mb-4 flex items-start gap-2 rounded-xl border border-rose-300 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 p-3 text-sm text-rose-800 dark:text-rose-300" role="alert">
                <AlertCircle size={16} className="mt-0.5 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}
            <div className={clsx(
              'mb-4 flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between',
              isExact ? 'border-emerald-300 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30' : 'border-rose-300 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30',
            )}>
              <div>
                <strong className={clsx('block text-sm', isExact ? 'text-emerald-800 dark:text-emerald-300' : 'text-rose-800 dark:text-rose-300')}>
                  {isExact ? 'Caixa conferido sem divergência' : isSurplus ? 'Sobra identificada na conferência' : 'Falta identificada na conferência'}
                </strong>
                <span className="mt-1 block text-xs text-koma-subtle">
                  {isExact ? 'Os valores contados conferem com os registros do sistema.' : 'A diferença ficou registrada no fechamento no histórico.'}
                </span>
              </div>
              <strong className={clsx('text-xl tabular-nums', isExact ? 'text-emerald-800 dark:text-emerald-300' : 'text-rose-800 dark:text-rose-300')}>
                {difference > 0 ? '+' : ''}{formatMoney(difference)}
              </strong>
            </div>

            <div className="overflow-x-auto overscroll-x-contain rounded-2xl border border-koma-border">
              <table className="w-full text-left text-sm max-sm:[&_th]:px-1 max-sm:[&_td]:px-1">
                <thead className="bg-koma-panel text-xs uppercase sm:tracking-wider text-koma-muted">
                  <tr>
                    <th className="p-3">Meio</th>
                    <th className="p-3">Sistema</th>
                    <th className="p-3">Contado</th>
                    <th className="p-3 text-right">Diferença</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-koma-border text-koma-secondary">
                  {rows.map(([label, expected, declared, rowDifference]) => (
                    <tr key={label}>
                      <td className="p-3 font-semibold text-koma-foreground">{label}</td>
                      <td className="p-3 tabular-nums">{formatMoney(expected)}</td>
                      <td className="p-3 tabular-nums">{formatMoney(declared)}</td>
                      <td className={clsx('p-3 text-right font-semibold tabular-nums', Math.abs(rowDifference) < 0.01 ? 'text-emerald-800 dark:text-emerald-300' : 'text-rose-800 dark:text-rose-300')}>
                        {rowDifference > 0 ? '+' : ''}{formatMoney(rowDifference)}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-koma-border bg-koma-panel text-sm font-bold text-koma-foreground">
                  <tr>
                    <td className="p-3">Total</td>
                    <td className="p-3 tabular-nums">{formatMoney(fechamentoResult.total_esperado)}</td>
                    <td className="p-3 tabular-nums">{formatMoney(fechamentoResult.total_declarado)}</td>
                    <td className="p-3 text-right tabular-nums">{difference > 0 ? '+' : ''}{formatMoney(difference)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </section>

        <aside className="cashier-fluid-panel flex flex-col justify-between rounded-3xl border border-koma-border bg-koma-panel p-5">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">Próximo turno</p>
            <h3 className="mt-2 text-lg font-bold text-koma-foreground">Caixa pronto para recomeçar</h3>
            <p className="mt-2 text-sm leading-relaxed text-koma-muted">Guarde ou compartilhe o comprovante deste turno.</p>
          </div>
          {onOpenNovoTurnoModal && (
            <button type="button" onClick={onOpenNovoTurnoModal} className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-600 hover:bg-emerald-500 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-emerald-600 hover:bg-emerald-500">
              <DollarSign size={16} /> Abrir novo turno
            </button>
          )}
          
          {hasPrinting !== false && (
            <button type="button" onClick={handlePrintComprovante} disabled={isPrinting} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-koma-border-subtle bg-koma-panel px-4 py-3 text-sm font-bold text-koma-secondary transition-colors hover:bg-koma-raised hover:text-koma-foreground disabled:cursor-not-allowed disabled:opacity-60">
              <Printer size={16} /> {isPrinting ? 'Enviando para impressão...' : 'Imprimir comprovante'}
            </button>
          )}

          <button
            type="button"
            onClick={handleShareComprovante}
            className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm font-bold text-emerald-700 dark:text-emerald-300 transition-colors hover:bg-emerald-500/20 cursor-pointer"
          >
            <Smartphone size={16} /> {shareSuccess ? 'Copiado / Compartilhado!' : 'Compartilhar comprovante'}
          </button>
        </aside>
      </div>
    );
  }

  if (!isTurnoAberto) {
    return (
      <section className="rounded-lg border border-koma-border bg-koma-panel">
        <KomaCompactEmptyState icon={<Lock size={22} />}
          title="Nenhum turno aberto" titleAs="h2"
          description="Abra o caixa para registrar vendas, movimentações e realizar a conferência ao final do expediente."
          action={onOpenNovoTurnoModal && <button type="button" onClick={onOpenNovoTurnoModal} className="koma-workspace-primary mt-2">
            <DollarSign size={14} aria-hidden="true" /> Abrir caixa
          </button>} />
      </section>
    );
  }

  return (
    <div className="cash-register cashier-fluid-view closing-workspace grid gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(320px,.55fr)]">
      <section className="cashier-fluid-panel rounded-2xl sm:rounded-3xl border border-koma-border bg-koma-panel p-4 sm:p-6">
        <div className="border-b border-koma-border pb-4">
          <p className="text-xs font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">Conferir e fechar o caixa</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Modo de conferência do caixa">
            <button
              type="button"
              role="radio"
              aria-checked={closingMode === 'rapida'}
              onClick={() => handleModeChange('rapida')}
              className={clsx('rounded-2xl border p-4 text-left transition-colors', closingMode === 'rapida' ? 'border-emerald-500/50 bg-emerald-50 dark:bg-emerald-950/30' : 'border-koma-border bg-koma-card hover:bg-koma-raised')}
            >
              <strong className="block text-sm text-koma-foreground">Conferência rápida</strong>
              <span className="mt-1 block text-xs leading-relaxed text-koma-muted">Conte o dinheiro. Pix e cartões já vêm preenchidos para você conferir.</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={closingMode === 'cega'}
              onClick={() => handleModeChange('cega')}
              className={clsx('rounded-2xl border p-4 text-left transition-colors', closingMode === 'cega' ? 'border-emerald-500/50 bg-emerald-50 dark:bg-emerald-950/30' : 'border-koma-border bg-koma-card hover:bg-koma-raised')}
            >
              <strong className="block text-sm text-koma-foreground">Conferência cega</strong>
              <span className="mt-1 block text-xs leading-relaxed text-koma-muted">Informe os valores sem ver o total do sistema. A comparação aparece ao fechar.</span>
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-300 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 p-3 text-sm text-rose-800 dark:text-rose-300" role="alert">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <form onSubmit={handlePreSubmit} className="mt-5">
          <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            <CountField
              id="closing-cash"
              label="Dinheiro contado"
              help="Conte as notas e moedas que estão no caixa."
              icon={DollarSign}
              value={declaradoDinheiro}
              expected={expectedCash}
              required
              hideExpected={closingMode === 'cega'}
              onChange={setDeclaradoDinheiro}
            />
            <CountField
              id="closing-card"
              label="Cartões"
              help={closingMode === 'rapida' ? 'Valor registrado nos pagamentos. Edite somente se precisar corrigir.' : 'Informe o total conferido nos comprovantes.'}
              icon={CreditCard}
              value={declaradoCartao}
              expected={expectedCard}
              required
              allowNegative
              hideExpected={closingMode === 'cega'}
              automatic={closingMode === 'rapida' && cardAutomatic}
              onChange={(next) => { setDeclaradoCartao(next); setCardAutomatic(false); }}
            />
            <CountField
              id="closing-pix"
              label="Pix"
              help={closingMode === 'rapida' ? 'Valor registrado nos pagamentos. Edite somente se precisar corrigir.' : 'Informe o total conferido no Pix.'}
              icon={Smartphone}
              value={declaradoPix}
              expected={expectedPix}
              required
              allowNegative
              hideExpected={closingMode === 'cega'}
              automatic={closingMode === 'rapida' && pixAutomatic}
              onChange={(next) => { setDeclaradoPix(next); setPixAutomatic(false); }}
            />
          </div>

          <label htmlFor="closing-note" className="mt-4 block">
            <span className={clsx('text-xs font-bold uppercase tracking-[0.12em]', isDivergent ? 'text-rose-800 dark:text-rose-300' : 'text-koma-muted')}>
              Observação {isDivergent ? <span className="normal-case tracking-normal ml-1">* explique a diferença</span> : <span className="normal-case tracking-normal">(opcional)</span>}
            </span>
            <textarea
              id="closing-note"
              rows={2}
              maxLength={500}
              placeholder={isDivergent ? 'Explique a diferença encontrada...' : 'Ex.: comprovante ausente, valor deixado para troco...'}
              value={observacao}
              onChange={(event) => setObservacao(event.target.value)}
              required={isDivergent}
              className={clsx('mt-2 w-full resize-none rounded-xl border bg-koma-panel px-3 py-3 text-sm text-koma-foreground outline-none placeholder:text-koma-muted focus:border-[#2a9f7d]', isDivergent && !observacao.trim() ? 'border-rose-300 dark:border-rose-900/50' : 'border-koma-border')}
            />
          </label>

          <div className="closing-toolbar-actions mt-4 flex flex-col gap-3 rounded-2xl border border-koma-border bg-koma-panel p-4 sm:flex-row sm:items-center sm:justify-between">
            {closingMode === 'rapida' ? (
              <div className="grid grid-cols-3 gap-x-2 gap-y-1 sm:gap-x-5">
                <span className="text-xs font-bold uppercase tracking-[0.12em] text-koma-muted">Vendas registradas</span>
                <span className="text-xs font-bold uppercase tracking-[0.12em] text-koma-muted">Informado</span>
                <span className="text-xs font-bold uppercase tracking-[0.12em] text-koma-muted">Diferença</span>
                <strong className="text-sm tabular-nums text-koma-secondary sm:text-base">{formatMoney(expectedTotal)}</strong>
                <strong className="text-sm tabular-nums text-koma-foreground sm:text-base">{hasMissingDeclarations ? '—' : formatMoney(declaredTotal)}</strong>
                <strong className={clsx('text-sm tabular-nums sm:text-base', hasMissingDeclarations ? 'text-koma-muted' : Math.abs(liveDifference) < 0.01 ? 'text-emerald-800 dark:text-emerald-300' : 'text-rose-800 dark:text-rose-300')}>
                  {hasMissingDeclarations ? '—' : `${liveDifference > 0 ? '+' : ''}${formatMoney(liveDifference)}`}
                </strong>
              </div>
            ) : (
              <div>
                <span className="block text-xs font-bold uppercase tracking-[0.12em] text-koma-muted">Total informado</span>
                <strong className="mt-1 block text-base tabular-nums text-koma-foreground">{hasMissingDeclarations ? '—' : formatMoney(declaredTotal)}</strong>
                <span className="mt-1 block text-xs text-koma-muted">A comparação com o sistema só aparece depois de fechar.</span>
              </div>
            )}
            <button type="submit" disabled={hasBlockingPending || hasMissingDeclarations || isSubmitting} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--koma-action-bg)] px-5 py-3 text-sm font-bold text-[var(--koma-action-text)] transition-colors hover:bg-[var(--koma-action-hover)] disabled:cursor-not-allowed disabled:border disabled:border-koma-border-subtle disabled:bg-koma-raised disabled:text-koma-muted cursor-pointer">
              <Lock size={15} /> Revisar fechamento <ArrowRight size={15} />
            </button>
          </div>
        </form>
      </section>

      <aside className="cashier-fluid-panel rounded-3xl border border-koma-border bg-koma-panel p-5">
        <div className="border-b border-koma-border pb-4">
          <p className="text-xs font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">Antes de fechar</p>
          <h2 className="mt-1 text-base font-bold text-koma-foreground">Pendências do turno</h2>
        </div>

        <div className="mt-4 space-y-3">
          {pendingPaymentsCount > 0 && <div className="rounded-2xl border border-rose-300 bg-rose-50 p-4 dark:border-rose-900/50 dark:bg-rose-950/30">
            <div className="flex items-start justify-between gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-current/20 text-emerald-800 dark:text-emerald-300"><ReceiptText size={17} /></span>
              <strong className="text-xl tabular-nums text-koma-foreground">{pendingPaymentsCount}</strong>
            </div>
            <h3 className="mt-3 text-sm font-bold text-koma-foreground">Pagamentos para confirmar</h3>
            <p className="mt-1 text-xs text-koma-muted">{pendingPaymentsCount > 0 ? `${formatMoney(pendingPaymentsTotal)} ainda precisa de confirmação.` : 'Nenhum pagamento aguardando confirmação.'}</p>
            {onNavigateToPendingPayments && (
              <button type="button" onClick={onNavigateToPendingPayments} className="mt-3 inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300 hover:text-koma-foreground">Ver pagamentos <ArrowRight size={13} /></button>
            )}
          </div>}

          {openAccountsCount > 0 && <div className="rounded-2xl border border-rose-300 bg-rose-50 p-4 dark:border-rose-900/50 dark:bg-rose-950/30">
            <div className="flex items-start justify-between gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-current/20 text-emerald-800 dark:text-emerald-300"><ClipboardCheck size={17} /></span>
              <strong className="text-xl tabular-nums text-koma-foreground">{openAccountsCount}</strong>
            </div>
            <h3 className="mt-3 text-sm font-bold text-koma-foreground">Contas ainda abertas</h3>
            <p className="mt-1 text-xs text-koma-muted">Finalize essas contas operacionais antes de encerrar o turno.</p>
            {onNavigateToOpenComandas && (
              <button type="button" onClick={onNavigateToOpenComandas} className="mt-3 inline-flex min-h-11 items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300 hover:text-koma-foreground">Ver contas <ArrowRight size={13} /></button>
            )}
          </div>}

          {currentShiftPixPendingCount > 0 && <div className="rounded-2xl border border-koma-warning-border bg-koma-warning-bg p-4">
            <div className="flex items-start justify-between gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-koma-warning-border text-koma-warning-text"><AlertTriangle size={17} /></span>
              <strong className="text-xl tabular-nums text-koma-foreground">{currentShiftPixPendingCount}</strong>
            </div>
            <h3 className="mt-3 text-sm font-bold text-koma-foreground">Pendências de Pix do turno</h3>
            <p className="mt-1 text-xs text-koma-secondary">{formatMoney(currentShiftPixPendingTotal)} em revisão (não contabilizado como recebido). Pedidos não aprovados ficam fora da cozinha até revisão.</p>
            {onNavigateToPaymentIntegrations && (
              <button type="button" onClick={onNavigateToPaymentIntegrations} className="mt-3 inline-flex min-h-11 items-center gap-1.5 text-xs font-bold text-koma-warning-text hover:text-koma-foreground">Ver em Integrações <ArrowRight size={13} /></button>
            )}
          </div>}

          {previousShiftPixPendingCount > 0 && <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
            <div className="flex items-start justify-between gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-koma-border text-koma-secondary"><AlertTriangle size={17} /></span>
              <strong className="text-xl tabular-nums text-koma-foreground">{previousShiftPixPendingCount}</strong>
            </div>
            <h3 className="mt-3 text-sm font-bold text-koma-foreground">Pendências de turnos anteriores</h3>
            <p className="mt-1 text-xs text-koma-muted">{formatMoney(totalPixPendingAmount)} em revisão histórica (não pertence às contas deste turno, mas bloqueia troca de Pix).</p>
            {onNavigateToPaymentIntegrations && (
              <button type="button" onClick={onNavigateToPaymentIntegrations} className="mt-3 inline-flex min-h-11 items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300 hover:text-koma-foreground">Ver em Integrações <ArrowRight size={13} /></button>
            )}
          </div>}
        </div>

        {!hasBlockingPending && <div className="mt-4 flex items-start gap-3 rounded-2xl border border-emerald-300 bg-emerald-50 p-4 dark:border-emerald-900/50 dark:bg-emerald-950/30">
          <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-emerald-800 dark:text-emerald-300" />
          <div>
            <strong className="block text-sm text-emerald-800 dark:text-emerald-300">Pronto para conferir</strong>
            <p className="mt-1 text-xs leading-relaxed text-koma-subtle">{closingMode === 'cega' ? 'Os valores do sistema ficarão ocultos até o fechamento.' : 'Cartões e Pix já estão preenchidos; conte o dinheiro para continuar.'}</p>
          </div>
        </div>}
      </aside>

      {showConfirmModal && (
        <div onClick={(event) => { if (event.target === event.currentTarget && !isSubmitting) setShowConfirmModal(false); }} className="fixed inset-0 z-50 flex cursor-pointer items-start sm:items-center justify-center overflow-y-auto bg-black/80 p-3 sm:p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="confirm-closing-title" className="my-2 sm:my-8 w-full max-w-md cursor-default rounded-2xl sm:rounded-3xl border border-koma-border-subtle bg-koma-panel p-5 shadow-2xl">
            <div className="flex items-start gap-3 border-b border-koma-border pb-4">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-emerald-300 dark:border-emerald-900/50 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300"><Lock size={18} /></span>
              <div>
                <h2 id="confirm-closing-title" className="text-base font-bold text-koma-foreground">Confirmar fechamento?</h2>
                <p className="mt-1 text-xs leading-relaxed text-koma-muted">Depois de confirmar, este turno fica encerrado.</p>
              </div>
            </div>

            {closingMode === 'rapida' ? (
              <div className="mt-4 overflow-hidden rounded-2xl border border-koma-border bg-koma-panel text-xs">
                <div className="hidden sm:grid grid-cols-[minmax(0,1fr)_repeat(3,minmax(0,1fr))] gap-x-2 border-b border-koma-border px-3 py-2 font-bold uppercase tracking-wider text-koma-muted">
                  <span>Meio</span><span>Registrado</span><span>Informado</span><span>Dif.</span>
                </div>
                {[
                  ['Dinheiro', expectedCash, Number(declaradoDinheiro || 0)],
                  ['Cartão', expectedCard, Number(declaradoCartao || 0)],
                  ['Pix', expectedPix, Number(declaradoPix || 0)],
                ].map(([label, expected, declared]) => {
                  const rowDifference = Number(declared) - Number(expected);
                  return (
                    <div key={String(label)} className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_repeat(3,minmax(0,1fr))] gap-x-2 gap-y-1 border-b border-koma-border px-3 py-2.5 tabular-nums last:border-0">
                      <strong className="text-koma-secondary">{label}</strong>
                      <span className="flex flex-wrap sm:block justify-between gap-1 text-koma-muted [overflow-wrap:anywhere]"><span className="sm:hidden">Registrado</span>{formatMoney(Number(expected))}</span>
                      <span className="flex flex-wrap sm:block justify-between gap-1 text-koma-foreground [overflow-wrap:anywhere]"><span className="sm:hidden text-koma-muted">Informado</span>{formatMoney(Number(declared))}</span>
                      <span className={`flex flex-wrap sm:block justify-between gap-1 [overflow-wrap:anywhere] ${Math.abs(rowDifference)<0.01?'text-koma-success-text':'text-koma-danger-text'}`}><span className="sm:hidden text-koma-muted">Diferença</span><span>{rowDifference>0?'+':''}{formatMoney(rowDifference)}</span></span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="mt-4 rounded-2xl border border-koma-border bg-koma-card p-4">
                <strong className="block text-sm text-koma-foreground">Conferência cega mantida</strong>
                <p className="mt-1 text-xs leading-relaxed text-koma-muted">Os valores registrados pelo sistema continuam ocultos. A comparação aparece somente depois que o turno for encerrado.</p>
                <dl className="mt-3 space-y-2 text-xs text-koma-secondary">
                  <div className="flex justify-between"><dt>Dinheiro informado</dt><dd className="font-bold tabular-nums text-koma-foreground">{formatMoney(Number(declaradoDinheiro || 0))}</dd></div>
                  <div className="flex justify-between"><dt>Cartões informados</dt><dd className="font-bold tabular-nums text-koma-foreground">{formatMoney(Number(declaradoCartao || 0))}</dd></div>
                  <div className="flex justify-between"><dt>Pix informado</dt><dd className="font-bold tabular-nums text-koma-foreground">{formatMoney(Number(declaradoPix || 0))}</dd></div>
                </dl>
              </div>
            )}

            <div className="mt-4 flex gap-2">
              <button type="button" onClick={() => setShowConfirmModal(false)} disabled={isSubmitting} className="min-h-11 flex-1 rounded-xl border border-koma-border-subtle bg-koma-panel px-3 py-3 text-sm font-bold text-koma-secondary hover:text-koma-foreground disabled:opacity-50 cursor-pointer">Voltar</button>
              <button type="button" onClick={handleExecuteFechamento} disabled={isSubmitting} className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl cash-shift-close px-3 py-3 text-sm font-bold disabled:opacity-50 cursor-pointer">
                <Check size={15} /> {isSubmitting ? 'Fechando...' : 'Fechar caixa'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

};
