import { OrderPixLink } from './OrderPixLink';
import { getDigitalOrderPaymentMethodLabel, isCashPayment, ifoodOnlinePayment } from './digitalOrderPresentation';
import { OrderItemComposition } from '../../shared/OrderItemComposition';
import { itemCompositionPresentation, itemCompositionSignature, type CompositionSource } from '../../../domain/orderItemComposition';
import React from 'react';
import clsx from 'clsx';
import { X, Check, Trash2, Smartphone, Clock, AlertTriangle, Ellipsis, ChevronDown } from 'lucide-react';
import type { Table } from '../../../types';
import type { TableOrderContext as Context } from '../../../domain/tableReadModel';
import { TableOrderContext } from '../../shared/TableOrderContext';
import type { CashierTableCard, DeliveryOrderView } from './cashierWorkspaceTypes';
import {
  getCashierDeliveryStatusLabel as deliveryStatusLabel,
  getNamedCashierCustomer,
  getCashierHumanOrderNumber as humanOrderNumber,
} from '../../../domain/cashierOrderProjection';
import { formatBackendTime } from '../../../utils/dateTime';
import { formatCurrency, operationalOriginLabel } from '../cashierPresentation';
import { DigitalReceiptAction } from '../digital-receipt/DigitalReceiptAction';
import { CashierDetailActionArt } from './CashierDetailActionArt';
import { CourierPaymentArtwork } from '../../courier/CourierGlyph';
import { CashierTableDestinations } from './CashierTableDestinations';

export interface KanbanDetailSourceItem extends CompositionSource {
  readonly id?: string;
  readonly lancamentoId?: string;
  readonly pago?: boolean;
  readonly nome?: string;
  readonly produto?: { readonly nome?: string };
  readonly observacao?: string;
  readonly cliente_nome?: string;
  readonly clienteNome?: string;
  readonly origemOperacional?: string;
  readonly status?: string;
  readonly preco_unit?: number;
  readonly preco?: number;
}

export interface KanbanCourierAssignment {
  readonly value: number | null;
  readonly options: readonly { id: number; nome: string }[];
  readonly loading?: boolean;
  readonly loadState?: 'idle' | 'loading' | 'loaded' | 'error';
  readonly onChange: (motoboyId: string) => void;
}

/** Detail shape supports persisted table slices plus operational digital controls. */
export interface KanbanDetailOrder {
  readonly firstPrintFailed?: boolean;
  readonly id: string;
  readonly mesaId: number;
  readonly itens: readonly KanbanDetailSourceItem[];
  readonly comandaId?: string;
  readonly displayNumber?: string;
  readonly projectionScope?: 'launch' | 'table';
  readonly numeroPedido?: number;
  readonly numero_pedido?: number | string;
  readonly isQuickSale?: boolean;
  readonly origemOperacional?: string;
  readonly modalidade?: string;
  readonly tipo?: string;
  readonly total?: number;
  readonly subtotal?: number;
  readonly deliveryFee?: number;
  readonly prepaidPlatformFee?: number;
  readonly discountAmount?: number;
  readonly amountPaid?: number;
  readonly approvalWithoutPayment?: boolean;
  readonly amountDue?: number;
  readonly deliveryStatus?: string;
  readonly onlinePaymentStatus?: string | null;
  readonly confirmedPaymentMethod?: string | null;
  readonly identificador?: string;
  readonly customerNames?: readonly string[];
  readonly clientePhone?: string | null;
  readonly telefone?: string;
  readonly endereco?: string;
  readonly paymentMethod?: string | null;
  readonly changeFor?: number | null;
  readonly criadoEm?: string;
  readonly created_at?: string;
  readonly mesaOrigemId?: number;
  readonly mesaTransferidaDe?: number;
  readonly contextoSalao?: boolean;
  readonly tableContext?: Context;
  readonly courierAssignment?: KanbanCourierAssignment;
  readonly pendingExternalConfirm?: boolean;
  readonly hasSyncDivergence?: boolean;
  readonly partner?: DeliveryOrderView['partner'];
  readonly paymentNeedsReview?: boolean;
  readonly paymentReviewReason?: string | null;
}

export interface KanbanOrderDetailsProps {
  readonly order: KanbanDetailOrder;
  readonly pixContext?: { apiBaseUrl: string; authorization: string };
  readonly nextAction?: {
    readonly label: string;
    readonly disabled?: boolean;
    readonly disabledReason?: string;
    readonly requiresCourier?: boolean;
    readonly action?: string;
    readonly run: () => void;
  } | null;
  readonly removeItem?: (itemId: string) => Promise<void>;
  readonly saveObservation?: (itemId: string, observation: string) => Promise<void>;
  readonly tableMovement?: CashierTableCard['tableMovement'];
  readonly salonActions?: {
    readonly addConsumption: () => void;
    readonly receive: () => void;
    readonly canReceive: boolean;
  };
  readonly transfer: {
    readonly targetId: string;
    readonly onTargetChange: (targetId: string) => void;
    readonly isTransferring: boolean;
    readonly tables: readonly (Pick<Table, 'id' | 'nome'> & {
      readonly isOccupied?: boolean;
      readonly total?: number;
    })[];
  };
  readonly actions: {
    readonly close: () => void;
    readonly advanceDigitalOrder: (courierId?: string) => void;
    readonly reprintProduction: (launchId?: string) => void;
    readonly printFullTable: () => void;
    readonly printTableValues: () => void;
    readonly transferTable: () => void;
    readonly mergeTable?: () => Promise<void>;
    readonly associateTable: () => void;
    readonly convertDeliveryToPickup: () => void;
    readonly cancelConsumption: () => void;
    readonly cancelOrder: () => void;
  };
  readonly canChangeFulfillment?: boolean;
  readonly checkingFulfillment?: boolean;
  readonly fulfillmentCheckFailed?: boolean;
  readonly hasPrinting?: boolean;
  readonly restaurantConfig?: Record<string, unknown> | null;
  readonly taxaServicoAtiva?: boolean;
  readonly serviceTaxRate?: number;
  readonly onToast?: (msg: string, type: 'success' | 'error' | 'info') => void;
}

type KanbanDetailItem = CompositionSource & {
  nome: string;
  observacao: string;
  clienteNome: string;
  status: string;
  quantidade: number;
  sourceItems: KanbanDetailSourceItem[];
};

export interface OrderPriceBreakdown {
  readonly totalUnits: number;
  readonly itemsSubtotal: number;
  readonly inferredDeliveryFee: number;
  readonly discountAmount: number;
  readonly total: number;
}

export function computeOrderPriceBreakdown(
  order: KanbanDetailOrder | null | undefined,
  isDelivery = false,
): OrderPriceBreakdown {
  const activeItems = (Array.isArray(order?.itens) ? order.itens : []).filter(
    (item) => String(item?.status || '').toLowerCase() !== 'cancelado',
  );
  const sumOfItems = Math.round(
    activeItems.reduce((sum, item) => sum + Number(item.preco_unit ?? item.preco ?? 0), 0) * 100,
  ) / 100;
  const itemsSubtotal = order?.subtotal != null && Number.isFinite(Number(order.subtotal)) && Number(order.subtotal) > 0
    ? Math.round(Number(order.subtotal) * 100) / 100
    : sumOfItems;
  const total = Math.round(
    Number(order?.total ?? (itemsSubtotal + Number(order?.deliveryFee || 0) + (order?.prepaidPlatformFee || 0) - Number(order?.discountAmount || 0))) * 100,
  ) / 100;
  const platformFee = order?.prepaidPlatformFee || 0;
  const explicitFee = Number(order?.deliveryFee || 0);
  const explicitDiscount = Number(order?.discountAmount || 0);
  const inferredDeliveryFee = explicitFee > 0
    ? Math.round(explicitFee * 100) / 100
    : isDelivery && total > itemsSubtotal + platformFee + 0.009
      ? Math.round((total - itemsSubtotal - platformFee + explicitDiscount) * 100) / 100
      : 0;
  const discountAmount = explicitDiscount > 0
    ? Math.round(explicitDiscount * 100) / 100
    : Math.max(0, Math.round((itemsSubtotal + inferredDeliveryFee + platformFee - total) * 100) / 100);

  return {
    totalUnits: activeItems.length,
    itemsSubtotal,
    inferredDeliveryFee,
    discountAmount,
    total,
  };
}

function groupKanbanDetailItems(items: readonly KanbanDetailSourceItem[]): KanbanDetailItem[] {
  const grouped = new Map<string, KanbanDetailItem>();
  (Array.isArray(items) ? items : []).forEach((item: KanbanDetailSourceItem) => {
    if (String(item?.status || '').toLowerCase() === 'cancelado') return;
    const nome = String(item?.nome || item?.produto?.nome || 'Item');
    const observacao = String(item?.observacao || '').trim();
    const clienteNome = String(item?.cliente_nome || item?.clienteNome || 'Consumo Geral').trim();
    const status = String(item?.status || 'preparando').toLowerCase();
    const key = [nome, observacao, clienteNome, status, itemCompositionSignature(item)].join('\u0000');
    const current = grouped.get(key);
    if (current) {
      current.quantidade += 1;
      current.sourceItems.push(item);
    } else {
      grouped.set(key, { ...item, nome, observacao, clienteNome, status, quantidade: 1, sourceItems: [item] });
    }
  });
  return Array.from(grouped.values());
}

/** Modal UI only; owner callbacks preserve failure handling and close-on-success behavior. */
export function KanbanOrderDetails({
  order: selectedKanbanOrder,
  pixContext,
  nextAction,
  transfer,
  actions,
  salonActions,
  tableMovement,
  saveObservation,
  removeItem,
  hasPrinting = true,
  canChangeFulfillment = false,
  checkingFulfillment = false,
  fulfillmentCheckFailed = false,
  restaurantConfig,
  taxaServicoAtiva,
  serviceTaxRate,
  onToast,
}: KanbanOrderDetailsProps) {
  const selectedDetailItems = selectedKanbanOrder
    ? groupKanbanDetailItems(selectedKanbanOrder.itens)
    : [];
  const itemCorrectionBlocked = Boolean(selectedKanbanOrder.amountPaid)
    || ['approved', 'pending', 'pending_released'].includes(selectedKanbanOrder.onlinePaymentStatus || '');
  const canAdjustItems = selectedDetailItems.some(item => item.sourceItems.some(source =>
    source.id && !source.pago && (Boolean(saveObservation && source.status === 'preparando')
      || Boolean(removeItem && !itemCorrectionBlocked)),
  ));
  const selectedOrderNumber = selectedKanbanOrder
    ? humanOrderNumber(selectedKanbanOrder)
    : '—';
  const selectedIsQuickSale = Boolean(selectedKanbanOrder?.isQuickSale)
    || (
      selectedKanbanOrder?.origemOperacional === 'smartpos'
      && Number(selectedKanbanOrder?.mesaId || 0) === 0
      && String(selectedKanbanOrder?.modalidade || selectedKanbanOrder?.tipo || '').toLowerCase() === 'retirada'
    );
  const hasTableConversion = !selectedIsQuickSale && selectedKanbanOrder.mesaId > 0;
  const checkingConversion = checkingFulfillment && !canChangeFulfillment && !hasTableConversion;
  const conversionLabel = fulfillmentCheckFailed && !hasTableConversion
    ? 'Tentar verificar alteração de tipo'
    : checkingConversion ? 'Verificando alteração de tipo' : 'Tipo e endereço';
  const selectedNormalizedFulfillment = String(
    selectedKanbanOrder?.modalidade || selectedKanbanOrder?.tipo || '',
  ).trim().toLowerCase();
  const selectedIsDigital = Boolean(selectedKanbanOrder)
    && ['retirada', 'pickup', 'entrega', 'delivery', 'dine_in', 'consumo_local', 'consumo no local'].includes(selectedNormalizedFulfillment);
  const selectedIsTableLinkedPickup = selectedIsDigital
    && ['retirada', 'pickup'].includes(selectedNormalizedFulfillment)
    && Number(selectedKanbanOrder?.mesaId || 0) > 0;
  const selectedIsDineIn = ['dine_in', 'consumo_local', 'consumo no local'].includes(selectedNormalizedFulfillment);
  const selectedIsTableLinkedDineIn = selectedIsDigital
    && selectedIsDineIn
    && Number(selectedKanbanOrder?.mesaId || 0) > 0;
  const selectedIsDelivery = selectedNormalizedFulfillment === 'delivery'
    || selectedNormalizedFulfillment === 'entrega';
  const selectedCanAssociateTable = !selectedIsQuickSale
    && Number(selectedKanbanOrder?.mesaId || 0) <= 0
    && ['retirada', 'pickup', 'dine_in', 'consumo_local', 'consumo no local'].includes(selectedNormalizedFulfillment);
  const selectedDeliveryStatus = String(selectedKanbanOrder?.deliveryStatus || '').toLowerCase();
  const selectedIsReadyDelivery = selectedIsDelivery && selectedDeliveryStatus === 'pronto';
  const legacyDispatch = nextAction === undefined && selectedIsReadyDelivery;
  const deliveryAlreadyFinished = selectedIsDelivery && selectedDeliveryStatus === 'finalizado' && !(selectedKanbanOrder.mesaId > 0);
  const hasDirectPrint = hasPrinting !== false;
  const reprintCurrentLaunch = !selectedKanbanOrder.contextoSalao && selectedKanbanOrder.projectionScope === 'launch';
  const hasSecondaryActions = selectedKanbanOrder.mesaId > 0 || selectedCanAssociateTable || !deliveryAlreadyFinished;
  const showCourier = selectedDeliveryStatus === 'transito'
    || (selectedIsReadyDelivery && nextAction !== null && nextAction?.action !== 'refresh' && nextAction?.requiresCourier !== false);
  const selectedCanAssignCourier = selectedIsDelivery
    && Boolean(selectedKanbanOrder.courierAssignment)
    && selectedDeliveryStatus === 'pronto';
  const selectedCourierId = selectedKanbanOrder.courierAssignment?.value
    ? String(selectedKanbanOrder.courierAssignment.value)
    : '';
  const selectedCourierName = selectedKanbanOrder.courierAssignment?.options.find(
    (courier) => String(courier.id) === selectedCourierId,
  )?.nome;
  const priceBreakdown = computeOrderPriceBreakdown(selectedKanbanOrder, selectedIsDelivery);
  const selectedOrderTotal = priceBreakdown.total;
  const totalUnits = selectedDetailItems.reduce((sum, item) => sum + item.quantidade, 0);
  const itemsSubtotal = priceBreakdown.itemsSubtotal;
  const inferredDeliveryFee = priceBreakdown.inferredDeliveryFee;
  const discountAmount = priceBreakdown.discountAmount;
  const showSubtotal = totalUnits > 1 || selectedIsDelivery || inferredDeliveryFee > 0
    || discountAmount > 0 || Boolean(selectedKanbanOrder.prepaidPlatformFee) || itemsSubtotal !== selectedOrderTotal;
  const isGeneratedTableLabel = Number(selectedKanbanOrder.mesaId) > 0
    && new RegExp(`^mesa\\s*0*${Number(selectedKanbanOrder.mesaId)}$`, 'i').test(String(selectedKanbanOrder.identificador || '').trim());
  const fallbackCustomerName = !selectedIsQuickSale && !isGeneratedTableLabel ? getNamedCashierCustomer(selectedKanbanOrder.identificador) : '';
  const customerNames = selectedIsQuickSale ? [] : selectedKanbanOrder.customerNames ?? (fallbackCustomerName ? [fallbackCustomerName] : []);
  const customerName = customerNames.join(' · ');
  const customerPhone = customerNames.length === 1 ? selectedKanbanOrder.telefone || selectedKanbanOrder.clientePhone : null;
  const paymentLabel = getDigitalOrderPaymentMethodLabel(selectedKanbanOrder.paymentMethod);
  const cash = isCashPayment(selectedKanbanOrder.paymentMethod);
  const ifoodPayment = ifoodOnlinePayment(selectedKanbanOrder);
  const ifoodPrepaid = ifoodPayment === 'prepaid';
  const detailArt = selectedIsDelivery ? 'delivery' : selectedKanbanOrder.mesaId > 0 || selectedIsDineIn ? 'table' : 'pickup';

  return (
    <KanbanDetailFrame close={() => { if (!transfer.isTransferring) actions.close(); }}>
        <div className="orders-detail-modal__hero">
          <div className={clsx('orders-detail-modal__number', selectedIsQuickSale && 'is-quick-sale')}>
            <img src={`/brand/cashier/detail-${detailArt}-v2.svg`} width="64" height="64" alt="" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <span className="orders-detail-modal__eyebrow">
              {selectedIsQuickSale
                ? 'Venda rápida'
                : selectedIsTableLinkedPickup
                  ? 'Retirada vinculada à mesa'
                  : selectedIsTableLinkedDineIn
                    ? 'Consumo'
                    : selectedKanbanOrder.contextoSalao
                      ? 'Atendimento do salão'
                      : selectedIsDelivery
                        ? 'Entrega'
                        : selectedIsDineIn
                          ? 'Consumo'
                          : 'Retirada'}
              {!selectedKanbanOrder.tableContext && <span> · {formatBackendTime(selectedKanbanOrder.criadoEm || selectedKanbanOrder.created_at)}</span>}
            </span>
            <h3 id="kanban-detail-title" className="orders-detail-modal__title">
              {selectedIsQuickSale
                ? `Pedido #${selectedOrderNumber}`
                : selectedIsTableLinkedPickup
                  ? `Retirada · Mesa ${String(selectedKanbanOrder.mesaId).padStart(2, '0')}`
                  : selectedIsTableLinkedDineIn
                    ? `Mesa ${String(selectedKanbanOrder.mesaId).padStart(2, '0')}`
                    : selectedKanbanOrder.contextoSalao && selectedKanbanOrder.mesaId > 0
                      ? `Mesa ${selectedKanbanOrder.mesaId}`
                      : `Pedido #${selectedOrderNumber}`}
            </h3>
            {customerName && <p className="kd-person"><span>{customerNames.length > 1 ? 'Clientes' : 'Cliente'}:</span> <strong>{customerName}</strong></p>}
            <div className="orders-detail-modal__status-line">
              {selectedKanbanOrder.mesaId > 0 && !selectedKanbanOrder.tableContext && <span>Pedido #{selectedOrderNumber}</span>}
              {(selectedKanbanOrder.origemOperacional === 'smartpos'
                || selectedKanbanOrder.itens?.some((item) => item.origemOperacional === 'smartpos')) ? (
                <span className="orders-card__chip orders-card__chip--smartpos" data-origin="smartpos">
                  <Smartphone size={14} aria-hidden="true" />
                  <span>Maquininha · SmartPOS</span>
                </span>
              ) : (
                <span>{operationalOriginLabel(selectedKanbanOrder.origemOperacional)}</span>
              )}
              {restaurantConfig?.nome && <span>· {String(restaurantConfig.nome)}</span>}
              <span aria-hidden="true">•</span>
              <strong>{deliveryStatusLabel(selectedKanbanOrder.deliveryStatus, selectedKanbanOrder.modalidade)}</strong>
              {selectedKanbanOrder.hasSyncDivergence && (
                <span className="orders-card__chip" data-sync="divergence">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>Divergência externa</span>
                </span>
              )}
              {!selectedKanbanOrder.hasSyncDivergence && selectedKanbanOrder.pendingExternalConfirm && (
                <span className="orders-card__chip" data-sync="pending">
                  <Clock size={14} aria-hidden="true" />
                  <span>Confirmação externa pendente</span>
                </span>
              )}
              {selectedKanbanOrder.paymentNeedsReview && (
                <span className="orders-card__chip" data-payment-review="true">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>Recebimento para revisar</span>
                </span>
              )}
            </div>
          </div>
          <div className="orders-detail-modal__hero-side">
            <div className="kd-hero-controls">
            {(canChangeFulfillment || checkingFulfillment || fulfillmentCheckFailed || hasTableConversion) && <button type="button" className="kd-hero-change" disabled={transfer.isTransferring || checkingConversion} onClick={actions.convertDeliveryToPickup} aria-label={conversionLabel} title={conversionLabel}><CashierDetailActionArt kind="change" /></button>}
            <button
              type="button"
              onClick={actions.close}
              disabled={transfer.isTransferring}
              className="orders-detail-modal__close"
              aria-label="Fechar detalhes"
            >
              <X size={18} />
            </button>
            </div>
          </div>
        </div>
        <div className="orders-detail-modal__body">
          {selectedIsDelivery && selectedKanbanOrder.endereco && <div className="orders-detail-modal__address">
            <svg viewBox="0 0 32 40" width="28" height="35" fill="none" aria-hidden="true"><path d="M16 37S3 23 3 15a13 13 0 1 1 26 0c0 8-13 22-13 22Z" fill="#a7cfe8" stroke="#15394f" strokeWidth="2"/><circle cx="16" cy="15" r="5" fill="#15394f"/></svg>
            <div><span>Endereço de entrega</span><strong>{selectedKanbanOrder.endereco}</strong></div>
          </div>}

          {tableMovement && <div className="space-y-1 text-xs text-koma-secondary">
            {tableMovement.mergedMesaIds.length > 0 && <p>Consumo unido de: {tableMovement.mergedMesaIds.map(id => `Mesa ${id}`).join(', ')}.</p>}
            {tableMovement.transferredFromMesaIds.length > 0 && <p>Consumo transferido de: {tableMovement.transferredFromMesaIds.map(id => `Mesa ${id}`).join(', ')}.</p>}
          </div>}
          {!tableMovement && selectedKanbanOrder.mesaOrigemId && Number(selectedKanbanOrder.mesaOrigemId) !== Number(selectedKanbanOrder.mesaId) && (
            <div className={"bg-emerald-50 dark:bg-emerald-950/20 p-3 rounded-2xl border border-emerald-300 dark:border-emerald-900/40 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between shadow-sm font-sans"}>
              <div>
                <strong className={"text-emerald-800 dark:text-emerald-400 block text-[9px] uppercase tracking-wider font-bold"}>Consumo Mesclado:</strong>
                <span className="leading-relaxed">Este lote possui consumo mesclado da <strong>Mesa {selectedKanbanOrder.mesaOrigemId}</strong> para a <strong>Mesa {selectedKanbanOrder.mesaId}</strong>.</span>
              </div>
            </div>
          )}
          {!tableMovement && selectedKanbanOrder.mesaTransferidaDe && Number(selectedKanbanOrder.mesaTransferidaDe) !== Number(selectedKanbanOrder.mesaId) && (
            <div className={"bg-purple-50 dark:bg-purple-950/20 p-3 rounded-2xl border border-purple-300 dark:border-purple-900/40 text-xs text-purple-800 dark:text-purple-300 flex items-center justify-between shadow-sm font-sans"}>
              <div>
                <strong className={"text-purple-800 dark:text-purple-400 block text-[9px] uppercase tracking-wider font-bold"}>Consumo Transferido:</strong>
                <span className="leading-relaxed">Este lote foi transferido da <strong>Mesa {selectedKanbanOrder.mesaTransferidaDe}</strong> para a <strong>Mesa {selectedKanbanOrder.mesaId}</strong>.</span>
              </div>
            </div>
          )}
          <AdjustableOrderItems key={selectedKanbanOrder.id} canAdjust={canAdjustItems}>
          {(editingItems) => (
          <details className="kd-items-disclosure" open>
            <summary><CashierDetailActionArt kind="items" /><span>Ver {totalUnits} {totalUnits === 1 ? 'item' : 'itens'}</span><span className="kd-items-chevron" aria-hidden="true">⌄</span></summary>
            {selectedKanbanOrder.tableContext && <TableOrderContext context={selectedKanbanOrder.tableContext} />}
            {(Boolean(selectedKanbanOrder.amountPaid) || ['approved', 'pending', 'pending_released'].includes(selectedKanbanOrder.onlinePaymentStatus || '')) && <p className="text-sm text-koma-muted py-2">Resolva a cobrança ou devolva o pagamento no Caixa antes de corrigir os itens.</p>}
            <div className="orders-detail-modal__items">
              {selectedDetailItems.map((item, idx) => {
                const lineTotal = Math.round(
                  item.sourceItems.reduce((sum, s) => sum + Number(s.preco_unit ?? s.preco ?? 0), 0) * 100,
                ) / 100;
                const unitPrice = item.quantidade > 0 ? Math.round((lineTotal / item.quantidade) * 100) / 100 : 0;
                return (
                <div key={item.sourceItems[0]?.id || `${item.nome}-${idx}`} className="orders-detail-modal__item">
                  <span className="orders-detail-modal__quantity">{item.quantidade}×</span>
                  <div className="min-w-0 flex-1">
                    <div className="orders-detail-modal__item-head">
                      <strong>{item.nome}</strong>
                      <div className="orders-detail-modal__item-price">
                        <span className="orders-detail-modal__item-line-total">{formatCurrency(lineTotal)}</span>
                        {item.quantidade > 1 && lineTotal > 0 && (
                          <span className="orders-detail-modal__item-unit-price">{formatCurrency(unitPrice)} un.</span>
                        )}
                        <span className={clsx('orders-detail-modal__item-status', item.status === 'pronto' && 'is-ready')}>
                          {item.status === 'preparando' ? 'Em preparo' : item.status === 'pronto' ? 'Pronto' : item.status}
                        </span>
                      </div>
                    </div>
                    <OrderItemComposition item={item} className="orders-detail-modal__observation" />
                    {item.clienteNome !== 'Consumo Geral' && item.clienteNome.toLowerCase() !== 'balcão' && item.clienteNome !== 'Cliente identificado' && item.clienteNome.toLocaleLowerCase() !== selectedKanbanOrder.identificador?.toLocaleLowerCase() && (
                      <span className="orders-detail-modal__for">Para: {item.clienteNome}</span>
                    )}
                    {editingItems && <div className="kd-item-tools">
                      {saveObservation && item.sourceItems.some(source => source.id && source.status === 'preparando' && !source.pago) && (
                        <details className="orders-detail-modal__edit" onToggle={event => { if (event.currentTarget.open) event.currentTarget.querySelector<HTMLTextAreaElement>('textarea')?.focus(); }}>
                          <summary>{itemCompositionPresentation(item).observation ? 'Editar observação' : 'Adicionar observação'}</summary>
                          {item.sourceItems.filter(source => source.id && source.status === 'preparando' && !source.pago).map(source => (
                            <ItemObservationEditor key={source.id} item={source} save={saveObservation} unit={item.quantidade > 1 ? item.sourceItems.indexOf(source) + 1 : undefined} />
                          ))}
                        </details>
                      )}
                      {removeItem && !itemCorrectionBlocked && item.sourceItems.some(source => source.id && !source.pago) && (
                        <ItemCorrection itemName={item.nome} sources={item.sourceItems} remove={removeItem} />
                      )}
                    </div>}
                  </div>
                </div>
                );
              })}
            </div>
          </details>)}
          </AdjustableOrderItems>
          <div className="kd-account">
            {(ifoodPayment || selectedKanbanOrder.paymentMethod || Number(selectedKanbanOrder.changeFor || 0) > 0 || Number(selectedKanbanOrder.amountPaid || 0) > 0 || ['approved', 'pending', 'pending_released'].includes(selectedKanbanOrder.onlinePaymentStatus || '')) && (() => {
              const paid = Math.max(0, Number(selectedKanbanOrder.amountPaid || 0));
              const due = Math.max(0, selectedKanbanOrder.amountDue ?? (selectedOrderTotal - paid));
              const onlineApproved = ['approved', 'pending', 'pending_released'].includes(selectedKanbanOrder.onlinePaymentStatus || '');
              // Online approval is not proof of a settled balance when the values are missing or disagree.
              const fullyPaid = ifoodPayment !== 'check' && selectedOrderTotal > 0 && paid + 0.01 >= selectedOrderTotal && due <= 0.01;
              const needsVerification = ifoodPayment === 'check' || (onlineApproved && !fullyPaid && paid <= 0);
              if (selectedKanbanOrder.approvalWithoutPayment && !selectedKanbanOrder.partner
                && selectedKanbanOrder.onlinePaymentStatus === 'approved') {
                return <div className="orders-detail-modal__payment kd-payment" aria-label="Pagamento do pedido">
                  <div className="kd-payment__copy"><strong>Conferir pagamento</strong>
                    <span>Aprovação online sem valor pago registrado. Não cobrar novamente.</span>
                  </div>
                </div>;
              }
              if (fullyPaid) {
                const paidByPix = selectedKanbanOrder.confirmedPaymentMethod === 'pix'
                  || (selectedKanbanOrder.onlinePaymentStatus === 'approved' && paymentLabel === 'Pix');
                const receipt = ifoodPrepaid
                  ? 'Pago online no iFood'
                  : paidByPix ? 'Pago no Pix' : selectedKanbanOrder.onlinePaymentStatus === 'approved'
                    ? 'Pagamento online aprovado' : 'Pagamento registrado';
                return <div className="orders-detail-modal__payment is-paid kd-payment kd-payment--paid" aria-label="Pagamento do pedido">
                  <span className="kd-payment__paid-symbol" aria-hidden="true"><Check size={20} strokeWidth={2.5} /></span>
                  <div className="kd-payment__copy">
                    <strong>{ifoodPrepaid || selectedIsDelivery ? 'Não cobrar' : 'Pago'}</strong>
                    <span>{receipt}</span>
                  </div>
                </div>;
              }
              if (needsVerification) {
                return <div className="orders-detail-modal__payment kd-payment" aria-label="Pagamento do pedido">
                  <div className="kd-payment__copy"><strong>Conferir pagamento</strong><span>{selectedKanbanOrder.onlinePaymentStatus === 'approved' ? 'Pagamento online aprovado' : 'Pagamento não confirmado'}</span></div>
                </div>;
              }
              return <div className="orders-detail-modal__payment kd-payment" aria-label="Pagamento do pedido">
                <div className="kd-payment__copy">
                  <span>{selectedIsDelivery ? 'Cobrar na entrega' : 'Pagamento no atendimento'}</span>
                  {selectedIsDelivery && selectedOrderTotal > 0 && <strong>{formatCurrency(due)}</strong>}
                  {!selectedIsDelivery && selectedOrderTotal > 0 && paid > 0 && due > 0.01 && <strong>Restante: {formatCurrency(due)}</strong>}
                  {paid > 0 && due > 0.01 && <span>{onlineApproved ? `Pagamento parcial (${formatCurrency(paid)} pago online)` : `Pagamento parcial (${formatCurrency(paid)} já pago)`}</span>}
                  {selectedKanbanOrder.paymentMethod && <span className={selectedIsDelivery && /^(dinheiro|cartao|cartao_credito|cartao_debito)$/.test(selectedKanbanOrder.paymentMethod) ? 'sr-only' : undefined}>{paymentLabel}</span>}
                  {cash && Number(selectedKanbanOrder.changeFor || 0) > 0 && <p>Troco para {formatCurrency(Number(selectedKanbanOrder.changeFor))}</p>}
                </div>
                {selectedIsDelivery && selectedKanbanOrder.paymentMethod && /^(dinheiro|cartao|cartao_credito|cartao_debito)$/.test(selectedKanbanOrder.paymentMethod) && <CourierPaymentArtwork method={selectedKanbanOrder.paymentMethod === 'dinheiro' ? 'cash' : 'card'} />}
              </div>;
            })()}
            {pixContext && selectedKanbanOrder.onlinePaymentStatus && !ifoodPayment && (
              <OrderPixLink {...pixContext} key={selectedKanbanOrder.id}
                comandaId={String(selectedKanbanOrder.comandaId || selectedKanbanOrder.id)} close={actions.close} />
            )}
            {selectedKanbanOrder.paymentNeedsReview && (
              <p className="text-sm text-koma-muted">
                {selectedKanbanOrder.paymentReviewReason === 'inactive_internal_method'
                  ? 'Forma interna desativada.'
                  : 'Confira o vínculo da forma de pagamento.'}
              </p>
            )}
            <div className="kd-price-breakdown" role="region" aria-label="Composição do total">
              {showSubtotal && <div className="kd-price-breakdown__row">
                <span>Itens ({totalUnits})</span>
                <strong>{formatCurrency(itemsSubtotal)}</strong>
              </div>}
              {(selectedIsDelivery || inferredDeliveryFee > 0) && (
                <div className="kd-price-breakdown__row">
                  <span>Taxa de entrega</span>
                  <strong>{inferredDeliveryFee > 0 ? formatCurrency(inferredDeliveryFee) : 'Grátis'}</strong>
                </div>
              )}
              {discountAmount > 0 && (
                <div className="kd-price-breakdown__row is-discount">
                  <span>Desconto</span>
                  <strong>- {formatCurrency(discountAmount)}</strong>
                </div>
              )}
              {!!selectedKanbanOrder.prepaidPlatformFee && (
                <div className="kd-price-breakdown__row">
                  <span>Taxa de serviço iFood (pré-paga)</span>
                  <strong>{formatCurrency(selectedKanbanOrder.prepaidPlatformFee)}</strong>
                </div>
              )}
              <div className="kd-price-breakdown__row is-total">
                <span>Total do pedido</span>
                <strong>{formatCurrency(selectedOrderTotal)}</strong>
              </div>
            </div>
          </div>
          {selectedIsDelivery && showCourier && selectedKanbanOrder.courierAssignment && (
            <div className="rounded-xl border border-koma-border bg-koma-panel/60 p-3 space-y-2">
              <div className="orders-detail-modal__section-title">
                <span>Entregador</span>
                <strong>{selectedDeliveryStatus === 'transito' ? 'Em rota' : 'Atribuição logística'}</strong>
              </div>
              {selectedCanAssignCourier ? (
                <select
                  aria-label="Entregador do pedido"
                  value={selectedCourierId}
                  disabled={selectedKanbanOrder.courierAssignment.loading}
                  onChange={(event) => selectedKanbanOrder.courierAssignment?.onChange(event.target.value)}
                  className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-card px-3 text-xs font-bold text-koma-foreground outline-none focus:border-emerald-500/60 disabled:opacity-60"
                >
                  <option value="">
                    {selectedKanbanOrder.courierAssignment.loadState === 'error' ? 'Não foi possível carregar entregadores' : selectedKanbanOrder.courierAssignment.loading ? 'Sincronizando entregadores...' : 'Selecionar entregador...'}
                  </option>
                  {selectedKanbanOrder.courierAssignment.options.map((courier) => (
                    <option key={courier.id} value={courier.id}>{courier.nome}</option>
                  ))}
                </select>
              ) : (
                <p className="text-xs font-bold text-koma-secondary">
                  {selectedCourierName || (selectedKanbanOrder.courierAssignment.loadState === 'error' ? 'Não foi possível carregar o entregador' : selectedKanbanOrder.courierAssignment.loading ? 'Carregando entregador…' : 'Entregador não identificado')}
                </p>
              )}
            </div>
          )}
          {customerPhone && (
            <details className="kd-secondary-disclosure">
              <summary><span>Ver telefone</span><ChevronDown size={16} aria-hidden="true" /></summary>
              <div className="orders-detail-modal__customer">
                <span className="orders-detail-modal__phone">{customerPhone}</span>
              </div>
            </details>
          )}
          {deliveryAlreadyFinished && (
            <p className="text-sm text-koma-secondary">Entrega concluída.{Number(selectedKanbanOrder.amountDue || 0) > 0 && ' Registre o pagamento pendente no Caixa.'}</p>
          )}
          {(hasDirectPrint || hasSecondaryActions) && <div className={clsx('kd-order-shortcuts', hasDirectPrint && hasSecondaryActions && 'kd-order-shortcuts--paired')}>
          {hasDirectPrint && <button type="button" className="kd-action kd-action--print kd-order-quick-print"
            onClick={reprintCurrentLaunch || selectedKanbanOrder.firstPrintFailed ? () => actions.reprintProduction() : actions.printFullTable}>
            <CashierDetailActionArt kind="print" />
            {selectedKanbanOrder.firstPrintFailed ? <span>Recuperar via de produção</span> : <span>Reimprimir</span>}
          </button>}
          {hasSecondaryActions && (
            <details className="kd-secondary-disclosure kd-order-options" key={selectedKanbanOrder.id}>
              <summary><Ellipsis size={18} aria-hidden="true" /><span>Mais opções</span><ChevronDown size={16} aria-hidden="true" /></summary>
              <div className="kd-tools">
                {hasDirectPrint && selectedKanbanOrder.mesaId > 0 && <div className="kd-actions-grid" aria-label="Impressão da mesa">
                  {reprintCurrentLaunch && <button type="button" onClick={actions.printFullTable} className="kd-action kd-action--print"><CashierDetailActionArt kind="print" /><span>Reimprimir mesa inteira</span></button>}
                  <button type="button" onClick={actions.printTableValues} className="kd-action kd-action--bill"><CashierDetailActionArt kind="bill" /><span>Conta Total</span></button>
                </div>}
                {hasPrinting === false && selectedKanbanOrder.mesaId > 0 && <DigitalReceiptAction order={{ mesaId: selectedKanbanOrder.mesaId, identificador: selectedKanbanOrder.identificador, itens: selectedKanbanOrder.itens as any, valorPago: selectedKanbanOrder.amountPaid || 0, telefone: selectedKanbanOrder.telefone }} restaurantConfig={restaurantConfig} taxaServicoAtiva={taxaServicoAtiva} serviceTaxRate={serviceTaxRate} onToast={onToast} label="Compartilhar conta" />}
                {selectedKanbanOrder.mesaId > 0 && (selectedKanbanOrder.contextoSalao || salonActions) && <CashierTableDestinations source={selectedKanbanOrder.mesaId} transfer={transfer} actions={actions} />}
                {selectedCanAssociateTable && <CashierTableDestinations association source={0} transfer={transfer} actions={actions} />}
              </div>
              {!deliveryAlreadyFinished && (
                <button type="button" onClick={selectedKanbanOrder.mesaId > 0 ? actions.cancelConsumption : actions.cancelOrder} className="kd-action kd-action--cancel">
                  <CashierDetailActionArt kind="cancel" />
                  <span>{selectedKanbanOrder.contextoSalao ? 'Cancelar toda a mesa e liberar' : selectedKanbanOrder.mesaId > 0 ? 'Cancelar somente este pedido' : 'Cancelar pedido'}</span>
                </button>
              )}
            </details>
          )}
          </div>}
        </div>
        {(salonActions || nextAction || legacyDispatch) && <footer className="orders-detail-modal__footer kd-footer">
          {salonActions && <div className="kd-actions-grid" aria-label="Ações da mesa">
            <button type="button" onClick={salonActions.addConsumption} className="kd-action kd-action--add"><CashierDetailActionArt kind="add" /><span>Adicionar itens</span></button>
            {nextAction?.action !== 'finalize' && <button type="button" onClick={salonActions.receive} disabled={!salonActions.canReceive} className={clsx("kd-action", !nextAction && "kd-action--receive")}><CashierDetailActionArt kind="receive" /><span>Receber</span></button>}
          </div>}
          {nextAction ? <>
            {nextAction.disabled && nextAction.disabledReason && (
              <p id="kd-action-reason" className="text-sm text-koma-secondary">{nextAction.disabledReason}</p>
            )}
            <button type="button" className="orders-detail-modal__primary-action"
              disabled={nextAction.disabled}
              aria-describedby={nextAction.disabled && nextAction.disabledReason ? 'kd-action-reason' : undefined}
              onClick={() => nextAction.run()}>
              <Check size={18} aria-hidden="true" />
              <span>{nextAction.label}</span>
            </button>
          </> : legacyDispatch && (
            <button type="button" className="orders-detail-modal__primary-action"
              disabled={!selectedCourierId || selectedKanbanOrder.courierAssignment?.loading}
              onClick={() => actions.advanceDigitalOrder(selectedCourierId)}>
              <Check size={18} aria-hidden="true" />
              <span>Despachar pedido</span>
            </button>
          )}
        </footer>}
    </KanbanDetailFrame>
  );
}


function AdjustableOrderItems({ canAdjust, children }: { canAdjust: boolean; children: (editing: boolean) => React.ReactNode }) {
  const [editing, setEditing] = React.useState(false);
  return <div className={clsx('kd-items-block', canAdjust && 'kd-items-block--editable')}>
    {canAdjust && <button type="button" className="kd-items-edit-toggle" aria-pressed={editing}
      onClick={event => {
        if (!editing) {
          const list = event.currentTarget.parentElement?.querySelector<HTMLDetailsElement>('details');
          if (list) list.open = true;
        }
        setEditing(!editing);
      }}>Ajustar itens</button>}
    {children(editing)}
  </div>;
}

/** Focus/return behavior stays separate from the stateless order presentation. */
function KanbanDetailFrame({ close, children }: { close: () => void; children: React.ReactNode }) {
  const dialog = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.current?.querySelector<HTMLButtonElement>('[aria-label="Fechar detalhes"]')?.focus();
    return () => {
      document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return <div onClick={event => { if (event.target === event.currentTarget) close(); }}
    className="fixed inset-0 bg-black/60 z-[80] flex items-center justify-center p-2 sm:p-4 cursor-pointer">
    <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="kanban-detail-title"
      className="orders-detail-modal w-full max-w-[38rem] max-h-full rounded-2xl flex flex-col text-left relative motion-safe:animate-scale-in"
      onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
        if (event.key !== 'Tab') return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          'button:not(:disabled),a[href],input:not(:disabled),textarea:not(:disabled),select:not(:disabled),summary,[tabindex="0"]',
        )).filter(control => {
          if (!control.getClientRects().length || getComputedStyle(control).visibility === 'hidden') return false;
          for (let parent = control.parentElement; parent; parent = parent.parentElement) {
            if (parent instanceof HTMLDetailsElement && !parent.open && !parent.querySelector(':scope > summary')?.contains(control)) return false;
          }
          return true;
        });
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>{children}</div>
  </div>;
}

function ItemObservationEditor({ item, save, unit }: { item: KanbanDetailSourceItem; unit?: number; save: (id: string, observation: string) => Promise<void> }) {
  const [value, setValue] = React.useState(itemCompositionPresentation(item).observation);
  const [saving, setSaving] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const closeEditor = (element: HTMLElement) => {
    const details = element.closest('details');
    if (details) { details.open = false; details.querySelector('summary')?.focus(); }
  };
  return <div className="rounded-xl border border-koma-border p-3 space-y-2">
    <label className="block text-xs text-koma-foreground">Observação — {item.nome || item.produto?.nome || 'Item'}{unit ? ` · Unidade ${unit}` : ''}
      <textarea value={value} maxLength={1000} disabled={saving} onChange={event => { setValue(event.target.value); setMessage(''); }} className="mt-2 block w-full rounded-lg border border-koma-border bg-koma-card p-2" />
    </label>
    <button type="button" disabled={saving || value === itemCompositionPresentation(item).observation} onClick={async () => {
      setSaving(true); setMessage('');
      try { await save(String(item.id), value); setMessage('Observação salva.'); }
      catch (error) { setMessage(error instanceof Error ? error.message : 'Não foi possível salvar.'); }
      finally { setSaving(false); }
    }} className="text-xs font-bold text-emerald-500 disabled:opacity-50">{saving ? 'Salvando…' : 'Salvar observação'}</button>
    <button type="button" disabled={saving} onClick={event => closeEditor(event.currentTarget)} className="orders-detail-modal__observation-close">Fechar edição</button>
    {message && <p role="status" className="text-xs">{message}</p>}
  </div>;
}

/** Unit identities stay explicit even when the presentation groups identical products. */
function ItemCorrection({ itemName, sources, remove }: {
  itemName: string; sources: readonly KanbanDetailSourceItem[]; remove: (id: string) => Promise<void>;
}) {
  const [target, setTarget] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const pending = React.useRef(false);
  const candidates = sources.filter(source => source.id && !source.pago);
  const confirm = async () => {
    if (!target || pending.current) return;
    pending.current = true;
    setBusy(true); setError('');
    try { await remove(target); setTarget(''); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Não foi possível retirar o item.'); }
    finally { pending.current = false; setBusy(false); }
  };
  return <div className="cash-item-correction">
    {!target ? <button type="button" className="cash-item-correction__open" onClick={() => setTarget(String(candidates[0]?.id || ''))}>
      <Trash2 size={14} aria-hidden="true" /> Retirar item
    </button> : <div className="cash-item-correction__confirm">
      <strong>Retirar {sources.length > 1 ? 'uma unidade de ' : ''}{itemName}?</strong>
      {sources.length > 1 && <label>Unidade<select aria-label={`Unidade a retirar — ${itemName}`} value={target} disabled={busy} onChange={event => setTarget(event.target.value)}>
        {candidates.map(source => <option key={source.id} value={source.id}>Unidade {sources.indexOf(source) + 1}</option>)}
      </select></label>}
      <p>O item será cancelado no pedido. Itens pagos exigem devolução antes da correção.</p>
      {error && <p role="alert">{error}</p>}
      <div><button type="button" disabled={busy} onClick={() => { setTarget(''); setError(''); }}>Manter item</button>
      <button type="button" disabled={busy} onClick={() => void confirm()}>{busy ? 'Retirando…' : 'Confirmar retirada'}</button></div>
    </div>}
  </div>;
}
