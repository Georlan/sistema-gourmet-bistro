import pagbankLogo from '../../../assets/brand/payments/pagbank.ico';
import mercadoPagoLogo from '../../../assets/brand/payments/mercado-pago.svg';
import { ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { formatCurrency } from '../cashierPresentation';
import type { PaymentBlockError } from '../payments/paymentPendingClient';

export type PaymentProvider = 'pagbank' | 'mercado_pago';
export type ReceiverConnectionStatus = {
  connected: boolean;
  receiverProvider: string | null;
  connectionBlocked: boolean;
  testOnly?: boolean;
};
export type ReceiverCoordinationProps = {
  connectBlockedReason?: string | null;
  refreshKey?: number;
  onStatusChange?: (status: ReceiverConnectionStatus | null) => void;
  onBusyChange?: (busy: boolean) => void;
  onConnectionChange?: () => void;
  onOpenPendingReview?: () => void;
};

type Props = {
  name: 'PagBank' | 'Mercado Pago'; testOnly?: boolean; failed?: boolean; headingId: string; connected: boolean; loading: boolean; busy: boolean;
  available?: boolean; onConnect: () => void; onRefresh: () => void;
  onDisconnect?: () => void; children?: ReactNode;
  connectBlockedReason?: string | null;
  feedback: { type: 'success' | 'error' | 'info'; text: string } | null;
  blockDetail?: PaymentBlockError | null;
  onOpenPendingReview?: () => void;
};

/** Shared presentation only: each provider owns its authorization and account state. */
export function PaymentConnectionCard({
  name,
  testOnly,
  failed,
  headingId,
  connected,
  loading,
  busy,
  available = true,
  onConnect,
  onRefresh,
  onDisconnect,
  children,
  feedback,
  connectBlockedReason,
  blockDetail,
  onOpenPendingReview,
}: Props) {
  const status = loading ? 'Consultando…' : failed ? 'Situação não confirmada'
    : !available ? 'Indisponível' : connected ? (testOnly ? 'Somente em teste' : 'Conectado') : 'Não conectado';
  const instruction = loading ? 'Consultando os bancos antes de autorizar.' : failed ? 'Atualize o status para conferir a conta.'
    : !available ? 'O KÔMA ainda precisa configurar este banco. Consulte o suporte.'
    : connectBlockedReason || (connected
      ? testOnly ? 'Use apenas para testes.' : 'Confira os pagamentos na central de pendências.'
      : 'Autorize a conta do restaurante no banco para confirmar o Pix automaticamente.');

  return <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-3 rounded-2xl border border-koma-border bg-koma-panel p-4">
    <div className="flex items-center gap-3">
      <img src={name === 'PagBank' ? pagbankLogo : mercadoPagoLogo} alt="" width="48" height="48"
        className="h-12 w-12 shrink-0 rounded-lg bg-white object-contain" />
      <div className="min-w-0 flex-1">
        <h3 id={headingId} className="font-display text-base font-bold text-koma-foreground">{name}</h3>
        <span className="text-sm font-medium text-koma-secondary">{status}</span>
      </div>
      <button type="button" onClick={onRefresh} disabled={loading || busy} aria-label={`Atualizar status do ${name}`} className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-koma-border text-koma-secondary hover:bg-koma-raised"><RefreshCw size={16} aria-hidden="true" className={loading ? 'motion-safe:animate-spin' : ''}/></button>
    </div>
    <p className="text-sm text-koma-muted">{instruction}</p>
    {children}
    {(available || connected || loading) && <div className="mt-auto flex flex-wrap gap-2">
      <button type="button" onClick={onConnect} disabled={loading || busy || !available || failed || Boolean(connectBlockedReason)}
        className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--koma-action-bg)] px-4 text-sm font-bold text-[var(--koma-action-text)] disabled:cursor-not-allowed disabled:bg-koma-raised disabled:text-koma-muted">
        {busy ? <Loader2 size={16} className="motion-safe:animate-spin"/> : <ExternalLink aria-hidden="true" size={16}/>}
        {connected ? 'Reconectar' : `Conectar ${name}`}
      </button>
      {connected && onDisconnect && <button type="button" onClick={onDisconnect} disabled={busy || loading || failed} className="min-h-11 rounded-xl border border-koma-border px-3 text-sm text-koma-secondary">Desconectar</button>}
    </div>}
    {feedback && <p role="status" className={`mt-3 rounded-xl px-3 py-2 text-sm ${feedback.type === 'error' ? 'bg-koma-danger-bg text-koma-danger-text' : feedback.type === 'success' ? 'bg-koma-success-bg text-koma-success-text' : 'bg-koma-raised text-koma-muted'}`}>{feedback.text}</p>}
    {blockDetail && blockDetail.blockingCount > 0 && (
      <div className="mt-3 space-y-2 rounded-xl border border-koma-warning-border bg-koma-warning-bg p-3 text-xs text-koma-foreground">
        <p className="font-semibold">
          {blockDetail.blockingCount} {blockDetail.blockingCount === 1 ? 'pendência bloqueia' : 'pendências bloqueiam'} a operação
          {blockDetail.blockingTotalAmount ? ` (${formatCurrency(Number(blockDetail.blockingTotalAmount))} em revisão)` : ''}
        </p>
        {blockDetail.blockingItems.length > 0 && (
          <ul className="space-y-1 text-koma-secondary">
            {blockDetail.blockingItems.slice(0, 4).map(item => (
              <li key={item.id}>
                Pedido #{item.order_number ?? item.comanda_id.slice(0, 8)} · {formatCurrency(Number(item.amount))} · {item.situation_label}
              </li>
            ))}
            {blockDetail.blockingItems.length > 4 && (
              <li className="text-koma-muted">+{blockDetail.blockingItems.length - 4} outro(s) pedido(s)</li>
            )}
          </ul>
        )}
        {onOpenPendingReview && (
          <button
            type="button"
            onClick={onOpenPendingReview}
            className="min-h-11 rounded-xl border border-koma-border bg-koma-card px-3 text-xs font-bold text-koma-foreground hover:bg-koma-raised"
          >
            Revisar pendências
          </button>
        )}
      </div>
    )}
  </section>;
}
