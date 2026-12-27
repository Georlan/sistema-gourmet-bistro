import type { Order } from '../../../types';
import type { CashierTableSlice, getCashierTableOrderPresentation } from '../../../domain/cashierOrderProjection';

export interface DeliveryOrderView {
  id: string;
  cliente: string;
  telefone: string;
  itens: string;
  detailItems?: readonly import("./KanbanOrderDetails").KanbanDetailSourceItem[];
  total: number;
  subtotal?: number;
  deliveryFee?: number;
  prepaidPlatformFee?: number;
  discountAmount?: number;
  amountPaid?: number;
  approvalWithoutPayment?: boolean;
  amountDue?: number;
  canal: 'ifood' | 'site' | 'whats' | 'smartpos';
  /** Only canonical partner metadata may drive an official logo. */
  partner?: 'ifood' | '99food' | 'keeta';
  sourceChannel?: string;
  deliveredBy?: 'marketplace' | 'merchant' | 'pickup';
  pendingExternalConfirm?: boolean;
  hasSyncDivergence?: boolean;
  outboundStatus?: string | null;
  paymentNeedsReview?: boolean;
  firstPrintFailed?: boolean;
  paymentReviewReason?: string | null;
  origemOperacional: 'smartpos' | 'cardapio' | 'caixa' | 'garcom' | 'desconhecida';
  isQuickSale: boolean;
  quantidadeItens: number;
  modalidade: 'delivery' | 'retirada' | 'dine_in';
  pago: boolean;
  status: 'pendente' | 'analise' | 'aceito' | 'producao' | 'pronto' | 'transito' | 'finalizado';
  endereco?: string;
  /** Optional authoritative operational address fields; full address stays in endereco. */
  deliveryNeighborhood?: string | null;
  paymentMethod?: string | null;
  confirmedPaymentMethod?: string | null;
  onlinePaymentStatus?: string | null;
  scheduledFor?: string | null;
  ifoodPreparationStartsAt?: string | null;
  changeFor?: number | null;
  motoboyId?: number | null;
  criadoEm: string;
  created_at?: string;
  numeroPedido?: number;
  mesaId?: number | null;
  garcomNome?: string;
}

export interface SmartPosCardState {
  label: string;
  chipClass: 'is-muted' | 'is-primary' | 'is-attention';
  blocksPayment: boolean;
  ctaLabel?: string;
  intentId?: string;
  canReconcile?: boolean;
}

/** UI context joined by the owner; no API, credentials or checkout policy cross this boundary. */
export interface CashierTableCard {
  readonly order: Readonly<CashierTableSlice>;
  readonly presentation: Readonly<ReturnType<typeof getCashierTableOrderPresentation>>;
  readonly tableMovement: {
    readonly mergedMesaIds: readonly number[];
    readonly transferredFromMesaIds: readonly number[];
  };
  readonly smartPosState: Readonly<SmartPosCardState> | null;
}

export interface PendingCashPayment {
  readonly id: string;
  readonly comanda_id: string;
  readonly valor: number;
  readonly nome_cliente?: string;
}

export interface PendingCashPaymentCard extends PendingCashPayment {
  readonly mesaNum: Order['mesaId'] | '?';
}

export type OrdersStage = 'salon' | 'digital' | 'delivery';

export function canMarkTableReady({ order, smartPosState }: Pick<CashierTableCard, 'order' | 'smartPosState'>) {
  return !String(order.comandaId || order.id || '').startsWith('temp-')
    && !smartPosState?.blocksPayment
    && order.itens.some(item => item.status === 'preparando');
}
