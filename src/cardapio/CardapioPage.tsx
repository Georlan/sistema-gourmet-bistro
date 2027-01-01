import { clearCheckoutDraft } from "./checkoutDraft";
import { mapPublicMenuBrand, KOMA_PRIMARY, KOMA_BACKGROUND } from "./mapPublicMenuBrand";
import { useActionDialog } from '../components/shared/useActionDialog';
import { clearGuestCheckoutContact, guestResetKey, loadGuestCheckoutContact } from "./guestCheckoutSession";
import { allowCustomerBrowserRestore, blockCustomerBrowserRestore, closeCustomerBrowserSession, customerRegistrationConfirmedKey, customerSignedOutKey, restoreCustomerBrowserSession } from "./customerBrowserSession";
import PixCopyCode from "./components/PixCopyCode";
/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { CardapioFulfillment } from "./fulfillment";
import { fetchPopularProducts, registerPopularProductsAlias } from "./popularProductsClient";
import {
  clearPublicMenuCache,
  fetchPublicMenu,
  getPublicMenuIdentifier,
  getPublicMenuLoadDurationMs,
} from "./publicMenuClient";
import { captureQaTokenFromUrl, clearQaToken } from "./qaSession";
import { calculateSelectedOptionsSurcharge } from "../domain/modifierPricing";
import { getEffectiveProductPrice } from "../domain/productMerchandising";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FlaskConical,
  QrCode,
  XCircle,
} from "lucide-react";
import {
  BrandConfig,
  CatalogPromotion,
  Product,
  ProductOption,
} from "./CardapioTypes";
import CardapioProductModal from "./components/CardapioProductModal";
import {
  isGroupedProduct,
  type GroupedDisplayProduct,
} from "./catalogGrouping";
import type { PromotionPartSelection } from "./promotionComposition";
import CardapioCartDrawer, {
  type CardapioCheckoutRequest,
  type CartItem,
} from "./components/CardapioCartDrawer";
import type { CustomerHistoryOrder } from "./components/CardapioCustomerOrderHistory";
import { ManualPixReceiptContact } from "./components/ManualPixReceiptContact";
import { DirectPixCustomerConfirm } from "./components/DirectPixCustomerConfirm";
import MenuV2Experience from "./v2/MenuV2Experience";
import MenuNotice from "./v2/MenuNotice";


import { QRCodeSVG } from "qrcode.react";
import CardapioDigital from "./components/CardapioDigital";
import type { CheckoutBenefitReview, CheckoutFormPreferences } from "./checkoutReview";
import { API_BASE_URL, WS_BASE_URL } from "../config/api";
import {
  CustomerProfile,
  clearCustomerSession,
  loadCustomerSession,
  mapCustomerProfile,
  saveCustomerSession,
} from "./customerSession";
import {
  isOrderStateContract,
  OrderPaymentStatus,
  OrderStateContract,
  StoredOrder,
  loadStoredOrders,
  mergeLocalOrderSnapshots,
  restoreDurableStoredOrders,
  refreshAllStoredOrders,
  removeStoredOrder,
  isOrderVisibleOnHome,
  fallbackOrderState,
  resolveOrderState,
  updateStoredOrderStatus,
} from "./orderTracking";
import { rebuildOrderFromCurrentCatalog } from "./repeatOrder";
import {
  clearCartDraft,
  loadCartDraft,
  restoreCartDraftFromCatalog,
  saveCartDraft,
} from "./cartDraftStorage";
import { isLocalOpenStoreSimulation, isLocalOrderSimulation } from "./devSimulation";
import { trackAnalyticsEvent } from "../analytics";
import { getCardapioCartItemLineTotal, getCardapioCartSubtotal } from "./cartPricing";
import { FeatureErrorBoundary } from "../components/shared/FeatureErrorBoundary";

const loadCardapioBenefitsDrawer = () => import("./components/CardapioBenefitsDrawer");
const loadCardapioPromotionWizard = () => import("./components/CardapioPromotionWizard");
const loadCardapioAuthModal = () => import("./components/CardapioAuthModal");
const loadCardapioUserProfileModal = () => import("./components/CardapioUserProfileModal");
const loadCardapioStoreInfoDrawer = () => import("./components/CardapioStoreInfoDrawer");
const loadCardapioOrdersDrawer = () => import("./components/CardapioOrdersDrawer");

const CardapioBenefitsDrawer = React.lazy(loadCardapioBenefitsDrawer);
const CardapioPromotionWizard = React.lazy(loadCardapioPromotionWizard);
const CardapioAuthModal = React.lazy(loadCardapioAuthModal);
const CardapioUserProfileModal = React.lazy(loadCardapioUserProfileModal);
const CardapioStoreInfoDrawer = React.lazy(loadCardapioStoreInfoDrawer);
const CardapioOrdersDrawer = React.lazy(loadCardapioOrdersDrawer);

function OpeningPanel() {
  return <div className="km-toast-wrap" role="status"><div className="km-toast">Abrindo…</div></div>;
}
export default function CardapioPage() {
  const [activeBrand, setActiveBrand] = useState<BrandConfig | null>(null);
  const actionDialog = useActionDialog(activeBrand?.products);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState("");
  const [fulfillmentChoice, setFulfillmentChoice] = useState<{ restaurantId: string | number; method: CardapioFulfillment } | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [editingCartItem, setEditingCartItem] = useState<CartItem | null>(null);
  const [selectedProduct, setSelectedProduct] = useState<Product | GroupedDisplayProduct | null>(null);
  const [productModalOrigin, setProductModalOrigin] = useState<{ surface: "catalog" | "cart"; restaurantId: string | number } | null>(null);
  const [selectedPromotion, setSelectedPromotion] = useState<CatalogPromotion | null>(null);
  const [editingPromotionItem, setEditingPromotionItem] = useState<CartItem | null>(null);
  const [promotionModalOrigin, setPromotionModalOrigin] = useState<{ surface: "catalog" | "cart"; restaurantId: string | number } | null>(null);
  const previousBrandIdRef = useRef<string | number | null>(null);
  const [hydratedDraftBrandId, setHydratedDraftBrandId] = useState<string | null>(null);
  const checkoutOrderCreatedRef = useRef(false);
  const [draftRestoreIssues, setDraftRestoreIssues] = useState<string[]>([]);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const emptyCartTrigger = useRef<HTMLElement | null>(null);
  const [isAuthOpen, setIsAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [checkoutPreferences, setCheckoutPreferences] = useState<CheckoutFormPreferences>();
  const [checkoutBenefitReview, setCheckoutBenefitReview] = useState<CheckoutBenefitReview>();
  const [checkoutRequest, setCheckoutRequest] = useState<CardapioCheckoutRequest | null>(null);
  const [isStoreInfoOpen, setIsStoreInfoOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isOrdersDrawerOpen, setIsOrdersDrawerOpen] = useState(false);
  const [isBenefitsOpen, setIsBenefitsOpen] = useState(false);
  const [couponToApply, setCouponToApply] = useState("");
  const [isRefreshingOrders, setIsRefreshingOrders] = useState(false);
  const [storedOrders, setStoredOrders] = useState<StoredOrder[]>([]);
  const storedOrdersRef = useRef(storedOrders);
  storedOrdersRef.current = storedOrders;
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [pixModalId, setPixModalId] = useState<string | null>(null);
  const pixModalOrder = storedOrders.find(order => order.id === pixModalId
    && resolveOrderState(order).phase === "payment_pending" && ["pending", "created"].includes(order.pagamento?.status || ""));
  useEffect(() => {
    if (pixModalId && !pixModalOrder) setPixModalId(null);
  }, [pixModalId, pixModalOrder]);
  const [user, setUser] = useState<CustomerProfile | null>(null);
  const [customerToken, setCustomerToken] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [isQaMode, setIsQaMode] = useState(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [cartAnnouncement, setCartAnnouncement] = useState("");
  const lastReportedMenuIdRef = useRef<string | number | null>(null);
  const loadRequestSeqRef = useRef(0);

  const showNotification = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      setNotice("");
    }, 1800);
  }, []);

  useEffect(() => () => {
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
  }, []);

  // Prewarm secondary panel chunks only after initial catalog paint to protect against Pages deploy skew.
  useEffect(() => {
    if (!activeBrand) return;
    const warm = () => {
      void loadCardapioOrdersDrawer().catch(() => null);
      void loadCardapioStoreInfoDrawer().catch(() => null);
      void loadCardapioAuthModal().catch(() => null);
      void loadCardapioUserProfileModal().catch(() => null);
      void loadCardapioBenefitsDrawer().catch(() => null);
      void loadCardapioPromotionWizard().catch(() => null);
    };
    const timer = window.setTimeout(warm, 1800);
    return () => window.clearTimeout(timer);
  }, [activeBrand?.id]);

  const openProductModal = useCallback((
    product: Product | GroupedDisplayProduct,
    surface: "catalog" | "cart",
    options?: { editingItem?: CartItem | null; closeCart?: boolean },
  ) => {
    setEditingCartItem(options?.editingItem ?? null);
    setProductModalOrigin(activeBrand ? { surface, restaurantId: activeBrand.id } : null);
    setSelectedProduct(product);
    if (options?.closeCart) setIsCartOpen(false);
  }, [activeBrand]);

  const closeProductModal = useCallback(() => {
    const shouldReturnToCart = Boolean(
      productModalOrigin?.surface === "cart"
      && activeBrand
      && String(productModalOrigin.restaurantId) === String(activeBrand.id),
    );
    setSelectedProduct(null);
    setEditingCartItem(null);
    setProductModalOrigin(null);
    if (shouldReturnToCart) setIsCartOpen(true);
    return shouldReturnToCart;
  }, [activeBrand, productModalOrigin]);

  const openPromotionModal = useCallback((
    offer: CatalogPromotion,
    surface: "catalog" | "cart",
    options?: { editingItem?: CartItem | null; closeCart?: boolean },
  ) => {
    setEditingPromotionItem(options?.editingItem ?? null);
    setPromotionModalOrigin(activeBrand ? { surface, restaurantId: activeBrand.id } : null);
    setSelectedPromotion(offer);
    if (options?.closeCart) setIsCartOpen(false);
  }, [activeBrand]);

  const closePromotionModal = useCallback(() => {
    const shouldReturnToCart = Boolean(
      promotionModalOrigin?.surface === "cart"
      && activeBrand
      && String(promotionModalOrigin.restaurantId) === String(activeBrand.id),
    );
    setSelectedPromotion(null);
    setEditingPromotionItem(null);
    setPromotionModalOrigin(null);
    if (shouldReturnToCart) setIsCartOpen(true);
    return shouldReturnToCart;
  }, [activeBrand, promotionModalOrigin]);

  // The page owns primary navigation; drawers only request a transition.
  const navigatePrimary = useCallback((tab: "home" | "bag" | "orders" | "account", source: string) => {
    if (tab === "bag") {
      emptyCartTrigger.current = cart.length === 0
        ? document.getElementById(source === "dock" ? "mobile-nav-cart" : "btn-cart-header")
        : null;
    }
    setSelectedProduct(null);
    setEditingCartItem(null);
    setProductModalOrigin(null);
    setSelectedPromotion(null);
    setEditingPromotionItem(null);
    setPromotionModalOrigin(null);
    setIsStoreInfoOpen(false);
    setIsBenefitsOpen(false);
    setPixModalId(null);
    setIsCartOpen(tab === "bag");
    setIsOrdersDrawerOpen(tab === "orders");
    setIsAuthOpen(tab === "account" && !user);
    setIsProfileOpen(tab === "account" && Boolean(user));
    if (tab !== "account") setAuthMode("login");
    if (tab !== "bag") setCouponToApply("");
    trackAnalyticsEvent("public_menu_navigation_requested", { action: tab, source });
  }, [user, cart.length]);

  const openCart = useCallback(() => navigatePrimary("bag", "cart"), [navigatePrimary]);
  const handleOpenOrdersDrawer = useCallback(() => navigatePrimary("orders", "order_tracking"), [navigatePrimary]);


  const activeOrders = useMemo(
    () => storedOrders.filter((order) => !resolveOrderState(order).terminal),
    [storedOrders],
  );

  const homeOrders = useMemo(
    // A escolha explícita de Ver detalhes no histórico pode reabrir o resultado
    // nesta visita, sem desfazer o reconhecimento persistido.
    () => storedOrders.filter(order => isOrderVisibleOnHome(order) || order.id === selectedOrderId),
    [storedOrders, selectedOrderId],
  );

  const activeOrder = useMemo(() => {
    if (selectedOrderId) {
      const match = homeOrders.find((order) => order.id === selectedOrderId);
      if (match) return match;
    }
    return homeOrders.find((order) => !resolveOrderState(order).terminal) || homeOrders[0] || null;
  }, [homeOrders, selectedOrderId]);

  const checkActiveOrders = useCallback(async (restaurantId: number, seedOrders?: StoredOrder[]) => {
    const currentOrders = seedOrders ?? storedOrdersRef.current;
    const simulatedOrders = currentOrders.filter((order) => String(order.id).toLowerCase().startsWith("sim-"));
    const realOrders = currentOrders.filter((order) => !String(order.id).toLowerCase().startsWith("sim-"));
    if (realOrders.length === 0) return;
    try {
      setIsRefreshingOrders(true);
      const updated = await refreshAllStoredOrders(restaurantId, API_BASE_URL, realOrders);
      setStoredOrders((current) => mergeLocalOrderSnapshots([...simulatedOrders, ...updated], current));
    } catch (error) {
      console.warn("Erro ao consultar status dos pedidos:", error);
    } finally {
      setIsRefreshingOrders(false);
    }
  }, []);

  const handleOrderPaymentUpdated = useCallback((orderId: string, nextPayment: OrderPaymentStatus) => {
    setStoredOrders((current) =>
      current.map((order) => (
        order.id === orderId
          ? { ...order, pagamento: { ...(order.pagamento || {}), ...nextPayment } }
          : order
      )),
    );
  }, []);

  const loadRestaurantData = useCallback(async (background = false, force = background) => {
    const requestSeq = ++loadRequestSeqRef.current;
    const loadStartedAt = performance.now();
    if (!background) {
      setIsLoading(true);
      setErrorMsg("");
    }
    const identifier = getPublicMenuIdentifier();
    if (!identifier) {
      if (!background && requestSeq === loadRequestSeqRef.current) {
        setErrorMsg("Cardápio não encontrado ou ainda não publicado.");
        setIsLoading(false);
      }
      return;
    }

    try {
      const isNumericIdentifier = /^\d+$/.test(identifier);
      let readyRanking: string[] = [];
      void fetchPopularProducts({
        apiBaseUrl: API_BASE_URL,
        slug: isNumericIdentifier ? null : identifier,
        restaurantId: isNumericIdentifier ? identifier : null,
        force,
      }).then(ids => { readyRanking = ids; }).catch(() => []);
      captureQaTokenFromUrl();
      const payload = await fetchPublicMenu({
        apiBaseUrl: API_BASE_URL,
        identifier,
        force,
      });
      if (requestSeq !== loadRequestSeqRef.current) return;
      const qaActive = payload.modo_homologacao_qa === true
        || payload.restaurante?.origem_disponibilidade === 'qa_expired';
      setIsQaMode(qaActive);
      if (!qaActive) {
        clearQaToken();
      }

      const restaurant = payload.restaurante;
      if (restaurant?.id) {
        const aliasSlug = typeof restaurant.slug === "string" && restaurant.slug.trim()
          ? restaurant.slug.trim()
          : (isNumericIdentifier ? "" : identifier);
        if (aliasSlug) {
          registerPopularProductsAlias(API_BASE_URL, restaurant.id, aliasSlug);
        }
      }
      const brand = mapPublicMenuBrand(payload, isLocalOpenStoreSimulation());

      if (readyRanking.length) brand.popularProductIds = readyRanking;
      setActiveBrand(brand);
      if (!background && lastReportedMenuIdRef.current !== brand.id) {
        lastReportedMenuIdRef.current = brand.id;
        trackAnalyticsEvent('public_menu_viewed', {
          restaurant_id: brand.id,
          restaurant_name: brand.name,
          categories_count: brand.categories.length,
          products_count: brand.products.length,
          store_status: brand.storeStatus,
          catalog_load_ms: getPublicMenuLoadDurationMs(API_BASE_URL, identifier) ?? Math.round(performance.now() - loadStartedAt),
        });
      }
      setActiveCategory((current) => current && brand.categories.includes(current) ? current : "");
      const rid = Number(brand.id);
      if (Number.isFinite(rid)) {
        const stored = loadStoredOrders(rid);
        setStoredOrders(current => mergeLocalOrderSnapshots(stored, current));
        // Pedidos modernos são reconciliados pelo SSE/summary do drawer.
        // Somente registros legados sem capability token precisam de uma
        // reconciliação HTTP inicial.
        if (stored.some((order) => (
          !order.tracking_token && !resolveOrderState(order).terminal
        ))) {
          void checkActiveOrders(rid, stored);
        }

        // sessionStorage some ao fechar a aba. Reidrata em segundo plano os
        // snapshots cifrados do navegador e devolve ao cliente o acesso ao
        // acompanhamento/chat sem aumentar o payload público do cardápio.
        if (!background) {
          void restoreDurableStoredOrders(rid)
            .then((restored) => {
              setStoredOrders((current) => {
                const merged = mergeLocalOrderSnapshots(restored, current);
                const currentByKey = new Map(
                  current.map((item) => [`${item.restaurante_id}:${item.id}`, item] as const),
                );
                const next = merged.map((order) => {
                  const existing = currentByKey.get(`${order.restaurante_id}:${order.id}`);
                  if (!existing) return order;
                  return {
                    ...order,
                    ...existing,
                    delivery_receipt_code: existing.delivery_receipt_code !== undefined
                      ? existing.delivery_receipt_code
                      : order.delivery_receipt_code,
                    tracking_token: existing.tracking_token || order.tracking_token,
                    tracking_url: existing.tracking_url || order.tracking_url,
                  };
                });
                const mergedKeys = new Set(next.map((order) => `${order.restaurante_id}:${order.id}`));
                const onlyInCurrent = current.filter(
                  (item) => !mergedKeys.has(`${item.restaurante_id}:${item.id}`),
                );
                return onlyInCurrent.length > 0 ? [...onlyInCurrent, ...next] : next;
              });
            })
            .catch((resumeError) => {
              console.warn("Falha ao retomar pedidos salvos neste navegador:", resumeError);
            });
        }
      }
    } catch (error) {
      if (requestSeq !== loadRequestSeqRef.current) return;
      if (background) {
        console.warn("Falha ao atualizar cardápio público em segundo plano; mantendo snapshot atual:", error);
      } else {
        console.error("Falha ao carregar cardápio público:", error);
        setActiveBrand(null);
        setErrorMsg(
          error instanceof Error && error.message === "CARDAPIO_NOT_FOUND"
            ? "Cardápio não encontrado ou ainda não publicado."
            : "O cardápio está temporariamente indisponível. Tente novamente.",
        );
      }
    } finally {
      if (!background) setIsLoading(false);
    }
  }, [checkActiveOrders]);

  useEffect(() => {
    void loadRestaurantData();
  }, [loadRestaurantData]);

  useEffect(() => {
    const nextBrandId = activeBrand?.id ?? null;
    if (nextBrandId === null) return;
    if (
      previousBrandIdRef.current !== null
      && String(previousBrandIdRef.current) !== String(nextBrandId)
    ) {
      setSelectedProduct(null);
      setEditingCartItem(null);
      setProductModalOrigin(null);
      setSelectedPromotion(null);
      setEditingPromotionItem(null);
      setPromotionModalOrigin(null);
      setIsCartOpen(false);
      setIsCheckoutOpen(false);
      setCheckoutRequest(null);
      checkoutOrderCreatedRef.current = false;
      setHydratedDraftBrandId(null);
      setFulfillmentChoice(null);
      setDraftRestoreIssues([]);
      setCart([]);
    }
    previousBrandIdRef.current = nextBrandId;
  }, [activeBrand?.id]);

  // Reidrata rascunho da sacola da aba atual com revalidação contra o catálogo vivo.
  useEffect(() => {
    if (!activeBrand?.id) return;
    const brandKey = String(activeBrand.id);
    if (hydratedDraftBrandId === brandKey) return;

    const draft = loadCartDraft(activeBrand.id);
    if (!draft) {
      setHydratedDraftBrandId(brandKey);
      return;
    }

    const restored = restoreCartDraftFromCatalog(draft, activeBrand);
    if (restored.items.length > 0) {
      setCart((current) => (current.length > 0 ? current : restored.items));
      if (restored.fulfillment) {
        setFulfillmentChoice((current) => (
          current && String(current.restaurantId) === brandKey
            ? current
            : { restaurantId: activeBrand.id, method: restored.fulfillment! }
        ));
      }
      if (restored.issues.length > 0) {
        setDraftRestoreIssues(restored.issues);
        showNotification("Sua sacola foi recuperada com ajustes do cardápio atual.");
      }
    } else {
      clearCartDraft(activeBrand.id);
      if (restored.issues.length > 0) {
        setDraftRestoreIssues(restored.issues);
        showNotification("Alguns itens da sacola anterior não estão mais disponíveis.");
      }
    }
    setHydratedDraftBrandId(brandKey);
  }, [activeBrand, hydratedDraftBrandId, showNotification]);

  useEffect(() => {
    if (!activeBrand?.id) return;
    if (hydratedDraftBrandId !== String(activeBrand.id)) return;
    const method = fulfillmentChoice?.restaurantId === activeBrand.id ? fulfillmentChoice.method : null;
    if (!cart.length) clearCheckoutDraft(activeBrand.id);
    saveCartDraft(activeBrand.id, cart, method);
  }, [activeBrand?.id, hydratedDraftBrandId, cart, fulfillmentChoice]);

  useEffect(() => {
    if (!activeBrand || !selectedProduct) return;
    if (productModalOrigin && String(productModalOrigin.restaurantId) !== String(activeBrand.id)) return;
    if (isGroupedProduct(selectedProduct)) {
      const anyAvail = selectedProduct.variants.some((v) => {
        const prod = activeBrand.products.find((p) => String(p.id) === String(v.id) && p.isAvailable !== false);
        return Boolean(prod);
      });
      if (!anyAvail) {
        const returned = closeProductModal();
        if (returned) setDraftRestoreIssues((prev) => [...new Set([...prev, "Este produto não está mais disponível no cardápio."])]);
        setNotice("Este produto não está mais disponível. Consulte o cardápio atualizado.");
      }
      return;
    }
    const current = activeBrand.products.find(product => String(product.id) === String(selectedProduct.id) && product.isAvailable !== false);
    if (!current) {
      const returned = closeProductModal();
      if (returned) setDraftRestoreIssues((prev) => [...new Set([...prev, "Este produto não está mais disponível no cardápio."])]);
      setNotice("Este produto não está mais disponível. Consulte o cardápio atualizado.");
    } else if (current !== selectedProduct) {
      setSelectedProduct(current);
    }
  }, [activeBrand, selectedProduct, productModalOrigin, closeProductModal]);

  useEffect(() => {
    if (!activeBrand?.id) return;
    let cancelled = false;
    const session = loadCustomerSession(activeBrand.id);
    if (!session) {
      setUser(null);
      setCustomerToken(null);
      void restoreCustomerBrowserSession(activeBrand.id).then(restored => {
        if (cancelled || !restored || loadCustomerSession(activeBrand.id)) return;
        saveCustomerSession(activeBrand.id, restored);
        setUser(restored.profile);
        setCustomerToken(restored.token);
      }).catch(() => {
        // Cookie may be blocked by the browser; guest checkout remains available.
      });
      return () => { cancelled = true; };
    }

    setUser(session.profile);
    setCustomerToken(session.token);
    void fetch(`${API_BASE_URL}/cardapio/clientes/me`, {
      headers: { "X-Koma-Customer-Token": session.token },
    }).then(async (response) => {
      const data = await response.json().catch(() => null);
      if (cancelled) return;
      if (response.status === 401) {
        clearCustomerSession(activeBrand.id);
        setUser(null);
        setCustomerToken(null);
        return;
      }
      if (response.ok && data?.id) {
        const profile = mapCustomerProfile(data);
        setUser(profile);
        saveCustomerSession(activeBrand.id, { token: session.token, profile });
      }
    }).catch(() => {
      // Sessão local continua útil em quedas breves de rede.
    });

    return () => {
      cancelled = true;
    };
  }, [activeBrand?.id]);

  useEffect(() => {
    if (!isBenefitsOpen || !activeBrand?.id || !customerToken) return;
    const controller = new AbortController();
    void fetch(`${API_BASE_URL}/cardapio/clientes/me`, {
      headers: { "X-Koma-Customer-Token": customerToken },
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      if (controller.signal.aborted) return;
      if (response.status === 401) {
        clearCustomerSession(activeBrand.id);
        setUser(null);
        setCustomerToken(null);
        return;
      }
      if (!response.ok) return;
      const data = await response.json();
      if (controller.signal.aborted || !data?.id) return;
      const profile = mapCustomerProfile(data);
      setUser(profile);
      saveCustomerSession(activeBrand.id, { token: customerToken, profile });
    }).catch(() => {
      // O saldo exibido permanece disponível durante uma falha temporária de rede.
    });
    return () => controller.abort();
  }, [isBenefitsOpen, activeBrand?.id, customerToken]);

  useEffect(() => {
    if (!activeBrand) return;
    const root = document.documentElement;
    root.style.setProperty("--color-brand-primary", KOMA_PRIMARY);
    root.style.setProperty("--color-brand-bg", KOMA_BACKGROUND);
    root.style.setProperty("--color-brand-text", "#ffffff");
    root.style.setProperty("--color-brand-secondary", "#121420");
    root.style.setProperty("--color-brand-card", "#121420");
    root.style.setProperty("--color-brand-accent", KOMA_PRIMARY);
    document.body.style.backgroundColor = KOMA_BACKGROUND;
    document.body.style.color = "#ffffff";
  }, [activeBrand]);

  const isTabSheetOpen = Boolean(
    isCartOpen
    || isOrdersDrawerOpen
    || isAuthOpen
    || isProfileOpen,
  );
  const isBlockingModalOpen = Boolean(
    selectedProduct
    || selectedPromotion
    || isCheckoutOpen
    || pixModalOrder
    || isStoreInfoOpen
    || isBenefitsOpen,
  );
  const hasOpenOverlay = isTabSheetOpen || isBlockingModalOpen;
  const primaryPanel = isAuthOpen || isProfileOpen ? "account" : isCartOpen ? "bag" : isOrdersDrawerOpen ? "orders" : "home";
  const previousPrimaryPanel = useRef(primaryPanel);
  useEffect(() => {
    if (previousPrimaryPanel.current === primaryPanel) return;
    trackAnalyticsEvent("public_menu_navigation_changed", {
      previous_panel: previousPrimaryPanel.current,
      opened_panel: primaryPanel,
    });
    previousPrimaryPanel.current = primaryPanel;
  }, [primaryPanel]);

  // Uma entrada no histórico protege o cliente de sair do cardápio ao usar
  // Voltar no Android/Chrome enquanto uma interface sobreposta está aberta.
  // O estado de produto/sacola continua sendo canônico no React, nunca na URL.
  const overlayHistoryToken = useRef(`koma-menu-overlay-${Date.now()}-${Math.random()}`);
  const overlayHistoryArmed = useRef(false);
  const overlayHistoryClosing = useRef(false);
  const latestOverlayOpen = useRef(hasOpenOverlay);
  latestOverlayOpen.current = hasOpenOverlay;
  const overlayBackRef = useRef<() => boolean>(() => false);

  overlayBackRef.current = () => {
    const overlayCount = [
      Boolean(selectedProduct), Boolean(selectedPromotion), Boolean(pixModalOrder),
      isCartOpen, isAuthOpen, isCheckoutOpen, isStoreInfoOpen,
      isProfileOpen, isOrdersDrawerOpen, isBenefitsOpen,
    ].filter(Boolean).length;

    if (pixModalOrder) {
      setPixModalId(null);
    } else if (isAuthOpen) {
      setIsAuthOpen(false);
    } else if (selectedProduct) {
      const returnedToCart = closeProductModal();
      return returnedToCart || overlayCount > 1;
    } else if (selectedPromotion) {
      const returnedToCart = closePromotionModal();
      return returnedToCart || overlayCount > 1;
    } else if (isCheckoutOpen) {
      const orderAlreadyCreated = checkoutOrderCreatedRef.current;
      checkoutOrderCreatedRef.current = false;
      setIsCheckoutOpen(false);
      setCheckoutRequest(null);
      if (orderAlreadyCreated) {
        setIsCartOpen(false);
        return false;
      }
      setIsCartOpen(true);
      return true;
    } else if (isProfileOpen) {
      setIsProfileOpen(false);
    } else if (isStoreInfoOpen) {
      setIsStoreInfoOpen(false);
    } else if (isOrdersDrawerOpen) {
      setIsOrdersDrawerOpen(false);
    } else if (isBenefitsOpen) {
      setIsBenefitsOpen(false);
    } else if (isCartOpen) {
      setIsCartOpen(false);
      setCouponToApply("");
    }
    // Ao editar um item sobre a sacola, o primeiro Voltar fecha apenas a edição.
    return overlayCount > 1;
  };

  const pushOverlayHistoryGuard = () => {
    const state = window.history.state;
    const priorState = state && typeof state === "object" && !Array.isArray(state) ? state : {};
    window.history.pushState(
      { ...priorState, __komaPublicMenuOverlay: overlayHistoryToken.current },
      "",
      window.location.href,
    );
    overlayHistoryArmed.current = true;
  };

  const pushOverlayHistoryGuardRef = useRef(pushOverlayHistoryGuard);
  pushOverlayHistoryGuardRef.current = pushOverlayHistoryGuard;

  useEffect(() => {
    const onPopState = () => {
      if (overlayHistoryClosing.current) {
        overlayHistoryClosing.current = false;
        if (latestOverlayOpen.current) pushOverlayHistoryGuardRef.current();
        return;
      }
      if (!overlayHistoryArmed.current) return;
      overlayHistoryArmed.current = false;
      const hasUnderlyingOverlay = overlayBackRef.current();
      // Reprotege a sacola quando o cliente volta da edição de um produto.
      if (hasUnderlyingOverlay) pushOverlayHistoryGuardRef.current();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (hasOpenOverlay && !overlayHistoryArmed.current && !overlayHistoryClosing.current) {
      pushOverlayHistoryGuardRef.current();
    } else if (!hasOpenOverlay && overlayHistoryArmed.current) {
      const ownsEntry = window.history.state?.__komaPublicMenuOverlay === overlayHistoryToken.current;
      overlayHistoryArmed.current = false;
      // Fechar pelo X ou adicionar produto também consome a entrada temporária.
      if (ownsEntry) {
        overlayHistoryClosing.current = true;
        window.history.back();
      }
    }
  }, [hasOpenOverlay]);

  useEffect(() => {
    if (!hasOpenOverlay) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [hasOpenOverlay]);

  useEffect(() => {
    if (!isCartOpen) return;
    const hasTopperOverlay = Boolean(
      selectedProduct
      || selectedPromotion
      || pixModalOrder
      || isAuthOpen
      || isCheckoutOpen
      || isStoreInfoOpen
      || isProfileOpen
      || isOrdersDrawerOpen
      || isBenefitsOpen,
    );
    if (hasTopperOverlay) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      event.preventDefault();
      setIsCartOpen(false);
      setCouponToApply("");
      if (cart.length === 0) emptyCartTrigger.current?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isCartOpen,
    cart.length,
    selectedProduct,
    selectedPromotion,
    pixModalOrder,
    isAuthOpen,
    isCheckoutOpen,
    isStoreInfoOpen,
    isProfileOpen,
    isOrdersDrawerOpen,
    isBenefitsOpen,
  ]);

  useEffect(() => {
    if (!activeBrand?.id) return;
    const wsUrl = `${WS_BASE_URL}/ws/cliente?restaurante_id=${activeBrand.id}`;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let delay = 2000;
    // O snapshot inicial já foi carregado antes de abrir este socket.
    // Recarregar no primeiro onopen duplicava a consulta e o render do catálogo.
    let hasConnected = false;
    // Aba oculta por mais de 60s: fecha o socket ocioso (economia de conexões no backend).
    const HIDDEN_DISCONNECT_MS = 60_000;
    let hiddenDisconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let pausedByHidden = false;

    const connect = () => {
      if (stopped || document.hidden) return;
      // A visibility resume may race the scheduled reconnect. Keep a single
      // transport, including while the handshake is still CONNECTING.
      if (ws && ws.readyState !== WebSocket.CLOSED) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
      }
      const socket = new WebSocket(wsUrl);
      ws = socket;
      socket.onopen = () => {
        if (stopped || ws !== socket) return;
        delay = 2000;
        if (hasConnected) void loadRestaurantData(true);
        hasConnected = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
      };
      socket.onmessage = (event) => {
        if (stopped || ws !== socket) return;
        try {
          const data = JSON.parse(event.data);
          const eventName = data.event || data.type;
          if (["catalog_updated", "config_updated", "store_status_changed"].includes(eventName)) {
            if (refreshTimer) clearTimeout(refreshTimer);
            refreshTimer = setTimeout(() => void loadRestaurantData(true), 100);
          }
        } catch {
          // Mensagem inválida do socket não interrompe o cardápio.
        }
      };
      socket.onclose = () => {
        if (stopped || ws !== socket) return;
        ws = null;
        if (pausedByHidden || document.hidden) return;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          connect();
        }, delay);
        delay = Math.min(delay * 1.5, 30000);
      };
      socket.onerror = () => socket.close();
    };

    const handleVisibility = () => {
      if (stopped) return;
      if (document.hidden) {
        if (hiddenDisconnectTimer) clearTimeout(hiddenDisconnectTimer);
        hiddenDisconnectTimer = setTimeout(() => {
          hiddenDisconnectTimer = undefined;
          if (stopped || !document.hidden) return;
          pausedByHidden = true;
          if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = undefined;
          }
          ws?.close();
        }, HIDDEN_DISCONNECT_MS);
        return;
      }
      if (hiddenDisconnectTimer) {
        clearTimeout(hiddenDisconnectTimer);
        hiddenDisconnectTimer = undefined;
      }
      pausedByHidden = false;
      void loadRestaurantData(true, ws?.readyState !== WebSocket.OPEN);
      if (!ws || ws.readyState === WebSocket.CLOSED) connect();
    };

    document.addEventListener("visibilitychange", handleVisibility);
    connect();
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (refreshTimer) clearTimeout(refreshTimer);
      if (hiddenDisconnectTimer) clearTimeout(hiddenDisconnectTimer);
      ws?.close();
    };
  }, [activeBrand?.id, loadRestaurantData]);

  const orderingEnabled = activeBrand?.acceptingOrders !== false && activeBrand?.storeStatus !== "closed";
  const isPreparationSimulation = activeBrand?.availabilitySource === "provisional_preparation";
  const cartAssemblyEnabled = orderingEnabled || isPreparationSimulation;
  const orderingMessage = activeBrand?.orderingMessage || "O restaurante pausou novos pedidos por enquanto.";

  const handleAddToCart = useCallback((
    product: Product,
    quantity: number,
    selectedOptions: Record<string, ProductOption[]> = {},
    notes: string = "",
    revealCart = true,
    sourceSurface?: string,
  ) => {
    if (!cartAssemblyEnabled) {
      setNotice(`${orderingMessage} Você ainda pode consultar os produtos.`);
      return;
    }

    const optionIds = Object.values(selectedOptions)
      .flatMap((list) => list.map((option) => option.id))
      .sort()
      .join("-");
    const itemId = `${product.id}-${optionIds}-${notes.trim()}`;
    if (editingCartItem) {
      setCart(current => {
        const remaining = current.filter(item => item.id !== editingCartItem.id);
        const existing = remaining.find(item => item.id === itemId);
        return existing ? remaining.map(item => item.id === itemId ? { ...item, product, selectedOptions, notes, quantity: item.quantity + quantity } : item)
          : [...remaining, { id: itemId, product, quantity, selectedOptions, notes }];
      });
      setEditingCartItem(null);
      setCartAnnouncement("Montagem atualizada na sacola");
      return;
    }
    setCart((current) => {
      const existing = current.find((item) => item.id === itemId);
      if (existing) {
        return current.map((item) => item.id === itemId ? { ...item, quantity: item.quantity + quantity } : item);
      }
      return [...current, { id: itemId, product, quantity, selectedOptions, notes }];
    });
    setCartAnnouncement(`${quantity} ${quantity === 1 ? "unidade incluída" : "unidades incluídas"}: ${product.name}`);

    const optionsCount = Object.values(selectedOptions).reduce((acc, list) => acc + list.length, 0);
    const priceInfo = getEffectiveProductPrice(product.price, product.promotionalPrice);
    const regularPrice = Number.isFinite(Number(product.price)) && Number(product.price) >= 0 ? Number(product.price) : 0;
    const baseUnitPrice = priceInfo.effectivePrice;
    const extrasUnitPrice = calculateSelectedOptionsSurcharge(selectedOptions, product.modifierGroups);
    const unitPrice = baseUnitPrice + extrasUnitPrice;
    const resolvedSurface = sourceSurface
      ?? (selectedProduct
        ? (productModalOrigin?.surface === "cart" ? "cart" : "product_modal")
        : isCartOpen
          ? "cart_upsell"
          : "catalog");
    trackAnalyticsEvent('public_cart_item_added', {
      restaurant_id: activeBrand?.id || '',
      product_id: product.id,
      product_name: product.name,
      category: product.category,
      price: baseUnitPrice,
      regular_price: regularPrice,
      effective_price: baseUnitPrice,
      pricing_mode: priceInfo.hasDiscount ? 'direct_promo' : 'regular',
      promotion_id: null,
      source_surface: resolvedSurface,
      quantity,
      total_price: Math.round(unitPrice * quantity * 100) / 100,
      options_count: optionsCount,
    });

    if (revealCart && window.innerWidth >= 1024) setIsCartOpen(true);
  }, [cartAssemblyEnabled, orderingMessage, editingCartItem, selectedProduct, productModalOrigin, isCartOpen, activeBrand?.id]);

  const handlePromotionConfirm = (parts: PromotionPartSelection[]) => {
    if (!selectedPromotion || !activeBrand || !cartAssemblyEnabled) return;
    const campaign = selectedPromotion;
    // Pacote único na sacola; componentes reais são serializados apenas no checkout.
    const options: Record<string, ProductOption[]> = {};
    parts.forEach((part, index) => {
      Object.entries(part.selectedOptions).forEach(([groupId, selections]) => {
        options[`${index}:${groupId}`] = selections;
      });
    });
    const virtualProduct: Product = {
      id: `promotion:${campaign.id}`, name: campaign.nome,
      checkoutRevision: campaign.revisao_checkout,
      description: campaign.descricao, price: campaign.preco,
      category: "Promoções", image: parts[0]?.product.image || "",
      isAvailable: true,
    };
    const itemId = editingPromotionItem?.id
      || `promotion:${campaign.id}:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const nextItem: CartItem = {
      id: itemId,
      product: virtualProduct,
      quantity: editingPromotionItem?.quantity ?? 1,
      selectedOptions: options,
      notes: "",
      promotionId: campaign.id,
      promotionParts: parts,
    };
    const isEditingExistingPromo = Boolean(editingPromotionItem);
    setCart((current) => {
      if (editingPromotionItem) {
        return current.map((item) => (item.id === editingPromotionItem.id ? nextItem : item));
      }
      const compatible = current.filter((item) => !item.promotionId || item.promotionId === campaign.id);
      return [...compatible, nextItem];
    });
    if (!isEditingExistingPromo) {
      const promoOptionsCount = Object.values(options).reduce((acc, list) => acc + list.length, 0);
      const promoSourceSurface = promotionModalOrigin?.surface === "cart" ? "cart" : "promotion_wizard";
      trackAnalyticsEvent('public_cart_item_added', {
        restaurant_id: activeBrand.id,
        product_id: virtualProduct.id,
        product_name: virtualProduct.name,
        category: virtualProduct.category,
        price: campaign.preco,
        effective_price: campaign.preco,
        pricing_mode: 'campaign',
        promotion_id: campaign.id,
        source_surface: promoSourceSurface,
        parts_count: parts.length,
        quantity: nextItem.quantity,
        total_price: getCardapioCartItemLineTotal(nextItem),
        options_count: promoOptionsCount,
      });
    }
    setSelectedPromotion(null);
    setEditingPromotionItem(null);
    setPromotionModalOrigin(null);
    setIsCartOpen(true);
    setCartAnnouncement("Promoção incluída na sacola");
  };

  // The modal and drawer change analytics/edition context, not the product list.
  // Keep fast-add stable for memoized cards while always reading the last committed handler.
  const addToCartRef = useRef(handleAddToCart);
  React.useLayoutEffect(() => { addToCartRef.current = handleAddToCart; }, [handleAddToCart]);
  const handleFastAdd = useCallback((product: Product) => {
    const hasModifiers = Boolean(
      (product.modifiers && product.modifiers.length > 0) ||
      (product.modifierGroups && product.modifierGroups.length > 0)
    );
    if (hasModifiers) openProductModal(product, "catalog");
    else addToCartRef.current(product, 1, {}, "", false);
  }, [openProductModal]);

  const handleFastRemove = useCallback((product: Product) => {
    const targetItemId = `${product.id}--`;
    setCart((current) => {
      const existing = current.find((item) => item.id === targetItemId);
      if (!existing) return current;
      if (existing.quantity <= 1) {
        return current.filter((item) => item.id !== targetItemId);
      }
      return current.map((item) =>
        item.id === targetItemId ? { ...item, quantity: item.quantity - 1 } : item
      );
    });
  }, []);

  const handleSelectCatalogProduct = useCallback(
    (product: Product) => openProductModal(product, "catalog"),
    [openProductModal],
  );
  const handleOpenStoreInfo = useCallback(() => setIsStoreInfoOpen(true), []);
  const handleOpenBenefits = useCallback(() => setIsBenefitsOpen(true), []);

  const cartQuantityByProductId = useMemo(() => {
    const quantities = new Map<string, number>();
    for (const item of cart) quantities.set(item.id, item.quantity);
    return quantities;
  }, [cart]);

  const getProductCartQuantity = useCallback(
    (productId: string | number) => cartQuantityByProductId.get(`${productId}--`) ?? 0,
    [cartQuantityByProductId],
  );

  const cartCount = cart.reduce((total, item) => total + item.quantity, 0);
  const cartTotal = useMemo(() => getCardapioCartSubtotal(cart), [cart]);

  const handleLoginSuccess = (profile: CustomerProfile, token: string) => {
    setUser(profile);
    setCustomerToken(token);
    if (activeBrand?.id) {
      allowCustomerBrowserRestore(activeBrand.id);
      saveCustomerSession(activeBrand.id, { token, profile });
    }
  };

  const [guestReset, setGuestReset] = useState(0);
  useEffect(() => {
    const shop = activeBrand?.id;
    if (!shop || user) return;
    const resetGuest = (event: StorageEvent) => {
      if (event.key !== guestResetKey(shop)) return;
      clearCheckoutDraft(shop);
      loadGuestCheckoutContact(shop); // Synchronize the tab copy without clearing another tab's new contact.
      setCheckoutPreferences(undefined);
      setCheckoutBenefitReview(undefined);
      setCouponToApply("");
      setIsAuthOpen(false);
      setGuestReset(value => value + 1);
    };
    window.addEventListener("storage", resetGuest);
    return () => window.removeEventListener("storage", resetGuest);
  }, [activeBrand?.id, user]);

  // A verified account in another same-origin tab can restore via this
  // restaurant's HttpOnly cookie. Do not replace an existing signed-in account.
  useEffect(() => {
    if (!activeBrand?.id || user || customerToken) return;
    const restaurantId = activeBrand.id;
    let cancelled = false;
    let checking = false;
    const onRegistration = (event: StorageEvent) => {
      if (event.key !== customerRegistrationConfirmedKey(restaurantId) || !event.newValue
        || checking || loadCustomerSession(restaurantId)) return;
      checking = true;
      void restoreCustomerBrowserSession(restaurantId).then(restored => {
        if (cancelled || !restored || loadCustomerSession(restaurantId)) return;
        saveCustomerSession(restaurantId, restored);
        setUser(restored.profile);
        setCustomerToken(restored.token);
        setIsAuthOpen(false);
      }).catch(() => {
        // Keep login/guest available if the cookie or network is unavailable.
      }).finally(() => { checking = false; });
    };
    window.addEventListener("storage", onRegistration);
    return () => {
      cancelled = true;
      window.removeEventListener("storage", onRegistration);
    };
  }, [activeBrand?.id, user, customerToken]);

  // Propagate account sign-out across tabs within this restaurant.
  useEffect(() => {
    if (!activeBrand?.id) return;
    const restaurantId = activeBrand.id;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== customerSignedOutKey(restaurantId) || event.newValue !== "1") return;
      clearCustomerSession(restaurantId);
      setUser(null);
      setCustomerToken(null);
      setIsProfileOpen(false);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [activeBrand?.id]);

  const handleRepeatOrder = async (order: CustomerHistoryOrder) => {
    if (!activeBrand) return;
    if (!orderingEnabled) {
      showNotification(`${orderingMessage} O pedido anterior não foi colocado na sacola.`);
      return;
    }

    const formatIssuesSummary = (issues: string[]) => {
      if (issues.length === 0) return "";
      const preview = issues.slice(0, 2).join(" ");
      const extra = issues.length > 2 ? ` (+${issues.length - 2} ajuste${issues.length - 2 === 1 ? "" : "s"})` : "";
      return `${preview}${extra}`;
    };

    const rebuilt = rebuildOrderFromCurrentCatalog(order, activeBrand.products);
    if (rebuilt.items.length === 0) {
      const detail = formatIssuesSummary(rebuilt.issues);
      showNotification(detail || "Os itens desse pedido não estão disponíveis no cardápio atual.");
      return;
    }

    if (cart.length > 0 && !await actionDialog.ask("Sua sacola atual será substituída pelos itens deste pedido. Continuar?")) {
      return;
    }

    setCart(rebuilt.items);
    setIsProfileOpen(false);
    setIsCartOpen(true);

    if (rebuilt.issues.length > 0) {
      const skipped = rebuilt.skippedItems > 0
        ? ` ${rebuilt.skippedItems} item${rebuilt.skippedItems === 1 ? "" : "ns"} não foi${rebuilt.skippedItems === 1 ? "" : "ram"} incluído${rebuilt.skippedItems === 1 ? "" : "s"}.`
        : "";
      const detail = formatIssuesSummary(rebuilt.issues);
      showNotification(`Pedido atualizado com ${rebuilt.issues.length} ajuste${rebuilt.issues.length === 1 ? "" : "s"}.${skipped} ${detail} Confira a sacola.`);
    } else {
      showNotification("Pedido recomposto com preços e disponibilidade atuais. Confira a sacola.");
    }
  };

  const handleLogout = () => {
    setCheckoutPreferences(undefined);
    setCheckoutBenefitReview(undefined);
    if (activeBrand?.id) {
      blockCustomerBrowserRestore(activeBrand.id);
      void closeCustomerBrowserSession(activeBrand.id).catch(() => {
        // The local sign-out marker blocks silent reauthentication if offline.
      });
      clearCheckoutDraft(activeBrand.id);
      clearGuestCheckoutContact(activeBrand.id);
      clearCustomerSession(activeBrand.id);
    }
    setUser(null);
    setCustomerToken(null);
    setIsProfileOpen(false);
  };

  const handleSessionExpired = () => {
    if (activeBrand?.id) clearCustomerSession(activeBrand.id);
    setUser(null);
    setCustomerToken(null);
    setIsCheckoutOpen(false);
    setCheckoutRequest(null);
    setNotice("Sua identificação expirou. A sacola foi preservada e você pode continuar como visitante.");
  };

  const handleRealtimeOrderRefresh = useCallback(() => {
    if (activeBrand?.id) void checkActiveOrders(Number(activeBrand.id));
  }, [activeBrand?.id, checkActiveOrders]);

  const handleRealtimeOrderStatus = useCallback((
    orderId: string,
    status: string,
    closedAt: string | null,
    tipo?: string,
    backendState?: OrderStateContract,
    deliveryReceiptCode?: string | null,
  ) => {
    setStoredOrders((current) => {
      let changed = false;
      const next = current.map((order) => {
        if (order.id !== orderId) return order;
        const nextTipo = String(tipo || order.tipo || "Retirada");
        const state = isOrderStateContract(backendState)
          ? backendState
          : fallbackOrderState(status, nextTipo);
        const nextClosed = state.terminal || Boolean(closedAt);
        const currentState = resolveOrderState(order);
        const stateChanged = JSON.stringify(currentState) !== JSON.stringify(state);
        if (
          order.status === status
          && order.tipo === nextTipo
          && !stateChanged
          && Boolean(order.fechado) === nextClosed
          && (deliveryReceiptCode === undefined || order.delivery_receipt_code === deliveryReceiptCode)
        ) {
          return order;
        }

        changed = true;
        const updated: StoredOrder = {
          ...order,
          delivery_receipt_code: state.terminal ? null : deliveryReceiptCode === undefined ? order.delivery_receipt_code : deliveryReceiptCode,
          status,
          tipo: nextTipo,
          state,
          fechado: nextClosed,
        };
        updateStoredOrderStatus(orderId, updated);
        return updated;
      });
      return changed ? next : current;
    });
  }, []);

  const dismissTrackedOrder = (orderId: string) => {
    const order = storedOrdersRef.current.find((item) => item.id === orderId);
    if (!order || !activeBrand || order.restaurante_id !== Number(activeBrand.id)) return;
    const state = resolveOrderState(order);
    if (!state.terminal) return;
    const updates = { homeAcknowledgedPhase: state.phase };
    updateStoredOrderStatus(orderId, updates);
    setStoredOrders(current => current.map(item => item.id === orderId
      && item.restaurante_id === order.restaurante_id ? { ...item, ...updates } : item));
    setSelectedOrderId(current => current === orderId ? null : current);
  };

  if (isLoading) {
    return (
      <div className="km-loading" role="status" aria-busy="true" aria-label="Carregando cardápio">
        <div className="km-loading-hero" />
        <div className="km-container">
          <div className="km-loading-line" />
          <div className="km-loading-line" />
          <div className="km-highlight-grid" aria-hidden="true">
            {[0, 1, 2].map(key => <div className="km-loading-card" key={key}>
              <div className="km-loading-photo" /><i /><i /><strong />
            </div>)}
          </div>
        </div>
      </div>
    );
  }

  if (errorMsg || !activeBrand) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-koma-page p-6 text-koma-foreground">
        <div className="w-full max-w-md rounded-3xl border border-koma-border bg-koma-panel p-8 text-center shadow-xl">
          <XCircle className="mx-auto h-10 w-10" style={{ color: "var(--koma-danger-text)" }} aria-hidden="true" />
          <h2 className="mt-4 font-display text-lg font-black text-koma-foreground">Não conseguimos abrir este cardápio</h2>
          <p className="mt-2 text-xs leading-relaxed text-koma-muted">{errorMsg}</p>
          <button
            type="button"
            onClick={() => void loadRestaurantData(false, true)}
            style={{ background: "var(--koma-action-bg)", color: "var(--koma-action-text)" }}
            className="mt-5 min-h-11 rounded-xl px-5 py-3 text-xs font-black transition hover:opacity-90 cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      </div>
    );
  }

  const activeState = activeOrder ? resolveOrderState(activeOrder) : null;

  return (
    <div className="min-h-screen overflow-x-clip bg-bg-app font-sans text-text-app" id="app-root-container">
      {actionDialog.dialog}
      {/* A quantidade/sacola oferecem feedback visual; leitores de tela recebem anúncio sem sobreposição. */}
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {cartAnnouncement}
      </span>
      {notice && !isCartOpen && !isCheckoutOpen && (
        <MenuNotice notice={notice} onDismiss={() => setNotice("")} />
      )}

      {isQaMode && (
        <div
          role="status"
          style={{
            background: "var(--koma-surface-panel)",
            borderColor: "var(--koma-warning-border)",
            color: "var(--koma-text-primary)",
            fontFamily: "var(--koma-font-body)",
          }}
          className="relative z-40 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs"
        >
          <span className="inline-flex items-center gap-2 font-semibold">
            <FlaskConical className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Pedido de teste · sem cobrança</span>
          </span>
          <button
            type="button"
            onClick={() => {
              clearQaToken();
              clearPublicMenuCache();
              setIsQaMode(false);
              void loadRestaurantData(false);
            }}
            style={{
              background: "var(--koma-surface-raised)",
              borderColor: "var(--koma-border-default)",
              color: "var(--koma-text-primary)",
            }}
            className="min-h-[32px] rounded-lg border px-2.5 py-1 text-xs font-semibold transition hover:opacity-90 cursor-pointer"
          >
            Sair do modo QA
          </button>
        </div>
      )}

      {isLocalOpenStoreSimulation() && activeBrand.availabilitySource === "local_simulation" && !hasOpenOverlay && (
        <MenuNotice simulation />
      )}

      <MenuV2Experience
        activeBrand={activeBrand}
        searchQuery={searchQuery}
        setSearchQuery={setSearchQuery}
        selectedCategory={activeCategory}
        onSelectCategory={setActiveCategory}
        onSelectProduct={handleSelectCatalogProduct}
        onFastAdd={handleFastAdd}
        onFastRemove={handleFastRemove}
        getProductCartQuantity={getProductCartQuantity}
        onCartToggle={openCart}
        cartCount={cartCount}
        cartTotal={cartTotal}
        onStoreInfoClick={handleOpenStoreInfo}
        onOrdersClick={handleOpenOrdersDrawer}
        activeOrdersCount={activeOrders.length}
        hasOpenOverlay={hasOpenOverlay}
        dockHidden={isBlockingModalOpen || isCartOpen}
        onPromotionSelect={(offer) => {
          const isSingleUnitItemDiscount =
            offer.tipo === "desconto_item"
            && Array.isArray(offer.componentes)
            && offer.componentes.length === 1
            && Array.isArray(offer.componentes[0])
            && offer.componentes[0].length === 1
            && (!offer.quantidades?.length || (offer.quantidades.length === 1 && Number(offer.quantidades[0]) === 1));
          if (isSingleUnitItemDiscount) {
            const linkedId = String(offer.componentes[0][0]);
            const linkedProduct = activeBrand?.products.find((p) => String(p.id) === linkedId);
            if (linkedProduct) {
              setSelectedProduct(linkedProduct);
              return;
            }
          }
          if (!cartAssemblyEnabled) {
            setNotice(`${orderingMessage} Você ainda pode consultar os produtos.`);
            return;
          }
          openPromotionModal(offer, "catalog");
        }}
        user={user}
        onAuthClick={() => navigatePrimary("account", "header")}
        onBenefitsClick={handleOpenBenefits}
        activeOrder={activeOrder}
        activeState={activeState}
        storedOrders={homeOrders}
        storedOrdersCount={storedOrders.length}
        onSelectOrderId={setSelectedOrderId}
        onPayPixClick={(order) => setPixModalId(order.id)}
        onRefreshOrders={() => {
          if (activeBrand?.id) void checkActiveOrders(Number(activeBrand.id));
        }}
        isRefreshingOrders={isRefreshingOrders}
        onDismissTrackedOrder={dismissTrackedOrder}
        orderingMessage={orderingMessage}
        orderingEnabled={orderingEnabled}
        cartAssemblyEnabled={cartAssemblyEnabled}
        onNotify={showNotification}
        activeDockTab={primaryPanel}
        onDockNavigate={(tab) => navigatePrimary(tab, "dock")}
      />

      {selectedPromotion && (
        <FeatureErrorBoundary label="Montagem de oferta">
          <React.Suspense fallback={<OpeningPanel />}>
            <CardapioPromotionWizard
              key={`${selectedPromotion.id}-${editingPromotionItem?.id ?? 'new'}`}
              title={selectedPromotion.nome}
              basePrice={selectedPromotion.preco}
              restaurantId={activeBrand.id}
              expectedStepCount={selectedPromotion.componentes.length}
              brindeNome={selectedPromotion.brinde_nome}
              slotQuantities={selectedPromotion.quantidades}
              steps={selectedPromotion.componentes.map(ids => {
                const product = [...activeBrand.products, ...(activeBrand.promotionProducts || [])].find(candidate => ids.includes(candidate.id));
                return product ? { product, label: product.name } : null;
              }).filter((step): step is { product: Product; label: string } => Boolean(step))}
              initialParts={editingPromotionItem?.promotionParts}
              onClose={closePromotionModal}
              onConfirm={handlePromotionConfirm}
            />
          </React.Suspense>
        </FeatureErrorBoundary>
      )}

      {selectedProduct && (
        <CardapioProductModal
          product={selectedProduct}
          restaurantId={activeBrand.id}
          initialItem={editingCartItem || undefined}
          orderingEnabled={cartAssemblyEnabled}
          orderingMessage={orderingMessage}
          nextOpeningLabel={activeBrand.nextOpeningLabel}
          availabilitySource={activeBrand.availabilitySource}
          onClose={closeProductModal}
          onAddToCart={handleAddToCart}
        />
      )}

      {(isCartOpen || cart.length > 0 || productModalOrigin?.surface === "cart" || promotionModalOrigin?.surface === "cart") && (
        <div hidden={!isCartOpen}>
          <CardapioCartDrawer
            key={JSON.stringify([activeBrand.id, user?.id, guestReset])}
            cart={cart}
            isOpen={isCartOpen}
            restaurantId={activeBrand.id}
            restaurantAddress={activeBrand.address}
            brandConfig={activeBrand}
            initialFulfillment={fulfillmentChoice?.restaurantId === activeBrand.id ? fulfillmentChoice.method : null}
            onFulfillmentChange={(method) => setFulfillmentChoice({ restaurantId: activeBrand.id, method })}
            allProducts={activeBrand.products}
            onAddToCart={handleAddToCart}
            onSelectProduct={(product) => {
              openProductModal(product, "cart", { closeCart: true });
            }}
            initialCouponCode={couponToApply}
            checkoutBenefitReview={checkoutBenefitReview}
            onClose={() => { setIsCartOpen(false); setCouponToApply(""); }}
            onAddMoreItems={(lastCategory) => {
              setIsCartOpen(false);
              setCouponToApply("");
              if (lastCategory) {
                setActiveCategory(lastCategory);
                window.requestAnimationFrame(() => {
                  const target = Array.from(document.querySelectorAll<HTMLElement>("#catalog-feed section[data-category], #catalog-feed section"))
                    .find((el) => (el.dataset.category || el.querySelector("h2")?.textContent || "").trim().toLowerCase() === lastCategory.trim().toLowerCase());
                  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
                  target?.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
                });
              }
            }}
            onAdjustQty={(itemId, delta) => setCart(current => current.flatMap(item => {
              if (item.id !== itemId) return [item];
              const quantity = item.quantity + delta;
              return quantity > 0 ? [{ ...item, quantity }] : [];
            }))}
            onUpdateQty={(itemId, quantity) => setCart((current) => quantity <= 0 ? current.filter((item) => item.id !== itemId) : current.map((item) => item.id === itemId ? { ...item, quantity } : item))}
            onEditItem={item => {
              if (item.promotionId) {
                const promotion = activeBrand.promotions?.find(offer => offer.id === item.promotionId);
                if (promotion) { openPromotionModal(promotion, "cart", { editingItem: item, closeCart: true }); }
                else showNotification("A promoção não está mais disponível. Remova-a da sacola.");
                return;
              }
              const product = activeBrand.products.find(candidate => candidate.id === item.product.id);
              if (!product || product.isAvailable === false) { showNotification("Este produto não está mais disponível para edição."); return; }
              openProductModal(product, "cart", { editingItem: item });
            }}
            onComposeAnother={item => {
              if (item.promotionId) {
                const promotion = activeBrand.promotions?.find(offer => offer.id === item.promotionId);
                if (promotion) { openPromotionModal(promotion, "cart", { closeCart: true }); }
                else showNotification("A promoção não está mais disponível.");
                return;
              }
              const product = activeBrand.products.find(candidate => candidate.id === item.product.id);
              if (!product || product.isAvailable === false) { showNotification("Este produto não está mais disponível para montagem."); return; }
              openProductModal(product, "cart");
            }}
            onRemoveItem={(itemId) => setCart(current => current.filter(item => item.id !== itemId))}
            onRestoreItem={(item, index) => setCart(current => {
              if (current.some(candidate => candidate.id === item.id)) {
                return current.map(candidate => candidate.id === item.id
                  ? { ...candidate, quantity: candidate.quantity + item.quantity }
                  : candidate);
              }
              const next = [...current];
              next.splice(index, 0, item);
              return next;
            })}
            onPlaceOrder={(request) => {
              setFulfillmentChoice({ restaurantId: activeBrand.id, method: request.deliveryMethod });
              trackAnalyticsEvent('public_checkout_initiated', {
                restaurant_id: activeBrand.id,
                delivery_method: request.deliveryMethod,
                items_count: cart.reduce((tot, item) => tot + item.quantity, 0),
                cart_total: cartTotal,
                delivery_fee: request.deliveryFee,
                has_coupon: Boolean(request.cupomCodigo),
                coupon_discount: request.descontoCupom || 0,
                has_cashback: Boolean(request.usarCashback),
                cashback_discount: request.descontoCashback || 0,
                payment_method: request.paymentMethodDetail || 'nao_definido',
              });
              checkoutOrderCreatedRef.current = false;
              setCheckoutRequest(request);
              setIsCartOpen(false);
              setIsCheckoutOpen(true);
            }}
            user={user}
            customerToken={customerToken}
            accountRequired={activeBrand.customerAccountRequired === true}
            onAuthClick={() => setIsAuthOpen(true)}
            orderingEnabled={orderingEnabled}
            orderingMessage={orderingMessage}
            nextOpeningLabel={activeBrand.nextOpeningLabel}
            availabilitySource={activeBrand.availabilitySource}
            draftRestoreIssues={draftRestoreIssues}
            onDismissDraftRestoreIssues={() => setDraftRestoreIssues([])}
          />
        </div>
      )}

      {isAuthOpen && (
        <FeatureErrorBoundary label="Acesso do cliente">
          <React.Suspense fallback={<OpeningPanel />}>
            <CardapioAuthModal
              key={String(activeBrand.id)}
              initialMode={authMode}
              restaurantId={activeBrand.id}
              accountRequired={activeBrand.customerAccountRequired === true}
              hasBenefits={Boolean(activeBrand.benefits?.coupons || activeBrand.benefits?.loyalty)}
              restaurantName={activeBrand.name}
              onClose={() => { setIsAuthOpen(false); setAuthMode("login"); }}
              onLoginSuccess={handleLoginSuccess}
            />
          </React.Suspense>
        </FeatureErrorBoundary>
      )}

      {isProfileOpen && (
        <FeatureErrorBoundary label="Perfil do cliente">
          <React.Suspense fallback={<OpeningPanel />}>
            <CardapioUserProfileModal
              onClose={() => setIsProfileOpen(false)}
              user={user}
              customerToken={customerToken}
              benefits={activeBrand.benefits}
              onProfileUpdate={(profile) => {
                setUser(profile);
                if (customerToken) saveCustomerSession(activeBrand.id, { token: customerToken, profile });
              }}
              onLogout={handleLogout}
              onRepeatOrder={handleRepeatOrder}
            />
          </React.Suspense>
        </FeatureErrorBoundary>
      )}

      {isBenefitsOpen && Boolean(activeBrand.benefits?.coupons || activeBrand.benefits?.loyalty) && (
        <FeatureErrorBoundary label="Cupons e benefícios">
          <React.Suspense fallback={<OpeningPanel />}>
            <CardapioBenefitsDrawer
              restaurantId={activeBrand.id}
              capabilities={activeBrand.benefits}
              isOpen={true}
              onClose={() => setIsBenefitsOpen(false)}
              user={user}
              onAuthClick={() => {
                setIsBenefitsOpen(false);
                setIsAuthOpen(true);
              }}
              onUseCoupon={(code) => {
                setCouponToApply(code);
                setIsBenefitsOpen(false);
                if (cart.length > 0) openCart();
                else {
                  showNotification("Cupom guardado. Adicione um produto e abra a sacola para aplicar.");
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }
              }}
            />
          </React.Suspense>
        </FeatureErrorBoundary>
      )}

      {isCheckoutOpen && checkoutRequest && (
        <CardapioDigital
          activeBrand={activeBrand}
          cart={cart}
          isLocalSimulation={isLocalOrderSimulation()}
          initialPreferences={checkoutPreferences}
          deliveryFee={checkoutRequest.deliveryFee}
          deliveryMethod={checkoutRequest.deliveryMethod}
          address={checkoutRequest.address}
          addressSnapshot={checkoutRequest.addressSnapshot}
          customerName={checkoutRequest.customerName}
          customerPhone={checkoutRequest.customerPhone}
          customerEmail={checkoutRequest.customerEmail}
          customerDocument={checkoutRequest.customerDocument}
          customerToken={customerToken}
          paymentMethodDetail={checkoutRequest.paymentMethodDetail}
          trocoPara={checkoutRequest.trocoPara}
          bairro={checkoutRequest.bairro}
          cupomCodigo={checkoutRequest.cupomCodigo}
          descontoCupom={checkoutRequest.descontoCupom}
          usarCashback={checkoutRequest.usarCashback}
          descontoCashback={checkoutRequest.descontoCashback}
          onClose={() => {
            setCheckoutPreferences(undefined);
            setCheckoutBenefitReview(undefined);
            checkoutOrderCreatedRef.current = false;
            setIsCheckoutOpen(false);
            setCheckoutRequest(null);
          }}
          modalActive={!isAuthOpen}
          onEditCart={(refreshCatalog, preferences, benefits) => {
            setCheckoutPreferences(preferences);
            setCheckoutBenefitReview(benefits);
            checkoutOrderCreatedRef.current = false;
            setIsCheckoutOpen(false);
            setCheckoutRequest(null);
            if (refreshCatalog) {
              void loadRestaurantData(true).finally(() => setIsCartOpen(true));
            } else {
              setIsCartOpen(true);
            }
          }}
          onOrderCreated={() => {
            setCheckoutPreferences(undefined);
            setCheckoutBenefitReview(undefined);
            checkoutOrderCreatedRef.current = true;
            setCart([]);
            setFulfillmentChoice(null);
            setCouponToApply("");
            setDraftRestoreIssues([]);
            if (activeBrand?.id) {
              clearCartDraft(activeBrand.id);
              const rid = Number(activeBrand.id);
              setStoredOrders(current => mergeLocalOrderSnapshots(loadStoredOrders(rid), current));
            }
          }}
          onOrderSuccess={(order, openOrdersDrawer) => {
            checkoutOrderCreatedRef.current = false;
            setCart([]);
            setFulfillmentChoice(null);
            setCouponToApply("");
            setDraftRestoreIssues([]);
            setIsCartOpen(false);
            setIsCheckoutOpen(false);
            setCheckoutRequest(null);
            if (openOrdersDrawer) {
              setSelectedOrderId(order.comanda_id);
              navigatePrimary("orders", "checkout_success");
            }
            if (activeBrand?.id) {
              clearCartDraft(activeBrand.id);
              const rid = Number(activeBrand.id);
              setStoredOrders(current => mergeLocalOrderSnapshots(loadStoredOrders(rid), current));
            }
          }}
          onCreateAccount={() => { setAuthMode("register"); setIsAuthOpen(true); }}
          onSessionExpired={handleSessionExpired}
        />
      )}

      {isStoreInfoOpen && (
        <FeatureErrorBoundary label="Informações da loja">
          <React.Suspense fallback={<OpeningPanel />}>
            <CardapioStoreInfoDrawer brand={activeBrand} isOpen={true} onClose={() => setIsStoreInfoOpen(false)} />
          </React.Suspense>
        </FeatureErrorBoundary>
      )}

      {(isOrdersDrawerOpen || storedOrders.length > 0 || (typeof window !== 'undefined' && window.location.hash.startsWith('#koma-order='))) && (
        <FeatureErrorBoundary label="Meus pedidos">
          <React.Suspense fallback={isOrdersDrawerOpen ? <OpeningPanel /> : null}>
            <CardapioOrdersDrawer
              restaurantId={activeBrand?.id}
              restaurantPhone={activeBrand?.phone}
              isOpen={isOrdersDrawerOpen}
              onOpen={handleOpenOrdersDrawer}
              canOpen={!isBlockingModalOpen && !isAuthOpen}
              onClose={() => setIsOrdersDrawerOpen(false)}
              orders={storedOrders}
              selectedOrderId={activeOrder?.id || null}
              onSelectOrder={(id) => {
                setSelectedOrderId(id);
                setIsOrdersDrawerOpen(false);
              }}
              onRefresh={() => {
                if (activeBrand?.id) void checkActiveOrders(Number(activeBrand.id));
              }}
              onRemoveOrder={(id) => {
                removeStoredOrder(id);
                if (activeBrand?.id) {
                  setStoredOrders(current => mergeLocalOrderSnapshots(loadStoredOrders(Number(activeBrand.id)), current));
                }
              }}
              onOrderPaymentUpdated={handleOrderPaymentUpdated}
              onRealtimeStatus={handleRealtimeOrderStatus}
              onRealtimeRefresh={handleRealtimeOrderRefresh}
              isRefreshing={isRefreshingOrders}
              hasFloatingCart={cartCount > 0 && !hasOpenOverlay}
              showFloatingChat={!hasOpenOverlay}
            />
          </React.Suspense>
        </FeatureErrorBoundary>
      )}

      {pixModalOrder && pixModalOrder.pagamento?.qr_code && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center p-4 transition-opacity"
          style={{ backgroundColor: "var(--km-overlay)" }}
          id="page-pix-payment-modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setPixModalId(null);
            }
          }}
        >
          <div
            className="max-h-[calc(100dvh-2rem)] w-full max-w-sm overflow-y-auto rounded-3xl border border-koma-border bg-koma-card p-5 text-center shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-label={`Pagamento Pix do Pedido #${pixModalOrder.numero_pedido}`}
          >
            <div className="flex items-center justify-between pb-3 border-b border-koma-border/60">
              <div className="flex items-center gap-2">
                <div className="grid h-8 w-8 place-items-center rounded-xl bg-emerald-500/15 text-emerald-400">
                  <QrCode className="h-4 w-4" />
                </div>
                <div className="text-left">
                  <h3 className="text-xs font-black text-white">
                    Pagar Pedido #{pixModalOrder.numero_pedido}
                  </h3>
                  <span className="text-[10px] text-koma-muted">Pagamento via Pix</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPixModalId(null);
                }}
                className="grid h-8 w-8 place-items-center rounded-xl border border-koma-border text-koma-secondary hover:text-white"
                aria-label="Fechar modal Pix"
              >
                ✕
              </button>
            </div>

            <div className="my-4">
              <span className="text-xs font-bold text-koma-muted block">Valor total</span>
              <span className="text-2xl font-black text-emerald-400 block mt-0.5">
                {new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(pixModalOrder.total || 0)}
              </span>
            </div>

            {!pixModalOrder.pagamento.qr_code_base64 && pixModalOrder.pagamento.qr_code && (
              <QRCodeSVG value={pixModalOrder.pagamento.qr_code} size={208} level="M" marginSize={4} className="mx-auto" />
            )}
            {pixModalOrder.pagamento.qr_code_base64 && (
              <div className="mx-auto my-3 flex justify-center">
                <img
                  className="h-48 w-48 rounded-2xl bg-white p-2.5 shadow-md"
                  src={`data:image/png;base64,${pixModalOrder.pagamento.qr_code_base64}`}
                  alt="QR Code Pix do pedido"
                />
              </div>
            )}

            {pixModalOrder.pagamento.qr_code && <PixCopyCode code={pixModalOrder.pagamento.qr_code} />}

            <DirectPixCustomerConfirm
              order={pixModalOrder}
              apiBaseUrl={API_BASE_URL}
              onReported={(nextPayment) => {
                const updatedPayment = { ...pixModalOrder.pagamento, ...nextPayment };
                handleOrderPaymentUpdated(pixModalOrder.id, updatedPayment);
              }}
            />

            <ManualPixReceiptContact order={pixModalOrder} phone={activeBrand?.phone} restaurantId={activeBrand?.id} />

            {pixModalOrder.pagamento.ticket_url && (
              <a
                href={pixModalOrder.pagamento.ticket_url}
                target="_blank"
                rel="noreferrer"
                className="mt-2 flex h-10 w-full items-center justify-center rounded-xl border border-koma-border text-xs font-bold text-koma-foreground hover:bg-koma-raised"
              >
                Abrir link do pagamento
              </a>
            )}

            {!pixModalOrder.pagamento.confirmacao_manual && <p className="mt-3 text-xs text-koma-muted">A confirmação do pagamento é automática.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
