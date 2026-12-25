import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { BrandConfig } from '../../../cardapio/CardapioTypes';
import { getDeliveryQuote } from '../../../cardapio/deliveryPresentation';
import type { PaymentMethod } from '../../../cardapio/paymentMethods';
import type { CatalogCategory } from '../../../catalog/catalog';
import { fetchCardapioDigitalConfig } from '../online-menu/cardapioDigitalConfigClient';
import { getSellableProducts, isProductSellable } from '../../../catalog/catalog';
import { projectCashierSalonTables } from '../../../domain/cashierSalonProjection';
import {
  EMPTY_DELIVERY_ADDRESS,
  type DeliveryAddressDraft,
  deliveryAddressDraftToSnapshot,
  formatDeliveryAddressLegacy,
  getDeliveryAddressValidationError,
  parseDeliveryAddressLegacy,
} from '../../../domain/deliveryAddress';
import { calculateCatalogModifierIdsSurcharge } from '../../../domain/modifierPricing';
import { getEffectiveProductPrice } from '../../../domain/productMerchandising';
import { smartSearchMatch } from '../../../domain/search';
import { Product } from '../../../types';
import { formatApiError } from '../../../utils/apiError';
import { makeOperationKey, operationalFetch } from '../../../utils/operationalRequest';
import type { CaixaPanelProps, CashierNotice, CashierTab } from '../cashierContracts';
import { formatCompactCurrency } from '../cashierPresentation';
import type { PromotionPartSelection } from '../../../cardapio/promotionComposition';
import {
  allocatePdvOptimisticItemPrices,
  calculatePdvCartPricing,
  extractPdvPromotionOrderFields,
  extractPromotionsPayload,
  filterActivePdvPromotions,
  findConflictingPdvPromotion,
  getNextPdvPromotionTransition,
  partSelectionToPdvCartFields,
  removePdvPromotionInstanceAt,
  type PdvPromotion,
} from './pdvPromotions';
import {
  createEmptyCustomerState,
  handleCustomerPhoneUpdate,
  handleCustomerLookupSuccess,
  handleCustomerLookupNotFound,
  handleCustomerLookupError,
  handleOrderTypeSwitch,
  handleManualAddressUpdate,
  handleOrderSubmissionRecovery,
  type CustomerSessionState,
} from './cashierCustomerLookup';

export type PdvModifierSelection = {
  id: string;
  nome: string;
  preco: number;
};

export type PdvOrderType = 'pickup' | 'delivery' | 'dine_in';
const DEFAULT_PDV_ORDER_TYPES: readonly PdvOrderType[] = ['pickup', 'delivery', 'dine_in'];

export type PdvCartItem = {
  product: Product;
  quantity: number;
  obs: string;
  client: string;
  modifierIds?: string[];
  modifiers?: PdvModifierSelection[];
  promotionId?: string;
  promotionInstanceId?: string;
  promotionName?: string;
  promotionPrice?: number;
};

export const pdvCartItemUnitPrice = (item: PdvCartItem) => {
  const base = getEffectiveProductPrice(Number(item.product.preco || 0), item.product.preco_promocional).effectivePrice;
  const groups = (item.product as Product & { grupos_modificadores?: Array<{ id: string; tipo?: string; regra_preco_meio_a_meio?: string; opcoes: Array<{ id: string; preco_adicional?: number; ativo?: boolean }> }> }).grupos_modificadores;
  if (groups && groups.length > 0) {
    const ids = item.modifierIds && item.modifierIds.length > 0
      ? item.modifierIds
      : (item.modifiers || []).map((modifier) => modifier.id);
    return base + calculateCatalogModifierIdsSurcharge(groups, ids);
  }
  return base + (item.modifiers || []).reduce((sum, modifier) => sum + Number(modifier.preco || 0), 0);
};

type Props = {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  activeTab: string;
  activeSubTab: string;
  setActiveTab: (tab: CashierTab) => void;
  setActiveSubTab: (tab: string) => void;
  showToast: CashierNotice;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  onRefreshOrders: CaixaPanelProps['onRefreshOrders'];
  onOptimisticAddOrder: CaixaPanelProps['onOptimisticAddOrder'];
  activeWaiterNome: string;
  applyConfirmedPdvOrder?: (comanda: unknown) => void;
  apiCategorias: CatalogCategory[];
  dynamicMenu: Product[];
  pdvTableOptions: Array<ReturnType<typeof projectCashierSalonTables>[number] & { label: string }>;
  allowedOrderTypes?: readonly PdvOrderType[];
  cardapioAtivoId?: string | null;
  cardapiosAtivosIds?: string[];
};

export function useCashierPdv({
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
  allowedOrderTypes = DEFAULT_PDV_ORDER_TYPES,
  cardapioAtivoId,
  cardapiosAtivosIds,
}: Props) {
  const [balcaoMobileView, setBalcaoMobileView] = useState<'produtos' | 'carrinho'>('produtos');

  const [pdvProductDetailId, setPdvProductDetailId] = useState<string | null>(null);

  const pdvOccupiedTableCount = pdvTableOptions.filter((option) => option.isOccupied).length;

  const [pdvSearch, setPdvSearch] = useState('');

  const [pdvSelectedCategory, setPdvSelectedCategory] = useState<string>('todos');

  const [pdvCart, setPdvCart] = useState<PdvCartItem[]>([]);
  const pdvCartRef = React.useRef(pdvCart);
  pdvCartRef.current = pdvCart;
  const promoInstanceSeqRef = React.useRef(0);
  const [rawPromotions, setRawPromotions] = useState<PdvPromotion[]>([]);
  const [promotionClockMs, setPromotionClockMs] = useState(() => Date.now());
  const activePromotions = useMemo(
    () => filterActivePdvPromotions(rawPromotions, promotionClockMs),
    [rawPromotions, promotionClockMs],
  );
  const [configuringPromotion, setConfiguringPromotion] = useState<PdvPromotion | null>(null);

  const [customerState, setCustomerState] = useState<CustomerSessionState>(createEmptyCustomerState);

  const pdvCustomerName = customerState.name;
  const pdvCustomerPhone = customerState.phone;
  const pdvCustomerId = customerState.customerId;
  const pdvCustomerLookup = customerState.lookupStatus;
  const pdvDeliveryAddress = customerState.deliveryAddress;
  const pdvDeliveryAddressDraft = customerState.deliveryAddressDraft;
  const pdvDeliveryAddressLegacyHint = customerState.deliveryAddressLegacyHint;

  const setPdvCustomerPhone = useCallback((raw: React.SetStateAction<string>) => {
    setCustomerState((prev) => {
      const nextPhone = typeof raw === 'function' ? raw(prev.phone) : raw;
      return handleCustomerPhoneUpdate(prev, nextPhone);
    });
  }, []);

  const setPdvCustomerName = useCallback((raw: React.SetStateAction<string>) => {
    setCustomerState((prev) => {
      const nextName = typeof raw === 'function' ? raw(prev.name) : raw;
      return { ...prev, name: nextName };
    });
  }, []);

  const setPdvCustomerId = useCallback((raw: React.SetStateAction<string | null>) => {
    setCustomerState((prev) => {
      const nextId = typeof raw === 'function' ? raw(prev.customerId) : raw;
      return { ...prev, customerId: nextId };
    });
  }, []);

  const handlePdvDeliveryAddressChange = useCallback((nextAddress: DeliveryAddressDraft) => {
    setCustomerState((prev) => handleManualAddressUpdate(prev, nextAddress));
  }, []);

  const [pdvCustomerCPF, setPdvCustomerCPF] = useState('');

  const allowedPdvOrderTypes = allowedOrderTypes.length > 0 ? allowedOrderTypes : DEFAULT_PDV_ORDER_TYPES;
  const [pdvOrderType, setPdvOrderTypeState] = useState<PdvOrderType>(
    () => (allowedPdvOrderTypes.includes('pickup') ? 'pickup' : allowedPdvOrderTypes[0] || 'pickup'),
  );
  const setPdvOrderType = useCallback((nextType: PdvOrderType) => {
    if (allowedPdvOrderTypes.includes(nextType)) {
      setPdvOrderTypeState(nextType);
      setCustomerState((prev) => handleOrderTypeSwitch(prev, nextType));
      if (nextType !== 'dine_in') setPdvTargetMesaId(0);
    }
  }, [allowedPdvOrderTypes]);

  const [changeFor, setChangeFor] = useState('');
  const [pdvPaymentMethod, setPdvPaymentMethod] = useState<PaymentMethod | null>(null);

  const [pdvDeliveryConfig, setPdvDeliveryConfig] = useState<{
    freteGratisValor: number;
    tipoTaxaEntrega: string;
    taxaEntregaPadrao: number;
    tabelaTaxasBairros: Array<{ bairro: string; taxa: number }>;
    tabelaTaxasKm?: BrandConfig['tabelaTaxasKm'];
  } | null>(null);

  const pdvItemsSubtotal = useMemo(
    () => calculatePdvCartPricing(pdvCart, activePromotions).itemsSubtotal,
    [pdvCart, activePromotions],
  );

  const pdvDeliveryQuote = useMemo(
    () =>
      pdvDeliveryConfig
        ? getDeliveryQuote(pdvDeliveryConfig, pdvItemsSubtotal, pdvDeliveryAddressDraft.bairro)
        : { fee: 0, awaitingNeighborhood: false },
    [pdvDeliveryConfig, pdvItemsSubtotal, pdvDeliveryAddressDraft.bairro],
  );

  const pdvDeliveryFee = pdvOrderType === 'delivery' ? Number(pdvDeliveryQuote.fee || 0) : 0;

  const pdvNeighborhoodOptions = useMemo(() => {
    const rows = pdvDeliveryConfig?.tabelaTaxasBairros ?? [];
    return rows
      .filter((row) => row.bairro && row.bairro.trim())
      .map((row) => ({
        value: row.bairro.trim(),
        label: `${row.bairro.trim()} (${formatCompactCurrency(Number(row.taxa || 0))})`,
      }));
  }, [pdvDeliveryConfig]);

  const loadPdvDeliveryConfig = useCallback(async (force = false, signal?: AbortSignal) => {
    const authorization = authHeaders.Authorization || '';
    const restaurantHeader = authHeaders['X-Restaurant-Id'];
    const restaurantId = restaurantHeader ? Number(restaurantHeader) || undefined : undefined;
    try {
      const data = await fetchCardapioDigitalConfig<Record<string, any>>(apiBaseUrl, authorization, {
        restaurantId,
        force,
        signal,
      });
      if (signal?.aborted || !data || typeof data !== 'object') return;
      const rawNeighborhoods = Array.isArray(data.tabela_taxas_bairros) ? data.tabela_taxas_bairros : [];
      const tabelaTaxasBairros = rawNeighborhoods
        .map((row: any) => ({
          bairro: String(row?.bairro || '').trim(),
          taxa: Number(row?.taxa || 0),
        }))
        .filter((row: { bairro: string; taxa: number }) => row.bairro.length > 0 && Number.isFinite(row.taxa) && row.taxa >= 0);
      setPdvDeliveryConfig({
        freteGratisValor: Number(data.frete_gratis_valor || 0),
        tipoTaxaEntrega: String(data.tipo_taxa_entrega || (tabelaTaxasBairros.length > 0 ? 'bairro' : 'fixa')),
        taxaEntregaPadrao: Number(data.taxa_entrega_fixa ?? data.taxa_entrega_padrao ?? 0),
        tabelaTaxasBairros,
        tabelaTaxasKm: Array.isArray(data.tabela_taxas_km) ? data.tabela_taxas_km : undefined,
      });
    } catch {
      // Falha transitória mantém configuração anterior; servidor valida no lançamento.
    }
  }, [apiBaseUrl, authHeaders]);

  useEffect(() => {
    if (activeTab !== 'operacao' && activeSubTab !== 'balcao' && pdvOrderType !== 'delivery') return;
    const controller = new AbortController();
    void loadPdvDeliveryConfig(false, controller.signal);
    return () => {
      controller.abort();
    };
  }, [activeTab, activeSubTab, pdvOrderType, loadPdvDeliveryConfig]);

  const [pdvTargetMesaId, setPdvTargetMesaId] = useState<number>(0);

  const selectedPdvTableOption = pdvTableOptions.find((option) => option.table.id === pdvTargetMesaId);

  const pdvCartItemCount = pdvCart.reduce((sum, item) => sum + item.quantity, 0);

  const authScopeKey = `${apiBaseUrl}:${authHeaders.Authorization || ''}:${authHeaders['X-Restaurant-Id'] || ''}`;
  const currentNavigationRef = React.useRef({ activeTab, activeSubTab, authScopeKey });
  currentNavigationRef.current = { activeTab, activeSubTab, authScopeKey };

  // Reset defensivo de identificação ao alternar sessão/restaurante
  const pdvPendingOperationRef = React.useRef<{ fingerprint: string; phone: string; body: string } | null>(null);

  useEffect(() => {
    if (pdvCart.length === 0 && !pdvPendingOperationRef.current && !isPdvSubmittingRef.current && !allowedPdvOrderTypes.includes(pdvOrderType)) {
      setPdvOrderType(allowedPdvOrderTypes.includes('pickup') ? 'pickup' : allowedPdvOrderTypes[0]);
      setPdvTargetMesaId(0);
    }
  }, [allowedPdvOrderTypes, pdvCart.length, pdvOrderType]);

  const [pdvRecovery, setPdvRecovery] = useState<'unknown' | 'edited' | null>(null);
  const previousAuthScopeRef = React.useRef(authScopeKey);
  useEffect(() => {
    if (previousAuthScopeRef.current !== authScopeKey) {
      previousAuthScopeRef.current = authScopeKey;
      pdvPendingOperationRef.current = null;
      setPdvRecovery(null);
      setPdvDeliveryConfig(null);
      setCustomerState(createEmptyCustomerState());
    }
  }, [authScopeKey]);

  useEffect(() => {
    if (pdvOrderType === 'dine_in') {
      setCustomerState((prev) => handleOrderTypeSwitch(prev, 'dine_in'));
      return;
    }
    const normalizedPhone = customerState.normalizedPhone;
    if (normalizedPhone.length < 10 || normalizedPhone.length > 11) {
      return;
    }

    // A venda sem resposta pode ter criado a ficha. Uma nova busca pelo mesmo
    // telefone mudaria o ID ou endereço do rascunho sem edição do operador.
    if (pdvRecovery && pdvPendingOperationRef.current?.phone === normalizedPhone) return;

    // Se já está reconhecido com sucesso para este número exato, não refaz busca
    if (
      customerState.recognizedBinding
      && customerState.recognizedBinding.phone === normalizedPhone
      && customerState.customerId === customerState.recognizedBinding.customerId
      && customerState.lookupStatus === 'found'
    ) {
      return;
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      setCustomerState((prev) =>
        prev.normalizedPhone === normalizedPhone ? { ...prev, lookupStatus: 'loading' } : prev,
      );
      try {
        const response = await fetch(
          `${apiBaseUrl}/fidelidade/clientes/lookup?telefone=${encodeURIComponent(normalizedPhone)}`,
          { headers: authHeaders, signal: controller.signal },
        );
        if (controller.signal.aborted) return;

        if (response.status === 404) {
          setCustomerState((prev) => handleCustomerLookupNotFound(prev, normalizedPhone));
          return;
        }
        if (!response.ok) {
          setCustomerState((prev) => handleCustomerLookupError(prev, normalizedPhone));
          return;
        }
        const customer = await response.json();
        if (controller.signal.aborted) return;

        setCustomerState((prev) =>
          handleCustomerLookupSuccess(prev, customer, normalizedPhone, pdvOrderType === 'delivery'),
        );
      } catch (error) {
        if ((error as Error).name !== 'AbortError') {
          setCustomerState((prev) => handleCustomerLookupError(prev, normalizedPhone));
        }
      }
    }, 180);

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [customerState.normalizedPhone, pdvOrderType, authScopeKey, pdvRecovery]);

  useEffect(() => {
    if (activeSubTab !== 'balcao') return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA');

      if (e.key === 'F1') {
        e.preventDefault();
        const searchInput = document.getElementById('pdv-product-search-input');
        if (searchInput) {
          searchInput.focus();
          (searchInput as HTMLInputElement).select();
        }
      } else if (e.key === 'F2' && allowedPdvOrderTypes.includes('pickup')) {
        e.preventDefault();
        setPdvOrderType('pickup');
        setTimeout(() => {
          const phoneInput = document.getElementById('pdv-customer-phone-input');
          if (phoneInput) phoneInput.focus();
        }, 50);
      } else if (e.key === 'F3' && allowedPdvOrderTypes.includes('dine_in')) {
        e.preventDefault();
        setPdvOrderType('dine_in');
        setTimeout(() => {
          const mesaSelect = document.getElementById('pdv-target-table');
          if (mesaSelect) mesaSelect.focus();
        }, 50);
      } else if (e.key === 'F8' && allowedPdvOrderTypes.includes('delivery')) {
        e.preventDefault();
        setPdvOrderType('delivery');
        setTimeout(() => {
          const phoneInput = document.getElementById('pdv-customer-phone-input');
          if (phoneInput) phoneInput.focus();
        }, 50);
      } else if (e.key === 'F4') {
        e.preventDefault();
        // Holding F4 cannot count as a second confirmation.
        if (e.repeat) return;
        if (pdvCart.length > 0) {
          // The first F4 reveals the order (mobile) or focuses its submission
          // button (desktop). Only another deliberate F4 on that focused
          // button may submit. No hidden or accidental single-keystroke sale.
          const openOrder = document.getElementById('pdv-review-btn') as HTMLButtonElement | null;
          if (openOrder && openOrder.getClientRects().length > 0 && !openOrder.disabled) {
            openOrder.click();
            setTimeout(() => {
              (document.getElementById('pdv-submit-btn') as HTMLButtonElement | null)?.focus();
            }, 0);
            return;
          }
          const submitBtn = document.getElementById('pdv-submit-btn') as HTMLButtonElement | null;
          if (submitBtn && !submitBtn.disabled) {
            if (document.activeElement === submitBtn) submitBtn.click();
            else submitBtn.focus();
          }
        }
      } else if (e.key === 'Escape') {
        if (isInput) {
          target.blur();
        }
        setPdvSearch('');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeSubTab, allowedPdvOrderTypes, pdvCart]);

  const handlePdvAddToCart = useCallback((product: Product) => {
    setPdvCart((prev) => {
      const idx = prev.findIndex((item) =>
        !item.promotionId
        && item.product.id === product.id
        && item.client === 'Balcão'
        && !item.obs
        && (item.modifierIds || []).length === 0,
      );
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], quantity: copy[idx].quantity + 1 };
        return copy;
      }
      return [...prev, { product, quantity: 1, obs: '', client: 'Balcão', modifierIds: [], modifiers: [] }];
    });
  }, []);

  const handlePdvUpdateCartQty = useCallback((idx: number, delta: number) => {
    const target = pdvCartRef.current[idx];
    if (!target) return;
    if (target.promotionId) {
      if (delta > 0) {
        showToast(
          `Para adicionar outra unidade de "${target.promotionName || 'oferta'}", use "Lançar oferta" no card da promoção.`,
          'info',
        );
        return;
      }
      setPdvCart((prev) => removePdvPromotionInstanceAt(prev, idx).nextCart);
      showToast(`Oferta "${target.promotionName || 'Promoção'}" removida do pedido.`, 'info');
      return;
    }
    setPdvCart((prev) => {
      const copy = [...prev];
      if (!copy[idx]) return prev;
      copy[idx] = { ...copy[idx], quantity: Math.max(1, copy[idx].quantity + delta) };
      return copy;
    });
  }, [showToast]);

  const handlePdvRemoveCartItem = useCallback((idx: number) => {
    const target = pdvCartRef.current[idx];
    if (!target) return;
    if (target.promotionId) {
      setPdvCart((prev) => removePdvPromotionInstanceAt(prev, idx).nextCart);
      showToast(`Oferta "${target.promotionName || 'Promoção'}" removida do pedido.`, 'info');
      return;
    }
    setPdvCart((prev) => prev.filter((_, i) => i !== idx));
  }, [showToast]);

  const cartUnavailableItemNames = useMemo(() => {
    const names = new Set<string>();
    pdvCart.forEach((item) => {
      const fresh = dynamicMenu.find((p) => p.id === item.product.id) || item.product;
      if (!isProductSellable(fresh, cardapioAtivoId, cardapiosAtivosIds)) {
        names.add(fresh.nome || item.product.nome);
      }
    });
    return Array.from(names);
  }, [pdvCart, dynamicMenu, cardapioAtivoId, cardapiosAtivosIds]);

  const cartHasUnavailableItems = cartUnavailableItemNames.length > 0;

  const checkCartItemAvailability = React.useCallback(
    (item: PdvCartItem) => {
      const fresh = dynamicMenu.find((p) => p.id === item.product.id) || item.product;
      if (fresh.ativo === false) {
        return { unavailable: true, reason: 'paused' as const };
      }
      if (!isProductSellable(fresh, cardapioAtivoId, cardapiosAtivosIds)) {
        return { unavailable: true, reason: 'menu_inactive' as const };
      }
      return { unavailable: false, reason: null };
    },
    [dynamicMenu, cardapioAtivoId, cardapiosAtivosIds],
  );

  const isPdvSubmittingRef = React.useRef(false);

  const handlePdvSubmitOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!navigator.onLine) {
      showToast('Sem conexão com a internet. Reconecte antes de lançar o pedido.', 'error');
      return;
    }
    if (!allowedPdvOrderTypes.includes(pdvOrderType)) {
      showToast('Modalidade desativada. Escolha Entrega ou Retirada antes de finalizar.', 'error');
      return;
    }
    if (pdvRecovery === 'edited') {
      showToast('O pedido mudou. Confirme em "Já conferi em Pedidos" antes de lançar.', 'info');
      return;
    }
    if (isPdvSubmittingRef.current) return; // Sync ref guard (faster than isLoading state check)
    if (pdvCart.length === 0) {
      showToast('Seu carrinho de vendas está vazio.', 'info');
      return;
    }
    if (cartHasUnavailableItems) {
      showToast(
        `O carrinho contém itens indisponíveis no momento (${cartUnavailableItemNames.join(', ')}). Remova-os para continuar.`,
        'error',
      );
      return;
    }
    const normalizedCustomerPhone = pdvCustomerPhone.replace(/\D/g, '');
    const hasPickupCustomerIdentity = pdvOrderType === 'pickup'
      && (pdvCustomerName.trim().length > 0 || normalizedCustomerPhone.length > 0);

    if (
      pdvOrderType === 'delivery'
      && ![10, 11].includes(normalizedCustomerPhone.length)
    ) {
      showToast('Informe um celular válido com DDD para o delivery.', 'info');
      return;
    }
    if (pdvOrderType === 'delivery' && pdvCustomerName.trim().length < 2) {
      showToast('Informe o nome do cliente para o delivery.', 'info');
      return;
    }
    if (hasPickupCustomerIdentity && ![10, 11].includes(normalizedCustomerPhone.length)) {
      showToast('Para identificar a retirada, informe um celular válido com DDD.', 'info');
      return;
    }
    if (hasPickupCustomerIdentity && pdvCustomerName.trim().length < 2) {
      showToast('Para identificar a retirada, informe o nome do cliente.', 'info');
      return;
    }

    const deliverySnapshot = pdvOrderType === 'delivery'
      ? deliveryAddressDraftToSnapshot(pdvDeliveryAddressDraft)
      : null;
    if (pdvOrderType === 'delivery' && !deliverySnapshot) {
      showToast(
        getDeliveryAddressValidationError(pdvDeliveryAddressDraft) || 'Informe o endereço completo de entrega.',
        'info',
      );
      return;
    }

    const cashTender = pdvOrderType !== 'dine_in' && pdvPaymentMethod === 'dinheiro' && changeFor.trim()
      ? Number(changeFor.replace(',', '.')) : undefined;
    if (cashTender !== undefined && (!Number.isFinite(cashTender) || cashTender <= 0 || Math.round(cashTender * 100) < Math.round(cartTotal * 100))) {
      showToast('Informe um valor para troco igual ou maior que o total.', 'info');
      return;
    }
    isPdvSubmittingRef.current = true;
    setIsLoading(true);

    const cartItems = [...pdvCart];
    const customerName = pdvCustomerName;
    const mesaId = pdvTargetMesaId;
    const orderType = pdvOrderType;
    const paymentMethod = pdvPaymentMethod;
    const awaitsAcceptance = orderType !== 'dine_in' && paymentMethod === 'pix';
    const customerPhone = pdvCustomerPhone;
    const customerId = pdvCustomerId;
    const deliveryAddressDraft = { ...pdvDeliveryAddressDraft };
    const deliveryAddressLegacyHint = pdvDeliveryAddressLegacyHint;
    const deliveryAddress = deliverySnapshot ? formatDeliveryAddressLegacy(deliverySnapshot) : '';
    const deliveryTaxa = pdvDeliveryFee;

    // Pending orders keep the existing optimistic destination. A failed attempt
    // returns to its restored draft only while the operator is still there;
    // a later choice of area/session must retain ownership of navigation.
    const restoreDraftLocation = () => {
      const current = currentNavigationRef.current;
      if (current.authScopeKey !== authScopeKey || current.activeTab !== 'operacao'
        || !['pedidos', 'balcao'].includes(current.activeSubTab)) return;
      setActiveSubTab('balcao');
      setBalcaoMobileView('carrinho');
    };

    let optimisticTempId: string | null = null;
    const clearOptimisticOrder = () => {
      if (!optimisticTempId) return;
      window.dispatchEvent(new CustomEvent('koma_optimistic_order_remove', {
        detail: { orderId: optimisticTempId },
      }));
    };

    const beginSubmission = () => {
      setActiveTab('operacao');
      setActiveSubTab('pedidos');
      showToast(pdvRecovery ? 'Conferindo pedido…'
        : awaitsAcceptance ? 'Registrando em Novos pedidos...' : 'Enviando pedido para a cozinha...', 'info');
      if (onOptimisticAddOrder && !awaitsAcceptance && !pdvRecovery) {
        const now = Date.now();
        const tempId = `temp-${now}`;
        optimisticTempId = tempId;
        const allocatedPrices = allocatePdvOptimisticItemPrices(cartItems, activePromotions);
        let flatCursor = 0;
        const tempItems = cartItems.flatMap((item, idx) =>
          Array.from({ length: item.quantity }, (_, qtyIdx) => {
            const allocatedPrice = allocatedPrices[flatCursor++] ?? pdvCartItemUnitPrice(item);
            return {
              id: `temp-item-${idx}-${qtyIdx}-${now}`,
              produtoId: item.product.id,
              nome: item.product.nome,
              preco: allocatedPrice,
              observacao: item.obs || '',
              clienteNome: customerName || 'Consumo Geral',
              status: 'preparando' as const,
              lancamentoId: `temp-l-${now}`,
            };
          }),
        );

        const optimisticOrder = {
          id: tempId,
          mesaId: orderType === 'delivery' ? 0 : mesaId || 0,
          garcomId: 'c-01',
          garcomNome: activeWaiterNome || 'Caixa 1',
          timestamp: now,
          created_at: new Date(now).toISOString(),
          tipo: orderType === 'dine_in' ? 'Consumo no Local' as const : orderType === 'delivery' ? 'Entrega' as const : 'Retirada' as const,
          valorPago: 0,
          identificador: customerName || undefined,
          clienteId: customerId,
          clientePhone: orderType === 'dine_in' ? null : customerPhone,
          statusComanda: null,
          deliveryStatus: orderType === 'dine_in'
            ? (mesaId > 0 ? null : 'producao' as const)
            : 'producao' as const,
          deliveryAddress: orderType === 'delivery' ? deliveryAddress : null,
          deliveryTax: orderType === 'delivery' ? Number(deliveryTaxa || 0) : 0,
          paymentMethod: orderType === 'dine_in' ? null : paymentMethod,
          origemOperacional: 'caixa' as const,
          mesaOrigemId: null,
          mesaTransferidaDe: null,
          itens: tempItems,
        };
        onOptimisticAddOrder(optimisticOrder);
      }

      setPdvCart([]);
      setCustomerState(createEmptyCustomerState());
      setPdvCustomerCPF('');
      setPdvPaymentMethod(null);
    };

    let sent = false;
    let confirmed = false;
    try {
      const itemsList = cartItems.flatMap((item) =>
        Array.from({ length: item.quantity }, () => ({
          produto_id: item.product.id,
          observacao: item.obs || '',
          cliente_nome: customerName || 'Consumo Geral',
          modificador_ids: item.modifierIds || [],
        })),
      );
      const onboardingTest = (() => {
        try {
          return sessionStorage.getItem("koma_onboarding_test_order") === "1";
        } catch {
          return false;
        }
      })();
      const salePayload = {
        cliente_id: orderType === 'dine_in' ? undefined : customerId || undefined,
        mesa_id: orderType === 'delivery' ? null : mesaId || null,
        tipo: orderType === 'dine_in'
          ? 'Consumo no Local'
          : orderType === 'delivery'
            ? 'Entrega'
            : customerName.trim() || customerPhone.replace(/\D/g, '')
              ? 'Retirada'
              : 'Balcão',
        identificador: customerName.trim() || undefined,
        delivery_status: orderType === 'dine_in' ? undefined : awaitsAcceptance ? 'pendente' : 'producao',
        delivery_telefone: orderType === 'dine_in' || !customerPhone ? undefined : customerPhone,
        delivery_endereco: orderType === 'delivery' ? deliveryAddress : undefined,
        address_snapshot: orderType === 'delivery' ? deliverySnapshot || undefined : undefined,
        delivery_taxa: orderType === 'delivery' ? Number(deliveryTaxa || 0) : 0.0,
        delivery_forma_pagamento: orderType === 'dine_in' ? undefined : paymentMethod || undefined,
        delivery_troco_para: cashTender,
        onboarding_test: onboardingTest,
        ...extractPdvPromotionOrderFields(cartItems, activePromotions),
        itens: itemsList,
      };
      const saleFingerprint = JSON.stringify(salePayload);
      if (pdvPendingOperationRef.current?.fingerprint !== saleFingerprint) {
        if (pdvRecovery) {
          setPdvRecovery('edited');
          return;
        }
        pdvPendingOperationRef.current = {
          fingerprint: saleFingerprint,
          phone: normalizedCustomerPhone,
          body: JSON.stringify({ ...salePayload, idempotency_key: makeOperationKey('cashier-sale') }),
        };
      }

      beginSubmission();
      sent = true;
      const res = await operationalFetch(`${apiBaseUrl}/cardapio/modificadores/venda-direta`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: pdvPendingOperationRef.current.body,
      });

      if (currentNavigationRef.current.authScopeKey !== authScopeKey) return;
      if (res.ok) {
        const confirmedComanda = await res.json().catch(() => null);
        if (currentNavigationRef.current.authScopeKey !== authScopeKey) return;
        if (!confirmedComanda?.id) throw new Error('Incomplete sale response');
        confirmed = true;
        pdvPendingOperationRef.current = null;
        setPdvRecovery(null);
        if (onboardingTest) {
          try {
            sessionStorage.removeItem("koma_onboarding_test_order");
          } catch {
            // Restricted browser storage must not invalidate a confirmed sale.
          }
        }

        setChangeFor('');
        setPdvTargetMesaId(0);
        if (orderType !== 'dine_in') applyConfirmedPdvOrder?.(confirmedComanda);
        if (optimisticTempId) {
          window.dispatchEvent(new CustomEvent('koma_optimistic_order_reconcile', {
            detail: { tempId: optimisticTempId, comanda: confirmedComanda },
          }));
        }

        const isPending = ['pendente', 'analise', 'recebido', 'pending'].includes(String(confirmedComanda?.delivery_status));
        showToast(pdvRecovery && !isPending && confirmedComanda.numero_pedido
          ? `Pedido #${confirmedComanda.numero_pedido} confirmado. Confira em Pedidos.`
          : isPending
          ? 'Pedido registrado. Confira e aceite em Novos pedidos.'
          : awaitsAcceptance && !confirmedComanda?.delivery_status
            ? 'Pedido registrado. Confira o estado em Pedidos.'
            : 'Pedido confirmado e enviado à cozinha.', 'success');
        window.dispatchEvent(new Event('koma_orders_updated'));
        void Promise.allSettled([Promise.resolve().then(() => onRefreshOrders())]);
      } else {
        const err = await res.json().catch(() => null);
        if (currentNavigationRef.current.authScopeKey !== authScopeKey) return;
        if (res.status >= 500 || res.status === 408) setPdvRecovery('unknown');
        clearOptimisticOrder();
        showToast(`Erro ao registrar venda: ${formatApiError(err, 'Falha no servidor. Tente novamente.')}`, 'error');
        setPdvCart((prev) => (prev.length > 0 ? prev : cartItems));
        setCustomerState(
          handleOrderSubmissionRecovery({
            phone: customerPhone,
            name: customerName,
            customerId,
            deliveryAddress,
            deliveryAddressDraft,
            deliveryAddressLegacyHint,
          }),
        );
        setPdvPaymentMethod(paymentMethod);
        restoreDraftLocation();
      }
    } catch (err) {
      if (currentNavigationRef.current.authScopeKey !== authScopeKey) return;
      if (confirmed) {
        showToast('Pedido confirmado. Confira em Pedidos.', 'success');
        return;
      }
      clearOptimisticOrder();
      if (sent) setPdvRecovery('unknown');
      showToast(sent ? 'Envio sem confirmação. Confira em Pedidos.' : 'Não foi possível preparar o pedido.', 'error');
      setPdvCart((prev) => (prev.length > 0 ? prev : cartItems));
      setCustomerState(
        handleOrderSubmissionRecovery({
          phone: customerPhone,
          name: customerName,
          customerId,
          deliveryAddress,
          deliveryAddressDraft,
          deliveryAddressLegacyHint,
        }),
      );
      setPdvPaymentMethod(paymentMethod);
      restoreDraftLocation();
    } finally {
      isPdvSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  const cartTotal = pdvItemsSubtotal + pdvDeliveryFee;
  const sellableProducts = useMemo(() => {
    return getSellableProducts(dynamicMenu, cardapioAtivoId, cardapiosAtivosIds);
  }, [dynamicMenu, cardapioAtivoId, cardapiosAtivosIds]);

  const pdvCategories = useMemo(() => {
    const activeCategoryIds = new Set(sellableProducts.map((product) => product.categoria_id).filter(Boolean));
    return apiCategorias.filter((category) => activeCategoryIds.has(category.id));
  }, [apiCategorias, sellableProducts]);

  const pdvMenuInsights = useMemo(() => {
    const itemCount = pdvCart.reduce((total, item) => total + item.quantity, 0);
    const destination =
      pdvOrderType === 'delivery'
        ? 'Delivery'
        : pdvOrderType === 'pickup'
          ? 'Retirada'
          : pdvTargetMesaId > 0
            ? `Consumo local · Mesa ${pdvTargetMesaId}`
            : 'Consumo no local';
    return {
      destination,
      itemCount,
      total: formatCompactCurrency(pdvItemsSubtotal),
      pausedCount: Math.max(0, dynamicMenu.length - sellableProducts.length),
    };
  }, [dynamicMenu.length, pdvCart, pdvItemsSubtotal, pdvOrderType, pdvTargetMesaId, sellableProducts.length]);

  const filteredProducts = useMemo(
    () =>
      sellableProducts.filter((product) => {
        const category = apiCategorias.find(
          (item) =>
            item.id === product.categoria_id || item.id === product.categoria || item.nome === product.categoria,
        );
        const categoryName = category?.nome || product.categoria || '';
        const matchesCategory =
          pdvSelectedCategory === 'todos' ||
          categoryName === pdvSelectedCategory ||
          product.categoria_id === pdvSelectedCategory ||
          product.categoria === pdvSelectedCategory;
        const matchesSearch = !pdvSearch || smartSearchMatch(`${product.nome} ${product.descricao || ''}`, pdvSearch);
        return matchesCategory && matchesSearch;
      }),
    [apiCategorias, pdvSearch, pdvSelectedCategory, sellableProducts],
  );

  const unavailableSearchMatches = useMemo(() => {
    const query = pdvSearch.trim();
    if (!query) return [];
    return dynamicMenu.filter((product) => {
      const matchesSearch = smartSearchMatch(`${product.nome} ${product.descricao || ''}`, query);
      if (!matchesSearch) return false;
      return product.ativo === false || !isProductSellable(product, cardapioAtivoId, cardapiosAtivosIds);
    });
  }, [dynamicMenu, pdvSearch, cardapioAtivoId, cardapiosAtivosIds]);

  useEffect(() => {
    if (pdvSelectedCategory !== 'todos' && !pdvCategories.some((category) => category.nome === pdvSelectedCategory)) {
      setPdvSelectedCategory('todos');
    }
  }, [pdvCategories, pdvSelectedCategory]);

  // Returning to an existing draft/retry must not silently change its destination.
  const openCounter = () => {
    if (pdvCart.length === 0 && !isPdvSubmittingRef.current && !pdvPendingOperationRef.current) {
      setPdvOrderType(allowedPdvOrderTypes.includes('pickup')?'pickup':allowedPdvOrderTypes[0]);
      setPdvPaymentMethod(null);
      setPdvTargetMesaId(0);
    }
    setBalcaoMobileView('produtos');
    setPdvProductDetailId(null);
  };

  // Navigation Tree v2 emits a semantic action instead of reproducing PDV reset
  // rules. The PDV remains the owner of how a fresh counter sale is prepared.
  useEffect(() => {
    const handleNavigationOpenCounter = () => openCounter();
    window.addEventListener('koma-navigation-open-counter', handleNavigationOpenCounter);
    return () => window.removeEventListener('koma-navigation-open-counter', handleNavigationOpenCounter);
  }, [pdvCart.length]);

  const loadPromotions = useCallback(async () => {
    try {
      const res = await fetch(`${apiBaseUrl}/api/cardapio-digital/promocoes`, {
        headers: authHeaders,
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      const { promotions, isValid } = extractPromotionsPayload(data);
      if (!isValid) {
        // O Caixa exibe um aviso por vez. A leitura secundária na volta ao
        // balcão não pode substituir a falha de uma venda ainda sem resolução.
        if (!pdvPendingOperationRef.current) {
          showToast('Não foi possível carregar as ofertas ativas do PDV.', 'info');
        }
        return;
      }
      setRawPromotions(promotions);
      setPromotionClockMs(Date.now());
    } catch {
      // Keep existing promotions if transient network failure occurs.
    }
  }, [apiBaseUrl, authHeaders, showToast]);

  useEffect(() => {
    if (activeTab !== 'operacao' || activeSubTab !== 'balcao') return;
    void loadPromotions();
  }, [activeTab, activeSubTab, loadPromotions]);

  useEffect(() => {
    const now = Date.now();
    const transition = getNextPdvPromotionTransition(rawPromotions, now);
    if (!transition) return;
    const delay = Math.min(Math.max(transition.nextAtMs - now + 1, 1), 2_147_483_647);
    const timer = window.setTimeout(() => {
      setPromotionClockMs(Date.now());
      if (transition.isStartBoundary && (activeTab === 'operacao' || activeSubTab === 'balcao')) {
        void loadPromotions();
      }
    }, delay);
    return () => {
      window.clearTimeout(timer);
    };
  }, [rawPromotions, promotionClockMs, activeTab, activeSubTab, loadPromotions]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleConfigUpdated = () => {
      if (activeTab === 'operacao' || activeSubTab === 'balcao' || pdvOrderType === 'delivery') {
        void loadPdvDeliveryConfig(true);
      }
      if (activeTab === 'operacao' || activeSubTab === 'balcao') {
        void loadPromotions();
      }
    };
    const handleCatalogUpdated = () => {
      if (activeTab === 'operacao' || activeSubTab === 'balcao') {
        void loadPromotions();
      }
    };
    window.addEventListener('koma_cardapio_config_updated', handleConfigUpdated);
    window.addEventListener('koma_catalog_updated', handleCatalogUpdated);
    return () => {
      window.removeEventListener('koma_cardapio_config_updated', handleConfigUpdated);
      window.removeEventListener('koma_catalog_updated', handleCatalogUpdated);
    };
  }, [activeTab, activeSubTab, pdvOrderType, loadPdvDeliveryConfig, loadPromotions]);

  const addPromotionToCart = useCallback((promo: PdvPromotion, parts: PromotionPartSelection[]) => {
    const conflict = findConflictingPdvPromotion(pdvCartRef.current, promo.id);
    if (conflict) {
      showToast(
        `Este pedido já possui a oferta "${conflict.promotionName || 'ativa'}". Remova-a antes de adicionar outra campanha.`,
        'info',
      );
      return;
    }

    promoInstanceSeqRef.current += 1;
    const promotionInstanceId = `${promo.id}:${Date.now()}:${promoInstanceSeqRef.current}`;
    const newItems: PdvCartItem[] = [];
    for (const part of parts) {
      const fields = partSelectionToPdvCartFields(part);
      const matchedProduct = dynamicMenu.find((candidate) => String(candidate.id) === String(fields.productId));
      if (!matchedProduct) continue;
      newItems.push({
        product: matchedProduct,
        quantity: 1,
        obs: fields.obs,
        client: pdvCustomerName || 'Consumo Geral',
        modifierIds: fields.modifierIds,
        modifiers: fields.modifiers,
        promotionId: promo.id,
        promotionInstanceId,
        promotionName: promo.nome,
        promotionPrice: Number(promo.preco),
      });
    }
    if (newItems.length > 0) {
      setPdvCart((prev) => {
        if (findConflictingPdvPromotion(prev, promo.id)) return prev;
        return [...prev, ...newItems];
      });
      showToast(`Oferta "${promo.nome}" adicionada ao carrinho.`, 'success');
    }
  }, [dynamicMenu, pdvCustomerName, showToast]);

  return {
    pdvRecovery,
    acknowledgeEditedDraft: () => setPdvRecovery(null),
    activePromotions,
    configuringPromotion,
    setConfiguringPromotion,
    loadPromotions,
    addPromotionToCart,
    openCounter,
    balcaoMobileView,
    setBalcaoMobileView,
    pdvProductDetailId,
    setPdvProductDetailId,
    pdvOccupiedTableCount,
    pdvSearch,
    setPdvSearch,
    pdvSelectedCategory,
    setPdvSelectedCategory,
    pdvCart,
    setPdvCart,
    pdvCustomerName,
    setPdvCustomerName,
    pdvCustomerPhone,
    setPdvCustomerPhone,
    setPdvCustomerId,
    pdvCustomerLookup,
    pdvOrderType,
    setPdvOrderType,
    allowedPdvOrderTypes,
    cartTotal,
    pdvItemsSubtotal,
    pdvDeliveryFee,
    pdvNeighborhoodOptions,
    changeFor,
    setChangeFor,
    pdvPaymentMethod,
    setPdvPaymentMethod,
    pdvDeliveryAddress,
    pdvDeliveryAddressDraft,
    pdvDeliveryAddressLegacyHint,
    handlePdvDeliveryAddressChange,
    pdvTargetMesaId,
    setPdvTargetMesaId,
    selectedPdvTableOption,
    pdvCartItemCount,
    handlePdvAddToCart,
    handlePdvUpdateCartQty,
    handlePdvRemoveCartItem,
    handlePdvSubmitOrder,
    sellableProducts,
    pdvCategories,
    pdvMenuInsights,
    filteredProducts,
    cartHasUnavailableItems,
    cartUnavailableItemNames,
    checkCartItemAvailability,
    unavailableSearchMatches,
  };
}