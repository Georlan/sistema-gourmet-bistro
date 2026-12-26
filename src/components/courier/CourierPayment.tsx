import { AlertCircle, CheckCircle2, Banknote } from 'lucide-react';

export interface CourierPaymentData {
  status: 'collect' | 'paid' | 'not_due' | 'check';
  method: 'cash' | 'card' | 'pix' | 'unknown';
  amount_due: number;
  amount_paid?: number;
  is_partial?: boolean;
  change_for: number | null;
  change_amount: number | null;
  change_needs_check: boolean;
}
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const methodLabels = { cash: 'Cobrar em dinheiro', card: 'Cobrar no cartão', pix: 'Cobrar no Pix', unknown: 'Cobrar · conferir forma no Caixa' };

/** All payment decisions and change values come from the authorized backend. */
export function CourierPayment({
  payment,
  legacyDue,
  orderTotal,
  isPaidLegacy = false,
}: {
  payment?: CourierPaymentData;
  legacyDue: number;
  orderTotal?: number;
  isPaidLegacy?: boolean;
}) {
  const status = payment?.status || (legacyDue > 0 ? 'collect' : 'not_due');
  const due = payment?.amount_due ?? legacyDue;
  const Icon = status === 'check' ? AlertCircle : status === 'paid' || status === 'not_due' ? CheckCircle2 : Banknote;
  const isPaid = status === 'paid' || (status === 'not_due' && isPaidLegacy);

  return <section className={`k-courier__payment k-courier__payment--${status}`} aria-label="Pagamento da entrega">
    <div className="k-courier__payment-heading">
      {status === 'collect' ? (
        <div className="k-courier__payment-collect-copy">
          <span className="k-courier__payment-eyebrow">Receber na entrega</span>
          <span className="k-courier__payment-method">{payment ? methodLabels[payment.method] : 'Cobrar na entrega'}</span>
          <strong>{currency.format(due)}</strong>
          {payment?.is_partial && (payment.amount_paid ?? 0) > 0 && (
            <span className="k-courier__payment-partial">Pagamento parcial ({currency.format(payment.amount_paid!)} já pago)</span>
          )}
        </div>
      ) : (
        <div className="k-courier__payment-settled">
          <div className="k-courier__payment-settled-main">
            <Icon size={20} aria-hidden="true" />
            <div>
              {isPaid && <span className="k-courier__payment-badge">Já pago</span>}
              <span className="k-courier__payment-settled-label">
                {status === 'paid' ? 'Não cobrar' : status === 'check' ? 'Conferir no Caixa' : 'Sem cobrança'}
              </span>
            </div>
          </div>
          {orderTotal != null && orderTotal > 0 && (
            <span className="k-courier__payment-order-total">Pedido {currency.format(orderTotal)}</span>
          )}
        </div>
      )}
    </div>
    {status === 'collect' && payment?.change_amount != null && payment.change_amount > 0 && (
      <div className="k-courier__change">
        <span>Troco <strong>{currency.format(payment.change_amount)}</strong></span>
        <small>Paga com {currency.format(payment.change_for!)}</small>
      </div>
    )}
    {status === 'collect' && payment?.method === 'cash' && payment.change_amount === 0 && <p className="k-courier__change-exact">Valor exato · sem troco</p>}
    {payment?.change_needs_check && <p className="k-courier__payment-warning"><AlertCircle size={16} aria-hidden="true" />Troco a conferir no Caixa.</p>}
  </section>;
}
