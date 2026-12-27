import { AlertTriangle, CheckCircle2, Clock, RotateCcw, XCircle } from 'lucide-react';
import mercadoPagoLogo from '../../../assets/brand/payments/mercado-pago.svg';
import pagbankLogo from '../../../assets/brand/payments/pagbank.ico';
import { providers, receiptStatus, type Receipt } from './pixReceiptsClient';

export function PixDiamondMark({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M12 2.5L21.5 12L12 21.5L2.5 12Z" />
      <path d="M8.5 8.5L12 12L15.5 8.5" />
      <path d="M8.5 15.5L12 12L15.5 15.5" />
    </svg>
  );
}

export function ProviderBadge({
  provider,
  size = 'sm',
}: {
  provider: keyof typeof providers | null;
  size?: 'sm' | 'md';
}) {
  const logo = provider === 'pagbank' ? pagbankLogo : provider === 'mercado_pago' ? mercadoPagoLogo : null;
  return (
    <span className={`pix-provider-mark pix-provider-mark--${size}`} aria-hidden="true">
      {logo ? <img src={logo} alt="" /> : <PixDiamondMark size={size === 'md' ? 18 : 14} />}
    </span>
  );
}

export type StatusTone = 'success' | 'warning' | 'info' | 'danger' | 'neutral';

export function receiptStatusMeta(item: Receipt): {
  label: string;
  tone: StatusTone;
  dataState: string;
  Icon: typeof CheckCircle2;
} {
  const label = receiptStatus(item);
  const refunded = Number(item.refunded_amount);
  const dataState = item.confirmed_at && !refunded ? 'active' : item.status;

  if (refunded > 0) {
    return {
      label,
      tone: refunded < Number(item.amount) ? 'warning' : 'neutral',
      dataState,
      Icon: RotateCcw,
    };
  }
  if (item.status === 'approved') {
    return item.confirmed_at
      ? { label, tone: 'success', dataState, Icon: CheckCircle2 }
      : { label, tone: 'warning', dataState, Icon: AlertTriangle };
  }
  if (item.status === 'pending' || item.status === 'created') {
    return { label, tone: 'info', dataState, Icon: Clock };
  }
  if (item.status === 'error' || item.status === 'rejected') {
    return { label, tone: 'danger', dataState, Icon: AlertTriangle };
  }
  return { label, tone: 'neutral', dataState, Icon: XCircle };
}

export function ReceiptStatusBadge({ item }: { item: Receipt }) {
  const { label, tone, dataState, Icon } = receiptStatusMeta(item);
  return (
    <span
      className="pix-status-pill"
      data-tone={tone}
      data-state={dataState}
      title={item.confirmed_at ? 'Confirmação registrada no KÔMA' : 'Sem confirmação registrada'}
    >
      <Icon size={13} aria-hidden="true" />
      {label}
    </span>
  );
}
