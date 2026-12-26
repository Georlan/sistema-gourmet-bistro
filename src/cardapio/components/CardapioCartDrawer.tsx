import { checkoutTotal } from "../checkoutReview";
import { clearCheckoutDraft, loadCheckoutDraft, saveCheckoutDraft } from "../checkoutDraft";
import type { CheckoutBenefitReview } from '../checkoutReview';
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { fulfillmentUnavailableMessage, getFulfillmentAvailability, resolveActiveCheckoutFulfillment, type CardapioFulfillment } from "../fulfillment";
import {
  getCardapioCartItemLineTotal,
  getCardapioCartItemUnitPrice,
  getCardapioCartSubtotal,
  getCatalogDisplayEffectivePrice,
} from "../cartPricing";
import { OrderItemComposition } from "../../components/shared/OrderItemComposition";
import { cardapioCompositionSource } from "../orderItems";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Product,
  ProductOption,
  BrandConfig,
  getProductImageUrl,
  LOCAL_PRODUCT_PLACEHOLDER
} from "../CardapioTypes";
import {
  AlertCircle,
  ArrowRight,
  Banknote,
  Bike,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Coins,
  CopyPlus,
  CreditCard,
  MapPin,
  Mail,
  Minus,
  Pencil,
  Phone,
  Plus,
  Search,
  ShoppingBag,
  Store,
  Ticket,
  Trash2,
  UserCheck,
  UserRound,
  X,
} from "lucide-react";
import {
  KomaBagAsset,
  KomaDeliveryAsset,
  KomaDineInAsset,
  KomaPickupAsset,
} from "../v2/KomaVisualAssets";
import { formatBrazilianPhone, normalizeBrazilianPhone } from "../customerSession";
import { isValidCpf, isValidCnpj } from "../../legal/taxId";
import { clearGuestCheckoutContact, hasStoredDeliveryAddress, loadGuestCheckoutContact, saveGuestCheckoutContact } from "../guestCheckoutSession";
import {
  isCompleteBrazilianPhone,
} from "../customerRecognition";
import { API_BASE_URL } from "../../config/api";
import {
  EMPTY_DELIVERY_ADDRESS,
  type DeliveryAddressDraft,
  type DeliveryAddressSnapshot,
  deliveryAddressDraftToSnapshot,
  formatDeliveryAddressLegacy,
  getDeliveryAddressValidationError,
  parseDeliveryAddressLegacy,
  updateDeliveryAddressGeographicField,
} from "../../domain/deliveryAddress";
import { areaLabel, resolveDeliveryArea, searchKey, withDeliveryArea } from "../deliveryAreas";
import DeliveryAddressFields from "../../components/shared/DeliveryAddressFields";
import { getDeliveryMinimumRemaining, getDeliveryQuote } from "../deliveryPresentation";
import CardapioPaymentOptions from "./CardapioPaymentOptions";
import {
  getCheckoutPaymentMethods,
  getPaymentResetReason,
  getPaymentSelectionError,
  getPaymentUnavailableReason,
  resolvePaymentSelection,
  type PaymentMethod,
} from "../paymentMethods";
import { getPairingRecommendations, classifyProduct } from "../pairingRecommendations";
import { resolvePairingDisplay } from "../resolvePairingDisplay";
import { isGroupedProduct } from "../catalogGrouping";
import { inspectCartAgainstLiveCatalog } from "../cartCatalogConsistency";
import { isValidPixPayerEmail } from "../../components/caixa/payments/paymentPendingClient";

export { isValidPixPayerEmail };

export interface CartItem {
  id: string;
  product: Product;
  quantity: number;
  selectedOptions: Record<string, ProductOption[]>;
  notes: string;
  promotionId?: string;
  promotionParts?: import('../promotionComposition').PromotionPartSelection[];
}

export type { CardapioFulfillment } from "../fulfillment";

export interface CardapioCheckoutRequest {
  deliveryMethod: CardapioFulfillment;
  address: string;
  addressSnapshot?: DeliveryAddressSnapshot;
  deliveryFee: number;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  customerDocument?: string;
  paymentMethodDetail?: "dinheiro" | "pix" | "cartao_credito" | "cartao_debito";
  trocoPara?: number;
  bairro?: string;
  cupomCodigo?: string;
  descontoCupom?: number;
  usarCashback?: boolean;
  descontoCashback?: number;
}

interface CardapioCartDrawerProps {
  cart: CartItem[];
  isOpen?: boolean;
  restaurantId: string | number;
  restaurantAddress?: string;
  brandConfig?: BrandConfig;
  initialFulfillment?: CardapioFulfillment | null;
  onFulfillmentChange?: (method: CardapioFulfillment) => void;
  allProducts?: Product[];
  onClose: () => void;
  onAddMoreItems?: (lastCategory?: string) => void;
  onUpdateQty: (itemId: string, newQty: number) => void;
  onAdjustQty?: (itemId: string, delta: number) => void;
  onRemoveItem: (itemId: string) => void;
  onRestoreItem?: (item: CartItem, index: number) => void;
  onEditItem?: (item: CartItem) => void;
  onComposeAnother?: (item: CartItem) => void;
  onAddToCart?: (product: Product, quantity: number, options?: Record<string, ProductOption[]>, notes?: string) => void;
  onSelectProduct?: (product: Product) => void;
  initialCouponCode?: string;
  checkoutBenefitReview?: CheckoutBenefitReview;
  onPlaceOrder: (orderData: CardapioCheckoutRequest) => void;
  user: any;
  customerToken?: string | null;
  accountRequired?: boolean;
  onAuthClick?: () => void;
  orderingEnabled?: boolean;
  orderingMessage?: string;
  nextOpeningLabel?: string;
  availabilitySource?: string;
  draftRestoreIssues?: string[];
  onDismissDraftRestoreIssues?: () => void;
}

const formatPrice = (value: number) => new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
}).format(value);

const emptyAddress = (): DeliveryAddressDraft => ({ ...EMPTY_DELIVERY_ADDRESS });
const SECTION_HEADING_BTN = "min-h-11 w-full text-left text-xs font-black uppercase tracking-wider text-[var(--km-muted)] cursor-pointer";
const ALERT_SURFACE = "border border-[var(--km-alert-border)] bg-[var(--km-alert-soft)] text-[var(--km-alert-text)]";
const fulfillmentCardClass = (active: boolean) =>
  `relative flex min-h-[82px] flex-col items-center justify-center gap-1.5 rounded-2xl border p-3 text-center transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 ${
    active
      ? "border-[var(--km-accent)] bg-[var(--km-accent-soft)] text-[var(--km-ink)] ring-2 ring-[var(--km-accent-soft)]"
      : "border-[var(--km-line)] bg-[var(--km-card)] text-[var(--km-ink-2)] hover:border-[var(--km-line-strong)]"
  }`;

export default function CardapioCartDrawer({
  cart,
  isOpen = true,
  restaurantId,
  restaurantAddress,
  brandConfig,
  initialFulfillment,
  onFulfillmentChange,
  allProducts = [],
  onClose,
  onAddMoreItems,
  onUpdateQty,
  onAdjustQty,
  onRemoveItem,
  onRestoreItem,
  onEditItem,
  onComposeAnother,
  onAddToCart,
  onSelectProduct,
  initialCouponCode = "",
  checkoutBenefitReview,
  onPlaceOrder,
  user,
  customerToken = null,
  accountRequired = false,
  onAuthClick,
  orderingEnabled = true,
  orderingMessage = "Pedidos temporariamente pausados.",
  nextOpeningLabel,
  availabilitySource,
  draftRestoreIssues = [],
  onDismissDraftRestoreIssues,
}: CardapioCartDrawerProps) {
  const [draft] = useState(() => cart.length ? loadCheckoutDraft(restaurantId, user?.id) : null);
  const [selectedFulfillment, setSelectedFulfillment] = useState<CardapioFulfillment | null>(initialFulfillment ?? null);
  useEffect(() => {
    if (initialFulfillment && selectedFulfillment === null) {
      setSelectedFulfillment(initialFulfillment);
    }
  }, [initialFulfillment, selectedFulfillment]);
  const availableFulfillments = getFulfillmentAvailability(brandConfig);
  const activeFulfillment = resolveActiveCheckoutFulfillment(brandConfig, selectedFulfillment);
  useEffect(() => {
    if (selectedFulfillment === null && activeFulfillment.latchedSelection) {
      setSelectedFulfillment(activeFulfillment.latchedSelection);
    }
  }, [activeFulfillment.latchedSelection, selectedFulfillment]);
  const unavailableSelection = activeFulfillment.unavailableSelection;
  const deliveryMethod = activeFulfillment.method;
  const { pickup: pickupEnabled, dine_in: dineInEnabled, delivery: deliveryEnabled } = availableFulfillments;
  const setDeliveryMethod = (method: CardapioFulfillment) => {
    setSelectedFulfillment(method);
    onFulfillmentChange?.(method);
  };
  const hasPromotion = cart.some(item => Boolean(item.promotionId));
  const couponsEnabled = !hasPromotion && brandConfig?.benefits?.coupons === true;
  const cashbackEnabled = !hasPromotion && brandConfig?.benefits?.cashback === true;
  const initialGuestContact = useMemo(() => {
    if (user) return null;
    try {
      return loadGuestCheckoutContact(restaurantId);
    } catch {
      return null;
    }
  // Leitura síncrona somente para hidratar o primeiro render sem sobrescrever sessionStorage.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [address, setAddress] = useState(user?.address || initialGuestContact?.address || "");
  const [deliveryAddressDraft, setDeliveryAddressDraft] = useState<DeliveryAddressDraft>(() => (
    draft?.address || initialGuestContact?.deliveryAddress || parseDeliveryAddressLegacy(user?.address || initialGuestContact?.address) || emptyAddress()
  ));
  const [legacyAddressHint, setLegacyAddressHint] = useState<string | null>(() => (
    user?.address && !parseDeliveryAddressLegacy(user.address) ? user.address : null
  ));
  const selectedBairro = deliveryAddressDraft.bairro;
  const [isBairroPickerOpen, setIsBairroPickerOpen] = useState(false);
  const [bairroSearch, setBairroSearch] = useState("");
  const trocoInputRef = useRef<HTMLInputElement | null>(null);
  const [guestName, setGuestName] = useState(() => user?.name || initialGuestContact?.name || "");
  const [guestPhone, setGuestPhone] = useState(() => formatBrazilianPhone(user?.phone || initialGuestContact?.phone || ""));
  const [guestEmail, setGuestEmail] = useState(() => user?.email || initialGuestContact?.email || "");
  const [hydratedGuestRestaurantId, setHydratedGuestRestaurantId] = useState<string | null>(() => (
    user ? null : String(restaurantId)
  ));
  const [guestDocument, setGuestDocument] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [invalidField, setInvalidField] = useState("");
  const [activeSection, setActiveSection] = useState("cart-items");
  const [removed, setRemoved] = useState<{ item: CartItem; index: number } | null>(null);
  useEffect(() => {
    if (!removed) return;
    if (!isOpen || activeSection !== "cart-items") {
      setRemoved(null);
      return;
    }
    const timer = window.setTimeout(() => setRemoved(null), 5000);
    return () => window.clearTimeout(timer);
  }, [removed, isOpen, activeSection]);

  const removeItem = (item: CartItem) => {
    if (onRestoreItem) setRemoved({ item, index: cart.indexOf(item) });
    onRemoveItem(item.id);
  };
  const [stepDirection, setStepDirection] = useState<"forward" | "back">("forward");
  const [hasReachedReceive, setHasReachedReceive] = useState(() => Boolean(initialFulfillment));
  useEffect(() => {
    if (
      activeSection === "cart-receive-methods" ||
      activeSection === "cart-discounts" ||
      activeSection === "cart-payment-methods" ||
      selectedFulfillment !== null
    ) {
      setHasReachedReceive(true);
    }
  }, [activeSection, selectedFulfillment]);
  const cartTitleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const title = cartTitleRef.current;
      if (title && !title.closest('#cart-drawer-container')?.contains(document.activeElement)) {
        title.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen]);

  const clearValidation = (fieldId?: string) => {
    if (!fieldId || invalidField === fieldId) setInvalidField("");
    if (errorMessage) setErrorMessage("");
  };

  const reportValidationError = (message: string, fieldId?: string) => {
    setErrorMessage(message);
    setInvalidField(fieldId || "");
    if (!fieldId) return;
    const section = document.getElementById(fieldId)?.closest("section[id]");
    if (section?.id) setActiveSection(section.id);
    window.requestAnimationFrame(() => {
      const target = document.getElementById(fieldId);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
      target?.focus({ preventScroll: true });
    });
  };

  // Payment detail & Change (Troco)
  const availablePayments = useMemo(() => {
    return getCheckoutPaymentMethods(
      brandConfig?.paymentMethods,
      brandConfig?.onlinePaymentEnabled,
    );
  }, [brandConfig?.onlinePaymentEnabled, brandConfig?.paymentMethods]);
  const paymentUnavailableReason = useMemo(
    () => getPaymentUnavailableReason(brandConfig?.paymentMethods, brandConfig?.onlinePaymentEnabled),
    [brandConfig?.onlinePaymentEnabled, brandConfig?.paymentMethods],
  );
  const [paymentSelection, setPaymentSelection] = useState<{ restaurantId: string; method: PaymentMethod | null }>(() => ({
    restaurantId: String(restaurantId),
    method: draft?.method ?? null,
  }));
  const [paymentResetReason, setPaymentResetReason] = useState<string | null>(null);
  const paymentDetail = resolvePaymentSelection(paymentSelection, restaurantId, availablePayments);
  const paymentError = availablePayments.length === 0
    ? paymentUnavailableReason
    : getPaymentSelectionError(paymentDetail, availablePayments);
  const [trocoPara, setTrocoPara] = useState(draft?.changeFor || "");
  const [precisaTroco, setPrecisaTroco] = useState(draft?.needsChange ?? false);

  const selectPayment = (method: PaymentMethod) => {
    if (!availablePayments.includes(method)) return;
    setPaymentSelection({ restaurantId: String(restaurantId), method });
    setPaymentResetReason(null);
    clearValidation("cart-payment-methods");
    clearValidation(`payment-option-${method}`);
    if (method !== 'dinheiro') {
      setPrecisaTroco(false);
      setTrocoPara("");
    }
  };

  useEffect(() => {
    if (paymentDetail !== null) return;
    if (paymentSelection.method !== null) {
      const reason = getPaymentResetReason(
        paymentSelection,
        restaurantId,
        availablePayments,
        paymentUnavailableReason,
      );
      setPaymentResetReason(reason);
      setPaymentSelection({ restaurantId: String(restaurantId), method: null });
      setPrecisaTroco(false);
      setTrocoPara("");
    } else if (paymentSelection.restaurantId !== String(restaurantId)) {
      setPaymentSelection({ restaurantId: String(restaurantId), method: null });
      setPaymentResetReason(null);
      setPrecisaTroco(false);
      setTrocoPara("");
    }
  }, [availablePayments, paymentDetail, paymentSelection, paymentUnavailableReason, restaurantId]);

  // Coupon state
  const [couponCode, setCouponCode] = useState(initialCouponCode || draft?.coupon || "");
  const [appliedCoupon, setAppliedCoupon] = useState<{
    codigo: string;
    desconto: number;
    mensagem: string;
  } | null>(null);
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [couponError, setCouponError] = useState("");
  const [pendingCouponAfterPhone, setPendingCouponAfterPhone] = useState(false);

  useEffect(() => {
    if (!initialCouponCode.trim()) return;
    setCouponCode(initialCouponCode);
    setAppliedCoupon(null);
    appliedCouponFingerprintRef.current = null;
    setCouponError("");
    setPendingCouponAfterPhone(false);
  }, [initialCouponCode]);

  // Cashback state
  const [useCashback, setUseCashback] = useState(false);

  useEffect(() => {
    if (checkoutBenefitReview?.coupon) {
      setAppliedCoupon(null);
      appliedCouponFingerprintRef.current = null;
      setCouponError("Confira o cupom e aplique novamente para revisar o pedido.");
    }
    if (checkoutBenefitReview?.cashback) setUseCashback(false);
  }, [checkoutBenefitReview]);

  useEffect(() => {
    setAppliedCoupon(null);
    appliedCouponFingerprintRef.current = null;
    setUseCashback(false);
    setCouponError("");
    setPendingCouponAfterPhone(false);
  }, [restaurantId, couponsEnabled, cashbackEnabled]);

  useEffect(() => {
    const applyStoredAddress = (storedAddress: string) => {
      if (draft) return;
      setAddress(storedAddress);
      const parsedAddress = parseDeliveryAddressLegacy(storedAddress);
      if (parsedAddress) {
        setDeliveryAddressDraft(parsedAddress);
        setLegacyAddressHint(null);
      } else if (storedAddress.trim()) {
        setDeliveryAddressDraft(emptyAddress());
        setLegacyAddressHint(storedAddress.trim());
      }
    };

    if (user) {
      setHydratedGuestRestaurantId(null);
      setGuestName(user.name || "");
      setGuestPhone(formatBrazilianPhone(user.phone || ""));
      setGuestEmail(user.email || "");
      applyStoredAddress(user.address || "");
      return;
    }

    let parsed = null;
    try {
      parsed = loadGuestCheckoutContact(restaurantId);
    } catch {
      parsed = null;
    }
    if (parsed) {
      setGuestName(parsed.name);
      setGuestPhone(formatBrazilianPhone(parsed.phone));
      setGuestEmail(parsed.email);
      if (!draft && parsed.deliveryAddress) {
        setDeliveryAddressDraft(parsed.deliveryAddress);
        setAddress(parsed.address || "");
        setLegacyAddressHint(null);
      } else {
        applyStoredAddress(parsed.address || "");
      }
    } else {
      setGuestName("");
      setGuestPhone("");
      setGuestEmail("");
      if (!draft) {
        setAddress("");
        setDeliveryAddressDraft(emptyAddress());
        setLegacyAddressHint(null);
      }
    }
    setHydratedGuestRestaurantId(String(restaurantId));
  }, [restaurantId, user, draft]);

  useEffect(() => {
    if (user || hydratedGuestRestaurantId !== String(restaurantId)) return;
    try {
      const contact = {
        name: guestName.trim(),
        phone: normalizeBrazilianPhone(guestPhone),
        email: guestEmail.trim().toLowerCase(),
        address: address.trim(),
        deliveryAddress: deliveryAddressDraft,
      };
      saveGuestCheckoutContact(restaurantId, contact);
    } catch {
      // Storage can be unavailable in hardened/private browser contexts.
    }
  }, [address, deliveryAddressDraft, guestEmail, guestName, guestPhone, hydratedGuestRestaurantId, restaurantId, user]);

  useEffect(() => {
    if (cart.length === 0) return;
    saveCheckoutDraft(restaurantId, user?.id, {
      address: deliveryAddressDraft, method: paymentDetail, needsChange: precisaTroco,
      changeFor: trocoPara, coupon: couponsEnabled ? couponCode : "",
    });
  }, [restaurantId, user?.id, cart.length, deliveryAddressDraft, paymentDetail, precisaTroco, trocoPara, couponCode, couponsEnabled]);

  // Subtotal calculation
  const subtotal = useMemo(() => getCardapioCartSubtotal(cart), [cart]);

  const itemCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const cartCatalogDrift = useMemo(
    () => inspectCartAgainstLiveCatalog(cart, allProducts, brandConfig?.promotions, brandConfig?.promotionProducts),
    [allProducts, brandConfig?.promotionProducts, brandConfig?.promotions, cart],
  );
  const couponValidationFingerprint = `${restaurantId}:${couponsEnabled}:${subtotal.toFixed(2)}:${normalizeBrazilianPhone(user?.phone || guestPhone)}:${couponCode.trim().toUpperCase()}`;
  const couponFingerprintRef = useRef(couponValidationFingerprint);
  const appliedCouponFingerprintRef = useRef<string | null>(null);
  couponFingerprintRef.current = couponValidationFingerprint;

  useEffect(() => {
    if (appliedCoupon && appliedCouponFingerprintRef.current !== couponValidationFingerprint) {
      setAppliedCoupon(null);
      setCouponError("O pedido, celular ou cupom mudou. Confira o cupom novamente.");
    }
  }, [appliedCoupon, couponValidationFingerprint]);

  const neighborhoodFees = useMemo(() => brandConfig?.tipoTaxaEntrega && brandConfig.tipoTaxaEntrega !== "bairro" ? [] : brandConfig?.tabelaTaxasBairros || [], [brandConfig?.tipoTaxaEntrega, brandConfig?.tabelaTaxasBairros]);
  const hasExplicitCityOnAllRows = neighborhoodFees.length > 0 && neighborhoodFees.every((item) => item.cidade && item.uf);
  const distinctCityKeys = useMemo(
    () => new Set(
      hasExplicitCityOnAllRows
        ? neighborhoodFees.map((item) => `${(item.cidade || "").trim().toLowerCase()}|${(item.uf || "").trim().toUpperCase()}`)
        : [],
    ),
    [hasExplicitCityOnAllRows, neighborhoodFees],
  );
  const requireCity = hasExplicitCityOnAllRows && distinctCityKeys.size > 1;
  const soleCity = useMemo(
    () => (hasExplicitCityOnAllRows && distinctCityKeys.size === 1
      ? { cidade: (neighborhoodFees[0].cidade || "").trim(), uf: (neighborhoodFees[0].uf || "").trim().toUpperCase() }
      : null),
    [hasExplicitCityOnAllRows, distinctCityKeys.size, neighborhoodFees],
  );
  const effectiveDeliveryAddressDraft = useMemo(
    () => (
      soleCity && !deliveryAddressDraft.cidade.trim() && !deliveryAddressDraft.uf.trim()
        ? { ...deliveryAddressDraft, cidade: soleCity.cidade, uf: soleCity.uf }
        : deliveryAddressDraft
    ),
    [deliveryAddressDraft, soleCity],
  );
  const deliveryQuote = getDeliveryQuote(brandConfig, subtotal, selectedBairro, effectiveDeliveryAddressDraft);
  const deliveryFee = deliveryMethod === "delivery" ? deliveryQuote.fee : 0;
  const minimumOrder = brandConfig?.pedidoMinimo || 0;
  const remainingMinimum = deliveryMethod ? getDeliveryMinimumRemaining(brandConfig, subtotal, deliveryMethod) : 0;
  const freeDeliveryThreshold = brandConfig?.freteGratisValor || 0;
  const filteredNeighborhoods = useMemo(() => {
    const query = searchKey(bairroSearch);
    if (!query) return neighborhoodFees;
    return neighborhoodFees.filter((item) => searchKey(areaLabel(item)).includes(query));
  }, [bairroSearch, neighborhoodFees]);
  const selectedNeighborhoodItem = resolveDeliveryArea(neighborhoodFees, selectedBairro, effectiveDeliveryAddressDraft).selected;

  // Cashback deduction calculation
  const userCashbackBalance = cashbackEnabled ? Number(user?.cashback ?? user?.saldo_cashback ?? 0) : 0;
  const showDiscounts = couponsEnabled || userCashbackBalance > 0;
  const cashbackDiscount = useMemo(() => {
    if (!useCashback || userCashbackBalance <= 0) return 0;
    // Cap at subtotal - coupon discount
    const availableTotal = Math.max(0, subtotal - (couponsEnabled ? appliedCoupon?.desconto || 0 : 0));
    return Math.min(userCashbackBalance, availableTotal);
  }, [useCashback, userCashbackBalance, subtotal, appliedCoupon, couponsEnabled]);

  // Total calculation
  const couponDiscount = couponsEnabled ? appliedCoupon?.desconto || 0 : 0;
  const total = checkoutTotal(subtotal, deliveryFee, couponDiscount, cashbackDiscount);
  const showDeliveryFeeInSummary = deliveryMethod === "delivery" && hasReachedReceive;
  const summaryTotal = checkoutTotal(subtotal, showDeliveryFeeInSummary ? deliveryFee : 0, couponDiscount, cashbackDiscount);

  // Troco calculation
  const trocoValorNum = parseFloat(trocoPara) || 0;
  const trocoCalculado = precisaTroco && trocoValorNum > total ? trocoValorNum - total : 0;

  // Upselling suggestions usando motor determinístico de recomendações complementares
  const upsellSuggestions = useMemo(() => {
    if (!allProducts || allProducts.length === 0) return [];
    const cartProductIds = cart.flatMap(item => [
      item.product.id, ...(item.promotionParts?.map(part => part.product.id) ?? []),
    ]);
    const inCart = new Set(cartProductIds.map(String));
    const manualIds = brandConfig?.cartRecommendationSkuIds;
    const candidates = manualIds?.length
      ? manualIds.map((skuId) => allProducts.find((product) => String(product.id) === skuId))
        .filter((product): product is Product => Boolean(product && product.isAvailable !== false))
      : getPairingRecommendations({
          catalog: allProducts,
          cartProductIds,
          limit: 12,
          excludeCartItems: true,
        });
    // The cart and artistic showcase must use the same family card and real SKUs.
    return resolvePairingDisplay(allProducts, candidates, restaurantId, candidates.length)
      .filter(item => item.isAvailable !== false && !inCart.has(String(item.id))
        && !(isGroupedProduct(item) && item.variants.some(v => inCart.has(String(v.id)))))
      .slice(0, 4);
  }, [allProducts, cart, restaurantId, brandConfig?.cartRecommendationSkuIds]);

  const emptyCartSuggestions = useMemo(() => {
    const manualIds = brandConfig?.cartRecommendationSkuIds;
    const candidates = manualIds?.length
      ? manualIds.map((skuId) => allProducts.find((product) => String(product.id) === skuId))
        .filter((product): product is Product => Boolean(product && product.isAvailable !== false))
      : allProducts.filter((product) => product.isAvailable !== false);
    return resolvePairingDisplay(allProducts, candidates, restaurantId, 3)
      .filter((item) => item.isAvailable !== false);
  }, [allProducts, restaurantId, brandConfig?.cartRecommendationSkuIds]);

  const upsellHeading = useMemo(() => {
    const types = new Set(upsellSuggestions.map(classifyProduct));
    if (types.has("beverage") && (types.has("dessert") || types.has("side"))) {
      return "Bebida ou acompanhamento para sua refeição?";
    }
    if (types.has("beverage") && types.has("dessert")) {
      return "Uma bebida ou sobremesa para acompanhar?";
    }
    if (types.has("beverage")) {
      return "Uma bebida bem gelada para acompanhar?";
    }
    if (types.has("dessert")) {
      return "Uma sobremesa artesanal para finalizar?";
    }
    if (types.has("side")) {
      return "Um acompanhamento para seu pedido?";
    }
    return "Combina com seu pedido";
  }, [upsellSuggestions]);

  // Handle Coupon Validation
  const handleApplyCoupon = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!couponsEnabled || !couponCode.trim()) return;
    if (!user && !isCompleteBrazilianPhone(guestPhone)) {
      setPendingCouponAfterPhone(true);
      reportValidationError("Informe seu celular em Contato para conferir este cupom.", "input-guest-phone");
      return;
    }

    setValidatingCoupon(true);
    setCouponError("");
    const requestFingerprint = couponValidationFingerprint;
    try {
      const res = await fetch(`${API_BASE_URL}/cardapio/cupons/validar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          restaurante_id: Number(restaurantId),
          codigo: couponCode.trim().toUpperCase(),
          subtotal,
          telefone: normalizeBrazilianPhone(user?.phone || guestPhone),
        }),
      });

      const data = await res.json().catch(() => null) as {
        valido?: boolean;
        codigo?: string;
        desconto_calculado?: number;
        mensagem?: string;
        detail?: unknown;
      } | null;
      if (couponFingerprintRef.current !== requestFingerprint) {
        setCouponError("O pedido, celular ou cupom mudou. Confira o cupom novamente.");
        return;
      }
      if (!res.ok || !data?.valido) {
        const detail = typeof data?.detail === "string" ? data.detail.trim() : "";
        const message = (typeof data?.mensagem === "string" && data.mensagem.trim())
          || detail
          || (res.ok ? "Cupom inválido." : "Erro ao validar cupom. Tente novamente.");
        setCouponError(message);
        setAppliedCoupon(null);
      } else {
        appliedCouponFingerprintRef.current = requestFingerprint;
        setAppliedCoupon({
          codigo: data.codigo || couponCode.trim().toUpperCase(),
          desconto: data.desconto_calculado || 0,
          mensagem: data.mensagem || "Cupom aplicado com sucesso!",
        });
        setPendingCouponAfterPhone(false);
        setCouponError("");
      }
    } catch (err) {
      setCouponError("Erro ao validar cupom. Tente novamente.");
    } finally {
      setValidatingCoupon(false);
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    appliedCouponFingerprintRef.current = null;
    setCouponCode("");
    setCouponError("");
    setPendingCouponAfterPhone(false);
  };

  const customerName = user?.name || guestName;
  const customerPhone = user?.phone || normalizeBrazilianPhone(guestPhone);

  interface CartStepDefinition {
    id: string;
    label: string;
    accessibleName?: string;
    fullTitle: string;
    sectionId: string;
    icon: React.ComponentType<{ className?: string }>;
  }

  const visibleSteps = useMemo(() => {
    const rawSteps: CartStepDefinition[] = [
      { id: "items", label: "Itens", fullTitle: "Seu pedido", sectionId: "cart-items", icon: ShoppingBag },
      { id: "contact", label: "Contato", accessibleName: "Contato", fullTitle: "Seu contato", sectionId: "cart-identification", icon: UserCheck },
      { id: "delivery", label: "Receber", fullTitle: "Como quer receber?", sectionId: "cart-receive-methods", icon: Bike },
      ...(showDiscounts ? [{ id: "discounts", label: "Descontos", accessibleName: "Descontos", fullTitle: "Descontos & Benefícios", sectionId: "cart-discounts", icon: Ticket }] : []),
      { id: "payment", label: "Pagamento", accessibleName: "Pagamento", fullTitle: "Como quer pagar?", sectionId: "cart-payment-methods", icon: CreditCard },
    ];

    return rawSteps.map((step, index) => ({
      ...step,
      stepNumber: index + 1,
      chipLabel: `${index + 1}. ${step.label}`,
      headingLabel: `${index + 1}. ${step.fullTitle}`,
    }));
  }, [showDiscounts]);

  const currentStepIndex = visibleSteps.findIndex((s) => s.sectionId === activeSection);
  const hasDiscountToReview = (couponsEnabled && Boolean(couponCode.trim())) || userCashbackBalance > 0;
  const nextStep = currentStepIndex >= 0
    ? visibleSteps.slice(currentStepIndex + 1).find(step => step.id !== "discounts" || hasDiscountToReview)
    : null;
  const nextSection = nextStep ? nextStep.sectionId : null;

  const stepStatusMap = useMemo<Record<string, "done" | "pending" | "optional">>(() => {
    const itemsDone = cart.length > 0 && cartCatalogDrift.size === 0;
    const deliveryDone = Boolean(deliveryMethod)
      && remainingMinimum <= 0
      && (deliveryMethod !== "delivery" || (!deliveryQuote.awaitingNeighborhood && Boolean(deliveryAddressDraftToSnapshot(deliveryAddressDraft))));
    const discountsDone = Boolean(appliedCoupon || (useCashback && cashbackDiscount > 0));
    const paymentDone = Boolean(paymentDetail)
      && !paymentError
      && !(paymentDetail === "dinheiro" && precisaTroco && (!trocoPara.trim() || !Number.isFinite(Number(trocoPara)) || trocoValorNum <= 0 || trocoValorNum < total));
    const pixDocPending = paymentDetail === "pix"
      && Boolean(brandConfig?.pixPayerDocumentRequired)
      && !(isValidCpf(guestDocument) || isValidCnpj(guestDocument));
    const pixEmailPending = paymentDetail === "pix"
      && brandConfig?.pixDirect !== true
      && !isValidPixPayerEmail(guestEmail);
    const contactDone = (
      Boolean(user)
      || (!accountRequired
        && customerName.trim().length >= 2
        && normalizeBrazilianPhone(customerPhone).length >= 10)
    );

    return {
      items: itemsDone ? "done" : "pending",
      delivery: deliveryDone ? "done" : "pending",
      discounts: discountsDone ? "done" : "optional",
      payment: paymentDone && !pixDocPending && !pixEmailPending ? "done" : "pending",
      contact: contactDone ? "done" : "pending",
    };
  }, [
    accountRequired,
    appliedCoupon,
    brandConfig?.pixDirect,
    brandConfig?.pixPayerDocumentRequired,
    cart.length,
    cartCatalogDrift.size,
    cashbackDiscount,
    customerName,
    customerPhone,
    deliveryAddressDraft,
    deliveryQuote.awaitingNeighborhood,
    deliveryMethod,
    guestDocument,
    guestEmail,
    paymentDetail,
    paymentError,
    precisaTroco,
    remainingMinimum,
    total,
    trocoPara,
    trocoValorNum,
    useCashback,
    user,
  ]);

  const sectionFocusFrame = useRef<number | null>(null);
  useEffect(() => () => {
    if (sectionFocusFrame.current !== null) window.cancelAnimationFrame(sectionFocusFrame.current);
  }, []);

  const jumpToSection = (sectionId: string) => {
    const currentIdx = visibleSteps.findIndex((step) => step.sectionId === activeSection);
    const nextIdx = visibleSteps.findIndex((step) => step.sectionId === sectionId);
    if (currentIdx !== -1 && nextIdx !== -1 && nextIdx !== currentIdx) {
      setStepDirection(nextIdx > currentIdx ? "forward" : "back");
    }
    setActiveSection(sectionId);
    if (sectionFocusFrame.current !== null) window.cancelAnimationFrame(sectionFocusFrame.current);
    sectionFocusFrame.current = window.requestAnimationFrame(() => {
      sectionFocusFrame.current = null;
      const target = document.getElementById(sectionId);
      // O cliente pode ter tocado em um campo antes deste frame. Não tomar
      // o foco durante a digitação nem redirecionar texto para outro elemento.
      if (!target || target.contains(document.activeElement)) return;
      // A navegação entre etapas não deve impor rolagem animada a quem pediu menos movimento.
      target.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
      target.focus({ preventScroll: true });
    });
  };

  useEffect(() => {
    if (!showDiscounts && activeSection === "cart-discounts") {
      setActiveSection("cart-payment-methods");
    }
  }, [activeSection, showDiscounts]);

  const handledCheckoutReview = useRef<CheckoutBenefitReview | undefined>(undefined);
  useEffect(() => {
    if (!isOpen || !checkoutBenefitReview || handledCheckoutReview.current === checkoutBenefitReview) return;
    handledCheckoutReview.current = checkoutBenefitReview;
    if (checkoutBenefitReview.target) jumpToSection(checkoutBenefitReview.target);
    else if (checkoutBenefitReview.items) jumpToSection("cart-items");
    else if ((checkoutBenefitReview.coupon || checkoutBenefitReview.cashback) && showDiscounts) {
      jumpToSection("cart-discounts");
    } else if (checkoutBenefitReview.delivery) jumpToSection("cart-receive-methods");
    else if (checkoutBenefitReview.coupon || checkoutBenefitReview.cashback) jumpToSection("cart-payment-methods");
  }, [checkoutBenefitReview, isOpen, showDiscounts]);

  const validateSection = (sectionId: string) => {
    if (sectionId === "cart-items" && cart.length === 0) {
      reportValidationError("Sua sacola está vazia.", "cart-items");
      return false;
    }
    if (sectionId === "cart-items" && cartCatalogDrift.size > 0) {
      const affected = Array.from(cartCatalogDrift.values()).map((entry) => entry.productName).join(", ");
      reportValidationError(
        `O cardápio mudou desde a montagem (${affected}). Atualize ou remova os itens destacados antes de continuar.`,
        "cart-items",
      );
      return false;
    }
    if (sectionId === "cart-identification") {
      if (accountRequired && (!user || !customerToken || user.emailVerified !== true)) {
        reportValidationError("Entre ou crie sua conta e confirme o e-mail antes de revisar o pedido.", sectionId);
        onAuthClick?.();
        return false;
      }
      const phoneMissing = !isCompleteBrazilianPhone(customerPhone);
      const nameMissing = customerName.trim().length < 2;
      if (phoneMissing || nameMissing) {
        reportValidationError(
          phoneMissing && nameMissing ? "Informe um celular válido com DDD e seu nome."
            : phoneMissing ? "Informe um celular válido com DDD." : "Informe seu nome para o restaurante identificar o pedido.",
          user ? sectionId : phoneMissing ? "input-guest-phone" : "input-guest-name",
        );
        return false;
      }
    }
    if (sectionId === "cart-receive-methods") {
      if (!deliveryMethod) {
        reportValidationError(unavailableSelection && selectedFulfillment ? fulfillmentUnavailableMessage(selectedFulfillment) : "Nenhuma modalidade de recebimento disponível.", "cart-receive-methods");
        return false;
      }

      // Check minimum order
      const pedidoMin = brandConfig?.pedidoMinimo || 0;
      const isDeliveryBelowMinimum = deliveryMethod === "delivery" && pedidoMin > 0 && subtotal < pedidoMin;
      const isPickupBelowMinimum = deliveryMethod === "pickup" && Boolean(brandConfig?.pedidoMinimoRetirada) && pedidoMin > 0 && subtotal < pedidoMin;
      if (isDeliveryBelowMinimum || isPickupBelowMinimum) {
        const modeLabel = deliveryMethod === "delivery" ? "para entrega" : "para retirada";
        reportValidationError(`O pedido mínimo ${modeLabel} é de ${formatPrice(pedidoMin)} (faltam ${formatPrice(pedidoMin - subtotal)}).`, "cart-receive-methods");
        return false;
      }

      if (deliveryMethod === "delivery" && !deliveryEnabled) {
        reportValidationError("O delivery está desativado para este restaurante. Escolha retirada.", "cart-receive-methods");
        return false;
      }

      if (deliveryMethod === "delivery" && deliveryQuote.awaitingNeighborhood) {
        const needsCity = requireCity && !neighborhoodFees.some(item =>
          searchKey(item.cidade) === searchKey(effectiveDeliveryAddressDraft.cidade) && searchKey(item.uf) === searchKey(effectiveDeliveryAddressDraft.uf)
        );
        setIsBairroPickerOpen(!needsCity);
        reportValidationError(
          needsCity ? "Confira a cidade e a UF da entrega." : "Escolha seu bairro na lista.",
          needsCity ? "delivery-address-cidade" : "input-search-bairro",
        );
        return false;
      }
      const addressSnapshot = deliveryMethod === "delivery"
        ? deliveryAddressDraftToSnapshot(effectiveDeliveryAddressDraft)
        : null;
      if (deliveryMethod === "delivery" && !addressSnapshot) {
        reportValidationError(
          getDeliveryAddressValidationError(effectiveDeliveryAddressDraft) || "Informe o endereço completo de entrega.",
          !deliveryAddressDraft.logradouro.trim() ? "delivery-address-logradouro"
            : !deliveryAddressDraft.numero.trim() ? "delivery-address-numero"
              : deliveryAddressDraft.cep.replace(/\D/g, "").length !== 8 && deliveryAddressDraft.cep.trim() ? "delivery-address-cep"
                : "cart-receive-methods",
        );
        return false;
      }

    }
    if (sectionId === "cart-payment-methods") {
      if (paymentError || !paymentDetail) {
        reportValidationError(
          paymentError || "Escolha uma forma de pagamento.",
          availablePayments.length > 0 ? `payment-option-${availablePayments[0]}` : "cart-payment-methods",
        );
        return false;
      }
      if (paymentDetail === "pix") {
        const docMissing = brandConfig?.pixPayerDocumentRequired && !(isValidCpf(guestDocument) || isValidCnpj(guestDocument));
        const emailMissing = !brandConfig?.pixDirect && !isValidPixPayerEmail(guestEmail);
        if (docMissing || emailMissing) {
          reportValidationError(
            docMissing && emailMissing ? "Informe CPF ou CNPJ e e-mail válidos para gerar o Pix."
              : docMissing ? "Informe o CPF ou CNPJ do comprador para gerar o Pix PagBank." : "Informe um e-mail válido para gerar o Pix.",
            docMissing ? "input-customer-document" : "input-customer-email",
          );
          return false;
        }
      }
      if (paymentDetail === "dinheiro" && precisaTroco && (!trocoPara.trim() || !Number.isFinite(Number(trocoPara)) || trocoValorNum <= 0 || trocoValorNum < total)) {
        reportValidationError(`O valor para troco deve ser igual ou maior que o total do pedido (${formatPrice(total)}).`, "payment-change-for");
        return false;
      }

    }
    return true;
  };

  const navigateToStep = (targetSectionId: string) => {
    clearValidation();
    const target = visibleSteps.findIndex(step => step.sectionId === targetSectionId);
    // O cupom pode ser consultado a partir da sacola, antes de escolher entrega.
    if (targetSectionId !== "cart-items" && !visibleSteps.slice(0, targetSectionId === "cart-discounts" ? 1 : target)
      .every(step => validateSection(step.sectionId))) return;
    jumpToSection(targetSectionId);
  };

  const handleSuggestedProductAction = (product: Product) => {
    if (!orderingEnabled) {
      reportValidationError(orderingMessage);
      return;
    }
    if (product.isAvailable === false) {
      reportValidationError("Este produto não está disponível no momento.");
      return;
    }
    const hasModifiers = Boolean(
      isGroupedProduct(product) ||
      (product.modifierGroups && product.modifierGroups.length > 0) ||
      (product.modifiers && product.modifiers.length > 0)
    );
    if (hasModifiers) {
      if (onSelectProduct) {
        onSelectProduct(product);
      }
    } else {
      if (onAddToCart) {
        onAddToCart(product, 1);
      }
    }
  };

  const getStepHeading = (sectionId: string, fallback: string) => {
    return visibleSteps.find((s) => s.sectionId === sectionId)?.headingLabel || fallback;
  };

  const handleCheckout = () => {
    setErrorMessage("");
    setInvalidField("");

    if (!orderingEnabled) {
      reportValidationError(orderingMessage);
      return;
    }
    if (cart.length === 0) {
      reportValidationError("Sua sacola está vazia.");
      return;
    }
    if (!visibleSteps.every(step => validateSection(step.sectionId)) || !deliveryMethod) return;
    const draftSnapshot = deliveryMethod === "delivery"
      ? deliveryAddressDraftToSnapshot(effectiveDeliveryAddressDraft)
      : null;
    const addressSnapshot = draftSnapshot ? withDeliveryArea(draftSnapshot, selectedNeighborhoodItem) : null;

    const canonicalAddress = addressSnapshot ? formatDeliveryAddressLegacy(addressSnapshot) : "";
    onPlaceOrder({
      deliveryFee,
      deliveryMethod,
      address: deliveryMethod === "delivery"
        ? canonicalAddress
        : deliveryMethod === "dine_in"
          ? "Consumo no local"
          : "Retirada no Balcão",
      addressSnapshot: addressSnapshot || undefined,
      customerName: customerName.trim(),
      customerPhone: normalizeBrazilianPhone(customerPhone),
      customerDocument: paymentDetail === "pix" && brandConfig?.pixPayerDocumentRequired ? guestDocument : undefined,
      customerEmail: paymentDetail === "pix" && brandConfig?.pixDirect !== true ? guestEmail.trim().toLowerCase() : undefined,
      paymentMethodDetail: paymentDetail,
      trocoPara: paymentDetail === "dinheiro" && precisaTroco && trocoValorNum > 0 ? trocoValorNum : undefined,
      bairro: addressSnapshot?.bairro || undefined,
      cupomCodigo: couponsEnabled ? appliedCoupon?.codigo : undefined,
      descontoCupom: couponDiscount > 0 ? couponDiscount : undefined,
      usarCashback: useCashback && cashbackDiscount > 0,
      descontoCashback: cashbackDiscount > 0 ? cashbackDiscount : undefined,
    });
  };

    return (
    <div
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      // Above the sticky header (45), below authentication and checkout (50).
      className="fixed inset-0 z-[46] flex items-end justify-end sm:items-stretch animate-fade-in cursor-pointer"
      style={{ backgroundColor: "var(--km-overlay)" }}
      id="cart-overlay"
    >
      <div
        className="flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-t-[28px] border border-[var(--km-line)] bg-[var(--km-dialog)] text-[var(--km-ink)] shadow-2xl sm:h-full sm:max-h-none sm:max-w-md sm:rounded-none sm:rounded-l-[28px] sm:border-y-0 sm:border-r-0 animate-slide-left"
        id="cart-drawer-container"
        role="dialog"
        aria-modal="true"
        aria-label="Sua sacola"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Drag handle (mobile) */}
        <div className="flex shrink-0 justify-center pt-3 pb-1 sm:hidden">
          <div className="h-1 w-10 rounded-full bg-[var(--km-line-strong)]" />
        </div>

        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[var(--km-line-subtle)] px-5 pt-2 pb-4 sm:pt-5">
          {removed && onRestoreItem && activeSection === "cart-items" ? (
            <div id="cart-remove-undo-toast" role="status" className="mr-2 flex min-w-0 flex-1 items-center gap-2">
              <div className="min-w-0 flex-1">
                <h2 className="sr-only">Sua sacola</h2>
                <p className="text-sm font-bold">Item removido</p>
                <p className="truncate text-xs text-[var(--km-muted)]">{removed.item.product.name}</p>
              </div>
              <button
                type="button"
                id="btn-undo-remove-item"
                className="min-h-11 shrink-0 rounded-xl bg-[var(--km-accent)] px-3 text-xs font-bold text-[var(--km-on-accent)] cursor-pointer"
                onClick={() => {
                  onRestoreItem(removed.item, removed.index);
                  setRemoved(null);
                  window.requestAnimationFrame(() => cartTitleRef.current?.focus({ preventScroll: true }));
                }}
              >
                Desfazer
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-3 min-w-0">
              <KomaBagAsset className="h-10 w-10 shrink-0" active={itemCount > 0} />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 ref={cartTitleRef} tabIndex={-1} className="font-display text-lg font-black tracking-tight text-[var(--km-ink)]">Sua sacola</h2>
                  {itemCount > 0 && (
                    <span className="rounded-full bg-[var(--km-accent-soft)] border border-[var(--km-accent-border)] px-2 py-0.5 text-[11px] font-black text-[var(--km-accent-text)] tabular-nums">
                      {itemCount}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-[var(--km-muted)] truncate">
                  {itemCount > 0 ? "Revise os passos para concluir" : "Adicione itens do cardápio"}
                </p>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={onClose}
            className="grid h-10 w-10 min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-full border border-[var(--km-line)] bg-[var(--km-raised)] text-[var(--km-ink-2)] transition hover:text-[var(--km-ink)] cursor-pointer"
            aria-label="Fechar sacola"
            id="btn-close-cart"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {cart.length > 0 && (
          <nav
            className="shrink-0 border-b border-[var(--km-line-subtle)] bg-[var(--km-panel)] px-4 py-3 sm:px-5"
            aria-label="Partes da sacola"
          >
            <div className="flex items-start justify-between">
              {visibleSteps.map((step, index) => {
                const isActive = activeSection === step.sectionId;
                const isPast = currentStepIndex >= 0 && index < currentStepIndex;
                const rawStatus = stepStatusMap[step.id] ?? "optional";
                const displayStatus: "current" | "done" | "pending" | "optional" | "upcoming" = isActive
                  ? "current"
                  : isPast
                    ? rawStatus
                    : "upcoming";
                const isDone = displayStatus === "done";
                const isPending = displayStatus === "pending";
                const hasActiveSectionError = isActive && Boolean(errorMessage);
                const StepIcon = step.icon;
                const isLast = index === visibleSteps.length - 1;
                return (
                  <React.Fragment key={step.sectionId}>
                    <button
                      type="button"
                      aria-label={step.accessibleName || step.label}
                      aria-current={isActive ? "step" : undefined}
                      aria-expanded={isActive}
                      aria-controls={`${step.sectionId}-content`}
                      data-step-id={step.id}
                      data-step-state={displayStatus}
                      onClick={() => navigateToStep(step.sectionId)}
                      className="group relative flex min-h-11 min-w-[52px] cursor-pointer flex-col items-center gap-1.5 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--km-focus)]"
                    >
                      <span
                        className={`relative grid h-9 w-9 place-items-center rounded-full border transition-all ${
                          isActive
                            ? hasActiveSectionError
                              ? "border-[var(--km-alert-dot)] bg-[var(--km-alert-dot)] text-[var(--km-on-alert)] ring-4 ring-[var(--km-alert-soft)] shadow-sm"
                              : "border-[var(--km-accent)] bg-[var(--km-accent)] text-[var(--km-on-accent)] ring-4 ring-[var(--km-accent-soft)] shadow-sm"
                            : isDone
                              ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] text-[var(--km-accent-text)]"
                              : isPending
                                ? "border-[var(--km-alert-border)] bg-[var(--km-alert-soft)] text-[var(--km-alert-text)]"
                                : "border-[var(--km-line)] bg-[var(--km-raised)] text-[var(--km-muted)] group-hover:border-[var(--km-line-strong)] group-hover:text-[var(--km-ink)]"
                        }`}
                      >
                        {isDone ? (
                          <Check className="h-4 w-4 stroke-[2.75]" aria-hidden="true" />
                        ) : (
                          <StepIcon className="h-4 w-4" aria-hidden="true" />
                        )}
                        {isPending && (
                          <span
                            className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-[var(--km-alert-dot)] ring-2 ring-[var(--km-panel)]"
                            aria-hidden="true"
                          />
                        )}
                      </span>
                      <span
                        className={`text-[10px] leading-none transition-colors ${
                          isActive
                            ? hasActiveSectionError
                              ? "font-black text-[var(--km-alert-text)]"
                              : "font-black text-[var(--km-accent-text)]"
                            : isDone
                              ? "font-bold text-[var(--km-accent-text)]"
                              : isPending
                                ? "font-bold text-[var(--km-alert-text)]"
                                : "font-semibold text-[var(--km-muted)]"
                        }`}
                      >
                        {step.chipLabel}
                      </span>
                    </button>
                    {!isLast && (
                      <div className="mt-[17px] flex-1 px-1" aria-hidden="true">
                        <div className="h-[2px] w-full rounded-full bg-[var(--km-line)] overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${isDone ? "bg-[var(--km-accent)]" : "bg-transparent"}`}
                            style={{ width: isDone ? "100%" : "0%" }}
                          />
                        </div>
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          </nav>
        )}

        {errorMessage && (
          <div
            className={`mx-4 mt-3 flex shrink-0 items-start gap-2.5 rounded-2xl p-3.5 text-xs font-semibold sm:mx-5 ${ALERT_SURFACE}`}
            role="alert"
            id="cart-checkout-error"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        {draftRestoreIssues.length > 0 && (
          <div className="mx-4 mt-3 flex shrink-0 items-start justify-between gap-2.5 rounded-2xl border border-[var(--km-line)] bg-[var(--km-raised)] p-3.5 text-xs text-[var(--km-ink)] sm:mx-5" role="status" id="cart-draft-restore-notice">
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--km-accent-text)]" aria-hidden="true" />
              <div className="min-w-0 space-y-1">
                <p className="font-bold text-[var(--km-ink)]">Sua sacola foi atualizada</p>
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] leading-relaxed text-[var(--km-muted)]">
                  {draftRestoreIssues.slice(0, 3).map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              </div>
            </div>
            {onDismissDraftRestoreIssues && (
              <button
                type="button"
                onClick={onDismissDraftRestoreIssues}
                aria-label="Dispensar aviso de atualização da sacola"
                className="min-h-9 min-w-9 grid place-items-center rounded-lg text-[var(--km-muted)] hover:text-[var(--km-ink)] shrink-0 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        )}

        {cart.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-start p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] md:pb-6 text-center overflow-y-auto overscroll-contain no-scrollbar">
            <div className="mt-6 flex flex-col items-center">
              <KomaBagAsset className="h-20 w-20" />
              <h3 className="mt-4 font-display text-xl font-black text-[var(--km-ink)]">Sua sacola está vazia</h3>
              <p className="mt-1.5 max-w-[260px] text-xs leading-relaxed text-[var(--km-muted)]">
                Escolha seus itens no cardápio para começar o pedido.
              </p>
            </div>

            {emptyCartSuggestions.length > 0 && (
              <div className="mt-7 w-full text-left">
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-[11px] font-black uppercase tracking-wider text-[var(--km-accent-text)]">
                    Destaques da Casa
                  </span>
                </div>
                <div className="space-y-2.5">
                  {emptyCartSuggestions.map((prod) => {
                      const hasModifiers = Boolean(
                        isGroupedProduct(prod) ||
                        (prod.modifierGroups && prod.modifierGroups.length > 0) ||
                        (prod.modifiers && prod.modifiers.length > 0)
                      );
                      const prodPrice = getCatalogDisplayEffectivePrice(prod);
                      return (
                        <div
                          key={prod.id}
                          data-empty-suggestion="true"
                          className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--km-line)] bg-[var(--km-card)] p-3"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <img
                              src={getProductImageUrl(prod.image)}
                              alt={prod.name}
                              className="h-13 w-13 shrink-0 rounded-xl object-cover bg-[var(--km-raised)]"
                              onError={(e) => {
                                e.currentTarget.onerror = null;
                                e.currentTarget.src = LOCAL_PRODUCT_PLACEHOLDER;
                              }}
                            />
                            <div className="min-w-0">
                              <h4 className="text-xs font-bold text-[var(--km-ink)] truncate">{prod.name}</h4>
                              <div className="flex flex-wrap items-baseline gap-1.5">
                                <span className="font-display text-xs font-black text-[var(--km-accent-text)] tabular-nums">
                                  {prodPrice.isFromPrice ? 'A partir de ' : ''}{formatPrice(prodPrice.effectivePrice)}
                                </span>
                                {prodPrice.hasDiscount && prodPrice.originalPrice != null && (
                                  <span className="text-[11px] text-[var(--km-muted)] line-through tabular-nums">
                                    {formatPrice(prodPrice.originalPrice)}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSuggestedProductAction(prod)}
                            className="flex items-center gap-1 px-3.5 py-2 rounded-full bg-[var(--km-accent)] hover:bg-[var(--km-accent-hover)] text-[var(--km-on-accent)] text-xs font-black shrink-0 transition cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>{isGroupedProduct(prod) ? "Opções" : hasModifiers ? "Montar" : "Adicionar"}</span>
                          </button>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              className="mt-7 w-full rounded-full border border-[var(--km-line)] bg-[var(--km-raised)] hover:border-[var(--km-accent-border)] py-3.5 text-xs font-bold text-[var(--km-ink)] transition cursor-pointer"
            >
              Ver cardápio
            </button>
          </div>
        ) : (
          <>
            <div
              className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pt-3.5 pb-12 sm:p-5 no-scrollbar"
              onFocusCapture={(event) => {
                const target = event.target;
                if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
                  window.setTimeout(() => {
                    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
                    target.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
                  }, 120);
                }
              }}
            >
              {/* Status Alert */}
              {!orderingEnabled && (
                <div
                  id="cart-closed-notice"
                  role="status"
                  className="flex items-start gap-2.5 rounded-2xl border p-3.5 text-xs leading-relaxed"
                  style={{
                    backgroundColor: "var(--km-alert-soft)",
                    borderColor: "var(--km-alert-border)",
                    color: "var(--km-ink)",
                  }}
                >
                  <Clock3 className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--km-alert-text)" }} aria-hidden="true" />
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-extrabold" style={{ color: "var(--km-alert-text)" }}>
                      {availabilitySource === "schedule" && nextOpeningLabel
                        ? `Fechado no momento · Abre ${nextOpeningLabel}`
                        : availabilitySource === "cash_closed"
                          ? "Fechado no momento · Aguardando abertura do caixa"
                          : nextOpeningLabel
                            ? `Pedidos pausados · Próxima abertura: ${nextOpeningLabel}`
                            : "Pedidos pausados no momento"}
                    </p>
                    <p className="text-[11px] text-[var(--km-muted)]">
                      {orderingMessage} Seus itens montados continuam salvos na sacola.
                    </p>
                  </div>
                </div>
              )}

              {/* Free Delivery Banner Progress */}
              {freeDeliveryThreshold > 0 && deliveryMethod === "delivery" && (
                <div className="rounded-2xl border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] p-3 text-xs">
                  {subtotal >= freeDeliveryThreshold ? (
                    <div className="flex items-center gap-2 text-[var(--km-accent-text)] font-bold">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>Frete grátis liberado neste pedido!</span>
                    </div>
                  ) : (
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs font-semibold text-[var(--km-ink)] mb-1.5">
                        <span>Faltam <strong className="tabular-nums">{formatPrice(freeDeliveryThreshold - subtotal)}</strong></span>
                        <span className="text-[var(--km-accent-text)] font-bold">Frete grátis</span>
                      </div>
                      <div className="w-full h-1.5 bg-[var(--km-raised)] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[var(--km-accent)] rounded-full transition-all duration-300"
                          style={{ width: `${Math.min(100, (subtotal / freeDeliveryThreshold) * 100)}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Section 1: Cart Items */}
              <section id="cart-items" tabIndex={-1}>
                <div className="mb-2.5 flex items-center justify-between">
                  <h3>
                    <button
                      type="button"
                      onClick={() => navigateToStep("cart-items")}
                      aria-expanded={activeSection === "cart-items"}
                      aria-controls="cart-items-content"
                      className={SECTION_HEADING_BTN}
                    >
                      {getStepHeading("cart-items", "Seu pedido")}
                    </button>
                  </h3>
                  <span className="text-xs font-bold text-[var(--km-subtle)] tabular-nums">{itemCount} {itemCount === 1 ? "item" : "itens"}</span>
                </div>
                <div
                  id="cart-items-content"
                  hidden={activeSection !== "cart-items"}
                  className={activeSection === "cart-items" ? (stepDirection === "back" ? "km-step-back" : "km-step-forward") : undefined}
                >
                <div className="space-y-3">
                  {cart.map((item) => {
                    const unitPrice = getCardapioCartItemUnitPrice(item);
                    const lineTotal = getCardapioCartItemLineTotal(item);

                    const itemDrift = cartCatalogDrift.get(item.id);
                    const hasEditableComposition = Boolean(
                      item.promotionId ||
                      item.product.modifiers?.length ||
                      item.product.modifierGroups?.length
                    );
                    return (
                      <div
                        key={item.id}
                        className={`rounded-2xl border bg-[var(--km-card)] p-3.5 space-y-2.5 ${
                          itemDrift ? "border-[var(--km-alert-border)]" : "border-[var(--km-line)]"
                        }`}
                        id={`cart-item-${item.id}`}
                      >
                        {/* Topo fixo: foto quadrada + nome (máx 2 linhas) + lixeira 44px */}
                        <div className="flex items-start gap-3">
                          <img
                            src={getProductImageUrl(item.product.image)}
                            alt={item.product.name}
                            className="h-14 w-14 shrink-0 rounded-xl object-cover bg-[var(--km-raised)]"
                            crossOrigin="anonymous"
                            referrerPolicy="no-referrer"
                            onError={(event) => {
                              event.currentTarget.onerror = null;
                              event.currentTarget.src = LOCAL_PRODUCT_PLACEHOLDER;
                            }}
                          />
                          <div className="min-w-0 flex-1">
                            <h4 className="line-clamp-2 text-sm font-bold text-[var(--km-ink)] leading-snug">{item.quantity}× {item.product.name}</h4>
                            {item.promotionParts ? (
                              <div className="mt-1.5 space-y-1.5 text-xs text-[var(--km-muted)]">
                                {item.promotionParts.map((part, index) => (
                                  <div key={index} className="rounded-xl border border-[var(--km-line-subtle)] px-2.5 py-1.5 bg-[var(--km-panel)]">
                                    <strong className="text-[var(--km-ink)]">{part.product.name}</strong>
                                    <p className="text-[11px]">{Object.values(part.selectedOptions).flat().map(option => option.name).join(' · ') || 'Sem adicionais'}</p>
                                    {part.notes && <p className="italic text-[11px]">Obs.: {part.notes}</p>}
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <OrderItemComposition item={cardapioCompositionSource(item)} className="mt-1 text-[var(--km-muted)] text-xs" />
                            )}
                            {item.notes && (
                              <p className="mt-1.5 line-clamp-2 text-xs italic leading-relaxed text-[var(--km-muted)]">
                                Obs.: {item.notes}
                              </p>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => removeItem(item)}
                            className="grid h-11 w-11 shrink-0 place-items-center rounded-xl text-[var(--km-muted)] transition hover:bg-rose-500/10 hover:text-rose-400 cursor-pointer"
                            aria-label={`Remover ${item.product.name}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>

                        {itemDrift && (
                          <div
                            id={`cart-item-drift-${item.id}`}
                            role="status"
                            className="space-y-2 rounded-xl border p-2.5 text-[11px] font-semibold leading-relaxed"
                            style={itemDrift.canEdit
                              ? {
                                  borderColor: "var(--km-accent-border)",
                                  backgroundColor: "var(--km-accent-soft)",
                                  color: "var(--km-accent-text)",
                                }
                              : {
                                  borderColor: "var(--km-alert-border)",
                                  backgroundColor: "var(--km-alert-soft)",
                                  color: "var(--km-alert-text)",
                                }}
                          >
                            <div className="flex items-start gap-2">
                              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                              <span>{itemDrift.message}</span>
                            </div>
                            {!itemDrift.canEdit && (
                              <button
                                type="button"
                                onClick={() => removeItem(item)}
                                className="inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold transition hover:opacity-90 cursor-pointer"
                                style={{
                                  borderColor: "var(--km-alert-border)",
                                  backgroundColor: "var(--km-dialog)",
                                  color: "var(--km-alert-text)",
                                }}
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                                <span>Remover da sacola</span>
                              </button>
                            )}
                          </div>
                        )}

                        {/* Linha de ações em largura total (mesma grade para montado e simples) */}
                        {(onEditItem || onComposeAnother) && (hasEditableComposition || itemDrift?.canEdit || (!item.promotionId && onEditItem)) && (
                          <div className={`grid gap-2 ${onComposeAnother && hasEditableComposition ? "grid-cols-2" : "grid-cols-1"}`}>
                            {onEditItem && (hasEditableComposition || itemDrift?.canEdit) && (!itemDrift || itemDrift.canEdit) && (
                              <button
                                type="button"
                                onClick={() => onEditItem(item)}
                                className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] px-3 text-xs font-bold text-[var(--km-accent-text)] whitespace-nowrap transition hover:opacity-90 active:scale-[0.98] cursor-pointer"
                                aria-label={`Editar montagem de ${item.product.name}`}
                              >
                                <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>Editar</span>
                              </button>
                            )}
                            {onEditItem && !hasEditableComposition && !item.promotionId && (!itemDrift || itemDrift.canEdit) && (
                              <button
                                type="button"
                                onClick={() => onEditItem(item)}
                                className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-[var(--km-line)] bg-[var(--km-raised)] px-3 text-xs font-bold text-[var(--km-ink-2)] whitespace-nowrap transition hover:border-[var(--km-accent-border)] hover:text-[var(--km-ink)] active:scale-[0.98] cursor-pointer"
                                aria-label={`Editar ${item.product.name}`}
                              >
                                <Pencil className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>{item.notes ? "Editar observação" : "Adicionar observação"}</span>
                              </button>
                            )}
                            {onComposeAnother && hasEditableComposition && (
                              <button
                                type="button"
                                onClick={() => onComposeAnother(item)}
                                className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-[var(--km-line)] bg-[var(--km-raised)] px-3 text-xs font-bold text-[var(--km-ink-2)] whitespace-nowrap transition hover:border-[var(--km-accent-border)] hover:text-[var(--km-ink)] active:scale-[0.98] cursor-pointer"
                                aria-label={`Montar outra diferente de ${item.product.name}`}
                              >
                                <CopyPlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span>Outra diferente</span>
                              </button>
                            )}
                          </div>
                        )}

                        {/* Linha de base única: preço à esquerda + stepper à direita */}
                        <div className="flex items-center justify-between gap-3 border-t border-[var(--km-line-subtle)] pt-2.5">
                          <div className="min-w-0">
                            {item.quantity > 1 && (
                              <span className="block text-[11px] text-[var(--km-muted)] tabular-nums">{formatPrice(unitPrice)} cada</span>
                            )}
                            <strong className="block text-base font-bold text-[var(--km-ink)] tabular-nums">{formatPrice(lineTotal)}</strong>
                          </div>
                          <div className="flex shrink-0 items-center gap-1 rounded-full border border-[var(--km-line)] bg-[var(--km-raised)] p-0.5">
                            <button type="button" onClick={() => (onAdjustQty ? onAdjustQty(item.id, -1) : onUpdateQty(item.id, item.quantity - 1))} className="grid h-11 w-11 place-items-center rounded-full text-[var(--km-ink-2)] transition hover:bg-[var(--km-card)] hover:text-rose-400 active:scale-[0.95] cursor-pointer" aria-label={`Diminuir ${item.product.name}`}>
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="min-w-[24px] text-center text-xs font-black text-[var(--km-ink)] tabular-nums">{item.quantity}</span>
                            <button type="button" onClick={() => (onAdjustQty ? onAdjustQty(item.id, 1) : onUpdateQty(item.id, item.quantity + 1))} className="grid h-11 w-11 place-items-center rounded-full text-[var(--km-ink-2)] transition hover:bg-[var(--km-card)] hover:text-[var(--km-accent-text)] active:scale-[0.95] cursor-pointer" aria-label={`Aumentar ${item.product.name}`}>
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <button
                  type="button"
                  id="btn-cart-add-more"
                  onClick={() => {
                    const lastCategory = cart[cart.length - 1]?.product?.category;
                    if (onAddMoreItems) onAddMoreItems(lastCategory);
                    else onClose();
                  }}
                  className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--km-line-strong)] bg-[var(--km-panel)] px-4 py-2.5 text-xs font-bold text-[var(--km-ink)] transition hover:border-[var(--km-accent-border)] hover:bg-[var(--km-accent-soft)] hover:text-[var(--km-accent-text)] cursor-pointer"
                >
                  <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Adicionar mais itens</span>
                </button>
              </div>
            </section>

              {/* Upselling / Cross-selling Carousel */}
              {activeSection === "cart-items" && upsellSuggestions.length > 0 && onAddToCart && (
                <section className="border-t border-[var(--km-line-subtle)] pt-4" aria-label="Sugestões para acompanhar">
                  <div className="flex items-center gap-2 mb-3">
                    <span className="grid h-6 w-6 place-items-center rounded-lg bg-[var(--km-accent-soft)] text-[var(--km-accent-text)]">
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    </span>
                    <h3 className="text-[11px] font-black uppercase tracking-wider text-[var(--km-ink-2)]">{upsellHeading}</h3>
                  </div>
                  <div className="flex snap-x snap-mandatory gap-2.5 overflow-x-auto pb-2 pr-4 no-scrollbar">
                    {upsellSuggestions.map((prod) => {
                      const grouped = isGroupedProduct(prod);
                      const cartItem = grouped ? undefined : cart.find((item) => String(item.product.id) === String(prod.id));
                      const qty = grouped
                        ? cart.reduce((sum, item) =>
                            sum + (prod.variants.some((variant) => String(variant.id) === String(item.product.id)) ? item.quantity : 0), 0)
                        : (cartItem?.quantity ?? 0);
                      const hasModifiers = Boolean(
                        grouped ||
                        (prod.modifierGroups && prod.modifierGroups.length > 0) ||
                        (prod.modifiers && prod.modifiers.length > 0)
                      );
                      const isAvailable = prod.isAvailable !== false;
                      const prodPrice = getCatalogDisplayEffectivePrice(prod);

                      return (
                        <div
                          key={prod.id}
                          id={`upsell-card-${prod.id}`}
                          className="min-w-[144px] max-w-[144px] bg-[var(--km-card)] border border-[var(--km-line)] rounded-2xl p-2.5 flex flex-col justify-between shrink-0"
                        >
                          <img
                            src={getProductImageUrl(prod.image)}
                            alt={prod.name}
                            className="h-18 w-full rounded-xl object-cover mb-2 bg-[var(--km-raised)]"
                            onError={(e) => {
                              e.currentTarget.onerror = null;
                              e.currentTarget.src = LOCAL_PRODUCT_PLACEHOLDER;
                            }}
                          />
                          <div>
                            <h4 className="text-xs font-bold text-[var(--km-ink)] line-clamp-1">{prod.name}</h4>
                            <div className="mt-0.5 flex flex-wrap items-baseline gap-1">
                              <span className="font-display text-xs font-black text-[var(--km-accent-text)] tabular-nums">
                                {prodPrice.isFromPrice ? 'A partir de ' : ''}{formatPrice(prodPrice.effectivePrice)}
                              </span>
                              {prodPrice.hasDiscount && prodPrice.originalPrice != null && (
                                <span className="text-[10px] text-[var(--km-muted)] line-through tabular-nums">
                                  {formatPrice(prodPrice.originalPrice)}
                                </span>
                              )}
                            </div>
                          </div>

                          {!isAvailable ? (
                            <span className="mt-2.5 w-full py-1 px-2 text-center text-[10px] font-bold text-[var(--km-muted)] bg-[var(--km-raised)] rounded-full">
                              Indisponível
                            </span>
                          ) : qty > 0 && !hasModifiers ? (
                            <div className="mt-2.5 flex items-center justify-between w-full rounded-full bg-[var(--km-accent-soft)] border border-[var(--km-accent-border)] px-1.5 py-1">
                              <button
                                type="button"
                                onClick={() => (onAdjustQty ? onAdjustQty(cartItem!.id, -1) : onUpdateQty(cartItem!.id, qty - 1))}
                                className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-[var(--km-card)] text-[var(--km-accent-text)] cursor-pointer"
                                aria-label={`Diminuir ${prod.name}`}
                                id={`btn-upsell-dec-${prod.id}`}
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="text-xs font-black text-[var(--km-accent-text)] tabular-nums" id={`upsell-qty-${prod.id}`}>
                                {qty}
                              </span>
                              <button
                                type="button"
                                onClick={() => (onAdjustQty ? onAdjustQty(cartItem!.id, 1) : onUpdateQty(cartItem!.id, qty + 1))}
                                className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-[var(--km-card)] text-[var(--km-accent-text)] cursor-pointer"
                                aria-label={`Aumentar ${prod.name}`}
                                id={`btn-upsell-inc-${prod.id}`}
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                          ) : qty > 0 && hasModifiers ? (
                            <button
                              type="button"
                              onClick={() => handleSuggestedProductAction(prod)}
                              className="mt-2.5 w-full py-1.5 px-2 bg-[var(--km-accent-soft)] text-[var(--km-accent-text)] border border-[var(--km-accent-border)] rounded-full text-[10px] font-black flex items-center justify-center gap-1 transition cursor-pointer"
                              id={`btn-upsell-edit-${prod.id}`}
                              aria-label={`Montar outra ${prod.name}`}
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-[var(--km-accent)] shrink-0" />
                              <span>{grouped ? "Opções" : `Outra (${qty})`}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleSuggestedProductAction(prod)}
                              className="mt-2.5 w-full py-1.5 px-2 bg-[var(--km-accent-soft)] hover:bg-[var(--km-accent)] hover:text-[var(--km-on-accent)] text-[var(--km-accent-text)] border border-[var(--km-accent-border)] rounded-full text-[10px] font-black flex items-center justify-center gap-1 transition cursor-pointer"
                              id={`btn-upsell-add-${prod.id}`}
                              aria-label={`Adicionar ${prod.name}`}
                            >
                              <Plus className="w-3 h-3" /> {grouped ? "Opções" : hasModifiers ? "Montar" : "Adicionar"}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Contato */}
              <section className="border-t border-[var(--km-line-subtle)] pt-4" id="cart-identification" tabIndex={-1}>
                <h3>
                  <button
                    type="button"
                    onClick={() => navigateToStep("cart-identification")}
                    aria-expanded={activeSection === "cart-identification"}
                    aria-controls="cart-identification-content"
                    className={SECTION_HEADING_BTN}
                  >
                    {getStepHeading("cart-identification", "Seus dados")}
                  </button>
                </h3>
                <div
                  id="cart-identification-content"
                  hidden={activeSection !== "cart-identification"}
                  className={activeSection === "cart-identification" ? (stepDirection === "back" ? "km-step-back" : "km-step-forward") : undefined}
                >
                {user ? (
                  <div className="mt-3 flex items-start gap-3 rounded-2xl border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] p-3.5">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--km-accent-text)]" />
                    <div>
                      <p className="text-xs font-black text-[var(--km-ink)]">{user.name}</p>
                      <p className="mt-0.5 text-[11px] text-[var(--km-muted)]">{formatBrazilianPhone(user.phone || "")} · identificado</p>
                    </div>
                  </div>
                ) : accountRequired ? (
                  <div className="mt-3 rounded-2xl border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] p-3.5">
                    <p className="text-xs font-black text-[var(--km-ink)]">Conta necessária para pedir</p>
                    <p className="mt-1 text-[11px] leading-relaxed text-[var(--km-muted)]">
                      Entre ou crie sua conta para continuar.
                    </p>
                    {onAuthClick && (
                      <button
                        type="button"
                        onClick={onAuthClick}
                        className="mt-3 min-h-11 w-full rounded-full bg-[var(--km-accent)] px-4 text-xs font-black text-[var(--km-on-accent)] transition hover:bg-[var(--km-accent-hover)] cursor-pointer"
                      >
                        Entrar ou criar conta
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="mt-3 space-y-3">
                    <label className="block">
                      <span className="mb-1.5 block text-xs font-bold text-[var(--km-muted)]">Celular com DDD</span>
                      <span className="relative block"><Phone className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--km-muted)]" /><input type="tel" inputMode="numeric" autoComplete="tel" placeholder="(00) 00000-0000" value={guestPhone} onChange={(event) => { setGuestPhone(formatBrazilianPhone(event.target.value)); clearValidation("input-guest-phone"); }} aria-invalid={invalidField === "input-guest-phone"} aria-describedby={invalidField === "input-guest-phone" ? "cart-checkout-error" : undefined} className={`h-12 w-full rounded-2xl border bg-[var(--km-input)] pl-11 pr-4 text-sm text-[var(--km-ink)] outline-none transition placeholder:text-[var(--km-subtle)] focus:border-[var(--km-focus)] ${invalidField === "input-guest-phone" ? "border-rose-500" : "border-[var(--km-line)]"}`} id="input-guest-phone" /></span>
                    </label>
                    <label className="block">
                        <span className="mb-1.5 block text-xs font-bold text-[var(--km-muted)]">Seu nome</span>
                        <span className="relative block"><UserRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--km-muted)]" /><input type="text" autoComplete="name" maxLength={100} placeholder="Como devemos chamar você?" value={guestName} onChange={(event) => { setGuestName(event.target.value); clearValidation("input-guest-name"); }} aria-invalid={invalidField === "input-guest-name"} aria-describedby={invalidField === "input-guest-name" ? "cart-checkout-error" : undefined} className={`h-12 w-full rounded-2xl border bg-[var(--km-input)] pl-11 pr-4 text-sm text-[var(--km-ink)] outline-none transition placeholder:text-[var(--km-subtle)] focus:border-[var(--km-focus)] ${invalidField === "input-guest-name" ? "border-rose-500" : "border-[var(--km-line)]"}`} id="input-guest-name" /></span>
                      </label>
                    {(guestPhone.trim() || guestName.trim() || hasStoredDeliveryAddress(deliveryAddressDraft)) && (
                      <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-[var(--km-muted)]">
                        <span>Salvo só neste aparelho para agilizar o próximo pedido.</span>
                        <button
                          type="button"
                          id="btn-clear-guest-data"
                          onClick={() => {
                            clearGuestCheckoutContact(restaurantId);
                            clearCheckoutDraft(restaurantId);
                            setGuestPhone("");
                            setGuestName("");
                            setGuestEmail("");
                            setGuestDocument("");
                            setAddress("");
                            setDeliveryAddressDraft(emptyAddress());
                            setLegacyAddressHint(null);
                            clearValidation();
                            window.requestAnimationFrame(() => {
                              document.getElementById("input-guest-phone")?.focus();
                            });
                          }}
                          className="min-h-11 shrink-0 rounded-xl px-2.5 text-xs font-bold text-[var(--km-muted)] underline decoration-[var(--km-line)] underline-offset-4 transition hover:text-[var(--km-ink)] cursor-pointer"
                        >
                          Trocar dados
                        </button>
                      </div>
                    )}
                    {couponsEnabled && pendingCouponAfterPhone && couponCode.trim() && !appliedCoupon && (
                      <div className="rounded-2xl border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] p-3.5 text-xs" role="status" id="pending-coupon-phone-banner">
                        <div className="flex items-start gap-2.5">
                          <Ticket className="mt-0.5 h-4 w-4 shrink-0 text-[var(--km-accent-text)]" aria-hidden="true" />
                          <div className="min-w-0 flex-1">
                            <p className="font-bold text-[var(--km-ink)]">Cupom {couponCode.trim().toUpperCase()} aguardando aplicação</p>
                            <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--km-muted)]">
                              {isCompleteBrazilianPhone(guestPhone)
                                ? "Celular informado. Aplique o cupom antes de revisar."
                                : "Preencha seu celular acima para aplicar o cupom."}
                            </p>
                            {couponError && (
                              <p className="mt-1.5 flex items-center gap-1 text-[11px] font-semibold text-rose-500 dark:text-rose-300">
                                <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> {couponError}
                              </p>
                            )}
                            <div className="mt-2.5 flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={validatingCoupon || !isCompleteBrazilianPhone(guestPhone)}
                                onClick={() => void handleApplyCoupon()}
                                id="btn-apply-pending-coupon"
                                className="min-h-10 rounded-xl bg-[var(--km-accent)] px-3.5 py-2 text-xs font-black text-[var(--km-on-accent)] transition hover:bg-[var(--km-accent-hover)] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                              >
                                {validatingCoupon ? "Validando..." : `Aplicar ${couponCode.trim().toUpperCase()}`}
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingCouponAfterPhone(false)}
                                className="min-h-10 rounded-xl border border-[var(--km-line)] px-3 py-2 text-xs font-semibold text-[var(--km-muted)] transition hover:text-[var(--km-ink)] cursor-pointer"
                              >
                                Continuar sem cupom
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                </div>
              </section>

              {/* Recebimento */}
              <section className="border-t border-[var(--km-line-subtle)] pt-4" id="cart-receive-methods" tabIndex={-1} aria-describedby={invalidField === "cart-receive-methods" ? "cart-checkout-error" : undefined}>
                <h3>
                  <button
                    type="button"
                    onClick={() => navigateToStep("cart-receive-methods")}
                    aria-expanded={activeSection === "cart-receive-methods"}
                    aria-controls="cart-receive-methods-content"
                    className={SECTION_HEADING_BTN}
                  >
                    {getStepHeading("cart-receive-methods", "Como receber")}
                  </button>
                </h3>
                <div
                  id="cart-receive-methods-content"
                  hidden={activeSection !== "cart-receive-methods"}
                  className={activeSection === "cart-receive-methods" ? (stepDirection === "back" ? "km-step-back" : "km-step-forward") : undefined}
                >
                <div className="mt-2.5 grid grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    disabled={!pickupEnabled}
                    aria-pressed={deliveryMethod === "pickup"}
                    onClick={() => { if (pickupEnabled) setDeliveryMethod("pickup"); clearValidation("cart-receive-methods"); }}
                    className={fulfillmentCardClass(deliveryMethod === "pickup")}
                  >
                    {deliveryMethod === "pickup" && (
                      <CheckCircle2 className="absolute right-2 top-2 h-4 w-4 text-[var(--km-accent-text)]" aria-hidden="true" />
                    )}
                    <KomaPickupAsset className="h-10 w-10 shrink-0" />
                    <strong className="text-xs font-black leading-tight text-[var(--km-ink)]">Retirada</strong>
                    <span className="text-[10px] leading-tight text-[var(--km-muted)]">{pickupEnabled ? "No balcão" : "Indisponível"}</span>
                  </button>

                  <button
                    type="button"
                    disabled={!dineInEnabled}
                    aria-pressed={deliveryMethod === "dine_in"}
                    onClick={() => { if (dineInEnabled) setDeliveryMethod("dine_in"); clearValidation("cart-receive-methods"); }}
                    className={fulfillmentCardClass(deliveryMethod === "dine_in")}
                  >
                    {deliveryMethod === "dine_in" && (
                      <CheckCircle2 className="absolute right-2 top-2 h-4 w-4 text-[var(--km-accent-text)]" aria-hidden="true" />
                    )}
                    <KomaDineInAsset className="h-10 w-10 shrink-0" />
                    <strong className="text-xs font-black leading-tight text-[var(--km-ink)]">Consumo local</strong>
                    <span className="text-[10px] leading-tight text-[var(--km-muted)]">{dineInEnabled ? "Na mesa" : "Indisponível"}</span>
                  </button>

                  {(() => {
                    const deliveryLabel = deliveryQuote.fee === 0 ? "Grátis" : formatPrice(deliveryQuote.fee);
                    return (
                      <button
                        type="button"
                        disabled={!deliveryEnabled} aria-pressed={deliveryMethod === "delivery"}
                        onClick={() => { if (deliveryEnabled) setDeliveryMethod("delivery"); clearValidation("cart-receive-methods"); }}
                        className={fulfillmentCardClass(deliveryMethod === "delivery")}
                      >
                        {deliveryMethod === "delivery" && (
                          <CheckCircle2 className="absolute right-2 top-2 h-4 w-4 text-[var(--km-accent-text)]" aria-hidden="true" />
                        )}
                        <KomaDeliveryAsset className="h-10 w-10 shrink-0" />
                        <strong className="text-xs font-black leading-tight text-[var(--km-ink)]">Entrega</strong>
                        <span className="text-[10px] leading-tight text-[var(--km-muted)] truncate max-w-full">
                          {deliveryEnabled ? deliveryLabel : "Indisponível no momento"}
                        </span>
                      </button>
                    );
                  })()}
                </div>

                {deliveryMethod === "dine_in" && (
                  <div className="mt-3 flex items-start gap-2.5 rounded-2xl border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] p-3.5">
                    <Store className="mt-0.5 h-4 w-4 shrink-0 text-[var(--km-accent-text)]" />
                    <div className="min-w-0 text-xs leading-relaxed">
                      <strong className="text-[var(--km-ink)] font-bold">Consumo local</strong>
                      <p className="mt-0.5 text-[var(--km-muted)]">O restaurante pode associar seu pedido a uma mesa depois.</p>
                      {restaurantAddress && <p className="mt-1 break-words text-[var(--km-subtle)] text-[11px]">{restaurantAddress}</p>}
                    </div>
                  </div>
                )}

                {deliveryMethod === "pickup" && (
                  <div className="mt-3 flex items-start gap-2.5 rounded-2xl border border-[var(--km-line)] bg-[var(--km-card)] p-3.5">
                    <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[var(--km-accent-text)]" aria-hidden="true" />
                    <div className="min-w-0 text-xs leading-relaxed">
                      <strong className="text-[var(--km-ink)] font-bold">Retirada no balcão</strong>
                      {restaurantAddress ? (
                        <p className="mt-0.5 break-words text-[var(--km-muted)] text-[11px]">{restaurantAddress}</p>
                      ) : (
                        <p className="mt-0.5 text-[var(--km-muted)] text-[11px]">Avise seu nome no balcão assim que o pedido ficar pronto.</p>
                      )}
                    </div>
                  </div>
                )}

                {deliveryMethod === "delivery" && (
                  <div className="mt-3 space-y-3">
                    {neighborhoodFees.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--km-muted)]">
                            Bairro para entrega
                          </span>
                          {selectedNeighborhoodItem && (
                            <span className="rounded-full bg-[var(--km-accent-soft)] border border-[var(--km-accent-border)] px-2.5 py-0.5 text-[11px] font-black text-[var(--km-accent-text)] tabular-nums">
                              {deliveryQuote.fee === 0 ? "Entrega grátis" : `Taxa ${formatPrice(deliveryQuote.fee)}`}
                            </span>
                          )}
                        </div>

                        <div className="relative">
                          <MapPin className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--km-accent-text)]" aria-hidden="true" />
                          <input
                            type="text"
                            id="input-search-bairro"
                            autoComplete="address-level3"
                            value={selectedBairro}
                            onFocus={() => setIsBairroPickerOpen(true)}
                            onChange={(event) => {
                              const nextVal = event.target.value;
                              const nextAddress = updateDeliveryAddressGeographicField(deliveryAddressDraft, "bairro", nextVal);
                              setDeliveryAddressDraft(nextAddress);
                              setBairroSearch(nextVal);
                              const snapshot = deliveryAddressDraftToSnapshot(nextAddress);
                              setAddress(snapshot ? formatDeliveryAddressLegacy(snapshot) : "");
                              setLegacyAddressHint(null);
                              setIsBairroPickerOpen(true);
                              clearValidation("cart-receive-methods");
                            }}
                            placeholder="Digite seu bairro para ver a taxa..."
                            aria-label="Bairro para entrega"
                            aria-expanded={isBairroPickerOpen}
                            className="h-12 w-full rounded-2xl border border-[var(--km-line)] bg-[var(--km-card)] pl-10 pr-24 text-base font-semibold text-[var(--km-ink)] outline-none transition placeholder:text-[var(--km-subtle)] focus:border-[var(--km-focus)]"
                          />
                          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
                            {selectedBairro && (
                              <button
                                type="button"
                                onClick={() => {
                                  const nextAddress = updateDeliveryAddressGeographicField(deliveryAddressDraft, "bairro", "");
                                  setDeliveryAddressDraft(nextAddress);
                                  setBairroSearch("");
                                  const snapshot = deliveryAddressDraftToSnapshot(nextAddress);
                                  setAddress(snapshot ? formatDeliveryAddressLegacy(snapshot) : "");
                                  setIsBairroPickerOpen(true);
                                }}
                                aria-label="Limpar bairro"
                                className="grid h-11 w-11 place-items-center rounded-full text-[var(--km-muted)] hover:bg-[var(--km-raised)] hover:text-[var(--km-ink)] cursor-pointer"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              id="btn-select-bairro"
                              onClick={() => setIsBairroPickerOpen((open) => !open)}
                              aria-label={isBairroPickerOpen ? "Fechar lista de bairros" : "Ver bairros atendidos"}
                              className="grid h-11 w-11 place-items-center rounded-full text-[var(--km-muted)] hover:bg-[var(--km-raised)] hover:text-[var(--km-ink)] cursor-pointer"
                            >
                              <ChevronDown className={`h-4 w-4 transition-transform ${isBairroPickerOpen ? "rotate-180 text-[var(--km-accent-text)]" : ""}`} />
                            </button>
                          </div>
                        </div>

                        {isBairroPickerOpen && (
                          <div
                            id="bairro-picker-panel"
                            className="rounded-2xl border border-[var(--km-line)] bg-[var(--km-card)] p-2 shadow-lg"
                          >
                            <div className="max-h-48 overflow-y-auto flex flex-wrap gap-1.5 p-1">
                              {filteredNeighborhoods.length === 0 ? (
                                <p className="w-full py-2 text-center text-xs text-[var(--km-muted)]">
                                  &ldquo;{selectedBairro}&rdquo; não está na lista — será usada a taxa padrão ({formatPrice(deliveryQuote.fee)}).
                                </p>
                              ) : (
                                filteredNeighborhoods.map((item) => {
                                  const isSelected = selectedNeighborhoodItem === item;
                                  return (
                                    <button
                                      key={item.areaId || areaLabel(item)}
                                      type="button"
                                      onClick={() => {
                                        const nextAddress = {
                                          ...updateDeliveryAddressGeographicField(deliveryAddressDraft, "bairro", item.bairro),
                                          ...(item.cidade && item.uf ? { cidade: item.cidade, uf: item.uf } : {}),
                                          area_id: item.areaId,
                                        };
                                        setDeliveryAddressDraft(nextAddress);
                                        setBairroSearch("");
                                        const snapshot = deliveryAddressDraftToSnapshot(nextAddress);
                                        setAddress(snapshot ? formatDeliveryAddressLegacy(snapshot) : "");
                                        setLegacyAddressHint(null);
                                        setIsBairroPickerOpen(false);
                                        clearValidation("cart-receive-methods");
                                      }}
                                      className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition cursor-pointer ${
                                        isSelected
                                          ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] font-bold text-[var(--km-accent-text)]"
                                          : "border-[var(--km-line)] bg-[var(--km-raised)] text-[var(--km-ink-2)] hover:border-[var(--km-accent-border)] hover:text-[var(--km-ink)]"
                                      }`}
                                    >
                                      {isSelected && <Check className="h-3 w-3 shrink-0 stroke-[2.75]" aria-hidden="true" />}
                                      <span>{areaLabel(item)}</span>
                                      <span className="font-extrabold tabular-nums opacity-85">
                                        {item.taxa === 0 ? "Grátis" : formatPrice(item.taxa)}
                                      </span>
                                    </button>
                                  );
                                })
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <DeliveryAddressFields
                      publicCheckout
                      requireCity={requireCity}
                      value={deliveryAddressDraft}
                      onChange={(nextAddress) => {
                        setDeliveryAddressDraft(nextAddress);
                        setBairroSearch("");
                        setIsBairroPickerOpen(false);
                        const snapshot = deliveryAddressDraftToSnapshot(nextAddress);
                        setAddress(snapshot ? formatDeliveryAddressLegacy(snapshot) : "");
                        setLegacyAddressHint(null);
                        clearValidation("delivery-address-logradouro");
                      }}
                      neighborhoodOptions={[]}
                      legacyHint={legacyAddressHint}
                      idPrefix="delivery-address"
                      hideBairroField={neighborhoodFees.length > 0}
                    />
                    <p className="break-words text-xs leading-relaxed text-[var(--km-muted)]" aria-live="polite">
                      {deliveryQuote.awaitingNeighborhood
                        ? "Confira sua cidade, UF e bairro para consultar a taxa."
                        : selectedBairro && neighborhoodFees.length > 0
                        ? selectedNeighborhoodItem
                          ? `${selectedBairro}: taxa de ${formatPrice(deliveryQuote.fee)} incluída.`
                          : `${selectedBairro} não está na lista de bairros — aplicada taxa padrão de ${formatPrice(deliveryQuote.fee)}, sujeita à conferência da loja.`
                        : neighborhoodFees.length > 0
                          ? `Selecione seu bairro acima para confirmar a taxa (estimativa atual: ${deliveryQuote.fee === 0 ? "Grátis" : formatPrice(deliveryQuote.fee)}).`
                          : deliveryQuote.fee === 0
                            ? "Sem taxa de entrega neste pedido."
                            : `Taxa padrão de ${formatPrice(deliveryQuote.fee)} incluída no resumo.`}
                    </p>
                  </div>
                )}
                {!deliveryEnabled && (pickupEnabled || dineInEnabled) && (
                  <p className="mt-2.5 rounded-xl border border-[var(--km-line)] bg-[var(--km-panel)] px-3 py-2 text-xs text-[var(--km-muted)]">
                    Entrega indisponível neste restaurante. Escolha{" "}
                    <strong className="text-[var(--km-ink)]">
                      {pickupEnabled && dineInEnabled ? "Retirada ou Consumo local" : pickupEnabled ? "Retirada" : "Consumo local"}
                    </strong>.
                  </p>
                )}
                </div>
              </section>

              {/* Section 3: Cupons & Descontos */}
              {showDiscounts && <section className="border-t border-[var(--km-line-subtle)] pt-4" id="cart-discounts" tabIndex={-1}>
                <h3>
                  <button
                    type="button"
                    onClick={() => navigateToStep("cart-discounts")}
                    aria-expanded={activeSection === "cart-discounts" || (couponsEnabled && activeSection === "cart-items")}
                    aria-controls="cart-discounts-content"
                    className={SECTION_HEADING_BTN}
                  >
                    {getStepHeading("cart-discounts", "Descontos")}
                  </button>
                </h3>
                <div id="cart-discounts-content" hidden={activeSection !== "cart-discounts" && !(couponsEnabled && activeSection === "cart-items")}>

                {/* Coupon Box */}
                {couponsEnabled && (appliedCoupon ? (
                  <div className="flex items-center justify-between p-3.5 bg-[var(--km-accent-soft)] border border-[var(--km-accent-border)] rounded-2xl text-xs">
                    <div className="flex items-center gap-2.5">
                      <Ticket className="w-4 h-4 text-[var(--km-accent-text)] shrink-0" />
                      <div>
                        <span className="font-mono font-bold text-[var(--km-ink)]">{appliedCoupon.codigo}</span>
                        <p className="text-[11px] text-[var(--km-accent-text)] mt-0.5">{appliedCoupon.mensagem} (- {formatPrice(appliedCoupon.desconto)})</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleRemoveCoupon}
                      className="p-1 text-[var(--km-muted)] hover:text-rose-400 rounded-lg cursor-pointer"
                      title="Remover cupom"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleApplyCoupon} className="flex gap-2">
                    <div className="relative flex-1">
                      <Ticket className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--km-muted)]" />
                      <input
                        type="text"
                        placeholder="Código do cupom..."
                        value={couponCode}
                        onChange={(e) => {
                          const nextCode = e.target.value.toUpperCase();
                          setCouponCode(nextCode);
                          setCouponError("");
                          if (!nextCode.trim()) setPendingCouponAfterPhone(false);
                        }}
                        aria-label="Código do cupom"
                        className="min-h-12 w-full pl-10 pr-3 py-2 bg-[var(--km-input)] border border-[var(--km-line)] rounded-2xl text-base sm:text-xs font-mono font-bold uppercase text-[var(--km-ink)] placeholder:normal-case placeholder:font-normal placeholder:text-[var(--km-subtle)] focus:outline-none focus:border-[var(--km-focus)] tracking-wider"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={validatingCoupon || !couponCode.trim()}
                      className="px-5 py-2 bg-[var(--km-raised)] hover:bg-[var(--km-accent)] hover:text-[var(--km-on-accent)] border border-[var(--km-line)] rounded-2xl text-xs font-bold text-[var(--km-ink)] transition-all disabled:opacity-40 cursor-pointer"
                    >
                      {validatingCoupon ? "..." : "Aplicar"}
                    </button>
                  </form>
                ))}
                {couponsEnabled && couponError && (
                  <p className="text-[11px] text-rose-500 dark:text-rose-300 font-semibold mt-1.5 flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5" /> {couponError}
                  </p>
                )}

                {/* Cashback Toggle (if user has balance) */}
                {userCashbackBalance > 0 && (
                  <div className="mt-3 p-3.5 bg-[var(--km-accent-soft)] border border-[var(--km-accent-border)] rounded-2xl flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <Coins className="w-4 h-4 text-[var(--km-accent-text)] shrink-0" />
                      <div>
                        <span className="text-xs font-bold text-[var(--km-ink)]">Saldo de Cashback</span>
                        <p className="text-[11px] text-[var(--km-muted)] tabular-nums">Disponível: {formatPrice(userCashbackBalance)}</p>
                      </div>
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useCashback}
                        onChange={(e) => setUseCashback(e.target.checked)}
                        className="h-4 w-4 rounded accent-[var(--km-accent)]"
                      />
                      <span className="text-xs font-bold text-[var(--km-accent-text)]">Usar</span>
                    </label>
                  </div>
                )}
                </div>
              </section>}

              {/* Section 4: Forma de Pagamento & Troco */}
              <section className="border-t border-[var(--km-line-subtle)] pt-4" id="cart-payment-methods" tabIndex={-1} aria-describedby={invalidField === "cart-payment-methods" ? "cart-checkout-error" : undefined}>
                <h3>
                  <button
                    type="button"
                    onClick={() => navigateToStep("cart-payment-methods")}
                    aria-expanded={activeSection === "cart-payment-methods"}
                    aria-controls="cart-payment-methods-content"
                    className={SECTION_HEADING_BTN}
                  >
                    {getStepHeading("cart-payment-methods", "Como pagar")}
                  </button>
                </h3>
                <div
                  id="cart-payment-methods-content"
                  hidden={activeSection !== "cart-payment-methods"}
                  className={activeSection === "cart-payment-methods" ? (stepDirection === "back" ? "km-step-back" : "km-step-forward") : undefined}
                >
                {paymentResetReason && availablePayments.length > 0 && (
                  <div
                    id="cart-payment-reset-notice"
                    role="status"
                    className={`mb-3 flex items-start gap-2 rounded-2xl p-3 text-xs font-semibold ${ALERT_SURFACE}`}
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{paymentResetReason}</span>
                  </div>
                )}
                {!paymentDetail && availablePayments.length > 0 && !paymentResetReason && (
                  <p className="mb-2.5 text-xs text-[var(--km-muted)]">
                    Escolha como deseja pagar para continuar.
                  </p>
                )}
                <CardapioPaymentOptions
                  available={availablePayments}
                  selected={paymentDetail}
                  onSelect={selectPayment}
                  fulfillment={deliveryMethod}
                  unavailableReason={paymentUnavailableReason}
                />
                {paymentDetail === "pix" && (
                  <p className="mt-2 text-xs leading-relaxed text-[var(--km-muted)]">
                    {brandConfig?.pixDirect
                      ? "Depois de enviar o pedido, copie o código Pix e pague no app do banco. O restaurante confere o Pix recebido."
                      : "Após enviar o pedido, pague pelo QR Code ou Pix Copia e Cola no app do banco. A confirmação é automática."}
                  </p>
                )}

                {/* Troco Calculator for Dinheiro */}
                {paymentDetail === "dinheiro" && (
                  <div className="mt-3.5 p-3.5 bg-[var(--km-card)] border border-[var(--km-line)] rounded-2xl space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--km-ink)]">Precisa de troco?</span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          aria-pressed={!precisaTroco}
                          onClick={() => setPrecisaTroco(false)}
                          className={`min-h-11 min-w-12 px-4 py-1.5 rounded-full text-xs font-bold transition cursor-pointer ${!precisaTroco ? 'bg-[var(--km-accent)] text-[var(--km-on-accent)]' : 'bg-[var(--km-raised)] border border-[var(--km-line)] text-[var(--km-muted)]'}`}
                        >
                          Não
                        </button>
                        <button
                          type="button"
                          aria-pressed={precisaTroco}
                          onClick={() => setPrecisaTroco(true)}
                          className={`min-h-11 min-w-12 px-4 py-1.5 rounded-full text-xs font-bold transition cursor-pointer ${precisaTroco ? 'bg-[var(--km-accent)] text-[var(--km-on-accent)]' : 'bg-[var(--km-raised)] border border-[var(--km-line)] text-[var(--km-muted)]'}`}
                        >
                          Sim
                        </button>
                      </div>
                    </div>

                    {precisaTroco && (
                      <div className="space-y-2.5 pt-2.5 border-t border-[var(--km-line-subtle)]">
                        <label htmlFor="payment-change-for" className="block text-xs font-semibold text-[var(--km-ink)]">Troco para qual cédula?</label>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {[20, 50, 100].map((val) => {
                            const isPicked = trocoPara === String(val);
                            return (
                              <button
                                key={val}
                                type="button"
                                aria-pressed={isPicked}
                                onClick={() => {
                                  setTrocoPara(String(val));
                                  clearValidation("payment-change-for");
                                }}
                                className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-2xl border px-2 py-2 text-xs font-black tabular-nums transition cursor-pointer ${
                                  isPicked
                                    ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] text-[var(--km-accent-text)] ring-2 ring-[var(--km-accent-soft)]"
                                    : "border-[var(--km-line)] bg-[var(--km-raised)] text-[var(--km-ink)] hover:border-[var(--km-accent-border)]"
                                }`}
                              >
                                <Banknote className={`h-3.5 w-3.5 ${isPicked ? "text-[var(--km-accent-text)]" : "text-[var(--km-muted)]"}`} aria-hidden="true" />
                                <span>R$ {val}</span>
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            aria-pressed={Boolean(trocoPara) && !["20", "50", "100"].includes(trocoPara)}
                            onClick={() => {
                              if (["20", "50", "100"].includes(trocoPara)) setTrocoPara("");
                              clearValidation("payment-change-for");
                              window.requestAnimationFrame(() => trocoInputRef.current?.focus());
                            }}
                            className={`flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-2xl border px-2 py-2 text-[11px] font-bold transition cursor-pointer ${
                              Boolean(trocoPara) && !["20", "50", "100"].includes(trocoPara)
                                ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] text-[var(--km-accent-text)] ring-2 ring-[var(--km-accent-soft)]"
                                : "border-[var(--km-line)] bg-[var(--km-raised)] text-[var(--km-muted)] hover:border-[var(--km-accent-border)] hover:text-[var(--km-ink)]"
                            }`}
                          >
                            <Coins className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Outro valor</span>
                          </button>
                        </div>
                        <div className="relative mt-1">
                          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-[var(--km-muted)]">R$</span>
                          <input
                            ref={trocoInputRef}
                            type="number"
                            id="payment-change-for"
                            inputMode="decimal"
                            step="0.01"
                            placeholder="Outro valor..."
                            value={trocoPara}
                            onChange={(e) => { setTrocoPara(e.target.value); clearValidation("payment-change-for"); }}
                            aria-invalid={invalidField === "payment-change-for"}
                            aria-describedby={invalidField === "payment-change-for" ? "cart-checkout-error" : undefined}
                            className={`min-h-12 w-full pl-10 pr-3 py-2 bg-[var(--km-input)] border rounded-2xl text-base font-bold tabular-nums text-[var(--km-ink)] outline-none focus:border-[var(--km-focus)] ${invalidField === "payment-change-for" ? "border-rose-500" : "border-[var(--km-line)]"}`}
                          />
                        </div>
                        {trocoCalculado > 0 && (
                          <div className="flex items-center justify-between rounded-xl bg-[var(--km-accent-soft)] px-3 py-2 text-xs font-bold text-[var(--km-accent-text)]">
                            <span>Seu troco será</span>
                            <span className="tabular-nums">{formatPrice(trocoCalculado)}</span>
                          </div>
                        )}
                        {trocoPara.trim() !== "" && (!Number.isFinite(Number(trocoPara)) || trocoValorNum < total) && (
                          <p
                            className={`rounded-xl px-3 py-2 text-xs font-semibold ${ALERT_SURFACE}`}
                            role="status"
                          >
                            Informe um valor igual ou maior que {formatPrice(total)} para calcular o troco.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
                {paymentDetail === "pix" && brandConfig?.pixPayerDocumentRequired && (
                  <label className="mt-3 block text-xs text-[var(--km-muted)]">CPF ou CNPJ do comprador
                    <input id="input-customer-document" inputMode="numeric" autoComplete="off" maxLength={14}
                      value={guestDocument} onChange={event => { setGuestDocument(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '')); clearValidation("input-customer-document"); }}
                      aria-invalid={invalidField === "input-customer-document"}
                      className="mt-1 h-12 w-full rounded-2xl border border-[var(--km-line)] bg-[var(--km-input)] px-4 text-sm text-[var(--km-ink)] outline-none focus:border-[var(--km-focus)]" />
                    <span className="mt-1 block text-[11px]">Necessário para emitir o Pix deste pedido.</span>
                  </label>
                )}
                {paymentDetail === "pix" && brandConfig?.pixDirect !== true && (
                  <label className="mt-3 block">
                    <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-[var(--km-muted)]">E-mail para o Pix</span>
                    <span className="relative block"><Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--km-muted)]" /><input type="email" autoComplete="email" maxLength={254} placeholder="voce@exemplo.com" value={guestEmail} onChange={(event) => { setGuestEmail(event.target.value); clearValidation("input-customer-email"); }} aria-invalid={invalidField === "input-customer-email"} aria-describedby={invalidField === "input-customer-email" ? "cart-checkout-error" : undefined} className={`h-12 w-full rounded-2xl border bg-[var(--km-input)] pl-11 pr-4 text-sm text-[var(--km-ink)] outline-none transition placeholder:text-[var(--km-subtle)] focus:border-[var(--km-focus)] ${invalidField === "input-customer-email" ? "border-rose-500" : "border-[var(--km-line)]"}`} id="input-customer-email" /></span>
                  </label>
                )}
                </div>
              </section>

            </div>

            {/* Footer Summary & Action */}
            <div className="shrink-0 border-t border-[var(--km-line-subtle)] bg-[var(--km-panel)] px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:px-5 sm:pt-5 md:pb-5">
              <details className="space-y-1 text-xs" open>
                <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-[var(--km-ink)]">
                  Resumo · <span>Total estimado</span> <strong className="float-right tabular-nums">{formatPrice(summaryTotal)}</strong>
                </summary>
                <div className="flex justify-between text-[var(--km-muted)]"><span>Subtotal</span><span className="tabular-nums">{formatPrice(subtotal)}</span></div>
                {showDeliveryFeeInSummary ? (
                  <div className="flex justify-between text-[var(--km-muted)] transition-opacity duration-200">
                    <span>Taxa de entrega</span>
                    <span className={`tabular-nums ${deliveryFee === 0 ? "text-[var(--km-accent-text)] font-bold" : ""}`}>
                      {deliveryFee === 0 ? "Grátis" : formatPrice(deliveryFee)}
                    </span>
                  </div>
                ) : deliveryEnabled && !hasReachedReceive ? (
                  <div className="flex justify-between text-[var(--km-muted)]">
                    <span>Entrega</span>
                    <span className="font-medium">A calcular</span>
                  </div>
                ) : null}
                {couponDiscount > 0 && (
                  <div className="flex justify-between text-[var(--km-accent-text)] font-bold">
                    <span>Cupom ({appliedCoupon?.codigo})</span>
                    <span className="tabular-nums">- {formatPrice(couponDiscount)}</span>
                  </div>
                )}
                {cashbackDiscount > 0 && (
                  <div className="flex justify-between text-[var(--km-accent-text)] font-bold">
                    <span>Cashback resgatado</span>
                    <span className="tabular-nums">- {formatPrice(cashbackDiscount)}</span>
                  </div>
                )}
              </details>
              {cartCatalogDrift.size > 0 && (
                <div
                  className={`mt-2.5 flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs font-semibold ${ALERT_SURFACE}`}
                  role="status"
                >
                  <span>
                    Revise {cartCatalogDrift.size} {cartCatalogDrift.size === 1 ? "item alterado" : "itens alterados"} na sacola para continuar.
                  </span>
                  {activeSection !== "cart-items" && (
                    <button
                      type="button"
                      onClick={() => navigateToStep("cart-items")}
                      className="shrink-0 underline underline-offset-2 font-bold cursor-pointer"
                    >
                      Ver itens
                    </button>
                  )}
                </div>
              )}
              {unavailableSelection && selectedFulfillment && (
                <div className={`mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs ${ALERT_SURFACE}`} role="status">
                  <span>{fulfillmentUnavailableMessage(selectedFulfillment)}</span>
                  {activeSection !== "cart-receive-methods" && <button type="button" className="min-h-11 font-bold underline underline-offset-2" onClick={() => jumpToSection("cart-receive-methods")}>Escolher outra modalidade</button>}
                </div>
              )}
              {remainingMinimum > 0 && orderingEnabled && availablePayments.length > 0 && (
                <div
                  className={`mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs ${ALERT_SURFACE}`}
                  role="status"
                  id="cart-minimum-order-notice"
                >
                  <span className="font-semibold">
                    Pedido mínimo: <strong className="tabular-nums">{formatPrice(minimumOrder)}</strong>
                  </span>
                  {deliveryMethod === "delivery" && pickupEnabled && !brandConfig?.pedidoMinimoRetirada && (
                    <button
                      type="button"
                      id="btn-cart-switch-pickup"
                      onClick={() => {
                        setDeliveryMethod("pickup");
                        clearValidation("cart-receive-methods");
                      }}
                      className="inline-flex min-h-9 items-center rounded-full border border-[var(--km-line-strong)] bg-[var(--km-dialog)] px-3 py-1 text-[11px] font-bold text-[var(--km-ink)] transition hover:border-[var(--km-accent-border)] hover:text-[var(--km-accent-text)] cursor-pointer"
                    >
                      Retirar no balcão
                    </button>
                  )}
                </div>
              )}
              {(() => {
                const minimumModeLabel = deliveryMethod === "pickup" ? "para retirada" : "para entrega";
                const blockedByMinimum = orderingEnabled && availablePayments.length > 0 && remainingMinimum > 0;
                const buttonLabel = !orderingEnabled
                  ? "Pedidos pausados"
                  : availablePayments.length === 0
                    ? "Pagamento indisponível"
                    : blockedByMinimum
                      ? `Faltam ${formatPrice(remainingMinimum)} ${minimumModeLabel} · Adicionar itens`
                      : nextStep
                        ? `Continuar para ${nextStep.label.toLowerCase()}`
                        : "Revisar pedido";
                return (
                  <button
                    type="button"
                    onClick={() => {
                      if (blockedByMinimum) {
                        onClose();
                        return;
                      }
                      if (nextSection) navigateToStep(nextSection);
                      else handleCheckout();
                    }}
                    disabled={!orderingEnabled || availablePayments.length === 0 || unavailableSelection}
                    aria-label={buttonLabel}
                    className="mt-2.5 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--km-accent)] px-4 py-2.5 text-center text-xs font-black uppercase tracking-wider text-[var(--km-on-accent)] shadow-md transition hover:bg-[var(--km-accent-hover)] active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-[var(--km-raised)] disabled:text-[var(--km-muted)] cursor-pointer"
                    id="btn-confirm-order"
                  >
                    <span>{buttonLabel}</span>
                    {orderingEnabled && availablePayments.length > 0 && (
                      blockedByMinimum
                        ? <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                        : <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                    )}
                  </button>
                );
              })()}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
