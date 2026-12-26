import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Loader2, RotateCcw, Search, X } from 'lucide-react';
import { MoneyInput } from '../MoneyInput';
import {
  RefundablePayment,
  estornarPagamento,
  listarPagamentosEstornaveis,
  obterPagamentoEstornavel,
} from '../../config/caixaService';
import { formatBackendDateTime } from '../../utils/dateTime';
import { containModalFocus } from '../../utils/modalFocus';
import { createSecureIdempotencyKey } from '../../utils/secureIdempotency';

interface EstornoModalProps {
  onClose: () => void;
  onSuccess: () => Promise<void> | void;
  initialPaymentId?: string | null;
  pixOnly?: boolean;
}

const currency = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
});

const methodLabel: Record<string, string> = {
  dinheiro: 'Dinheiro',
  pix: 'Pix',
  cartao: 'Cartão',
  cartao_credito: 'Cartão de crédito',
  cartao_debito: 'Cartão de débito',
};

const normalizeCardMethod = (method: string) => (
  ['cartao', 'cartao_credito', 'cartao_debito'].includes(method) ? 'cartao' : method
);

export const EstornoModal: React.FC<EstornoModalProps> = ({ onClose, onSuccess, initialPaymentId = null, pixOnly = false }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const [payments, setPayments] = useState<RefundablePayment[]>([]);
  const [selectedId, setSelectedId] = useState<string>(initialPaymentId || '');
  const [search, setSearch] = useState('');
  const [value, setValue] = useState<number | ''>('');
  const [reason, setReason] = useState('');
  const [payoutMethod, setPayoutMethod] = useState('');
  const [originValues, setOriginValues] = useState<Record<string, number | ''>>({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const pendingIdempotencyRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const selected = payments.find(payment => payment.id === selectedId) || null;

  const requestClose = () => {
    if (!submittingRef.current) onClose();
  };

  useEffect(() => {
    if (pixOnly && dialogRef.current) return containModalFocus(dialogRef.current, requestClose);
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submittingRef.current) {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose, pixOnly]);

  const selectPayment = (payment: RefundablePayment | null) => {
    if (submittingRef.current) return;
    pendingIdempotencyRef.current = null;
    if (!payment) {
      setSelectedId('');
      setValue('');
      setReason('');
      setPayoutMethod('');
      setOriginValues({});
      setError(null);
      return;
    }

    // Todos os campos ligados ao pagamento mudam no mesmo evento. Isso evita
    // um frame intermediário com os dados da mesa anterior (o "piscar").
    setSelectedId(payment.id);
    setValue(payment.saldo_estornavel);
    setPayoutMethod(payment.metodo_original);
    setReason('');
    setOriginValues({});
    setError(null);
  };

  const mergePayments = (items: RefundablePayment[]) => {
    setPayments(current => {
      const map = new Map(current.map(payment => [payment.id, payment]));
      items.forEach(payment => map.set(payment.id, payment));
      return Array.from(map.values()).sort((a, b) => (
        new Date(b.criado_em).getTime() - new Date(a.criado_em).getTime()
      ));
    });
  };

  const load = async (options?: boolean | { background?: boolean; preserveError?: boolean }) => {
    const background = typeof options === 'boolean' ? options : Boolean(options?.background);
    const preserveError = typeof options === 'boolean' ? false : Boolean(options?.preserveError);
    if (!background) setLoading(true);
    if (!background && !preserveError) setError(null);
    try {
      const data = await listarPagamentosEstornaveis(25);
      if (background) mergePayments(data);
      else setPayments(data);
      if (!initialPaymentId && !preserveError && selectedId && !data.some(payment => payment.id === selectedId)) {
        selectPayment(null);
      }
    } catch (err) {
      if (!background && !preserveError) setError(err instanceof Error ? err.message : 'Falha ao carregar pagamentos.');
    } finally {
      if (!background) setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const bootstrap = async () => {
      await Promise.resolve();
      if (cancelled) return;
      if (!initialPaymentId && !pixOnly) {
        await load();
        return;
      }
      setLoading(true);
      setError(null);
      try {
        if (!initialPaymentId) throw new Error('Pagamento não identificado.');
        const payment = await obterPagamentoEstornavel(initialPaymentId, pixOnly);
        if (pixOnly && (payment.id !== initialPaymentId || payment.metodo_original !== 'pix'
          || payment.bloqueado || !(payment.saldo_estornavel > 0))) {
          throw new Error('Pagamento indisponível.');
        }
        if (cancelled) return;
        setPayments([payment]);
        selectPayment(payment);
        setLoading(false);
        if (!pixOnly) void load(true);
      } catch (err) {
        if (cancelled) return;
        if (pixOnly) {
          setError('Não foi possível validar este recebimento Pix. Feche e atualize o histórico antes de tentar de novo.');
          setLoading(false);
          return;
        }
        await load();
      }
    };
    void bootstrap();
    return () => { cancelled = true; };
  }, []);


  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return payments;
    return payments.filter(payment => [
      payment.origem,
      payment.metodo_original,
      payment.id,
      payment.numero_pedido,
      payment.mesa_id,
      ...payment.origens_financeiras.map(origin => origin.label),
    ].some(value => String(value ?? '').toLowerCase().includes(term)));
  }, [payments, search]);

  const multipleOrigins = (selected?.origens_financeiras?.filter(origin => origin.saldo_estornavel > 0).length || 0) > 1;
  const refundValue = Number(value || 0);
  const isFullRemaining = !!selected && Math.abs(refundValue - selected.saldo_estornavel) < 0.005;
  const explicitOriginTotal = Object.values(originValues).reduce<number>(
    (total, current) => total + Number(current || 0),
    0,
  );
  const needsOriginAllocation = multipleOrigins && !isFullRemaining;
  const payoutDiffers = !!selected && normalizeCardMethod(payoutMethod) !== normalizeCardMethod(selected.metodo_original);

  const submit = async () => {
    if (!selected || submittingRef.current) return;
    setError(null);
    if (refundValue <= 0 || refundValue > selected.saldo_estornavel + 0.005) {
      setError(`Informe um valor entre R$ 0,01 e ${currency.format(selected.saldo_estornavel)}.`);
      return;
    }
    if (reason.trim().length < 5) {
      setError('Informe uma justificativa com pelo menos 5 caracteres.');
      return;
    }
    if (needsOriginAllocation && Math.abs(explicitOriginTotal - refundValue) >= 0.005) {
      setError('Distribua exatamente o valor da devolução entre as contas de origem.');
      return;
    }

    const allocations = needsOriginAllocation
      ? selected.origens_financeiras
          .map(origin => ({
            comanda_id: origin.comanda_id,
            valor: Number(originValues[origin.comanda_id] || 0),
          }))
          .filter(origin => origin.valor > 0)
      : [];

    const refundPayload = {
      valor: refundValue,
      motivo: reason.trim(),
      metodo_devolucao: payoutMethod || selected.metodo_original,
      alocacoes: allocations,
    };
    const fingerprint = JSON.stringify({ paymentId: selected.id, ...refundPayload });
    if (pendingIdempotencyRef.current?.fingerprint !== fingerprint) {
      pendingIdempotencyRef.current = {
        fingerprint,
        key: createSecureIdempotencyKey('refund'),
      };
    }
    const idempotencyKey = pendingIdempotencyRef.current.key;

    submittingRef.current = true;
    setSubmitting(true);
    try {
      await estornarPagamento(selected.id, {
        ...refundPayload,
        idempotency_key: idempotencyKey,
      });
      pendingIdempotencyRef.current = null;
      await onSuccess();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível registrar a devolução.');
      if (!pixOnly) await load({ background: true, preserveError: true });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-koma-overlay p-3" onMouseDown={event => event.target === event.currentTarget && requestClose()}>
      <div ref={dialogRef} tabIndex={pixOnly ? -1 : undefined} role="dialog" aria-modal="true" aria-label="Devolver um pagamento" className="cash-register flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-koma-border bg-koma-panel shadow-2xl">
        <header className="flex items-center justify-between gap-3 border-b border-koma-border px-5 py-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-2xl border border-rose-300 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300">
              <RotateCcw size={18} />
            </span>
            <div>
              <h2 className="text-sm font-bold text-koma-foreground">Devolver um pagamento</h2>
              <p className="mt-0.5 text-xs text-koma-muted">{pixOnly ? 'Confira o Pix, o valor e o motivo antes de confirmar.' : 'Escolha o pagamento, informe o valor e registre o motivo da devolução.'}</p>
            </div>
          </div>
          <button type="button" onClick={requestClose} disabled={submitting} className="rounded-xl p-2 text-koma-muted hover:bg-koma-raised hover:text-koma-foreground disabled:opacity-50" aria-label="Fechar">
            <X size={18} />
          </button>
        </header>

        <div className={pixOnly ? 'min-h-0 overflow-y-auto' : 'grid min-h-0 flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-[minmax(280px,.85fr)_minmax(0,1.15fr)] lg:overflow-hidden'}>
          {!pixOnly && <section className="min-h-0 border-b border-koma-border p-4 lg:border-b-0 lg:border-r">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-koma-muted" />
                <input
                  aria-label="Buscar pagamento para devolução"
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  placeholder="Mesa, conta, pedido ou forma..."
                  className="w-full rounded-xl border border-koma-border bg-koma-input py-2.5 pl-9 pr-3 text-sm text-koma-foreground outline-none focus:border-emerald-500/50"
                />
              </div>
            </div>

            <div className="mt-3 max-h-[58vh] space-y-2 overflow-y-auto pr-1">
              {loading ? (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-koma-muted"><Loader2 size={16} className="animate-spin" /> Carregando recebimentos…</div>
              ) : filtered.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-koma-border px-4 py-8 text-center text-sm text-koma-muted">Nenhum pagamento disponível para devolução.</div>
              ) : filtered.map(payment => {
                const active = payment.id === selectedId;
                return (
                  <button
                    key={payment.id}
                    type="button"
                    disabled={submitting}
                    onClick={() => selectPayment(payment)}
                    className={`w-full rounded-2xl border p-3 text-left transition-colors disabled:opacity-60 ${active ? 'border-rose-500/50 bg-rose-500/10' : 'border-koma-border bg-koma-card hover:bg-koma-raised'}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <strong className="block truncate text-sm text-koma-foreground">{payment.origem}</strong>
                        <span className="mt-1 block text-xs text-koma-muted">{formatBackendDateTime(payment.criado_em)} · {methodLabel[payment.metodo_original] || payment.metodo_original}</span>
                      </div>
                      <strong className="shrink-0 text-sm tabular-nums text-rose-800 dark:text-rose-300">{currency.format(payment.saldo_estornavel)}</strong>
                    </div>
                    <span className="mt-2 block text-xs text-koma-muted">Original {currency.format(payment.valor_original)} · disponível para devolução</span>
                  </button>
                );
              })}
            </div>
          </section>}

          <section className="p-5 lg:min-h-0 lg:overflow-y-auto">
            {pixOnly && !selected ? (
              <p role={error ? 'alert' : 'status'} className="text-sm text-koma-foreground">{error || 'Conferindo o recebimento Pix…'}</p>
            ) : !selected ? (
              <div className="flex min-h-72 flex-col items-center justify-center text-center">
                <RotateCcw size={24} className="text-koma-muted" />
                <strong className="mt-3 text-sm text-koma-foreground">Selecione um pagamento</strong>
                <span className="mt-1 max-w-sm text-sm leading-relaxed text-koma-muted">A lista mostra pagamentos aprovados que ainda podem ser devolvidos.</span>
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <span className="text-xs font-bold uppercase tracking-[0.12em] text-koma-muted">Pagamento escolhido</span>
                  <h3 className="mt-1 text-sm font-bold text-koma-foreground">Devolver de {selected.origem}</h3>
                </div>
                <div className="grid grid-cols-2 gap-2 rounded-2xl border border-koma-border bg-koma-card p-3 text-xs">
                  <div><span className="block text-koma-muted">Recebimento original</span><strong className="mt-1 block text-koma-foreground">{currency.format(selected.valor_original)}</strong></div>
                  <div><span className="block text-koma-muted">Disponível para devolução</span><strong className="mt-1 block text-rose-800 dark:text-rose-300">{currency.format(selected.saldo_estornavel)}</strong></div>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-koma-muted" htmlFor="refund-value">Valor da devolução</label>
                  <div className="flex items-center rounded-xl border border-koma-border bg-koma-input px-3 focus-within:border-rose-500/50">
                    <span className="text-sm text-koma-muted">R$</span>
                    <MoneyInput
                      id="refund-value"
                      value={value}
                      onValueChange={setValue}
                      selectOnFocus
                      className="min-w-0 flex-1 bg-transparent px-2 py-3 text-lg font-bold tabular-nums text-koma-foreground outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-koma-muted" htmlFor="refund-method">Forma da devolução</label>
                  <select id="refund-method" disabled={pixOnly} value={payoutMethod} onChange={event => setPayoutMethod(event.target.value)} className="w-full rounded-xl border border-koma-border bg-koma-input px-3 py-3 text-sm text-koma-foreground outline-none focus:border-rose-500/50">
                    <option value="dinheiro">Dinheiro</option>
                    <option value="pix">Pix</option>
                    <option value="cartao">Cartão</option>
                    <option value="cartao_credito">Cartão de crédito</option>
                    <option value="cartao_debito">Cartão de débito</option>
                  </select>
                  {payoutDiffers && (
                    <div className="mt-2 flex gap-2 rounded-xl border border-amber-300 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/30 p-2.5 text-xs leading-relaxed text-amber-900 dark:text-amber-200">
                      <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                      A venda foi recebida por {methodLabel[selected.metodo_original] || selected.metodo_original}, mas a devolução sairá por {methodLabel[payoutMethod] || payoutMethod}. O relatório preserva o meio original; o caixa usa o meio real da devolução.
                    </div>
                  )}
                </div>

                {needsOriginAllocation && (
                  <div className="rounded-2xl border border-amber-300 dark:border-amber-900/50 bg-amber-50 dark:bg-amber-950/20 p-3">
                    <div className="flex gap-2 text-xs leading-relaxed text-amber-900 dark:text-amber-200">
                      <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                      <span>Este recebimento foi dividido entre mais de uma Conta. Como a devolução é parcial, informe de qual conta sai cada parte. O sistema não faz rateio automático.</span>
                    </div>
                    <div className="mt-3 space-y-2">
                      {selected.origens_financeiras.filter(origin => origin.saldo_estornavel > 0).map((origin, index, origins) => (
                        <div key={origin.comanda_id} className="grid grid-cols-[minmax(0,1fr)_130px] items-center gap-3 rounded-xl border border-koma-border bg-koma-panel p-2.5">
                          <div className="min-w-0">
                            <strong className="block truncate text-xs text-koma-foreground">
                              {origin.label}{origins.filter(candidate => candidate.label === origin.label).length > 1 ? ` · Parte ${index + 1}` : ''}
                            </strong>
                            <span className="mt-0.5 block text-xs text-koma-muted">Disponível {currency.format(origin.saldo_estornavel)}</span>
                          </div>
                          <MoneyInput
                            value={originValues[origin.comanda_id] ?? ''}
                            onValueChange={next => setOriginValues(current => ({ ...current, [origin.comanda_id]: next }))}
                            placeholder="0,00"
                            className="w-full rounded-lg border border-koma-border bg-koma-input px-2 py-2 text-right text-sm font-bold tabular-nums text-koma-foreground outline-none focus:border-rose-500/50"
                          />
                        </div>
                      ))}
                      <div className="flex justify-between text-xs font-semibold text-koma-muted"><span>Distribuído</span><span className={Math.abs(explicitOriginTotal - refundValue) < 0.005 ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}>{currency.format(explicitOriginTotal)} / {currency.format(refundValue)}</span></div>
                    </div>
                  </div>
                )}

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-koma-muted" htmlFor="refund-reason">Justificativa obrigatória</label>
                  <textarea id="refund-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} rows={3} placeholder="Ex.: cobrança duplicada, item devolvido, erro operacional…" className="w-full resize-none rounded-xl border border-koma-border bg-koma-input px-3 py-2.5 text-sm text-koma-foreground outline-none focus:border-rose-500/50" />
                </div>

                {error && <div role="alert" className="rounded-xl border border-rose-300 dark:border-rose-900/50 bg-rose-50 dark:bg-rose-950/30 p-3 text-sm text-rose-800 dark:text-rose-300">{error}</div>}

                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <button type="button" onClick={requestClose} disabled={submitting} className="rounded-xl border border-koma-border bg-koma-card px-4 py-2.5 text-sm font-bold text-koma-secondary hover:text-koma-foreground disabled:opacity-50">Cancelar</button>
                  <button type="button" onClick={() => void submit()} disabled={submitting} className="inline-flex items-center justify-center gap-2 rounded-xl border border-rose-500/40 bg-rose-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-rose-500 disabled:opacity-50">
                    {submitting ? <Loader2 size={14} className="animate-spin" /> : <RotateCcw size={14} />} Confirmar devolução
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};

export default EstornoModal;
