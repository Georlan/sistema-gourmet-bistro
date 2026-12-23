import React from 'react';
import { MesaDetailsModal as MesaDetailsModalBase } from './MesaDetailsModalBase';
import { splitOrdersByLaunch } from '../domain/orderLots';
import { buildLaunchIdentityMap, getOrderCheckId, type LaunchIdentityMap, type TableFamilySnapshot } from '../domain/orderIdentity';
import { deriveTableOperationalState } from '../domain/operationalState';
import { API_BASE_URL } from '../config/api';
import { createPrintActionRequests, postOrderReprint } from '../utils/printActionRequest';
import { getOperationalAccessToken, getOperatorAccessToken } from '../utils/authSession';

/**
 * Adaptador operacional da tela de mesa.
 *
 * A Comanda continua sendo a conta agregada usada pelas rotas legadas, mas a
 * operação humana enxerga cada confirmação como Pedido #46-A, #46-B... O ID
 * técnico l-xxxx nunca é perdido: ele continua sendo usado para impressão e
 * para ações que precisam alcançar o lançamento real.
 */
type MesaDetailsModalProps = Omit<React.ComponentProps<typeof MesaDetailsModalBase>, 'tableOperationalState'>;

const currentAuthToken = (): string | null => {
  const params = new URLSearchParams(window.location.search);
  const hash = window.location.hash;
  const management = params.get('view') === 'caixa'
    || params.get('view') === 'gerencia'
    || hash === '#caixa'
    || hash === '#gerencia';
  return getOperationalAccessToken(management ? 'caixa' : 'garcom')
    || getOperatorAccessToken()
    || null;
};

export const MesaDetailsModal: React.FC<MesaDetailsModalProps> = (props) => {
  const {
    orders,
    table,
    onDeliverItem,
    onUnmergeTable,
    onPrintKitchenLaunch,
    onTransferItems,
  } = props;
  const [orderReprintRequests] = React.useState(createPrintActionRequests);
  const [launchIdentities, setLaunchIdentities] = React.useState<LaunchIdentityMap>({});
  const [billRequested, setBillRequested] = React.useState(false);
  const [isRequestingBill, setIsRequestingBill] = React.useState(false);
  const requestingBillRef = React.useRef(false);
  // A check with no launch still occupies the table. Compute table facts from
  // the original checks, before the consumption view splits them into launches.
  const baseTableOperationalState = React.useMemo(() => deriveTableOperationalState({
    table,
    orders,
    now: props.currentTime,
  }), [table, orders, props.currentTime]);
  const tableOperationalState = React.useMemo(() => {
    if (!billRequested || baseTableOperationalState.financial === 'AWAITING_PAYMENT') {
      return baseTableOperationalState;
    }
    return {
      ...baseTableOperationalState,
      financial: 'AWAITING_PAYMENT' as const,
      hasPaymentRequest: true,
    };
  }, [baseTableOperationalState, billRequested]);

  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (event.defaultPrevented || document.querySelector('dialog[open], #edit-item-modal-overlay, #close-print-preview-btn, #close-kitchen-reprint-btn')) return;
      event.preventDefault();
      props.onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [props.onClose]);

  // Persisted labels depend on check/launch membership, not status, totals,
  // payments or the parent allocating another orders array. New launches and
  // transfers still change this key, including within the same financial check.
  const familyMembershipKey = JSON.stringify(orders.map(order => ({
    checkId: getOrderCheckId(order),
    launchIds: [...new Set(order.itens.map(item => item.lancamentoId || ''))].sort(),
  })).sort((left, right) => left.checkId.localeCompare(right.checkId)));
  const familyAuthToken = currentAuthToken();

  React.useEffect(() => {
    let cancelled = false;
    const token = familyAuthToken;
    if (!token || !table?.id || familyMembershipKey === '[]') {
      setLaunchIdentities({});
      return () => { cancelled = true; };
    }

    const loadFamilies = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/atendimentos/mesas/${table.id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) return;
        const data = await response.json() as TableFamilySnapshot;
        if (!cancelled) setLaunchIdentities(buildLaunchIdentityMap(data));
      } catch (error) {
        console.error('Falha ao carregar identidade dos pedidos da mesa:', error);
      }
    };

    void loadFamilies();
    return () => { cancelled = true; };
  }, [familyMembershipKey, familyAuthToken, table?.id]);

  const launchToComanda = React.useMemo(() => {
    const mapping = new Map<string, string>();
    orders.forEach((order) => {
      order.itens.forEach((item) => {
        if (item.lancamentoId) mapping.set(item.lancamentoId, getOrderCheckId(order));
      });
    });
    return mapping;
  }, [orders]);

  const lotOrders = React.useMemo(
    () => splitOrdersByLaunch(orders, launchIdentities),
    [orders, launchIdentities],
  );

  const resolveComandaId = React.useCallback(
    (technicalOrderId: string) => launchToComanda.get(technicalOrderId) || technicalOrderId,
    [launchToComanda],
  );

  const handleDeliverItem = onDeliverItem
    ? (technicalOrderId: string, itemId: string) => onDeliverItem(resolveComandaId(technicalOrderId), itemId)
    : undefined;

  const handleUnmergeTable = onUnmergeTable
    ? (technicalOrderId: string) => onUnmergeTable(resolveComandaId(technicalOrderId))
    : undefined;

  const handlePrintLaunch = onPrintKitchenLaunch
    ? async (launchId: string) => {
        if (!launchToComanda.has(launchId)) {
          throw new Error('Este pedido não possui identificador de lançamento para impressão.');
        }
        const token = currentAuthToken();
        if (!token) throw new Error('Sessão expirada. Entre novamente para imprimir.');
        const response = await postOrderReprint(
          orderReprintRequests,
          token,
          `${API_BASE_URL}/comandas/lancamentos/${launchId}/reimprimir?mesa_id=${table.id}`,
          { Authorization: `Bearer ${token}` },
        );
        if (response && !response.ok) {
          const detail = await response.json().catch(() => null);
          throw new Error(detail?.detail || 'Não foi possível reimprimir este pedido.');
        }
      }
    : undefined;

  React.useEffect(() => {
    setBillRequested(false);
    setIsRequestingBill(false);
    requestingBillRef.current = false;
  }, [table?.id, familyMembershipKey]);

  const handleRequestBill = React.useCallback(async () => {
    if (requestingBillRef.current || orders.length === 0) return;
    const token = currentAuthToken();
    if (!token) throw new Error('Sessão expirada. Entre novamente para solicitar a conta.');
    const checkIds = Array.from(new Set(orders.map(order => getOrderCheckId(order)).filter(Boolean)));
    if (checkIds.length === 0) return;

    requestingBillRef.current = true;
    setIsRequestingBill(true);
    try {
      for (const checkId of checkIds) {
        const response = await fetch(`${API_BASE_URL}/comandas/${encodeURIComponent(checkId)}/pedir-conta`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) {
          const detail = await response.json().catch(() => null);
          throw new Error(detail?.detail || 'Não foi possível solicitar a conta desta mesa.');
        }
      }
      setBillRequested(true);
    } finally {
      requestingBillRef.current = false;
      setIsRequestingBill(false);
    }
  }, [orders]);

  return (
    <MesaDetailsModalBase
      {...props}
      orders={lotOrders}
      tableOperationalState={tableOperationalState}
      onDeliverItem={handleDeliverItem}
      onUnmergeTable={handleUnmergeTable}
      onPrintKitchenLaunch={handlePrintLaunch}
      onTransferItems={onTransferItems}
      onRequestBill={orders.length > 0 ? handleRequestBill : undefined}
      isRequestingBill={isRequestingBill}
    />
  );
};