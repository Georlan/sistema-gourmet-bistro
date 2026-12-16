import { userMessage } from '../../shared/useActionDialog';
import React, { useEffect, useMemo, useState } from 'react';
import { isCashierTableOrder as isTableCheckoutOrder, requiresExplicitFulfillmentConfirmation } from '../../../domain/cashierOrderProjection';
import type { Order, OrderItem } from '../../../types';
import { splitPlanStatus, toCents, type SplitPaymentPart } from './splitPaymentPlan';
import { operationalFetch } from '../../../utils/operationalRequest';
import { createSecureIdempotencyKey } from '../../../utils/secureIdempotency';
import type { CaixaPanelProps, CashierNotice, LoyaltyCustomer } from '../cashierContracts';
import type {
  CashierTableCard,
  DeliveryOrderView,
  PendingCashPayment,
  SmartPosCardState,
} from '../orders/cashierWorkspaceTypes';
import {
  buildWhatsAppOrderReceipt,
  shareDigitalReceipt,
  type RestaurantReceiptInfo,
} from '../digital-receipt/digitalReceipt';

type Props = Pick<
  CaixaPanelProps,
  | 'orders'
  | 'apiBaseUrl'
  | 'authHeaders'
  | 'onRefreshOrders'
  | 'onRefreshTables'
  | 'onRemovePendingPaymentOptimistic'
  | 'onRefreshPagamentosPendentes'
> & {
  showToast: CashierNotice;
  loyaltyUsers: LoyaltyCustomer[];
  taxaServicoAtiva: boolean;
  serviceTaxRate: number;
  settingsLoadState: 'loading' | 'loaded' | 'error';
  isLoading: boolean;
  setErrorMsg: (value: string) => void;
  getSmartPosCardState: (order: Order) => SmartPosCardState | null;
  setSmartPosRecoveryError: (value: string) => void;
  fetchTurno: () => Promise<void>;
  closeDigitalOrder: (id: string) => Promise<boolean>;
};

const getDigitalPayableTotal = (order: Order): number => {
  const fallbackSubtotal = order.itens
    .filter((item) => (item.status as string) !== 'cancelado')
    .reduce((sum, item) => sum + Number(item.preco || 0), 0);
  const canonicalPayableTotal = Number(order.payableTotal);
  return Math.max(
    0,
    Number.isFinite(canonicalPayableTotal)
      ? canonicalPayableTotal
      : fallbackSubtotal + Number(order.deliveryTax || 0) - Number(order.discountTotal || 0),
  );
};

export function shouldAutoCloseDigitalOrderAfterPayment(
  order: Order,
  selectedItemIds: readonly string[],
  paymentAmount: number,
  waitForFulfillmentConfirmation = false,
): boolean {
  if (waitForFulfillmentConfirmation || isTableCheckoutOrder(order)) return false;

  const balance = Math.max(0, getDigitalPayableTotal(order) - Number(order.valorPago || 0));
  if (balance <= 0 || paymentAmount + 0.01 < balance) return false;

  if (selectedItemIds.length === 0) return true;

  const activeUnpaidItemIds = order.itens
    .filter((item) => !item.pago && (item.status as string) !== 'cancelado')
    .map((item) => item.id);
  return (
    activeUnpaidItemIds.length > 0 &&
    activeUnpaidItemIds.every((itemId) => selectedItemIds.includes(itemId))
  );
}

/** Prefill is a hint for the unpaid balance, never proof of settlement. */
export function tableCheckoutPixHint(tableOrders: readonly Pick<Order, 'itens' | 'valorPago' | 'paymentMethod'>[]): 'pix' | '' {
  const openOrders = tableOrders.filter(order => {
    const active = order.itens.filter(item => (item.status as string) !== 'cancelado');
    return active.some(item => !item.pago && toCents(Number(item.preco)) > 0)
      && active.reduce((sum, item) => sum + toCents(Number(item.preco)), 0) > toCents(Number(order.valorPago || 0));
  });
  return openOrders.length > 0
    && openOrders.every(order => String(order.paymentMethod || '').trim().toLowerCase() === 'pix') ? 'pix' : '';
}

/** Owns checkout state, effects and actions; composition supplies only cross-feature dependencies. */
export function useCheckoutController({
  orders,
  apiBaseUrl,
  authHeaders,
  onRefreshOrders,
  onRefreshTables,
  onRemovePendingPaymentOptimistic,
  onRefreshPagamentosPendentes,
  showToast,
  loyaltyUsers,
  taxaServicoAtiva,
  serviceTaxRate,
  settingsLoadState,
  isLoading,
  setErrorMsg,
  getSmartPosCardState,
  setSmartPosRecoveryError,
  fetchTurno,
  closeDigitalOrder,
}: Props) {
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);

  const isProcessingPaymentRef = React.useRef(false);
  // Synchronous guard against double-click
  const [idempotencyKey, setIdempotencyKey] = useState('');

  const ensureCashSettingsReady = () => {
    if (settingsLoadState === 'loaded') return true;
    showToast(
      settingsLoadState === 'error'
        ? 'Não foi possível confirmar as configurações do caixa. Tente sincronizar novamente antes de receber uma mesa.'
        : 'Sincronizando as configurações do caixa. Aguarde antes de receber uma mesa.',
      settingsLoadState === 'error' ? 'error' : 'info',
    );
    return false;
  };

  const buildTableCheckoutOrder = (tableComandas: Order[]): Order | null => {
    if (tableComandas.length === 0) return null;

    const primaryComanda = tableComandas[0];
    const combinedItems = tableComandas.flatMap((comanda) => {
      const arr = Array.isArray(comanda?.itens) ? comanda.itens : Array.isArray(comanda?.items) ? comanda.items : [];
      return arr.map((item: any) => ({
        id: item.id,
        produtoId: item.produto_id || item.produtoId,
        nome: item.nome || `Item ${item.produto_id || item.produtoId}`,
        preco: item.preco_unit || item.preco,
        observacao: item.observacao || '',
        clienteNome: item.cliente_nome || item.clienteNome || 'Consumo Geral',
        status: item.status,
        pago: item.pago,
        comandaId: comanda.id,
      }));
    });

    return {
      ...primaryComanda,
      valorPago: tableComandas.reduce((sum, comanda) => sum + Number(comanda.valorPago || 0), 0),
      itens: combinedItems,
      comandaIds: tableComandas.map((comanda) => comanda.id),
    } as Order;
  };

  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);

  const [showCheckoutModal, setShowCheckoutModal] = useState(false);

  const identifiedCustomer = useMemo(() => {
    if (!selectedOrder) return null;

    const directPhone = (
      selectedOrder.clientePhone ||
      (selectedOrder as any).delivery_telefone ||
      (selectedOrder as any).telefone ||
      (selectedOrder as any).cliente?.telefone ||
      ''
    ).trim();

    const directClientId = selectedOrder.clienteId || (selectedOrder as any).cliente_id;
    if (directClientId) {
      const user = loyaltyUsers.find((u) => String(u.id) === String(directClientId));
      if (user) {
        return {
          id: user.id,
          nome: user.cliente || user.nome || selectedOrder.identificador || 'Cliente',
          telefone: user.telefone || directPhone || '',
          saldoCashback: Number(user.saldoCashback ?? user.saldo_cashback ?? 0),
          pontos: Number(user.pontos ?? user.saldo_pontos ?? 0),
        };
      }
    }

    if (directPhone) {
      const cleanPhone = directPhone.replace(/\D/g, '');
      const user = loyaltyUsers.find((u) => (u.telefone || '').replace(/\D/g, '') === cleanPhone);
      if (user) {
        return {
          id: user.id,
          nome: user.cliente || user.nome || selectedOrder.identificador || 'Cliente',
          telefone: user.telefone,
          saldoCashback: Number(user.saldoCashback ?? user.saldo_cashback ?? 0),
          pontos: Number(user.pontos ?? user.saldo_pontos ?? 0),
        };
      }
      return {
        id: null,
        nome: selectedOrder.identificador || 'Cliente',
        telefone: directPhone,
        saldoCashback: 0,
        pontos: 0,
      };
    }

    const nameToMatch = (selectedOrder.identificador || '').trim().toLowerCase();
    if (nameToMatch && nameToMatch !== 'consumo geral') {
      const user = loyaltyUsers.find(
        (u) =>
          (u.cliente || '').trim().toLowerCase() === nameToMatch || (u.nome || '').trim().toLowerCase() === nameToMatch
      );
      if (user && user.telefone) {
        return {
          id: user.id,
          nome: user.cliente || user.nome,
          telefone: user.telefone,
          saldoCashback: Number(user.saldoCashback ?? user.saldo_cashback ?? 0),
          pontos: Number(user.pontos ?? user.saldo_pontos ?? 0),
        };
      }
    }

    for (const item of selectedOrder.itens || []) {
      const itName = (item.clienteNome || '').trim().toLowerCase();
      if (itName && itName !== 'consumo geral') {
        const user = loyaltyUsers.find(
          (u) => (u.cliente || '').trim().toLowerCase() === itName || (u.nome || '').trim().toLowerCase() === itName
        );
        if (user && user.telefone) {
          return {
            id: user.id,
            nome: user.cliente || user.nome,
            telefone: user.telefone,
            saldoCashback: Number(user.saldoCashback ?? user.saldo_cashback ?? 0),
            pontos: Number(user.pontos ?? user.saldo_pontos ?? 0),
          };
        }
      }
    }

    return null;
  }, [selectedOrder, loyaltyUsers]);

  const [checkoutServiceTax, setCheckoutServiceTax] = useState(true);

  const [splitPeople, setSplitPeople] = useState('1');

  const [paymentMetodo, setPaymentMetodo] = useState<
    '' | 'dinheiro' | 'pix' | 'cartao' | 'cartao_debito' | 'cartao_credito'
  >('');

  const [paymentValor, setPaymentValor] = useState<number | ''>('');
  const [mixedPayment, setMixedPayment] = useState(false);
  const [splitParts, setSplitParts] = useState<SplitPaymentPart[]>([]);
  const splitIdRef = React.useRef(0);
  const [splitPartLocked, setSplitPartLocked] = useState(false);

  const createSplitPart = (): SplitPaymentPart => ({
    id: ++splitIdRef.current,
    metodo: '',
    valor: '',
  });

  const beginSplitPlan = () => {
    if (isProcessingPaymentRef.current || awaitingMixedPayment || paymentVerificationRequired) return;
    setSplitParts([createSplitPart(), createSplitPart()]);
    setPaymentMetodo('');
    setPaymentValor('');
  };
  const clearSplitPlan = () => {
    if (splitPartLocked || awaitingMixedPayment || isProcessingPaymentRef.current) return;
    setSplitParts([]);
    setPaymentMetodo('');
    setPaymentValor('');
  };
  const addSplitPart = () => {
    if (splitPartLocked || awaitingMixedPayment || isProcessingPaymentRef.current) return;
    setSplitParts(current => [...current, createSplitPart()]);
  };
  const updateSplitPart = (id: number, patch: Partial<Pick<SplitPaymentPart, 'metodo' | 'valor'>>) => {
    if (splitPartLocked || awaitingMixedPayment || isProcessingPaymentRef.current) return;
    setSplitParts(current => current.map(part => part.id === id ? { ...part, ...patch } : part));
  };
  const removeSplitPart = (id: number) => {
    if (splitPartLocked || awaitingMixedPayment || isProcessingPaymentRef.current) return;
    setSplitParts(current => current.length > 2 ? current.filter(part => part.id !== id) : current);
  };
  // A successful partial payment must be reflected by the backend snapshot
  // before another charge can be sent. Never manufacture paid balances locally.
  const [awaitingMixedPayment, setAwaitingMixedPayment] = useState<{
    orderId: string;
    mesaId: number | null;
    minimumPaid: number;
  } | null>(null);
  const [paymentVerificationRequired, setPaymentVerificationRequired] = useState(false);

  const toggleMixedPayment = (enabled: boolean) => {
    if (isProcessingPaymentRef.current || splitPartLocked || awaitingMixedPayment || paymentVerificationRequired) return;
    setMixedPayment(enabled);
    setSplitParts([]);
    setSplitPartLocked(false);
    setPaymentMetodo('');
    setSelectedItemIds([]);
    setSplitPeople('1');
    setPaymentValor(enabled ? '' : selectedOrder ? getCheckoutBalance(selectedOrder) : '');
    setErrorMsg('');
  };

  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);

  const [paymentCPF, setPaymentCPF] = useState('');
  const [selectionConflictTarget, setSelectionConflictTarget] = useState<{
    orderId: string;
    mesaId: number | null;
  } | null>(null);

  useEffect(() => {
    if (!selectionConflictTarget) return;

    const refreshedOrder =
      selectionConflictTarget.mesaId && selectionConflictTarget.mesaId > 0
        ? buildTableCheckoutOrder(
            orders.filter(
              (order) =>
                Number(order.mesaId) === Number(selectionConflictTarget.mesaId) &&
                isTableCheckoutOrder(order)
            )
          )
        : orders.find((order) => order.id === selectionConflictTarget.orderId) || null;

    setSelectedItemIds([]);
    setPaymentValor('');
    setPaymentMetodo('');
    setIdempotencyKey('');

    if (refreshedOrder) {
      setSelectedOrder(refreshedOrder);
    } else {
      setSelectedOrder(null);
      setShowCheckoutModal(false);
    }
    setSelectionConflictTarget(null);
  }, [orders, selectionConflictTarget]);

  // The canonical refreshed order, not a local +amount, unlocks the next part.
  useEffect(() => {
    if (!awaitingMixedPayment || !showCheckoutModal) return;
    const refreshedOrder = awaitingMixedPayment.mesaId
      ? buildTableCheckoutOrder(
          orders.filter((order) =>
            Number(order.mesaId) === awaitingMixedPayment.mesaId && isTableCheckoutOrder(order)
          )
        )
      : orders.find((order) => order.id === awaitingMixedPayment.orderId) || null;
    if (
      !refreshedOrder ||
      Number(refreshedOrder.valorPago || 0) + 0.01 < awaitingMixedPayment.minimumPaid
    ) return;
    const authoritativeBalance = getCheckoutBalance(refreshedOrder);
    setSelectedOrder(refreshedOrder);
    // Advance exactly one planned tender after the canonical paid balance
    // includes it. Never create a new Pagamento from an optimistic sum.
    const nextParts = splitParts.length ? splitParts.slice(1) : [];
    setSplitParts(nextParts);
    setSplitPartLocked(false);
    if (nextParts.length) {
      setPaymentMetodo(nextParts[0].metodo);
      setPaymentValor(nextParts[0].valor);
      if (!splitPlanStatus(nextParts, authoritativeBalance).valid) {
        setErrorMsg('O saldo da mesa mudou. Revise os valores da divisão antes de continuar.');
      }
    } else {
      setPaymentMetodo('');
      setPaymentValor(authoritativeBalance > 0.01 ? authoritativeBalance : '');
    }
    setAwaitingMixedPayment(null);
    if (authoritativeBalance <= 0.01) {
      setSelectedOrder(null);
      setShowCheckoutModal(false);
    }
  }, [orders, awaitingMixedPayment, showCheckoutModal]);

  const refreshAfterItemSelectionConflict = async () => {
    const target = {
      orderId: selectedOrder?.id || '',
      mesaId: selectedOrder?.mesaId ? Number(selectedOrder.mesaId) : null,
    };
    await onRefreshOrders();
    setSelectionConflictTarget(target);
    const message =
      'A conta mudou enquanto você recebia. Um ou mais itens selecionados já foram pagos, cancelados ou alterados. ' +
      'Atualizamos a conta; revise a seleção e confirme novamente.';
    showToast(message, 'info');
    return message;
  };

  const selectPaymentMetodo = (
    metodo: '' | 'dinheiro' | 'pix' | 'cartao' | 'cartao_debito' | 'cartao_credito'
  ) => {
    setPaymentMetodo(metodo);
    if (metodo) {
      setErrorMsg('');
    }
  };

  useEffect(() => {
    setIdempotencyKey('');
    if (splitParts.length > 0 || (selectedOrder && isTableCheckoutOrder(selectedOrder))) return;
    const method = selectedOrder?.paymentMethod;
    if (method === 'pix' || method === 'dinheiro' || method === 'cartao_credito' || method === 'cartao_debito') {
      setPaymentMetodo(method);
    } else {
      setPaymentMetodo('');
    }
  }, [selectedOrder]);

  useEffect(() => {
    if (!showCheckoutModal || !splitParts.length || awaitingMixedPayment) return;
    setPaymentMetodo(splitParts[0].metodo);
    setPaymentValor(splitParts[0].valor);
  }, [splitParts, awaitingMixedPayment, showCheckoutModal, selectedOrder]);

  useEffect(() => {
    if (showCheckoutModal && selectedOrder) {
      if (!mixedPayment && (!paymentValor || Number(paymentValor || 0) <= 0)) {
        const balance = isTableCheckoutOrder(selectedOrder)
          ? selectedItemIds.length > 0
            ? getSelectedItemsTotal(selectedOrder, selectedItemIds)
            : 0
          : getCheckoutBalance(selectedOrder);
        if (balance > 0) {
          setPaymentValor(balance);
        }
      }
    } else if (!showCheckoutModal) {
      setMixedPayment(false);
      setSplitParts([]);
      setSplitPartLocked(false);
      setAwaitingMixedPayment(null);
      setPaymentVerificationRequired(false);
      setPaymentValor('');
      setPaymentMetodo('');
    }
  }, [showCheckoutModal, selectedOrder, selectedItemIds, mixedPayment]);

  const tableProofScope = React.useRef({ apiBaseUrl, authorization: authHeaders.Authorization });
  tableProofScope.current = { apiBaseUrl, authorization: authHeaders.Authorization };
  // Keep operator intent across canonical order refreshes during split payment.
  const receiveOnlyOrderId = React.useRef<string | null>(null);

  const handleProcessPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrder || isProcessingPaymentRef.current || awaitingMixedPayment || paymentVerificationRequired) return;
    if (isTableCheckoutOrder(selectedOrder) && !ensureCashSettingsReady()) return;
    setErrorMsg('');
    if (!paymentMetodo) {
      setErrorMsg('Escolha a forma de pagamento antes de receber.');
      return;
    }
    const smartPosState = getSmartPosCardState(selectedOrder);
    if (smartPosState?.blocksPayment) {
      setSmartPosRecoveryError('Revise a operação da maquininha antes de lançar outra baixa para esta mesa.');
      return;
    }
    isProcessingPaymentRef.current = true;
    setIsProcessingPayment(true);

    try {
      let valorPagamento = Number(paymentValor || 0);
      const balanceBeforePayment = getCheckoutBalance(selectedOrder);
      if (mixedPayment && splitParts.length && (
        !splitPlanStatus(splitParts, balanceBeforePayment).valid ||
        splitParts[0].metodo !== paymentMetodo ||
        toCents(Number(splitParts[0].valor)) !== toCents(Number(valorPagamento))
      )) {
        throw new Error('Revise a divisão: informe a forma e o valor de cada parte até fechar o saldo da mesa.');
      }
      if (mixedPayment && (!Number.isFinite(valorPagamento) || valorPagamento <= 0 || valorPagamento > balanceBeforePayment)) {
        throw new Error('Informe o valor desta parte, maior que zero e até o saldo restante.');
      }
      let confirmedAmount = 0;
      let confirmedApproved = true;
      if (!Number.isFinite(valorPagamento) || valorPagamento <= 0) {
        const autoBalance = getCheckoutBalance(selectedOrder);
        if (autoBalance > 0) {
          valorPagamento = autoBalance;
        } else {
          throw new Error('Informe um valor de pagamento maior que zero.');
        }
      }

      const comandaIds: string[] = (selectedOrder as any).comandaIds || [selectedOrder.id];
      const isMesaPayment = isTableCheckoutOrder(selectedOrder);
      let tablePaymentApproved = false;
      let tablePaymentValue = 0;
      const shouldCloseDigitalOrder = shouldAutoCloseDigitalOrderAfterPayment(
        selectedOrder,
        selectedItemIds,
        valorPagamento,
        receiveOnlyOrderId.current === selectedOrder.id && selectedOrder.deliveryStatus !== 'finalizado',
      );
      const effectiveIdempotencyKey = idempotencyKey || createSecureIdempotencyKey('idem');
      if (!idempotencyKey) setIdempotencyKey(effectiveIdempotencyKey);
      if (mixedPayment && splitParts.length) setSplitPartLocked(true);

      if (selectedItemIds.length > 0) {
        const totalSelecionado = getSelectedItemsTotal(selectedOrder, selectedItemIds);
        if (Math.abs(valorPagamento - totalSelecionado) > 0.01) {
          throw new Error(
            'Para pagar itens marcados, use o valor total da seleção. ' + 'Limpe a seleção para lançar um valor livre.'
          );
        }
      }

      const effectiveClienteId = identifiedCustomer?.id || selectedOrder.clienteId || null;
      const effectiveCpfOrPhone = (identifiedCustomer?.telefone || paymentCPF).replace(/\D/g, '') || null;
      const effectiveClienteNome = identifiedCustomer?.nome || selectedOrder.identificador || null;

      if (isMesaPayment) {
        const res = await operationalFetch(`${apiBaseUrl}/caixa/mesas/${selectedOrder.mesaId}/pagar`, {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            valor: valorPagamento,
            metodo: paymentMetodo,
            incluir_taxa_servico: taxaServicoAtiva && checkoutServiceTax,
            item_ids: selectedItemIds.length > 0 ? selectedItemIds : null,
            idempotency_key: effectiveIdempotencyKey,
            cliente_id: effectiveClienteId,
            cpf_cliente: effectiveCpfOrPhone,
            nome_cliente: effectiveClienteNome,
          }),
        });
        if (!res.ok) {
          const errData = await res.json();
          if (
            res.status === 409 &&
            selectedItemIds.length > 0 &&
            String(errData.detail || '').startsWith('A conta mudou enquanto você recebia.')
          ) {
            throw new Error(await refreshAfterItemSelectionConflict());
          }
          throw new Error(errData.detail || 'Erro ao registrar pagamento da mesa');
        }
        const payment = mixedPayment ? await res.json() : await res.json().catch(() => null);
        tablePaymentValue = Number(payment?.valor || 0);
        tablePaymentApproved = payment?.status === 'aprovado' && Number.isFinite(tablePaymentValue) && tablePaymentValue > 0;
        if (mixedPayment) {
          confirmedAmount = Number(payment.valor);
          confirmedApproved = payment.status === 'aprovado';
        }
      } else if (selectedItemIds.length > 0) {
        const itemsByComanda: Record<string, { itemIds: string[]; subtotal: number }> = {};
        selectedItemIds.forEach((itemId) => {
          const itemObj = selectedOrder.itens.find((i) => i.id === itemId);
          if (itemObj) {
            const cid = itemObj.comandaId || selectedOrder.id;
            if (!itemsByComanda[cid]) {
              itemsByComanda[cid] = { itemIds: [], subtotal: 0 };
            }
            itemsByComanda[cid].itemIds.push(itemId);
            itemsByComanda[cid].subtotal += itemObj.preco;
          }
        });

        const comandaEntries = Object.entries(itemsByComanda);
        let idx = 0;
        const totalSubtotal = Object.values(itemsByComanda).reduce((sum, d) => sum + d.subtotal, 0);
        const originalVal = Number(paymentValor || 0);

        for (const [cid, data] of comandaEntries) {
          const isLast = idx === comandaEntries.length - 1;
          const ratio = data.subtotal / totalSubtotal;
          const valToPay = isLast
            ? originalVal -
              comandaEntries
                .slice(0, idx)
                .reduce((sum, entry) => sum + (entry[1].subtotal / totalSubtotal) * originalVal, 0)
            : originalVal * ratio;

          const res = await operationalFetch(`${apiBaseUrl}/caixa/comandas/${cid}/pagar`, {
            method: 'POST',
            headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              valor: parseFloat(valToPay.toFixed(2)),
              metodo: paymentMetodo,
              item_ids: data.itemIds,
              idempotency_key: `${effectiveIdempotencyKey}-${cid}`,
              cliente_id: effectiveClienteId,
              cpf_cliente: effectiveCpfOrPhone,
              nome_cliente: effectiveClienteNome,
            }),
          });
          if (!res.ok) {
            const errData = await res.json();
            if (
              res.status === 409 &&
              String(errData.detail || '').startsWith('A conta mudou enquanto você recebia.')
            ) {
              throw new Error(await refreshAfterItemSelectionConflict());
            }
            throw new Error(errData.detail || `Erro ao pagar itens da comanda ${cid}`);
          }
          idx++;
        }
      } else {
        let remainingVal = Number(paymentValor || 0);

        for (const cid of comandaIds) {
          if (remainingVal <= 0.01) break;

          const comUnpaidItems = selectedOrder.itens.filter(
            (i) => i.comandaId === cid && !i.pago && i.status !== ('cancelado' as any)
          );
          if (comUnpaidItems.length === 0 && isMesaPayment) continue;

          const comSubtotal = comUnpaidItems.reduce((sum, item) => sum + item.preco, 0);
          const comTaxa = isMesaPayment && taxaServicoAtiva && checkoutServiceTax
            ? comSubtotal * (serviceTaxRate / 100)
            : 0;
          const comTotal = isMesaPayment
            ? comSubtotal + comTaxa
            : getCheckoutBalance(selectedOrder);

          const valToPay = Math.min(remainingVal, comTotal);

          const res = await operationalFetch(`${apiBaseUrl}/caixa/comandas/${cid}/pagar`, {
            method: 'POST',
            headers: { ...authHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              valor: parseFloat(valToPay.toFixed(2)),
              metodo: paymentMetodo,
              item_ids: null,
              idempotency_key: `${effectiveIdempotencyKey}-${cid}`,
              cliente_id: effectiveClienteId,
              cpf_cliente: effectiveCpfOrPhone,
              nome_cliente: effectiveClienteNome,
            }),
          });
          if (!res.ok) {
            const errData = await res.json();
            throw new Error(errData.detail || `Erro ao registrar pagamento na comanda ${cid}`);
          }
          if (mixedPayment) {
            const payment = await res.json();
            confirmedAmount += Number(payment.valor);
            confirmedApproved = confirmedApproved && payment.status === 'aprovado';
          }
          remainingVal -= valToPay;
        }
      }

      if (mixedPayment) {
        // A 2xx response may still carry a non-approved/pending payment.
        // Never close the checkout or enable a second part without certainty.
        if (
          !confirmedApproved ||
          !Number.isFinite(confirmedAmount) ||
          confirmedAmount <= 0 ||
          Math.abs(confirmedAmount - valorPagamento) > 0.01
        ) {
          setPaymentVerificationRequired(true);
          await onRefreshOrders();
          throw new Error(
            'Pagamento ainda não confirmado. Confira a situação no Caixa antes de tentar cobrar novamente.'
          );
        }
        const remainingBalance = Math.round((balanceBeforePayment - confirmedAmount) * 100) / 100;
        if (remainingBalance > 0.01) {
          setAwaitingMixedPayment({
            orderId: selectedOrder.id,
            mesaId: isMesaPayment ? Number(selectedOrder.mesaId) : null,
            minimumPaid: Number(selectedOrder.valorPago || 0) + confirmedAmount,
          });
          setPaymentValor('');
          setPaymentMetodo('');
          setSelectedItemIds([]);
          setIdempotencyKey('');
          showToast('Parte registrada. Sincronizando saldo com o Caixa antes da próxima forma.', 'success');
          await Promise.all([onRefreshOrders(), fetchTurno()]);
          return;
        }
      }

      if (receiveOnlyOrderId.current === selectedOrder.id && selectedOrder.deliveryStatus !== 'finalizado') {
        // Refresh the digital read model even when the realtime bridge is unavailable.
        window.dispatchEvent(new CustomEvent('koma_orders_updated', { detail: { resources: ['digital'] } }));
      }
      if (shouldCloseDigitalOrder) {
        const closed = await closeDigitalOrder(selectedOrder.id);
        if (!closed) {
          showToast(
            'Pagamento recebido, mas o pedido não fechou automaticamente. Finalize o card sem lançar outro pagamento.',
            'error'
          );
        }
      }

      setPaymentValor('');
      setPaymentCPF('');
      setSelectedItemIds([]);
      setPaymentMetodo('');
      setIdempotencyKey('');

      setSelectedOrder(null);
      setShowCheckoutModal(false);
      const [openOrders] = await Promise.all([onRefreshOrders(), fetchTurno()]);
      if (isMesaPayment && tablePaymentApproved) {
        const tableId = Number(selectedOrder.mesaId);
        const tableLabel = String(tableId).padStart(2, '0');
        const sameTableScope = () => tableProofScope.current.apiBaseUrl === apiBaseUrl
          && tableProofScope.current.authorization === authHeaders.Authorization;
        if (!sameTableScope()) return;
        let tableCheckoutClosed = Array.isArray(openOrders) && !openOrders.some(
          (order) => Number(order.mesaId) === tableId,
        );
        let closedFromTableRead = false;
        if (!tableCheckoutClosed && toCents(tablePaymentValue) >= toCents(balanceBeforePayment)) {
          // The full read is coalesced on websocket bursts; confirm locally with one bounded read of this table.
          try {
            const proof = await operationalFetch(
              `${apiBaseUrl}/comandas/detalhes/todos?mesa_id=${tableId}&fechada=false`,
              { headers: authHeaders, cache: 'no-store' },
              2500,
            );
            if (proof.ok) {
              const rows: unknown = await proof.json();
              closedFromTableRead = Array.isArray(rows) && rows.length === 0;
              tableCheckoutClosed = closedFromTableRead;
            }
          } catch {
            // The payment is confirmed; a failed verification is not proof of table closure.
          }
        }
        if (!sameTableScope()) return;
        showToast(
          tableCheckoutClosed ? `Mesa ${tableLabel} fechada.` : `Recebimento registrado na Mesa ${tableLabel}.`,
          'success',
          'table',
        );
        if (tableCheckoutClosed) {
          // Salão also reads table occupancy; update it when there is no realtime event.
          await Promise.allSettled([onRefreshTables?.(), closedFromTableRead ? onRefreshOrders() : undefined]);
        }
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Erro de conexão ao servidor.');
    } finally {
      isProcessingPaymentRef.current = false;
      setIsProcessingPayment(false);
    }
  };

  const isItemReadyForCheckout = (item: OrderItem, order?: Order | null) => {
    if (item.status === 'pronto' || item.status === 'entregue') return true;
    const currentOrder = order || selectedOrder;
    if (
      currentOrder &&
      !isTableCheckoutOrder(currentOrder) &&
      ['pronto', 'transito', 'saiu_para_entrega'].includes(
        String(currentOrder.deliveryStatus || currentOrder.status || '')
      )
    ) {
      return (item.status as string) !== 'cancelado';
    }
    return false;
  };

  const getCheckoutTotals = (order: Order, includeServiceTax = checkoutServiceTax) => {
    const tableOrder = isTableCheckoutOrder(order);
    const chargeableItems = tableOrder
      ? order.itens.filter((i) => (i.status as string) !== 'cancelado')
      : order.itens.filter((i) => !i.pago && (i.status as string) !== 'cancelado');
    const subtotal = chargeableItems.reduce((sum, item) => sum + item.preco, 0);
    const taxa = tableOrder && taxaServicoAtiva && includeServiceTax
      ? subtotal * (serviceTaxRate / 100)
      : 0;
    const deliveryFee = tableOrder ? 0 : Number(order.deliveryTax || 0);
    const discounts = tableOrder ? 0 : Number(order.discountTotal || 0);
    const total = tableOrder
      ? subtotal + taxa
      : getDigitalPayableTotal(order);
    return { subtotal, taxa, deliveryFee, discounts, total, chargeableItems };
  };

  const getCheckoutBalance = (order: Order, includeServiceTax = checkoutServiceTax) => {
    const { total } = getCheckoutTotals(order, includeServiceTax);
    return Math.max(0, total - Number(order.valorPago || 0));
  };

  const getSelectedItemsTotal = (order: Order, itemIds: string[], includeServiceTax = checkoutServiceTax) => {
    const selectedItems = order.itens.filter(
      (item) =>
        itemIds.includes(item.id) &&
        !item.pago &&
        (item.status as string) !== 'cancelado' &&
        isItemReadyForCheckout(item)
    );
    const subtotal = selectedItems.reduce((sum, item) => sum + item.preco, 0);
    const taxa = taxaServicoAtiva && includeServiceTax ? subtotal * (serviceTaxRate / 100) : 0;
    const selectedTotal = subtotal + taxa;

    // Pagamento por itens é estrito: o valor exibido e enviado corresponde
    // exatamente aos itens confirmados. Saldo monetário parcial não transforma
    // silenciosamente a seleção em "pagar o restante".
    return selectedTotal;
  };

  const handleOpenTablePayment = async (order: CashierTableCard['order'], fullBalance = false) => {
    if (isLoading || !ensureCashSettingsReady()) return;

    const tableComandas = orders.filter((o) => Number(o.mesaId) === Number(order.mesaId) && isTableCheckoutOrder(o));
    const checkoutOrder = buildTableCheckoutOrder(tableComandas);
    if (!checkoutOrder) return;

    setSelectedOrder(checkoutOrder);
    setShowCheckoutModal(true);
    setCheckoutServiceTax(true);
    setSplitPeople('1');
    setSelectedItemIds([]);
    setPaymentMetodo(tableCheckoutPixHint(tableComandas));
    setSmartPosRecoveryError('');
    if (fullBalance) setPaymentValor(getCheckoutBalance(checkoutOrder, true));
    else setPaymentValor('');
  };

  const handleFinalizeDigitalOrder = async (order: DeliveryOrderView) => {
    if (isLoading) return;
    receiveOnlyOrderId.current = requiresExplicitFulfillmentConfirmation(order) ? order.id : null;
    if (order.pago) {
      await closeDigitalOrder(order.id);
      return;
    }
    const fullOrder = orders.find((o) => o.id === order.id);
    if (fullOrder) {
      const mappedOrder: Order = {
        ...fullOrder,
        paymentMethod: order.paymentMethod ?? fullOrder.paymentMethod,
        deliveryStatus: (order.status === 'analise' ? 'pendente' : order.status) as Order['deliveryStatus'],
        itens: fullOrder.itens.map((item: any) => ({
          id: item.id,
          produtoId: item.produto_id || item.produtoId,
          nome: item.nome || `Item ${item.produtoId}`,
          preco: item.preco_unit || item.preco,
          observacao: item.observacao || '',
          clienteNome: item.cliente_nome || item.clienteNome || 'Consumo Geral',
          status:
            item.status === 'preparando' && ['pronto', 'transito', 'saiu_para_entrega'].includes(order.status)
              ? 'pronto'
              : item.status,
          pago: item.pago,
        })),
      };
      setSelectedOrder(mappedOrder);
      setShowCheckoutModal(true);
      setCheckoutServiceTax(false);
      setSplitPeople('1');
      // Finalização digital trabalha sobre o saldo do pedido inteiro. Não
      // transforma frete/descontos em itens fictícios nem prende pagamento à
      // modalidade original.
      setSelectedItemIds([]);
      const balance = order.amountDue ?? Math.max(
        0,
        getDigitalPayableTotal(mappedOrder) - Number(mappedOrder.valorPago || 0),
      );
      setPaymentValor(balance);
    } else {
      showToast(
        'Os dados financeiros deste pedido ainda estão sincronizando. Atualizamos a lista; tente receber novamente.',
        'info'
      );
      await onRefreshOrders();
    }
  };

  const handleReceiveSalonTable = (tableOrders: Order[]) => {
    if (!ensureCashSettingsReady()) return;
    const checkoutOrder = buildTableCheckoutOrder(tableOrders);
    if (!checkoutOrder) return;
    setSelectedOrder(checkoutOrder);
    setShowCheckoutModal(true);
    setCheckoutServiceTax(true);
    setSplitPeople('1');
    setSelectedItemIds([]);
    setPaymentMetodo(tableCheckoutPixHint(tableOrders));
    const subtotal = checkoutOrder.itens
      .filter((item) => (item.status as string) !== 'cancelado')
      .reduce((sum, item) => sum + item.preco, 0);
    const checkoutTotal = subtotal * (1.0 + (taxaServicoAtiva ? serviceTaxRate / 100 : 0));
    setPaymentValor(Math.max(0, checkoutTotal - Number(checkoutOrder.valorPago || 0)));
  };

  const printCheckoutReceipt = async () => {
    if (!selectedOrder) return;
    try {
      const url = `${apiBaseUrl}/mesas/${selectedOrder.mesaId}/imprimir-recibo?apenas_valores=false`;

      const response = await fetch(url, {
        method: 'POST',
        headers: authHeaders,
      });
      if (response.ok) {
        window.dispatchEvent(new Event('koma_print_monitor_refresh'));
      } else {
        const err = await response.json();
        showToast(userMessage(err.detail, 'Não foi possível enviar o extrato.'), 'error');
      }
    } catch (err) {
      console.error(err);
      showToast('Erro de conexão ao imprimir extrato.', 'error');
    }
  };

  const printCheckoutValues = async () => {
    if (!selectedOrder) return;
    try {
      const url = `${apiBaseUrl}/mesas/${selectedOrder.mesaId}/imprimir-recibo?apenas_valores=true`;

      const response = await fetch(url, {
        method: 'POST',
        headers: authHeaders,
      });
      if (response.ok) {
        window.dispatchEvent(new Event('koma_print_monitor_refresh'));
      } else {
        const err = await response.json();
        showToast(userMessage(err.detail, 'Não foi possível enviar o extrato.'), 'error');
      }
    } catch (err) {
      console.error(err);
      showToast('Erro de conexão ao imprimir extrato resumido.', 'error');
    }
  };

  const shareCheckoutBill = async (restaurantInfo?: RestaurantReceiptInfo | null) => {
    if (!selectedOrder) return;
    const text = buildWhatsAppOrderReceipt(
      selectedOrder,
      restaurantInfo,
      { taxaServicoAtiva, serviceTaxRate }
    );
    await shareDigitalReceipt({
      text,
      phone: selectedOrder.clientePhone,
      onSuccess: (msg) => showToast(msg, 'success'),
      onError: () => showToast('Não foi possível compartilhar a conta.', 'error'),
    });
  };

  const handleConfirmPendingCashPayment = async (pag: PendingCashPayment) => {
    if (onRemovePendingPaymentOptimistic) onRemovePendingPaymentOptimistic(pag.id);
    try {
      const res = await fetch(`${apiBaseUrl}/caixa/pagamentos/${pag.id}/aprovar`, {
        method: 'POST',
        headers: authHeaders,
      });
      if (res.ok) {
        showToast('Pagamento em dinheiro confirmado!');
        onRefreshOrders();
        if (onRefreshPagamentosPendentes) onRefreshPagamentosPendentes();
      } else {
        if (onRefreshPagamentosPendentes) onRefreshPagamentosPendentes();
      }
    } catch (e) {
      console.error(e);
      if (onRefreshPagamentosPendentes) onRefreshPagamentosPendentes();
    }
  };

  const handleRejectPendingCashPayment = async (pag: PendingCashPayment) => {
    if (onRemovePendingPaymentOptimistic) onRemovePendingPaymentOptimistic(pag.id);
    try {
      const res = await fetch(`${apiBaseUrl}/caixa/pagamentos/${pag.id}/recusar`, {
        method: 'POST',
        headers: authHeaders,
      });
      if (res.ok) {
        showToast('Pagamento recusado.');
        onRefreshOrders();
        if (onRefreshPagamentosPendentes) onRefreshPagamentosPendentes();
      } else {
        if (onRefreshPagamentosPendentes) onRefreshPagamentosPendentes();
      }
    } catch (e) {
      console.error(e);
      if (onRefreshPagamentosPendentes) onRefreshPagamentosPendentes();
    }
  };
  return {
    handleConfirmPendingCashPayment,
    handleRejectPendingCashPayment,
    printCheckoutReceipt,
    printCheckoutValues,
    shareCheckoutBill,
    isProcessingPayment,
    selectedOrder,
    setSelectedOrder,
    showCheckoutModal,
    setShowCheckoutModal,
    identifiedCustomer,
    checkoutServiceTax,
    setCheckoutServiceTax,
    splitPeople,
    setSplitPeople,
    paymentMetodo,
    setPaymentMetodo: selectPaymentMetodo,
    paymentValor,
    setPaymentValor,
    mixedPayment,
    setMixedPayment: toggleMixedPayment,
    splitParts,
    splitPartLocked,
    beginSplitPlan,
    clearSplitPlan,
    addSplitPart,
    updateSplitPart,
    removeSplitPart,
    mixedPaymentAwaitingRefresh: Boolean(awaitingMixedPayment),
    paymentVerificationRequired,
    selectedItemIds,
    setSelectedItemIds,
    paymentCPF,
    setPaymentCPF,
    handleProcessPayment,
    isItemReadyForCheckout,
    getCheckoutTotals,
    getCheckoutBalance,
    getSelectedItemsTotal,
    handleOpenTablePayment,
    handleFinalizeDigitalOrder,
    handleReceiveSalonTable,
  };
}

export type CheckoutController = ReturnType<typeof useCheckoutController>;
