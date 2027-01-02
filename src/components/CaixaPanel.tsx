import { isPresencialEnabled, allowedPdvTypesFromGlobal } from '../domain/operationalOrderTypes';
import { usePresencialControl } from './caixa/settings/usePresencialControl';
import { AvailabilityProvider } from './caixa/online-menu/OnlineOrderEmergencyControl';
import { canMarkTableReady } from './caixa/orders/cashierWorkspaceTypes';
import { useCashierSalesRestriction } from './caixa/settings/useCashierSalesRestriction';
import { useQuickStoreControl } from './caixa/online-menu/useQuickStoreControl';
import { operatorBrowserSessionEnabled, operatorBrowserSessionForget } from '../utils/operatorBrowserSession';
import './caixa/orders/fulfillmentBoard.css';
import { useCashierNotice } from './caixa/navigation/useCashierNotice';
import clsx from 'clsx';
import { Loader2, Lock, Maximize2, Menu, MessageSquare, Minimize2, SlidersHorizontal } from 'lucide-react';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  getSubscriptionPlan,
  isAddonIncludedInPlan,
  normalizeSubscriptionPlan,
  operationalEntitlementEnabled,
  type SubscriptionEntitlements,
} from '../config/subscriptionPlans';
import {
  getDigitalOrderActionCapability,
  getCashierHumanOrderNumber,
  getCashierTableOrderPresentation,
  projectCashierDeliveryState,
  projectCashierTableSlices,
} from '../domain/cashierOrderProjection';
import { normalizeOperationalTimestamp } from '../domain/operationalTime';
import { clearOperatorSession, getOperatorSession } from '../utils/authSession';
import { normalizeStaffRole } from '../utils/staffDestination';
import { waitForInstalledOperatorSessionWrite } from '../utils/installedOperatorSession';
import type { CaixaPanelProps } from './caixa/cashierContracts';
import { formatCompactCurrency } from './caixa/cashierPresentation';
import { useCashierCatalog } from './caixa/catalog/useCashierCatalog';
import { useCheckoutController } from './caixa/checkout/useCheckoutController';
import { useCashierCustomers } from './caixa/customers/useCashierCustomers';
import { isKdsKitchenOrderEligible, projectKdsTickets } from './caixa/kitchen/kdsProjection';
import { SubscriptionLoading } from './assinatura/ContractLoading';
import { DeferredCashierSection } from './caixa/loading/DeferredCashierSection';
import { oldestUnreadLabel, useCashierChat } from './caixa/chat/useCashierChat';
import { CashierDesktopSidebar } from './caixa/navigation/CashierDesktopSidebar';
import { CashierMobileBottomBar } from './caixa/navigation/CashierMobileBottomBar';
import { CashierSubNavigation } from './caixa/navigation/CashierSubNavigation';
import { shouldShowSalon } from '../domain/cashierSalonVisibility';
import { useCashierNavigation, useCashierPhysicalNavigation } from './caixa/navigation/useCashierNavigation';
import { useCashierPreferences } from './caixa/navigation/useCashierPreferences';
import { useSidebarSwipe } from './caixa/navigation/useSidebarSwipe';
import { CaixaOrdersWorkspace } from './caixa/orders/CaixaOrdersWorkspace';
import type { CashierTableCard } from './caixa/orders/cashierWorkspaceTypes';
import { useCashierOrders } from './caixa/orders/useCashierOrders';
import { bucketCourierDeliveryOrders } from './caixa/orders/deliveryOrderProjection';
import { usePixNavigation } from './caixa/payments/pixNavigation';
import { getCashierSidebarGroupsForPlan } from './caixa/navigation/cashierNavigation';
import { useCourierReassignment } from './caixa/orders/useCourierReassignment';
import { useFulfillmentConversion } from './caixa/orders/useFulfillmentConversion';
import { fulfillmentEligibilityRevision } from './caixa/orders/fulfillmentEligibilityRevision';
import { useOrdersScroll } from './caixa/orders/useOrdersScroll';
import { useOnlineOrderAutoAcceptPolicy } from './caixa/orders/useOnlineOrderAutoAcceptPolicy';
import { useCashierPdv } from './caixa/pdv/useCashierPdv';
import { useCashierAlerts } from './caixa/realtime/useCashierAlerts';
import { useCashierClock } from './caixa/realtime/useCashierClock';
import { useCashierRealtime } from './caixa/realtime/useCashierRealtime';
import { useCashierSalonProjection } from './caixa/salao/useCashierSalonProjection';
import { useCashierSettings } from './caixa/settings/useCashierSettings';
import { useCashShift } from './caixa/shift/useCashShift';
import { useCashierSmartPos } from './caixa/smartpos/useCashierSmartPos';
import { FeatureErrorBoundary } from './shared/FeatureErrorBoundary';
import { OperationalBanner } from './shared/OperationalBanner';
import { SidebarProvider } from './ui/sidebar';
import './caixa/navigation/cashierChrome.css';
import './shared/operationalWorkspace.css';
import './caixa/cashRegister.css';
import './caixa/pdv/cashierPdvVisual.css';
import './caixa/pdv/cashierPdvCart.css';
import './caixa/pdv/cashierPdvConfig.css';
import './caixa/pdv/cashierPdvTone.css';
import './caixa/pdv/cashierPdvMobileWorkspace.css';
import './caixa/salao/cashierSalon.css';
import './caixa/pdv/cashierPdvTablePicker.css';
import './caixa/orders/cashierOrderDetails.css';
import './caixa/orders/cashierDetailActions.css';
import './caixa/orders/cashierOrderControls.css';
import './caixa/orders/cashierOrderCards.css';
import './caixa/checkout/cashierCheckout.css';
import './caixa/orders/cashierActionControls.css';
import './caixa/orders/cashierOrderColumns.css';
import './caixa/navigation/cashierTypography.css';
import { CashierHeaderTools } from './caixa/navigation/CashierHeaderTools';
import { CashierTextSizeToggle } from './caixa/navigation/CashierTextSizeToggle';
import { CashierThemeToggle } from './caixa/navigation/CashierThemeToggle';
import { getCardUrgency } from './caixa/orders/cashierCardPresentation';
import type { TodayAlert } from './caixa/hoje/CashierHojeAlertas';
import { formatShiftDuration } from './caixa/shift/formatShiftDuration';
import type { TodayViewState } from './caixa/hoje/CashierHojeWorkspace';
import { getPendingFeatureMeta, getPendingSubtabFeatureId, isFeatureLockedForCapabilities } from '../config/panelFeatureStatus';
import './shared/komaThemeTransition.css';
import './shared/tableOperationalVisual.css';
const CashierQaMenuActions = React.lazy(() => import('./caixa/online-menu/CashierQaMenuActions').then(module => ({default:module.CashierQaMenuActions})));
const CashierHojeWorkspace = React.lazy(() => import('./caixa/hoje/CashierHojeWorkspace').then(module => ({ default: module.CashierHojeWorkspace })));
const PixReceipts = React.lazy(() => import('./caixa/payments/PixReceipts').then(module => ({ default: module.PixReceipts })));
const PendingFeaturePlaceholder = React.lazy(() => import('./shared/PendingFeaturePlaceholder').then(module => ({default:module.PendingFeaturePlaceholder})));
const CashierShiftOrderHistory = React.lazy(() => import('./caixa/orders/CashierShiftOrderHistory').then(module => ({ default: module.CashierShiftOrderHistory })));
const loadCashierInventory = () => import('./caixa/inventory/CashierInventory');
const loadCashierCatalog = () => import('./caixa/catalog/CashierCatalog');
const loadCashierCustomers = () => import('./caixa/customers/CashierCustomers');
const loadCashierSettings = () => import('./caixa/settings/CashierSettings');
const loadCashierOnlineMenu = () => import('./caixa/online-menu/CashierOnlineMenu');
const loadCashierTeam = () => import('./caixa/team/CashierTeam');
const loadCashierReports = () => import('./caixa/reports/CashierReports');
const loadCashierPdvView = () => import('./caixa/pdv/CashierPdvView');
const loadAssinaturaPixTab = () => import('./assinatura/AssinaturaPixTab').then(module => ({ default: module.AssinaturaPixTab }));
const loadCaixaFechamentoTab = () => import('./caixa/CaixaFechamentoTab').then(module => ({ default: module.CaixaFechamentoTab }));
const loadCaixaTurnoAtualTab = () => import('./caixa/CaixaTurnoAtualTab').then(module => ({ default: module.CaixaTurnoAtualTab }));
const loadCaixaMovimentacoesTab = () => import('./caixa/CaixaMovimentacoesTab').then(module => ({ default: module.CaixaMovimentacoesTab }));
const loadCashierKitchen = () => import('./caixa/kitchen/CashierKitchen').then(module => ({ default: module.CashierKitchen }));
const loadCashierConversationsDrawer = () => import('./caixa/chat/CashierConversationsDrawer');
const loadCaixaSalonTab = () => import('./caixa/salao/CaixaSalonTab').then(module => ({ default: module.CaixaSalonTab }));
const CaixaSalonTab = React.lazy(loadCaixaSalonTab);
const loadCashierMobileSidebar = () => import('./caixa/navigation/CashierMobileSidebar').then(module => ({ default: module.CashierMobileSidebar }));
const loadCashierOperatorDrawer = () => import('./caixa/navigation/CashierOperatorDrawer').then(module => ({ default: module.CashierOperatorDrawer }));
const loadStaffPushNotifications = () => import('./caixa/realtime/StaffPushNotifications').then(module => ({ default: module.StaffPushNotifications }));
const loadKomaBillingNotice = () => import('./caixa/settings/KomaBillingNotice').then(module => ({ default: module.KomaBillingNotice }));
const CashierMobileSidebar = React.lazy(loadCashierMobileSidebar);
const CashierOperatorDrawer = React.lazy(loadCashierOperatorDrawer);
const StaffPushNotifications = React.lazy(loadStaffPushNotifications);
const KomaBillingNotice = React.lazy(loadKomaBillingNotice);
const CycleRealignmentNotice = React.lazy(() => import('./caixa/settings/CycleRealignmentNotice').then(module => ({ default: module.CycleRealignmentNotice })));
const LazySangriaModal = React.lazy(() => import('./caixa/SangriaModal').then(module => ({ default: module.SangriaModal })));
const LazySuprimentoModal = React.lazy(() => import('./caixa/SuprimentoModal').then(module => ({ default: module.SuprimentoModal })));
const CheckoutDialog = React.lazy(() => import('./caixa/checkout/CheckoutDialog').then(module => ({ default: module.CheckoutDialog })));
const KanbanOrderDetails = React.lazy(() => import('./caixa/orders/KanbanOrderDetails').then(module => ({ default: module.KanbanOrderDetails })));
const CashierCouriers = React.lazy(() => import('./caixa/orders/CashierCouriers').then(module => ({ default: module.CashierCouriers })));
const CashierPickups = React.lazy(() => import('./caixa/orders/CashierPickups').then(module => ({ default: module.CashierPickups })));
const CashierCancelConsumptionDialog = React.lazy(() => import('./caixa/orders/CashierCancelConsumptionDialog').then(module => ({ default: module.CashierCancelConsumptionDialog })));
const FulfillmentConversionDialog = React.lazy(() => import('./caixa/orders/FulfillmentConversionDialog').then(module => ({ default: module.FulfillmentConversionDialog })));
const CourierReassignmentDialog = React.lazy(() => import('./caixa/orders/CourierReassignmentDialog').then(module => ({ default: module.CourierReassignmentDialog })));
const CashierOpenShiftDialog = React.lazy(() => import('./caixa/shift/CashierOpenShiftDialog').then(module => ({ default: module.CashierOpenShiftDialog })));
const DirectPixPendingPanel = React.lazy(() => import('./caixa/orders/DirectPixPendingPanel').then(module => ({ default: module.DirectPixPendingPanel })));

const formatClockTime = (value: unknown) => {
  const timestamp = normalizeOperationalTimestamp(value);
  if (timestamp === null) return '—';
  return new Date(timestamp).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
};

const formatDuration = (minutes: number) => formatShiftDuration(minutes) ?? '—';

export function CaixaPanel({
  initialDigitalSnapshot,
  onInitialDigitalSnapshotConsumed,
  orders = [],
  onRefreshOrders,
  onRefreshTables,
  apiBaseUrl,
  authHeaders,
  activeWaiterNome,
  catalogOperatorId,
  salonTables = [],
  onCreateMesa,
  onCreateMesas,
  onUpdateMesa,
  onDeleteMesa,
  pagamentosPendentes = [],
  onRefreshPagamentosPendentes,
  isWsConnected = false,
  turnoResumo,
  isTurnoResumoLoading,
  onRefreshTurnoResumo,
  liveProdutos = [],
  liveCategorias = [],
  cardapio_ativo_id,
  cardapios_ativos_ids,
  cardapio_ativo_nome,
  cardapios,
  catalogReady = false,
  onRefreshCategorias,
  restauranteConfig,
  onRefreshRestaurantConfig,
  onConfirmPresencialTypes,
  presencialScopeKey,
  canManagePresencial = false,
  fetchError,
  onOptimisticUpdateItemStatus,
  onOptimisticAddOrder,
  onRemovePendingPaymentOptimistic,
}: CaixaPanelProps) {
  const restId = Number(restauranteConfig?.restaurante_id || restauranteConfig?.id);
  const rawOrderTypes=restauranteConfig?.tipos_pedido_ativos;
  const presencialEnabled=isPresencialEnabled(rawOrderTypes);
  const presencialControl=usePresencialControl({apiBaseUrl,authorization:authHeaders.Authorization||'',scopeKey:presencialScopeKey,rawTypes:rawOrderTypes,ready:Boolean(restauranteConfig),allowed:canManagePresencial,onRefresh:onRefreshRestaurantConfig,onConfirm:onConfirmPresencialTypes});
  const currentPlanId = normalizeSubscriptionPlan(
    restauranteConfig?.plano_efetivo ?? restauranteConfig?.plano,
  );
  const currentPlan = getSubscriptionPlan(currentPlanId);
  const planEntitlements = (restauranteConfig?.entitlements ?? undefined) as SubscriptionEntitlements | undefined;
  const hasPrinting = operationalEntitlementEnabled(planEntitlements, 'printing');
  const hasDedicatedKds = operationalEntitlementEnabled(planEntitlements, 'kds');
  const hasLoyalty = operationalEntitlementEnabled(planEntitlements, 'loyalty');
  const hasCoupons = operationalEntitlementEnabled(planEntitlements, 'coupons');
  const hasCourierApp = operationalEntitlementEnabled(planEntitlements, 'courier_app');
  const hasInventory = operationalEntitlementEnabled(planEntitlements, 'inventory');
  const hasAdvancedReports = operationalEntitlementEnabled(planEntitlements, 'advanced_reports');
  const hasOnlineMenu =
    isAddonIncludedInPlan(currentPlanId, 'online_menu') || restauranteConfig?.cardapio_online_addon === true;
  const pendingPaymentsTotal = useMemo(
    () => pagamentosPendentes.reduce((total, payment) => total + (Number(payment?.valor) || 0), 0),
    [pagamentosPendentes],
  );
  const isTurnoResumoReady = Boolean(turnoResumo) && !isTurnoResumoLoading;
  const cashSalesPerHour =
    turnoResumo?.status === 'aberto' && turnoResumo.tempo_aberto_minutos > 0
      ? turnoResumo.total_vendas / (turnoResumo.tempo_aberto_minutos / 60)
      : 0;
  const cashShiftHealth = !isTurnoResumoReady
    ? 'Sincronizando'
    : turnoResumo?.turno_esquecido
      ? 'Revisar agora'
      : turnoResumo?.status === 'aberto'
        ? 'Regular'
        : 'Sem turno';
  const latestReceiptTime = formatClockTime(
    turnoResumo?.atividades_recentes?.find((activity) => activity.tipo === 'recebimento')?.criado_em,
  );

  const {
    isFullscreen,
    setIsFullscreen,
    toggleFullscreen,
    fontSize,
    setFontSize,
    changeFontSize,
    theme,
    setTheme,
  } = useCashierPreferences();

  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const { toastData, showToast } = useCashierNotice();
  const [planNoticeBanner, setPlanNoticeBanner] = useState<string | null>(null);

  const {
    isChatDrawerOpen,
    setIsChatDrawerOpen,
    chatUnreadCount,
    chatUnreadStatus,
    chatRealtimeEvent,
    refreshChatUnreadCount,
    oldestUnreadAt,
    waitingConversations,
    oldestWaitingAt,
  } = useCashierChat(apiBaseUrl, authHeaders.Authorization || "");

  const {
    setupMode,
    activeTab,
    setActiveTab,
    activeSubTab,
    setActiveSubTab,
    isMobileSidebarOpen,
    setIsMobileSidebarOpen,
    mobileOrdersStage,
    setMobileOrdersStage,
    handleTabChange,
    isSidebarTabActive,
    handleSidebarNavigation: navigateCashier,
  } = useCashierNavigation({ hasOnlineMenu, planId: currentPlanId, entitlements: planEntitlements, showToast });
  const movementsVisible = activeTab === 'financeiro'
    && ['movimentacoes', 'ajustes', 'suprimento', 'sangria'].includes(activeSubTab);

  const {
    turno,
    turnoLoadState,
    showAbrirModal,
    setShowAbrirModal,
    caixaMovimentacoes,
    isCaixaMovimentacoesLoading,
    movimentacoesError,
    isOpeningShift,
    fechamentoResult,
    showSangriaModal,
    setShowSangriaModal,
    showSuprimentoModal,
    setShowSuprimentoModal,
    saldoInicial,
    setSaldoInicial,
    fetchTurno,
    fetchTurnoResumo,
    fetchCaixaMovimentacoes,
    handleRegistrarSangria,
    handleRegistrarSuprimento,
    handleConfirmarFechamento,
    handleAbrirCaixa,
  } = useCashShift({
    apiBaseUrl,
    authHeaders,
    onRefreshTurnoResumo,
    movementsVisible,
    showToast,
    setErrorMsg,
    setIsLoading,
  });

  const summaryShiftState = isTurnoResumoReady
    ? turnoResumo?.status === 'aberto'
      ? 'open'
      : 'closed'
    : null;
  const cashShiftUiState: 'open' | 'closed' | 'loading' | 'error' =
    turnoLoadState === 'loaded'
      ? turno?.status === 'aberto'
        ? 'open'
        : 'closed'
      : summaryShiftState ?? (turnoLoadState === 'error' ? 'error' : 'loading');

  const mobileMenuEdgeSwipe = useSidebarSwipe(setIsMobileSidebarOpen);
  const isOperationalShiftBlocked = activeTab === 'operacao' && cashShiftUiState !== 'open' && ['pedidos', 'balcao', 'mesas', 'kds', 'preparo', 'cozinha', 'retiradas'].includes(activeSubTab);

  const billingIdentity = `${restId}:${authHeaders.Authorization ?? ''}`;
  const cycleNoticeSession = getOperatorSession('caixa');
  const canSeeCycleNotice = cycleNoticeSession?.user && normalizeStaffRole(cycleNoticeSession.user) === 'admin' &&
    Boolean(cycleNoticeSession.user.restaurante_id) && !String(cycleNoticeSession.user.id).startsWith('support:') &&
    !sessionStorage.getItem('koma_support_session') && !setupMode && Boolean(authHeaders.Authorization);

  const todayViewRef=useRef<{identity:string;value:TodayViewState}>({identity:billingIdentity,value:{snapshot:{}}});
  if(todayViewRef.current.identity!==billingIdentity)todayViewRef.current={identity:billingIdentity,value:{snapshot:{}}};
  const { paymentBlock, onSalesRestriction, startBillingSlot, setStartBillingSlot } = useCashierSalesRestriction(billingIdentity);
  const handleSidebarNavigation = (id: string, closeMobile = false) => {
    if (paymentBlock && id === 'vendas_novo_pedido') return;
    navigateCashier(id, closeMobile);
  };

  const { quickStoreControl, requestQuickStoreControl, consumeQuickStoreControl } = useQuickStoreControl(
    billingIdentity, activeTab === 'cardapio_digital' && activeSubTab === 'cardapio_pedidos',
  );
  const openQuickStoreControl = (action: 'pause' | 'resume') => {
    if (paymentBlock || !canAccessSection('online_pedidos')) return;
    requestQuickStoreControl(action);
    handleSidebarNavigation('online_pedidos');
  };

  const cashierContentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    return () => { window.history.scrollRestoration = previous; };
  }, []);
  const billingToolbarRef = useRef<HTMLDivElement>(null);
  const catalogHeaderRef = useRef<HTMLDivElement>(null);
  const promotionsFocusPending = useRef(false);

  const openPromotionsFromOnlineMenu = () => {
    promotionsFocusPending.current = true;
    setActiveTab('cardapio');
    setActiveSubTab('promocoes');
  };

  useLayoutEffect(() => {
    if (activeTab !== 'cardapio' || activeSubTab !== 'promocoes') promotionsFocusPending.current = false;
    if (!window.matchMedia('(max-width: 1023px)').matches) return;
    if (activeTab === 'inicio' && todayViewRef.current.value.scrollTop) return;
    cashierContentRef.current?.scrollTo(0, 0);
    window.scrollTo(0, 0);
  }, [activeTab, activeSubTab]);

  const smartPos = useCashierSmartPos({
    apiBaseUrl,
    isWsConnected,
    authHeaders,
    onRefreshOrders,
    activeSubTab: activeTab === 'operacao' ? activeSubTab : '',
    showToast,
    fetchTurno,
    onReconciled: () => {
      setSelectedOrder(null);
      setShowCheckoutModal(false);
    },
  });
  const { setSmartPosRecoveryError, getSmartPosCardState } = smartPos;
  const { nowTimestamp } = useCashierClock();
  const {
    selectedKanbanOrder,
    setSelectedKanbanOrder,
    cancelConsumptionTarget,
    setCancelConsumptionTarget,
    cancelTableReason,
    setCancelTableReason,
    isCancellingTable,
    tableTransferTargetId,
    setTableTransferTargetId,
    isTransferringTable,
    handleCancelTableConsumption,
    getTableMovementContext,
    deliveryOrders,
    pendingAcceptanceOrders,
    deliveryOrdersLoadState,
    hasDeliverySnapshot,
    pendingDeliveryOrderIds,
    motoboys,
    motoboysLoadState,
    selectedMotoboys,
    setSelectedMotoboys,
    novoMotoboyNome,
    setNewMotoboyNome,
    novoMotoboyTelefone,
    setNewMotoboyTelefone,
    isDrawerOpen,
    setIsDrawerOpen,
    handleQuickPrintOrder,
    applyConfirmedPdvOrder,
    fetchDeliveryOrders,
    fetchMotoboys,
    openDeliveryOrderDetails,
    handleDespacharKanban,
    handleReassignDeliveryCourier,
    handleConvertDeliveryToPickup,
    handleGerarLinkMotoboy,
    handleRevogarAcessoMotoboy,
    handleCloseDigitalOrder,
    handleFinalizarPedido,
    handleAddMotoboy,
    handleUpdateItemStatus,
    handleConfirmTicketReady,
    handleAcceptPendingDeliveryOrder,
    handleRejectPendingDeliveryOrder,
    handleMarkTableItemsReady,
    handleAdvanceDigitalOrder,
    handleAdvanceSelectedKanbanOrder,
    saveItemObservation,
    removeOrderItem,
    handleReprintSelectedKanbanProduction,
    handlePrintSelectedKanbanTable,
    handlePrintSelectedKanbanValues,
    handleInspectSalonTable,
    handleTransferSelectedKanbanTable,
    handleMergeSelectedKanbanTable,
    handleAssociateSelectedKanbanTable,
    handleCancelSelectedKanbanConsumption,
    handleCancelSelectedKanbanOrder,
  } = useCashierOrders({
    nowTimestamp,
    reconcileDigital: isWsConnected && (activeTab === 'operacao' || activeTab === 'inicio'),
    initialDigitalSnapshot,
    orders,
    apiBaseUrl,
    authHeaders,
    onRefreshOrders,
    onOptimisticUpdateItemStatus,
    showToast,
    isLoading,
    setIsLoading,
  });
  const courierReassignment = useCourierReassignment({
    motoboys,
    showToast,
    reassignCourier: handleReassignDeliveryCourier,
  });
  const fulfillmentConversion = useFulfillmentConversion({
    convertToPickup: handleConvertDeliveryToPickup,
    selectedOrderRevision: fulfillmentEligibilityRevision(selectedKanbanOrder),
    apiBaseUrl, authHeaders, selectedOrderId: selectedKanbanOrder ? String(selectedKanbanOrder.comandaId || selectedKanbanOrder.id) : undefined,
  });

  const { soundEnabled, audioReady, activateAudio, toggleSound } = useCashierAlerts({
    orders,
    deliveryOrders,
    pendingAcceptanceOrders,
    hasDeliverySnapshot,
    restaurantId: Number.isFinite(restId) ? restId : undefined,
  });

  const { tableOrdersInProduction, tableOrdersReady } = useMemo(
    () => projectCashierTableSlices(orders, salonTables, Date.now()),
    [orders, salonTables],
  );

  const catalog = useCashierCatalog({
    liveProdutos,
    liveCategorias,
    onRefreshCategorias,
    cardapio_ativo_id,
    cardapios_ativos_ids,
    cardapio_ativo_nome,
    cardapios,
  });
  const hasCatalogHeader = activeTab === 'cardapio' && activeSubTab === 'produtos'
    && Boolean(catalog.cardapios?.length);
  const hasOnlineMenuHeader = activeTab === 'cardapio_digital' || activeSubTab === 'cardapio_digital';
  const { apiProdutos, apiCategorias, dynamicMenu, suggestedProductCode, fetchProdutos, fetchCategorias } =
    catalog;
  const [hasOpenedCheckout, setHasOpenedCheckout] = useState(false);
  const customers = useCashierCustomers({
    apiBaseUrl,
    authHeaders,
    enabled: activeTab === 'clientes' || hasOpenedCheckout,
  });
  const { loyaltyUsers, customersStatus, hasCustomerSnapshot, refreshLoyaltyUsers, totalCustomers, hasMoreCustomers, loadingMoreCustomers, loadMoreCustomers } = customers;

  const [orderLaneFilter, setOrderLaneFilter] = useState<'salon' | 'digital' | 'delivery' | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const {
    tableStatusFilter,
    setTableStatusFilter,
    tableSearch,
    setTableSearch,
    salonTableCards,
    tableStatusCounts,
    pdvTableOptions,
    visibleSalonTableCards,
  } = useCashierSalonProjection({ salonTables, orders, pagamentosPendentes, nowTimestamp });

  const settings = useCashierSettings({
    apiBaseUrl,
    authHeaders,
    showToast,
    setCheckoutServiceTax: (value) => setCheckoutServiceTax(value),
  });
  const { settingsLoadState, taxaServicoAtiva, serviceTaxRate, fetchConfiguracoes } = settings;

  const checkout = useCheckoutController({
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
    closeDigitalOrder: handleCloseDigitalOrder,
  });
  const { handleConfirmPendingCashPayment, handleRejectPendingCashPayment } = checkout;
  const {
    selectedOrder,
    setSelectedOrder,
    setShowCheckoutModal,
    setCheckoutServiceTax,
    handleOpenTablePayment,
    handleFinalizeDigitalOrder,
    handleReceiveSalonTable,
  } = checkout;

  if (selectedOrder && !hasOpenedCheckout) {
    setHasOpenedCheckout(true);
  }

  const handleFinalizeCourierOrder = async (orderId: string): Promise<boolean> => {
    const deliveryOrder = deliveryOrders.find((order) => order.id === orderId);
    if (!deliveryOrder) {
      showToast('Pedido não encontrado para finalizar.', 'error');
      return false;
    }
    await handleFinalizeDigitalOrder(deliveryOrder);
    return true;
  };

  const ordersVisible = activeTab === 'operacao' && activeSubTab === 'pedidos'
    && (cashShiftUiState === 'open' || cashShiftUiState === 'closed') && hasDeliverySnapshot;
  useOrdersScroll(cashierContentRef, ordersVisible, authHeaders.Authorization, mobileOrdersStage);
  const acceptancePolicy = useOnlineOrderAutoAcceptPolicy({
    apiBaseUrl,
    authHeaders,
    showToast,
  });
  const { autoAccept, updateAutoAccept } = acceptancePolicy;

  useEffect(() => {
    const handleOpenSangria = () => {
      setActiveTab('financeiro');
      setActiveSubTab('turno_atual');
      setShowSangriaModal(true);
    };
    const handleOpenSuprimento = () => {
      setActiveTab('financeiro');
      setActiveSubTab('turno_atual');
      setShowSuprimentoModal(true);
    };
    const handleSyncAll = () => {
      fetchTurno();
      fetchProdutos();
      if (onRefreshOrders) onRefreshOrders();
    };
    const handleOpenImpressoras = () => {
      setActiveTab('impressao_salao');
      setActiveSubTab('impressao');
    };

    window.addEventListener('koma-open-sangria', handleOpenSangria);
    window.addEventListener('koma-open-suprimento', handleOpenSuprimento);
    window.addEventListener('koma-sync-all', handleSyncAll);
    window.addEventListener('koma-open-impressoras', handleOpenImpressoras);
    const prewarmTimer = window.setTimeout(() => {
      void loadCaixaSalonTab().catch(() => null);
      void loadCashierMobileSidebar().catch(() => null);
      void loadCashierOperatorDrawer().catch(() => null);
    }, 900);

    return () => {
      window.clearTimeout(prewarmTimer);
      window.removeEventListener('koma-open-sangria', handleOpenSangria);
      window.removeEventListener('koma-open-suprimento', handleOpenSuprimento);
      window.removeEventListener('koma-sync-all', handleSyncAll);
      window.removeEventListener('koma-open-impressoras', handleOpenImpressoras);
    };
  }, [onRefreshOrders, fetchProdutos]);

  const [isOperatorDrawerOpen, setIsOperatorDrawerOpen] = useState(false);

  const handleLogoutOperator = () => {
    // Start revocation before discarding this document. If offline, the
    // non-secret pending marker prevents this browser from resuming on reload.
    const forgetting = operatorBrowserSessionEnabled ? operatorBrowserSessionForget() : Promise.resolve(true);
    clearOperatorSession();
    sessionStorage.removeItem('koma_token');
    sessionStorage.removeItem('koma_user_id');
    sessionStorage.removeItem('koma_user_name');
    sessionStorage.removeItem('koma_user_role');
    sessionStorage.removeItem('koma_auth_token');
    // Mantém o contrato síncrono do handler; somente o reload aguarda a
    // remoção da credencial persistida para não abortar a transação do PWA.
    void Promise.all([forgetting, waitForInstalledOperatorSessionWrite()]).then(() => window.location.reload());
  };

  const [expandedCardIds, setExpandedCardIds] = useState<Record<string, boolean>>({});

  const toggleCardExpansion = (cardId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setExpandedCardIds((prev) => ({ ...prev, [cardId]: !prev[cardId] }));
  };

  const buildCashierTableCard = (order: CashierTableCard['order']): CashierTableCard => ({
    order,
    tableMovement: getTableMovementContext(order),
    smartPosState: getSmartPosCardState(order),
    presentation: getCashierTableOrderPresentation(order, salonTables),
  });

  useEffect(() => {
    if (activeTab === 'financeiro') {
      fetchTurnoResumo();
    }
  }, [activeTab, activeSubTab]);

  const pdv = useCashierPdv({
    apiBaseUrl,
    authHeaders,
    activeTab,
    activeSubTab,
    setActiveTab,
    setActiveSubTab,
    showToast,
    setIsLoading,
    onRefreshOrders,
    onOptimisticAddOrder,
    activeWaiterNome,
    applyConfirmedPdvOrder,
    apiCategorias,
    dynamicMenu,
    pdvTableOptions,
    allowedOrderTypes: allowedPdvTypesFromGlobal(rawOrderTypes),
    cardapioAtivoId: catalog.cardapio_ativo_id,
    cardapiosAtivosIds: catalog.cardapios_ativos_ids,
  });
  const { setBalcaoMobileView, setPdvOrderType, setPdvTargetMesaId } = pdv;

  // Realtime/status/clock updates should not rebuild the kitchen projection
  // unless the canonical order snapshot actually changes.
  const activeKitchenItems = useMemo(() => orders.flatMap((order) =>
    order.itens
      .filter((item) => item.status === 'preparando' || item.status === 'pronto')
      .filter(() => isKdsKitchenOrderEligible(order.deliveryStatus, order.ifoodPreparationStartsAt))
      .map((item) => ({
        ...item,
        orderId: order.id,
        deliveryStatus: order.deliveryStatus,
        mesaId: order.mesaId,
        garcomNome: item.responsavelNome || order.garcomNome,
        timestamp: (item as any).created_at || (item as any).timestamp || order.timestamp,
      })),
  ), [orders]);
  const preparingKitchenTicketCount = useMemo(
    () => projectKdsTickets(activeKitchenItems).preparingTickets.length,
    [activeKitchenItems],
  );
  const matchesSearchQuery = useCallback((card: any, query: string) => {
    if (!query || !query.trim()) return true;
    const q = query.toLowerCase().trim().replace(/^#/, '').replace(/^mesa\s*0*(\d+)$/, 'mesa $1');

    const cliente = (
      card.cliente ||
      card.nome_cliente ||
      card.clienteNome ||
      card.cliente_nome ||
      card.identificador ||
      ''
    ).toLowerCase();

    const mesaNome = (
      card.mesa_nome ||
      card.mesa?.nome ||
      (card.mesaId ? `mesa ${card.mesaId}` : '') ||
      ''
    ).toLowerCase();

    const mesaNum = String(card.mesa_numero || card.mesa_id || card.mesa?.numero || card.mesaId || '');
    const telefone = (card.telefone || card.celular || '').toLowerCase();

    let itensStr = '';
    if (Array.isArray(card.itens)) {
      itensStr = card.itens
        .map((i: any) => (i.nome || i.produto_nome || i.produtoNome || i.name || '').toLowerCase())
        .join(' ');
    } else if (typeof card.itens === 'string') {
      itensStr = card.itens.toLowerCase();
    }

    const garcom = (card.garcomNome || card.garcom || '').toLowerCase();
    const numeroPedido = String(card.numeroPedido || card.numero_pedido || card.id || '');
    const numeroExibido = getCashierHumanOrderNumber(card).toLowerCase();

    return (
      cliente.includes(q) ||
      mesaNome.includes(q) ||
      (mesaNum !== '' && mesaNum === q) ||
      (mesaNum !== '' && `mesa ${mesaNum}`.includes(q)) ||
      (mesaNum !== '' && `m${mesaNum}`.includes(q)) ||
      telefone.includes(q) ||
      itensStr.includes(q) ||
      garcom.includes(q) ||
      numeroExibido.includes(q) ||
      numeroPedido.includes(q)
    );
  }, []);

  const filteredCol1 = useMemo(() => {
    return tableOrdersInProduction.filter((order) => matchesSearchQuery(order, searchQuery));
  }, [tableOrdersInProduction, searchQuery, matchesSearchQuery]);

  const filteredDigitalProduction = useMemo(() => {
    return deliveryOrders
      .filter((o) => projectCashierDeliveryState(o.status, o.modalidade).inProduction)
      .filter((order) => matchesSearchQuery(order, searchQuery));
  }, [deliveryOrders, searchQuery, matchesSearchQuery]);

  const filteredCol2Table = useMemo(() => {
    return tableOrdersReady.filter((order) => matchesSearchQuery(order, searchQuery));
  }, [tableOrdersReady, searchQuery, matchesSearchQuery]);

  const filteredDeliveryFinalization = useMemo(() => {
    return deliveryOrders
      .filter((o) => projectCashierDeliveryState(o.status, o.modalidade).inFinalization)
      .filter((order) => matchesSearchQuery(order, searchQuery));
  }, [deliveryOrders, searchQuery, matchesSearchQuery]);

  // CaixaOrdersWorkspace sorts its columns. Stable references avoid repeating
  // lane sorting and arrival-stage comparisons on every unrelated parent
  // render (clock, theme, header and operator drawer updates).
  const cashierOrderColumns = useMemo(() => ({
    tableProduction: filteredCol1.map(buildCashierTableCard),
    digitalProduction: filteredDigitalProduction,
    tableClosing: filteredCol2Table.map(buildCashierTableCard),
    digitalFinalization: filteredDeliveryFinalization,
  }), [filteredCol1, filteredDigitalProduction, filteredCol2Table, filteredDeliveryFinalization, salonTables, getSmartPosCardState]);

  const activeDeliveryOrdersCount = useMemo(
    () =>
      deliveryOrders.reduce(
        (count, order) => (projectCashierDeliveryState(order.status).active ? count + 1 : count),
        0,
      ),
    [deliveryOrders],
  );
  const todayAlerts: TodayAlert[] = [];
  if (activeTab === 'inicio' && deliveryOrdersLoadState === 'loaded') {
    const delayed = pendingAcceptanceOrders.filter(order => {
      const timestamp = normalizeOperationalTimestamp(order.created_at || order.criadoEm, nowTimestamp);
      if (timestamp === null || order.scheduledFor || order.ifoodPreparationStartsAt) return false;
      const urgency = getCardUrgency(Math.max(0, Math.floor((nowTimestamp - timestamp) / 60000)), nowTimestamp);
      return urgency.kind === 'late' || urgency.kind === 'old';
    }).length;
    const divergence = deliveryOrders.filter(order => order.hasSyncDivergence).length;
    if (delayed) todayAlerts.push({ id: 'aceite_atrasado', title: `${delayed} pedidos aguardando aceite há mais de 25 min`, action: 'vendas_pedidos', severity: 'critical' });
    if (divergence) todayAlerts.push({ id: 'integracao', title: `${divergence} pedidos com divergência de integração`, action: 'vendas_pedidos', severity: 'attention' });
    const awaiting = bucketCourierDeliveryOrders(deliveryOrders).awaitingPayment.length;
    if (awaiting) todayAlerts.push({ id: 'acerto_entregas', title: awaiting === 1 ? '1 entrega aguardando acerto' : `${awaiting} entregas aguardando acerto`, action: 'vendas_entregas', severity: 'attention', actionLabel: 'Conferir entregas' });
  }
  if (activeTab === 'inicio' && chatUnreadCount > 0) {
    todayAlerts.unshift({
      id: 'conversas', action: 'hoje_conversas', severity: 'attention', actionLabel: 'Abrir conversas',
      impact: chatUnreadStatus === 'healthy' ? undefined : 'Contagem desatualizada. Confira as conversas.',
      title: oldestUnreadLabel(oldestUnreadAt, nowTimestamp)
        ?? (chatUnreadCount === 1 ? '1 mensagem não lida' : `${chatUnreadCount} mensagens não lidas`),
    });
  }
  if (paymentBlock?.canManageBilling) todayAlerts.push({ id: 'assinatura', title: 'Novas vendas bloqueadas; regularize a assinatura', action: 'assinatura_meu_plano', severity: 'critical' });
  const sidebarOrderCount =
    tableOrdersInProduction.length + activeDeliveryOrdersCount + tableOrdersReady.length;
  const navigationCounts: Record<string, number> = { cardapio_produtos: apiProdutos.length, cardapio_preparo: apiCategorias.length };
  if (sidebarOrderCount > 0) navigationCounts.vendas_pedidos = sidebarOrderCount;
  const handleOpenSalonTableOrder = (tableId: number) => {
    if(!presencialEnabled){showToast('Atendimento presencial desativado. Conclua as comandas existentes.', 'info');return;}
    setPdvOrderType('dine_in');
    setPdvTargetMesaId(tableId);
    setBalcaoMobileView('produtos');
    setActiveSubTab('balcao');
  };
  useCashierRealtime({
    onInitialDigitalSnapshotConsumed,
    hasInitialDigitalSnapshot: Boolean(initialDigitalSnapshot),
    isWsConnected,
    activeTab,
    needsCouriers:
      (activeTab === 'operacao' && (['motoboys', 'entregadores', 'entregas'].includes(activeSubTab) || deliveryOrders.some(order => order.modalidade === 'delivery')))
      || (activeTab === 'permissoes_cargos' && ['entregadores', 'motoboys'].includes(activeSubTab))
      || (activeTab === 'relatorios' && activeSubTab === 'entregas'),
    motoboysLoadState,
    fetchTurno,
    fetchDeliveryOrders,
    fetchMotoboys,
    fetchConfiguracoes,
  });

  // Never execute a transition from the copy captured when the dialog opened.
  const detailAction = (() => {
    const selected = selectedKanbanOrder;
    if (!selected || activeTab !== 'operacao' || !hasDeliverySnapshot) return;
    const deliveries = activeSubTab === 'entregas' || activeSubTab === 'entregadores';
    if (!ordersVisible && !deliveries && activeSubTab !== 'retiradas') return;
    // Deliveries already supports dispatch independently of the cashier shift.
    const dispatchOnly = cashShiftUiState !== 'open';
    if (dispatchOnly && !deliveries) return;
    const returnToQueue = { action: 'refresh', label: 'Voltar à fila', run: () => setSelectedKanbanOrder(null) };
    if (selected.projectionScope === 'launch') {
      const card = cashierOrderColumns.tableProduction.find(({ order }) =>
        order.id === selected.id && order.comandaId === selected.comandaId);
      if (!card || !canMarkTableReady(card)) return;
      const inspectedIds = new Set(selected.itens.map((item: { id: string }) => item.id));
      if (card.order.itens.some(item => !inspectedIds.has(item.id))) return returnToQueue;
      return {
        action: 'mark_ready', label: 'Pronto para servir', disabled: isLoading,
        run: () => {
          setSelectedKanbanOrder(null);
          void handleMarkTableItemsReady(card.order);
        },
      };
    }

    if (!selected.deliveryStatus || selected.contextoSalao || selected.projectionScope === 'table') return;
    const order = deliveryOrders.find(candidate => String(candidate.id) === String(selected.id));
    const stale = deliveryOrdersLoadState !== 'loaded' || !order || order.status !== selected.deliveryStatus
      || order.modalidade !== selected.modalidade || order.total !== selected.total
      || order.amountDue !== selected.amountDue || order.amountPaid !== selected.amountPaid;
    if (stale) return returnToQueue;
    const courierId = String(selected.courierAssignment?.value || '');
    const capability = getDigitalOrderActionCapability(order, {
      isPendingMutation: pendingDeliveryOrderIds.has(String(order.id)),
      selectedCourierId: courierId, couriersLoaded: motoboysLoadState === 'loaded', nowTimestamp,
    });
    const { action, label, disabledReason } = capability;
    if (action === 'none' || action === 'accept' || (dispatchOnly && action !== 'dispatch')) return;
    return {
      action, label, disabledReason, disabled: !capability.isAllowed || isLoading,
      requiresCourier: action !== 'dispatch' || order.deliveredBy !== 'marketplace',
      run: () => {
        if (!capability.isAllowed || isLoading) return;
        if (action === 'finalize') {
          setSelectedKanbanOrder(null);
          void handleFinalizeDigitalOrder(order);
        } else {
          void handleAdvanceSelectedKanbanOrder(courierId || undefined);
        }
      },
    };
  })();

  const selectedCheckoutSmartPosState = selectedOrder ? getSmartPosCardState(selectedOrder) : null;
  const selectedSalonCard = Number(selectedKanbanOrder?.mesaId) > 0
    ? salonTableCards.find(card => card.table.id === Number(selectedKanbanOrder.mesaId) && !card.isMerged)
    : undefined;

  const hasLocalServiceWork = tableOrdersInProduction.length > 0 || tableOrdersReady.length > 0
    || salonTableCards.some(card => card.isOccupied || card.hasPendingPayment)
    || [...deliveryOrders,...pendingAcceptanceOrders].some(order => order.modalidade === 'dine_in');
  const hasLocalPendingPayment = pagamentosPendentes.some(payment => orders.some(order =>
    order.id === payment.comanda_id && Number(order.mesaId) > 0,
  ));
  const showSalon = shouldShowSalon(rawOrderTypes, hasLocalServiceWork || hasLocalPendingPayment);
  const canAccessSection = (id: string) => !setupMode && getCashierSidebarGroupsForPlan(
    currentPlanId, planEntitlements, showSalon, presencialEnabled,
  ).some(group => group.items.some(item => item.id === id || item.children?.some(child => child.id === id)));
  const { pixSelection, rememberPixFilters } = usePixNavigation(
    billingIdentity, activeTab, activeSubTab, canAccessSection('caixa_pix_online'), handleSidebarNavigation,
  );
  useCashierPhysicalNavigation({ showSalon, presencialEnabled, activeTab, activeSubTab, setActiveSubTab });

  return (
    <div
      data-koma-plan={currentPlanId}
      className={`cashier-shell ${activeTab === 'operacao' && activeSubTab === 'pedidos' ? 'cashier-shell--mobile-orders' : ''} ${activeTab === 'operacao' && activeSubTab === 'balcao' ? 'cashier-shell--mobile-pdv' : ''} flex w-full bg-koma-page text-koma-foreground font-sans selection:bg-[#10b981]/30 text-xs ${
        fontSize === 'grande' ? 'font-large' : fontSize === 'gigante' ? 'font-huge' : ''
      }`}
    >

      {toastData?.type === 'error' && (
        <div role="alert" className="cashier-feedback">
          {toastData.msg}
        </div>
      )}
      <AvailabilityProvider enabled={!setupMode && hasOnlineMenu} isWsConnected={isWsConnected} subscriptionBlocked={Boolean(paymentBlock)}>
      <SidebarProvider className="contents" defaultOpen={!document.cookie.split('; ').includes('sidebar_state=false')}>
        {!isMobileSidebarOpen && <div {...mobileMenuEdgeSwipe} className="cashier-sidebar__edge lg:hidden" aria-hidden="true" />}
        {isMobileSidebarOpen && (
          <FeatureErrorBoundary label="Menu principal">
            <React.Suspense fallback={null}>
              <CashierMobileSidebar
                unread={chatUnreadCount} openChat={() => setIsChatDrawerOpen(true)}
                newSalesBlocked={Boolean(paymentBlock)}
                isMobileSidebarOpen={isMobileSidebarOpen}
                setIsMobileSidebarOpen={setIsMobileSidebarOpen}
                setIsOperatorDrawerOpen={setIsOperatorDrawerOpen}
                turno={turno}
                turnoLoadState={turnoLoadState}
                setShowAbrirModal={setShowAbrirModal}
                planId={currentPlanId}
                entitlements={planEntitlements}
                showSalon={showSalon}
                showPhysicalConfig={presencialEnabled}
                hasOnlineMenu={hasOnlineMenu}
                isWsConnected={isWsConnected}
                isSidebarTabActive={isSidebarTabActive}
                sidebarOrderCount={sidebarOrderCount} counts={navigationCounts}
                handleSidebarNavigation={handleSidebarNavigation}
                restaurantName={String(restauranteConfig?.nome || 'KÔMA')}
                restaurantLogo={String(restauranteConfig?.logo_url || '')}
              />
            </React.Suspense>
          </FeatureErrorBoundary>
        )}

        <CashierDesktopSidebar
          onToday={activeTab === 'inicio'} unread={chatUnreadCount} openChat={() => setIsChatDrawerOpen(true)}
          newSalesBlocked={Boolean(paymentBlock)}
          setIsOperatorDrawerOpen={setIsOperatorDrawerOpen}
          turno={turno}
          turnoLoadState={turnoLoadState}
          setShowAbrirModal={setShowAbrirModal}
          planId={currentPlanId}
          entitlements={planEntitlements}
          showSalon={showSalon}
                showPhysicalConfig={presencialEnabled}
          hasOnlineMenu={hasOnlineMenu}
          isWsConnected={isWsConnected}
          isSidebarTabActive={isSidebarTabActive}
          sidebarOrderCount={sidebarOrderCount} counts={navigationCounts}
          handleSidebarNavigation={handleSidebarNavigation}
          restaurantName={String(restauranteConfig?.nome || 'KÔMA')}
          restaurantLogo={String(restauranteConfig?.logo_url || '')}
        />

        <main className={"cashier-main min-w-0 min-h-0 flex-1 bg-koma-canvas flex flex-col w-full"}>
          <header
            className="cashier-topbar h-14 border-b border-koma-border bg-koma-panel px-4 sm:px-6 flex items-center justify-between shrink-0"
            data-catalog-header={hasCatalogHeader}
            data-online-menu-header={hasOnlineMenuHeader}
          >
            <div className={"cashier-topbar__identity flex items-center gap-2"}>
              <button
                type="button"
                onClick={() => setIsMobileSidebarOpen(true)}
                className={"lg:hidden p-1.5 bg-koma-raised hover:bg-koma-card text-emerald-700 dark:text-emerald-400 rounded-xl border border-koma-border flex items-center justify-center cursor-pointer shrink-0"}
                title="Abrir Menu do Caixa"
                aria-label="Abrir menu principal"
                aria-controls="mobile-caixa-sidebar"
                aria-expanded={isMobileSidebarOpen}
                id="btn-mobile-caixa-sidebar-open"
              >
                <Menu size={16} />
              </button>
              <h2
                aria-hidden={activeTab === 'clientes' || isSidebarTabActive('relatorios_visao_geral') || undefined}
                role={isSidebarTabActive('estoque_inventario') ? 'presentation' : undefined}
                className="cashier-topbar__title"
              >
                {activeTab === 'inicio' && 'Início'}
                {(activeTab === 'relatorios' || activeTab === 'dashboard') && 'Relatórios'}
                {activeTab === 'operacao' && 'Pedidos'}
                {activeTab === 'cardapio' && 'Cardápio'}
                {activeTab === 'estoque' && 'Estoque'}
                {activeTab === 'financeiro' && 'Caixa'}
                {activeTab === 'clientes' && 'Relacionamento'}
                {(activeTab === 'permissoes_cargos' || (activeTab === 'configuracoes' && activeSubTab === 'equipe')) && 'Equipe'}
                {(activeTab === 'impressao_salao' || (activeTab === 'configuracoes' && activeSubTab === 'impressoras')) && 'Configurações'}
                {(activeTab === 'assinatura_pix' || (activeTab === 'configuracoes' && activeSubTab === 'planos')) && 'Conta & assinatura'}
                {hasOnlineMenuHeader && 'Cardápio online'}
              </h2>
              {hasCatalogHeader && <div ref={catalogHeaderRef} className="cashier-topbar__catalog-slot" />}
              <img className="cashier-topbar__art" src="/brand/cashier/cashier-counter-v1.svg" alt="" aria-hidden="true" width="80" height="48" />
              <div className="cashier-topbar__status" role="status" aria-live="polite" aria-atomic="true">
                {toastData && toastData.type !== 'error' && (
                  <span className="cashier-topbar__status-message" data-testid="cashier-status-notice" data-tone={toastData.type}>
                    {toastData.msg}
                  </span>
                )}
              </div>
            </div>

            <div className={"cashier-topbar__actions flex items-center gap-2 shrink-0"}>
              <div ref={billingToolbarRef} className="contents" />
              <CashierHeaderTools
                key={hasCatalogHeader ? 'catalog' : hasOnlineMenuHeader ? 'online-menu' : 'default'}
                compact={hasCatalogHeader || hasOnlineMenuHeader || !['inicio','operacao','financeiro','cardapio'].includes(activeTab)}
              >
                <CashierThemeToggle theme={theme} />
                <CashierTextSizeToggle size={fontSize} onChange={changeFontSize} />
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className={clsx(
                    'cashier-topbar__control flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border',
                    isFullscreen
                      ? 'bg-emerald-100 text-emerald-800 border-emerald-400 hover:bg-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/40 dark:hover:bg-emerald-500/30'
                      : 'bg-koma-raised text-koma-secondary border-koma-border hover:bg-koma-card hover:text-koma-foreground',
                  )}
                  title={isFullscreen ? 'Sair do Modo PDV Tela Cheia' : 'Entrar no Modo PDV Tela Cheia'}
                  aria-label={isFullscreen ? 'Sair do modo PDV em tela cheia' : 'Entrar no modo PDV em tela cheia'}
                  aria-pressed={isFullscreen}
                  id="btn-modo-pdv-fullscreen"
                >
                  {isFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                  <span className={"hidden sm:inline"}>{isFullscreen ? 'Sair da Tela Cheia' : 'Modo PDV'}</span>
                </button>
              </CashierHeaderTools>
              <button
                  type="button"
                  onClick={() => setIsChatDrawerOpen(true)}
                  className={clsx(
                    'cashier-topbar__control cashier-topbar__control--chat flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer border relative',
                    chatUnreadCount > 0
                      ? 'bg-emerald-500/15 text-emerald-700 border-emerald-500/40 dark:text-emerald-300 hover:bg-emerald-500/25'
                      : 'bg-koma-raised text-koma-secondary border-koma-border hover:bg-koma-card hover:text-koma-foreground',
                  )}
                  title="Conversas dos Pedidos"
                  aria-label={`Abrir conversas dos pedidos${chatUnreadCount > 0 ? `, ${chatUnreadCount} mensagens não lidas` : ""}`}
                  id="btn-caixa-conversas-drawer"
                  data-unread={chatUnreadCount > 0}
                >
                  <MessageSquare size={15} />
                  <span>Conversas</span>
                  {chatUnreadCount > 0 && (
                    <span role="status" aria-live="polite" className="cashier-chat-unread-badge">
                      {chatUnreadCount}
                    </span>
                  )}
                </button>
            </div>
          </header>

          <FeatureErrorBoundary label="Notificações">
            <React.Suspense fallback={null}>
              <StaffPushNotifications key={authHeaders.Authorization} apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} onOpenOrders={() => handleSidebarNavigation('vendas_pedidos')} />
            </React.Suspense>
          </FeatureErrorBoundary>

          <FeatureErrorBoundary label="Aviso de cobrança">
            <React.Suspense fallback={null}>
              <KomaBillingNotice
                key={billingIdentity}
                desktopSlotRef={billingToolbarRef}
                startNoticeSlot={activeTab === 'inicio' ? startBillingSlot : null}
                onSalesRestriction={onSalesRestriction}
                salesBannerVisible={activeTab === 'operacao'}
                apiBaseUrl={apiBaseUrl}
                authHeaders={authHeaders}
                onOpenBilling={(_consolidated, focusContent) => {
                  setActiveTab('assinatura_pix');
                  setActiveSubTab('meu_plano');
                  if (focusContent) cashierContentRef.current?.focus({ preventScroll: true });
                }}
              />
            </React.Suspense>
          </FeatureErrorBoundary>

          {restauranteConfig?.cardapio_teste_disponivel === true && (
            <FeatureErrorBoundary label="Cardápio de teste">
              <React.Suspense fallback={<div className="min-h-11" role="status" aria-label="Carregando acesso de teste" />}>
                <CashierQaMenuActions apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} showToast={showToast} />
              </React.Suspense>
            </FeatureErrorBoundary>
          )}

          {activeTab === 'operacao' && paymentBlock && (
            <section data-testid="koma-sales-restriction" className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--koma-danger-border)] bg-[var(--koma-danger-bg)] px-4 py-2 sm:px-6">
              <div className="min-w-0" role="status">
                <div className="flex items-center gap-2 text-sm font-bold text-koma-foreground">
                  <Lock size={15} className="shrink-0 text-[var(--koma-danger-text)]" aria-hidden="true" />
                  <span>Novas vendas bloqueadas por falta de pagamento</span>
                </div>
                <p className="mt-0.5 text-xs text-koma-secondary">Pedidos em andamento, recebimentos e fechamento de caixa continuam disponíveis.{!paymentBlock.canManageBilling && ' Procure o administrador do restaurante.'}</p>
              </div>
              {paymentBlock.canManageBilling && (
                <button type="button" className="min-h-11 rounded-lg border border-[var(--koma-danger-border)] bg-koma-panel px-3 text-xs font-bold text-koma-foreground hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]" onClick={() => {
                  setActiveTab('assinatura_pix');
                  setActiveSubTab('meu_plano');
                  cashierContentRef.current?.focus({ preventScroll: true });
                }}>Conta & assinatura</button>
              )}
            </section>
          )}

          <CashierSubNavigation
            newSalesBlocked={Boolean(paymentBlock)}
            activeTab={activeTab}
            activeSubTab={activeSubTab}
            planId={currentPlanId}
            entitlements={planEntitlements}
            showSalon={showSalon}
                showPhysicalConfig={presencialEnabled}
            setupMode={setupMode}
            onNavigate={handleSidebarNavigation}
            counts={navigationCounts}
          />

          <div ref={cashierContentRef} tabIndex={-1} className={clsx("cashier-content min-w-0 min-h-0 flex-1 p-5 pb-20 lg:pb-5 relative", (activeTab === "inicio" || activeTab === "financeiro" || activeTab === "relatorios" || activeTab === "cardapio_digital" || (activeTab === "operacao" && activeSubTab === "pedidos")) && "cashier-content--aligned")}>
            {isOperationalShiftBlocked && (
              <div data-testid="cashier-shift-blocker" className={"cashier-shift-blocker absolute inset-0 bg-koma-page z-50 flex flex-col items-center justify-center text-center p-6 space-y-4"}>
                <div className={clsx('p-4 bg-koma-panel rounded-full border', cashShiftUiState === 'closed' ? 'border-koma-warning-border text-koma-warning-text' : 'border-koma-border text-koma-muted')}>
                  {cashShiftUiState === 'loading' ? <Loader2 size={32} className="animate-spin" /> : <Lock size={32} />}
                </div>
                <div className="space-y-1 max-w-sm">
                  <h3 className={"text-base font-bold text-koma-foreground"}>
                    {cashShiftUiState === 'closed'
                      ? 'Turno de caixa fechado'
                      : cashShiftUiState === 'error'
                        ? 'Não foi possível confirmar o turno'
                        : 'Sincronizando turno de caixa'}
                  </h3>
                  <p className="text-xs text-koma-muted leading-relaxed">
                    {cashShiftUiState === 'closed'
                      ? 'Abra o turno para registrar pedidos, operar o salão e confirmar preparos.'
                      : cashShiftUiState === 'error'
                        ? 'Confira a conexão antes de registrar vendas ou alterar pedidos.'
                        : 'Confirmando o estado real do caixa antes de liberar a operação.'}
                  </p>
                </div>
                {cashShiftUiState === 'closed' && (
                  <button type="button" onClick={() => setShowAbrirModal(true)} className="koma-workspace-primary">
                    Abrir caixa
                  </button>
                )}
                {cashShiftUiState === 'error' && (
                  <button type="button" onClick={() => { void fetchTurno(); void fetchTurnoResumo(); }} className="min-h-11 rounded-xl border border-koma-border bg-koma-raised px-5 py-2.5 text-sm font-bold text-koma-foreground hover:bg-koma-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)] cursor-pointer">
                    Tentar novamente
                  </button>
                )}
              </div>
            )}

            <div className="contents" inert={isOperationalShiftBlocked}>
            {activeTab === 'inicio' && (
              <FeatureErrorBoundary label="Início">
              <React.Suspense fallback={<div role="status" aria-label="Carregando panorama" className="min-h-[630px] w-full space-y-6"><div className="h-11 border-b border-koma-border" /><div className="h-24 bg-koma-raised" /><div className="h-72 bg-koma-raised" /></div>}>
              <CashierHojeWorkspace
                key={billingIdentity}
                viewState={todayViewRef.current.value}
                billingNoticeRef={setStartBillingSlot}
                operationalNotices={canSeeCycleNotice ? (
                  <FeatureErrorBoundary label="Avisos">
                    <React.Suspense fallback={null}>
                      <CycleRealignmentNotice key={billingIdentity} apiBaseUrl={apiBaseUrl} authorization={authHeaders.Authorization!} />
                    </React.Suspense>
                  </FeatureErrorBoundary>
                ) : null}
                apiBaseUrl={apiBaseUrl}
                authorization={authHeaders.Authorization || ''}
                hasAdvancedReports={hasAdvancedReports}
                onlineMenu={hasOnlineMenu}
                activeOrderTypes={rawOrderTypes}
                presencialControl={presencialControl}
                hasPresencialPending={hasLocalServiceWork||hasLocalPendingPayment}
                restaurantId={Number.isInteger(restId) && restId > 0 ? restId : null}
                restaurantSlug={typeof restauranteConfig?.slug === 'string' ? restauranteConfig.slug : null}
                restaurantName={typeof restauranteConfig?.nome === 'string' ? restauranteConfig.nome : null}
                operationalAlerts={todayAlerts}
                onOpenShift={() => setShowAbrirModal(true)}
                shiftState={cashShiftUiState}
                shiftDurationMinutes={isTurnoResumoReady ? turnoResumo?.tempo_aberto_minutos : undefined}
                shiftOperator={isTurnoResumoReady ? turnoResumo?.operador_nome ?? undefined : undefined}
                shiftCashBalance={isTurnoResumoReady ? turnoResumo?.saldo_esperado_dinheiro : undefined}
                nowTimestamp={nowTimestamp}
                queueOldestMinutes={(() => {
                  const ages=pendingAcceptanceOrders.flatMap(order => {
                    const timestamp=normalizeOperationalTimestamp(order.created_at || order.criadoEm,nowTimestamp);
                    return timestamp!==null&&!order.scheduledFor&&!order.ifoodPreparationStartsAt&&timestamp<=nowTimestamp ? [(nowTimestamp-timestamp)/60000] : [];
                  });
                  return ages.length?Math.max(...ages):undefined;
                })()}
                chatHealth={chatUnreadStatus}
                unreadCount={chatUnreadCount}
                unreadAgeLabel={oldestUnreadLabel(oldestUnreadAt,nowTimestamp)}
                waitingConversations={waitingConversations}
                waitingSince={oldestWaitingAt}
                forgottenShift={isTurnoResumoReady && Boolean(turnoResumo?.turno_esquecido)}
                queueState={deliveryOrdersLoadState}
                pendingOrders={pendingAcceptanceOrders}
                onNavigate={(id) => { if (id === 'hoje_conversas') setIsChatDrawerOpen(true); else if(id==='hoje_fila'){handleSidebarNavigation('vendas_pedidos');setIsDrawerOpen(true);} else handleSidebarNavigation(id); }}
                canNavigate={(id) => id === 'hoje_conversas' || (!setupMode && getCashierSidebarGroupsForPlan(currentPlanId, planEntitlements, showSalon, presencialEnabled).some(group => group.items.some(item => item.id === (id==='hoje_fila'?'vendas_pedidos':id) || item.children?.some(child => child.id === (id==='hoje_fila'?'vendas_pedidos':id)))))}
                onOpenStoreControl={openQuickStoreControl}
                onRetry={() => { void fetchTurno(); void fetchTurnoResumo(); void fetchDeliveryOrders(); void refreshChatUnreadCount(); }}
              />
              </React.Suspense>
              </FeatureErrorBoundary>
            )}
            {activeTab === 'financeiro' && activeSubTab === 'pix_online' && (
              <FeatureErrorBoundary label="Recebimentos Pix">
                <React.Suspense fallback={<div role="status" className="p-5 text-koma-muted">Carregando informações…</div>}>
                  <PixReceipts
                    key={billingIdentity + ':' + (pixSelection?.revision ?? 0)}
                    initialFilters={pixSelection?.scope === billingIdentity ? pixSelection.filters : undefined}
                    onFiltersChange={rememberPixFilters}
                    shiftOpen={cashShiftUiState === 'loading' || cashShiftUiState === 'error' ? undefined : cashShiftUiState === 'open'}
                    onOpenShift={cashShiftUiState === 'closed' ? () => setShowAbrirModal(true) : undefined}
                    onReports={hasAdvancedReports && canAccessSection('relatorios_financeiro') ? () => handleSidebarNavigation('relatorios_financeiro') : undefined}
                    apiBaseUrl={apiBaseUrl}
                    authHeaders={authHeaders}
                    canOpenOrder={id => deliveryOrdersLoadState === 'loaded' && deliveryOrders.some(order => String(order.id) === id)}
                    onOpenOrder={id => {
                      const order = deliveryOrders.find(row => String(row.id) === id);
                      if (order) openDeliveryOrderDetails(order);
                    }}
                    onManage={!setupMode && getCashierSidebarGroupsForPlan(currentPlanId, planEntitlements, showSalon, presencialEnabled)
                      .some(group => group.items.some(item => item.children?.some(child => child.id === 'config_integracoes')))
                      ? () => handleSidebarNavigation('config_integracoes') : undefined}
                  />
                </React.Suspense>
              </FeatureErrorBoundary>
            )}
            {(() => {
              const pendingId = getPendingSubtabFeatureId(activeTab, activeSubTab);
              const pendingFeature = pendingId ? getPendingFeatureMeta(pendingId) : undefined;
              if (!pendingFeature) return null;
              return (
                <FeatureErrorBoundary label="Recurso em preparação">
                  <React.Suspense fallback={<div role="status" className="p-5 text-koma-muted">Carregando informações…</div>}>
                    <PendingFeaturePlaceholder
                      feature={pendingFeature}
                      locked={isFeatureLockedForCapabilities(
                        pendingFeature.id,
                        planEntitlements as Readonly<Record<string, boolean | undefined>> | undefined,
                      )}
                    />
                  </React.Suspense>
                </FeatureErrorBoundary>
              );
            })()}
            {activeTab === 'operacao' && activeSubTab === 'historico_pedidos' && (
              <FeatureErrorBoundary label="Histórico">
                <React.Suspense fallback={<div role="status" className="p-5 text-koma-muted">Carregando histórico…</div>}>
                  <CashierShiftOrderHistory
                    key={`${billingIdentity}:${turno?.id ?? 'sem-turno'}`}
                    apiBaseUrl={apiBaseUrl}
                    authorization={authHeaders.Authorization}
                    shiftState={cashShiftUiState}
                    onRetryShift={() => { void fetchTurno(); void fetchTurnoResumo(); }}
                  />
                </React.Suspense>
              </FeatureErrorBoundary>
            )}
            {activeTab === 'operacao' && activeSubTab === 'pedidos' && (
              <>
                {fetchError && (
                  <div role="alert" className="orders-digital-sync">
                    <p>Não foi possível atualizar mesas e pedidos ({fetchError}).</p>
                    {onRefreshOrders && <button type="button" onClick={() => void onRefreshOrders()}>Tentar novamente</button>}
                  </div>
                )}
                {deliveryOrdersLoadState === 'loading' && (
                  <div role="status" data-testid={hasDeliverySnapshot ? undefined : 'cashier-orders-loading'} className="orders-digital-sync">
                    {hasDeliverySnapshot ? 'Atualizando pedidos digitais…' : 'Carregando pedidos…'}
                  </div>
                )}
                {deliveryOrdersLoadState === 'error' && !navigator.onLine && (
                  <div role="alert" className="orders-digital-sync">Sem rede · Exibindo a última leitura</div>
                )}
                {deliveryOrdersLoadState === 'error' && navigator.onLine && (
                  <div role="alert" className="orders-digital-sync">
                    <p>{hasDeliverySnapshot ? 'Pedidos digitais desatualizados. Os últimos dados continuam visíveis.' : 'Não foi possível carregar os pedidos digitais.'}</p>
                    <button type="button" onClick={() => void fetchDeliveryOrders()}>Tentar novamente</button>
                  </div>
                )}
                {ordersVisible && <CaixaOrdersWorkspace
                  blocked={cashShiftUiState !== 'open'}
                  pixConferenceTrigger={
                    <React.Suspense fallback={null}>
                      <DirectPixPendingPanel apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} onRefreshOrders={onRefreshOrders} />
                    </React.Suspense>
                  }
                  hasLocalServiceWork={hasLocalServiceWork}
                  columns={cashierOrderColumns}
                  pendingCashPayments={pagamentosPendentes.map((pag) => {
                    const comandaMesa = orders.find((order) => order.id === pag.comanda_id);
                    return { ...pag, mesaNum: comandaMesa ? comandaMesa.mesaId : '?' };
                  })}
                  search={{ query: searchQuery, onChange: setSearchQuery }}
                  acceptance={{
                    orders: pendingAcceptanceOrders,
                    pendingOrderIds: pendingDeliveryOrderIds,
                    automatic: autoAccept,
                    state: acceptancePolicy.acceptanceState,
                    onRetry: acceptancePolicy.retryAutoAccept,
                    stale: deliveryOrdersLoadState !== 'loaded',
                    drawerOpen: isDrawerOpen,
                    onAutomaticChange: (enabled) => { void updateAutoAccept(enabled); },
                    onDrawerChange: setIsDrawerOpen,
                  }}
                  navigation={{
                    stage: mobileOrdersStage,
                    onStageChange: setMobileOrdersStage,
                    filter: orderLaneFilter,
                    onFilterChange: setOrderLaneFilter,
                    expandedCardIds,
                    onToggleCard: toggleCardExpansion,
                  }}
                  couriers={{
                    options: motoboys,
                    loadState: motoboysLoadState,
                    selectedByOrderId: selectedMotoboys,
                    onChange: (orderId, courierId) => {
                      setSelectedMotoboys((current) => ({ ...current, [orderId]: courierId }));
                    },
                    onRequestReassignment: courierReassignment.request,
                  }}
                  actions={{
                    confirmCashPayment: handleConfirmPendingCashPayment,
                    rejectCashPayment: handleRejectPendingCashPayment,
                    acceptDigitalOrder: handleAcceptPendingDeliveryOrder,
                    rejectDigitalOrder: handleRejectPendingDeliveryOrder,
                    inspectTableOrder: (order) => setSelectedKanbanOrder(order),
                    inspectDigitalOrder: openDeliveryOrderDetails,
                    printConference: handleQuickPrintOrder,
                    markTableItemsReady: handleMarkTableItemsReady,
                    advanceDigitalOrder: handleAdvanceDigitalOrder,
                    dispatchDelivery: handleDespacharKanban,
                    openTablePayment: handleOpenTablePayment,
                    finalizeDigitalOrder: handleFinalizeDigitalOrder,
                  }}
                  isLoading={isLoading}
                  now={nowTimestamp}
                  hasPrinting={hasPrinting}
                  restaurantConfig={restauranteConfig}
                  onToast={showToast}
                />}
              </>
            )}

            <div className="contents" inert={Boolean(paymentBlock)}>
              <DeferredCashierSection active={activeTab === 'operacao' && activeSubTab === 'balcao'} label="Novo pedido" load={loadCashierPdvView} sectionProps={{ activeSubTab, catalogReady, isLoading, pdvTableOptions, pdv, newSalesBlocked: Boolean(paymentBlock) }} />
            </div>
            {paymentBlock && activeTab === 'operacao' && activeSubTab === 'balcao' && (
              <div className="pointer-events-none absolute inset-0 z-40 bg-koma-canvas/80" aria-hidden="true" />
            )}

            {showSalon && activeTab === 'operacao' && activeSubTab === 'mesas' && (
              <FeatureErrorBoundary label="Salão">
                <React.Suspense fallback={null}>
                  <CaixaSalonTab
                    cards={salonTableCards}
                    visibleCards={visibleSalonTableCards}
                    counts={tableStatusCounts}
                    filter={tableStatusFilter}
                    onFilterChange={setTableStatusFilter}
                    search={tableSearch}
                    onSearchChange={setTableSearch}
                    fetchError={fetchError}
                    onRetry={() => {
                      if (typeof document !== 'undefined' && fetchError?.toLowerCase().includes('mesa')) {
                        document.dispatchEvent(new Event('visibilitychange'));
                      }
                      return onRefreshOrders?.();
                    }}
                    actions={{ inspectTable: handleInspectSalonTable, openTableOrder: handleOpenSalonTableOrder, allowNewOrders: presencialEnabled }}
                  />
                </React.Suspense>
              </FeatureErrorBoundary>
            )}

            <DeferredCashierSection
              active={activeTab === 'operacao' && (activeSubTab === 'kds' || activeSubTab === 'preparo' || activeSubTab === 'cozinha')}
              label="Cozinha"
              load={loadCashierKitchen}
              sectionProps={{
                mode: hasDedicatedKds ? 'kds' : 'queue',
                activeSubTab: activeTab === 'operacao' ? activeSubTab : '',
                activeKitchenItems,
                handleUpdateItemStatus,
                handleConfirmTicketReady,
                onRefreshOrders,
              }}
            />

            {activeTab === 'operacao' && activeSubTab === 'retiradas' && (
              <React.Suspense fallback={<div role="status" className="p-5 text-koma-muted">Carregando Retiradas…</div>}>
                <CashierPickups
                  query={searchQuery} setQuery={setSearchQuery}
                  isWsConnected={isWsConnected}
                  activeSubTab={activeSubTab}
                  deliveryOrders={deliveryOrders}
                  deliveryOrdersLoadState={deliveryOrdersLoadState}
                  hasDeliverySnapshot={hasDeliverySnapshot}
                  onRetry={fetchDeliveryOrders}
                  apiBaseUrl={apiBaseUrl}
                  authHeaders={authHeaders}
                  now={nowTimestamp}
                  handleAcceptPendingDeliveryOrder={handleAcceptPendingDeliveryOrder}
                  handleRejectPendingDeliveryOrder={handleRejectPendingDeliveryOrder}
                  handleAdvanceDigitalOrder={handleAdvanceDigitalOrder}
                  handleFinalizeDigitalOrder={handleFinalizeDigitalOrder}
                  openDeliveryOrderDetails={openDeliveryOrderDetails}
                />
              </React.Suspense>
            )}
            </div>

            <DeferredCashierSection
              active={hasAdvancedReports && (activeTab === 'relatorios' || activeTab === 'dashboard' || activeSubTab === 'desempenho')}
              label="Relatórios"
              load={loadCashierReports}
              sectionProps={{
                apiBaseUrl,
                authHeaders,
                activeTab,
                activeSubTab,
                setActiveSubTab,
                showToast,
                deliveryOrders,
                motoboys,
                activeKitchenItems,
                apiCategorias,
                onOpenDeliveriesOperation: () => handleSidebarNavigation('vendas_entregas'),
              }}
            />

            <DeferredCashierSection
              active={activeTab === 'permissoes_cargos'}
              label="Equipe"
              load={loadCashierTeam}
              sectionProps={{
                apiBaseUrl,
                authHeaders,
                activeTab,
                activeSubTab,
                setActiveSubTab,
                showToast,
                motoboys,
                motoboysLoadState,
                hasCourierApp,
                novoMotoboyNome,
                novoMotoboyTelefone,
                setNewMotoboyNome,
                setNewMotoboyTelefone,
                onAddMotoboy: handleAddMotoboy,
                onGenerateCourierLink: handleGerarLinkMotoboy,
                onRevokeCourierAccess: handleRevogarAcessoMotoboy,
                onRefreshMotoboys: fetchMotoboys,
                onOpenDeliveriesOperation: () => handleSidebarNavigation('vendas_entregas'),
              }}
            />

            <DeferredCashierSection
              active={activeTab === 'impressao_salao' && !getPendingSubtabFeatureId(activeTab, activeSubTab)}
              label="Configurações"
              load={loadCashierSettings}
              sectionProps={{
                isWsConnected,
                apiBaseUrl,
                authHeaders,
                activeTab,
                activeSubTab,
                setActiveSubTab,
                showToast,
                setActiveTab,
                hasPrinting,
                hasWaiterApp: presencialEnabled && operationalEntitlementEnabled(planEntitlements, 'waiter_app'),
                presencialEnabled, presencialControl, hasPresencialPending: hasLocalServiceWork||hasLocalPendingPayment,
                salonTables,
                salonTableCards,
                onCreateMesa,
                onCreateMesas,
                onUpdateMesa,
                onDeleteMesa,
                setCheckoutServiceTax,
                settings,
              }}
            />


            <DeferredCashierSection
              active={activeTab === 'assinatura_pix'}
              label="Assinatura"
              load={loadAssinaturaPixTab}
              fallback={activeSubTab === 'meu_plano' ? <SubscriptionLoading /> : undefined}
              sectionProps={{
                currentPlanId,
                hasPrinting,
                hasOnlineMenu,
                entitlements: planEntitlements,
                activeSubTab,
                setActiveSubTab,
                onOpenFiscal: () => handleSidebarNavigation('config_fiscal'),
                isTestPlan: restauranteConfig?.plano_modo_teste === true,
                bannerNotice: planNoticeBanner,
              }}
            />

            <DeferredCashierSection active={activeTab === 'clientes' && !getPendingSubtabFeatureId(activeTab, activeSubTab)} label="Clientes" load={loadCashierCustomers} sectionProps={{ apiBaseUrl, authHeaders, activeTab, activeSubTab, setActiveSubTab, showToast, loyaltyUsers, customersStatus, hasCustomerSnapshot, refreshLoyaltyUsers, totalCustomers, hasMoreCustomers, loadingMoreCustomers, loadMoreCustomers, hasLoyalty, hasCoupons }} />

            <DeferredCashierSection
              active={activeTab === 'cardapio'}
              label="Cardápio"
              load={loadCashierCatalog}
              sectionProps={{
                promotionsFocusPending,
                catalogOperatorId,
                apiBaseUrl,
                authHeaders,
                activeTab,
                activeSubTab,
                setActiveTab,
                setActiveSubTab,
                showToast,
                apiProdutos,
                apiCategorias,
                suggestedProductCode,
                hasOnlineMenu,
                hasPrinting,
                hasLoyalty,
                hasCoupons,
                fetchProdutos,
                fetchCategorias,
                catalogReady,
                restauranteConfig,
                onRefreshCategorias,
                cardapios: catalog.cardapios,
                cardapioAtivoId: catalog.cardapio_ativo_id,
                cardapiosAtivosIds: catalog.cardapios_ativos_ids,
                cardapioAtivoNome: catalog.cardapio_ativo_nome,
                catalogHeaderRef,
                hasCatalogHeader,
              }}
            />

            <DeferredCashierSection active={hasInventory && activeTab === 'estoque' && !getPendingSubtabFeatureId(activeTab, activeSubTab)} label="Estoque" load={loadCashierInventory} sectionProps={{ apiBaseUrl, authHeaders, activeTab, activeSubTab, setActiveSubTab, showToast, apiProdutos, isLoading }} />

            <div className={activeTab === 'financeiro' && (activeSubTab === 'turno_atual' || activeSubTab === 'fluxo') ? 'orders-workspace space-y-4' : 'contents'}>
              {activeTab === 'financeiro' && (activeSubTab === 'turno_atual' || activeSubTab === 'fluxo') && (
                <OperationalBanner
                  id="cash-heading"
                  eyebrow="CAIXA"
                  title="Turno atual"
                  accent={
                    !isTurnoResumoReady
                      ? 'sincronizando'
                      : turnoResumo?.turno_esquecido
                        ? 'precisa de revisão'
                        : turnoResumo?.status === 'aberto'
                          ? 'em ordem'
                          : 'fechado'
                  }
                  description={
                    !isTurnoResumoReady
                      ? 'Confirmando o turno e os valores atuais antes de exibir um estado operacional.'
                      : turnoResumo?.turno_esquecido
                        ? 'Este turno está aberto há mais de 24 horas. Confira os valores e encerre quando possível.'
                        : 'Veja o dinheiro, os recebimentos e o que precisa de atenção.'
                  }
                  metrics={[
                    {
                      label: 'aberto há',
                      value: isTurnoResumoReady && turnoResumo?.status === 'aberto' ? formatDuration(turnoResumo.tempo_aberto_minutos) : '—',
                    },
                    {
                      label: 'ritmo de vendas',
                      value: isTurnoResumoReady && turnoResumo?.status === 'aberto' ? `${formatCompactCurrency(cashSalesPerHour)}/h` : '—',
                    },
                    {
                      label: 'situação do turno',
                      value: cashShiftHealth,
                      valueClassName: !isTurnoResumoReady
                        ? 'text-koma-muted'
                        : turnoResumo?.turno_esquecido
                          ? 'text-amber-600 dark:text-amber-300'
                          : turnoResumo?.status === 'aberto'
                            ? 'text-emerald-600 dark:text-emerald-300'
                            : 'text-koma-muted',
                    },
                  ]}
                />
              )}
              <DeferredCashierSection
                active={activeTab === 'financeiro' && (activeSubTab === 'turno_atual' || activeSubTab === 'fluxo')}
                label="Turno atual"
                load={loadCaixaTurnoAtualTab}
                sectionProps={{
                  onRefundSuccess: async () => { await Promise.allSettled([onRefreshTurnoResumo(), onRefreshOrders()]); },
                  turnoResumo,
                  isLoading: Boolean(isTurnoResumoLoading),
                  hasError: !isTurnoResumoLoading && !turnoResumo && turnoLoadState !== 'loading',
                  onRetry: () => { void fetchTurno(); void fetchTurnoResumo(); },
                  pendingPaymentsCount: pagamentosPendentes.length,
                  pendingPaymentsTotal,
                  onNavigateToFechamento: () => setActiveSubTab('fechamento'),
                  onNavigateToMovimentacoes: () => setActiveSubTab('movimentacoes'),
                  onNavigateToPendingPayments: () => {
                    setActiveTab('operacao');
                    setActiveSubTab('pedidos');
                  },
                  onOpenSangriaModal: () => setShowSangriaModal(true),
                  onOpenSuprimentoModal: () => setShowSuprimentoModal(true),
                  onOpenNovoTurnoModal: () => setShowAbrirModal(true),
                }}
              />
            </div>

            <DeferredCashierSection
              active={movementsVisible}
              label="Movimentações"
              load={loadCaixaMovimentacoesTab}
              sectionProps={{
                movimentacoes: caixaMovimentacoes,
                turnoResumo,
                isLoading: isCaixaMovimentacoesLoading,
                hasError: Boolean(movimentacoesError),
                onRetry: fetchCaixaMovimentacoes,
              }}
            />

            <div className={activeTab === 'financeiro' && (activeSubTab === 'fechamento' || activeSubTab === 'conferencia') ? 'orders-workspace space-y-4' : 'contents'}>
              {activeTab === 'financeiro' && (activeSubTab === 'fechamento' || activeSubTab === 'conferencia') && (
                <>
                  <OperationalBanner
                    id="cash-closing-heading"
                    eyebrow="CAIXA"
                    title="Fechamento"
                    accent={!isTurnoResumoReady ? 'sincronizando' : 'do seu jeito'}
                    description={!isTurnoResumoReady ? 'Confirmando o turno antes de habilitar a conferência.' : 'Use a conferência rápida ou faça uma conferência totalmente cega.'}
                    metrics={[
                      {
                        label: 'aberto há',
                        value: isTurnoResumoReady && turnoResumo?.status === 'aberto' ? formatDuration(turnoResumo.tempo_aberto_minutos) : '—',
                      },
                      {
                        label: 'pagamentos pendentes',
                        value: isTurnoResumoReady ? pagamentosPendentes.length : '—',
                        valueClassName: isTurnoResumoReady && pagamentosPendentes.length > 0 ? 'text-amber-600 dark:text-amber-300' : 'text-koma-muted',
                      },
                      { label: 'valor pendente', value: isTurnoResumoReady ? formatCompactCurrency(pendingPaymentsTotal) : '—' },
                    ]}
                  />
                  {!isTurnoResumoReady && (
                    !isTurnoResumoLoading && turnoLoadState !== 'loading' ? (
                      <div role="alert" className="rounded-2xl border border-koma-danger-border bg-koma-panel p-8 text-center text-koma-foreground space-y-3">
                        <Lock size={22} className="mx-auto text-koma-danger-text" aria-hidden="true" />
                        <p className="text-sm font-bold">Não foi possível confirmar o turno para fechamento</p>
                        <p className="text-xs text-koma-muted">Confira a conexão e tente novamente antes de encerrar o caixa.</p>
                        <button
                          type="button"
                          onClick={() => { void fetchTurno(); void fetchTurnoResumo(); }}
                          className="inline-flex min-h-11 items-center rounded-xl border border-koma-border bg-koma-raised px-4 py-2 text-xs font-bold text-koma-foreground hover:bg-koma-card cursor-pointer"
                        >
                          Tentar novamente
                        </button>
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-koma-border bg-koma-panel p-8 text-center text-koma-muted">
                        <Loader2 size={22} className="mx-auto mb-3 animate-spin" />
                        <p className="text-xs font-bold">Sincronizando turno antes do fechamento...</p>
                      </div>
                    )
                  )}
                </>
              )}
              <DeferredCashierSection
                active={activeTab === 'financeiro' && (activeSubTab === 'fechamento' || activeSubTab === 'conferencia') && isTurnoResumoReady}
                label="Fechamento"
                load={loadCaixaFechamentoTab}
                sectionProps={{
                  isTurnoAberto: turnoResumo?.status === 'aberto',
                  fechamentoResult,
                  turnoResumo,
                  pendingPaymentsCount: pagamentosPendentes.length,
                  pendingPaymentsTotal,
                  hasPrinting,
                  restaurantName: String(restauranteConfig?.nome || 'KÔMA'),
                  onConfirmFechamento: handleConfirmarFechamento,
                  onOpenNovoTurnoModal: () => setShowAbrirModal(true),
                  onNavigateToPendingPayments: () => {
                    setActiveTab('operacao');
                    setActiveSubTab('pedidos');
                  },
                  onNavigateToOpenComandas: () => {
                    setActiveTab('operacao');
                    setActiveSubTab('pedidos');
                  },
                }}
              />
            </div>

            {activeTab === 'operacao' && (activeSubTab === 'entregas' || activeSubTab === 'entregadores') && (
              <React.Suspense fallback={<div role="status" className="p-5 text-koma-muted">Carregando Entregas…</div>}>
                <CashierCouriers
                  query={searchQuery} setQuery={setSearchQuery}
                  isWsConnected={isWsConnected}
                  activeSubTab={activeSubTab}
                  deliveryOrders={deliveryOrders}
                  deliveryOrdersLoadState={deliveryOrdersLoadState}
                  hasDeliverySnapshot={hasDeliverySnapshot}
                  onRetry={fetchDeliveryOrders}
                  selectedMotoboys={selectedMotoboys}
                  setSelectedMotoboys={setSelectedMotoboys}
                  motoboys={motoboys}
                  motoboysLoadState={motoboysLoadState}
                  handleDespacharKanban={handleDespacharKanban}
                  handleFinalizarPedido={handleFinalizeCourierOrder}
                  handleAcceptPendingDeliveryOrder={handleAcceptPendingDeliveryOrder}
                  handleRejectPendingDeliveryOrder={handleRejectPendingDeliveryOrder}
                  handleAdvanceDigitalOrder={handleAdvanceDigitalOrder}
                  openDeliveryOrderDetails={openDeliveryOrderDetails}
                  onRequestCourierReassignment={courierReassignment.request}
                  onRequestFulfillmentConversion={fulfillmentConversion.request}
                  onOpenCourierTeam={() => handleSidebarNavigation('equipe_entregadores')}
                  apiBaseUrl={apiBaseUrl}
                  authHeaders={authHeaders}
                  now={nowTimestamp}
                />
              </React.Suspense>
            )}

            <DeferredCashierSection
              active={(activeTab === 'cardapio_digital' || activeSubTab === 'cardapio_digital') && !getPendingSubtabFeatureId(activeTab, activeSubTab)}
              label="Cardápio online"
              retainInactiveProps
              load={loadCashierOnlineMenu}
              sectionProps={{ apiBaseUrl, authHeaders, activeSubTab, setActiveSubTab, setActiveTab, onOpenPromotions: openPromotionsFromOnlineMenu, hasOnlineMenu, hasLoyalty, hasCoupons, subscriptionBlocked: Boolean(paymentBlock), quickStoreControl, onQuickStoreControlConsumed: consumeQuickStoreControl }}
            />
          </div>
        </main>

        {showAbrirModal && (
          <React.Suspense fallback={null}>
            <CashierOpenShiftDialog
              showAbrirModal={showAbrirModal}
              setShowAbrirModal={setShowAbrirModal}
              handleAbrirCaixa={handleAbrirCaixa}
              saldoInicial={saldoInicial}
              setSaldoInicial={setSaldoInicial}
              isOpeningShift={isOpeningShift}
              errorMsg={errorMsg}
            />
          </React.Suspense>
        )}

        {(selectedOrder || hasOpenedCheckout) && (
          <React.Suspense fallback={null}>
            <CheckoutDialog
              controller={checkout}
              smartPos={smartPos}
              errorMsg={errorMsg}
              taxaServicoAtiva={taxaServicoAtiva}
              serviceTaxRate={serviceTaxRate}
              hasPrinting={hasPrinting}
              restaurantInfo={restauranteConfig as any}
            />
          </React.Suspense>
        )}

        {Boolean(courierReassignment.target) && (
          <React.Suspense fallback={null}>
            <CourierReassignmentDialog
              target={courierReassignment.target}
              couriers={motoboys}
              isSubmitting={courierReassignment.isSubmitting}
              onClose={courierReassignment.close}
              onSubmit={courierReassignment.submit}
            />
          </React.Suspense>
        )}

        {Boolean(fulfillmentConversion.target) && (
          <React.Suspense fallback={null}>
            <FulfillmentConversionDialog
              target={fulfillmentConversion.target}
              isSubmitting={fulfillmentConversion.isSubmitting}
              onClose={fulfillmentConversion.close}
              onSubmit={fulfillmentConversion.submit}
              onPreview={fulfillmentConversion.preview}
            />
          </React.Suspense>
        )}

        {selectedKanbanOrder && (
          <React.Suspense fallback={null}>
            <KanbanOrderDetails
            order={selectedKanbanOrder}
            pixContext={canAccessSection('caixa_pix_online') ? { apiBaseUrl, authorization: authHeaders.Authorization } : undefined}
            nextAction={detailAction ?? null}
            saveObservation={saveItemObservation}
          removeItem={removeOrderItem}
            canChangeFulfillment={fulfillmentConversion.canChange}
            checkingFulfillment={fulfillmentConversion.checking}
            fulfillmentCheckFailed={fulfillmentConversion.checkFailed}
            hasPrinting={hasPrinting}
            restaurantConfig={restauranteConfig}
            taxaServicoAtiva={taxaServicoAtiva}
            serviceTaxRate={serviceTaxRate}
            onToast={showToast}
            tableMovement={selectedKanbanOrder.contextoSalao ? getTableMovementContext(selectedKanbanOrder) : undefined}
            salonActions={selectedSalonCard ? {
              addConsumption: () => {
                handleOpenSalonTableOrder(selectedSalonCard.table.id);
                setSelectedKanbanOrder(null);
              },
              receive: () => {
                handleReceiveSalonTable(selectedSalonCard.tableOrders);
                setSelectedKanbanOrder(null);
              },
              canReceive: selectedSalonCard.tableOrders.length > 0,
            } : undefined}
            transfer={{
              targetId: tableTransferTargetId,
              onTargetChange: setTableTransferTargetId,
              isTransferring: isTransferringTable,
              tables: pdvTableOptions.map(({ table, isOccupied, total }) => ({
                id: table.id,
                nome: table.nome,
                isOccupied,
                total,
              })),
            }}
            actions={{
              close: () => setSelectedKanbanOrder(null),
              advanceDigitalOrder: handleAdvanceSelectedKanbanOrder,
              reprintProduction: handleReprintSelectedKanbanProduction,
              printFullTable: handlePrintSelectedKanbanTable,
              printTableValues: handlePrintSelectedKanbanValues,
              transferTable: handleTransferSelectedKanbanTable,
              mergeTable: handleMergeSelectedKanbanTable,
              associateTable: handleAssociateSelectedKanbanTable,
              convertDeliveryToPickup: () => fulfillmentConversion.request({
                id: selectedKanbanOrder.comandaId || selectedKanbanOrder.id,
                numeroPedido: selectedKanbanOrder.numeroPedido,
                tableId: selectedKanbanOrder.mesaId,
              }),
              cancelConsumption: handleCancelSelectedKanbanConsumption,
              cancelOrder: handleCancelSelectedKanbanOrder,
            }}
            />
          </React.Suspense>
        )}

        {Boolean(cancelConsumptionTarget) && (
          <React.Suspense fallback={null}>
            <CashierCancelConsumptionDialog
              apiBaseUrl={apiBaseUrl}
              authorization={authHeaders.Authorization}
              cancelConsumptionTarget={cancelConsumptionTarget}
              setCancelConsumptionTarget={setCancelConsumptionTarget}
              isCancellingTable={isCancellingTable}
              cancelTableReason={cancelTableReason}
              setCancelTableReason={setCancelTableReason}
              handleCancelTableConsumption={handleCancelTableConsumption}
            />
          </React.Suspense>
        )}

        {showSangriaModal && (
          <React.Suspense fallback={null}>
            <LazySangriaModal
              saldoDisponivelDinheiro={isTurnoResumoReady ? (turnoResumo?.saldo_esperado_dinheiro || 0) : 0}
              onClose={() => setShowSangriaModal(false)}
              onSubmit={handleRegistrarSangria}
            />
          </React.Suspense>
        )}

        {showSuprimentoModal && (
          <React.Suspense fallback={null}>
            <LazySuprimentoModal onClose={() => setShowSuprimentoModal(false)} onSubmit={handleRegistrarSuprimento} />
          </React.Suspense>
        )}

        {isOperatorDrawerOpen && (
          <FeatureErrorBoundary label="Menu do operador">
            <React.Suspense fallback={null}>
              <CashierOperatorDrawer
                isOperatorDrawerOpen={isOperatorDrawerOpen}
                setIsOperatorDrawerOpen={setIsOperatorDrawerOpen}
                activeWaiterNome={activeWaiterNome}
                handleLogoutOperator={handleLogoutOperator}
                onOpenSubscription={setupMode ? undefined : () => handleSidebarNavigation('assinatura_pix')}
                onRefreshOrders={onRefreshOrders}
                showToast={showToast}
                restaurantName={String(restauranteConfig?.nome || 'KÔMA')}
                isWsConnected={isWsConnected}
                soundEnabled={soundEnabled}
                toggleSound={toggleSound}
                audioReady={audioReady}
                activateAudio={activateAudio}
              />
            </React.Suspense>
          </FeatureErrorBoundary>
        )}

        <DeferredCashierSection
          key={authHeaders.Authorization}
          active={isChatDrawerOpen}
          label="Conversas"
          load={loadCashierConversationsDrawer}
          sectionProps={{
            authorization: authHeaders.Authorization || "",
            isOpen: isChatDrawerOpen,
            realtimeEvent: chatRealtimeEvent,
            realtimeHealth: chatUnreadStatus,
            draftScope: `${Number.isFinite(restId) ? restId : 'tenant'}:${turno?.id ?? 'no-shift'}`,
            onClose: () => setIsChatDrawerOpen(false),
            onInspectOrder: (pedidoId: string) => {
              handleSidebarNavigation('vendas_pedidos');
              const target = deliveryOrders.find((o) => o.id === pedidoId);
              if (target) openDeliveryOrderDetails(target);
            },
            totalUnread: chatUnreadCount,
            onRefreshUnread: refreshChatUnreadCount,
          }}
        />

        <CashierMobileBottomBar
          newSalesBlocked={Boolean(paymentBlock)}
          activeTab={activeTab}
          activeSubTab={activeSubTab}
          dedicatedKds={hasDedicatedKds}
          onNavigate={(navigationId) => handleSidebarNavigation(navigationId)}
          onOpenMenu={() => setIsMobileSidebarOpen(true)}
          orderCount={sidebarOrderCount}
          kitchenCount={preparingKitchenTicketCount}
          shiftOpen={turno?.status === 'aberto'}
        />

      </SidebarProvider>
      </AvailabilityProvider>
    </div>
  );
}

export const MemoizedCaixaPanel = React.memo(CaixaPanel);
