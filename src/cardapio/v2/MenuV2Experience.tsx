import { storeTokens } from "../theme/storeTheme";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  Bike,
  ChevronRight,
  Clock3,
  Gift,
  Instagram,
  Moon,
  Phone,
  ReceiptText,
  Share2,
  Store,
  Sun,
  UtensilsCrossed,
  X,
} from "lucide-react";
import {
  BrandConfig,
  CatalogPromotion,
  LOCAL_BANNER_PLACEHOLDER,
  LOCAL_LOGO_PLACEHOLDER,
  Product,
} from "../CardapioTypes";
import type { CustomerProfile } from "../customerSession";
import { API_BASE_URL } from "../../config/api";

import { useActivePromotions } from "../useActivePromotions";
import { fetchPopularProducts } from "../popularProductsClient";
import {
  buildPublicCatalogSections,
  isGroupedProduct,
  type CatalogDisplayItem,
} from "../catalogGrouping";
import { resolvePairingDisplay } from "../resolvePairingDisplay";
import { getCatalogHighlights } from "../catalogHighlights";
import { getFulfillmentAvailability } from "../fulfillment";
import { buildWhatsAppContactUrl } from "../../config/whatsappUtils";
import { buildKomaAttributionUrl, buildKomaWhatsAppLeadUrl } from "../komaAttribution";
import {
  customerOrderLabel,
  orderFulfillmentLabel,
  type OrderStateContract,
  type StoredOrder,
} from "../orderTracking";
import {
  getContrastRatio,
  KOMA_DEFAULT_BRAND_HEX,
  type MenuThemeMode,
} from "../theme/komaMenuTheme";
import { readDevBrandColorOverride } from "../devSimulation";
import { toSafeCategoryDomId } from "../categoryDomId";
import { KOMA_WORDMARK_ON_DARK_SRC } from "../../brand/komaBrand";
import { useKomaThemeTransition } from "../../components/shared/useKomaThemeTransition";
import "../../components/shared/komaThemeTransition.css";
import {
  MenuBagGlyph,
  MenuCategoriesGlyph,
  MenuSearchGlyph,
} from "./MenuSvgAssets";
import MenuActiveOrderCard from "./MenuActiveOrderCard";
import MenuBottomDock from "./MenuBottomDock";
import MenuProductCard, { formatMenuPrice } from "./MenuProductCard";
import MenuPromotionsShowcase from "./MenuPromotionsShowcase";
import "./komaMenu.css";

const CategorySheet = React.lazy(() => import("./CategorySheet"));

const MenuSearchOverlay = React.lazy(() => import("./MenuSearchOverlay"));

export interface MenuV2ExperienceProps {
  previewMode?: MenuThemeMode;
  activeBrand: BrandConfig;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  selectedCategory: string;
  onSelectCategory: (category: string) => void;
  onSelectProduct: (product: Product | CatalogDisplayItem) => void;
  onFastAdd: (product: Product, event?: React.MouseEvent) => void;
  onFastRemove: (product: Product, event?: React.MouseEvent) => void;
  getProductCartQuantity: (productId: string) => number;
  onCartToggle: () => void;
  cartCount: number;
  cartTotal?: number;
  onStoreInfoClick: () => void;
  onOrdersClick?: () => void;
  activeOrdersCount?: number;
  hasOpenOverlay?: boolean;
  dockHidden?: boolean;
  onPromotionSelect?: (promotion: CatalogPromotion) => void;
  user?: CustomerProfile | null;
  onAuthClick?: () => void;
  onBenefitsClick?: () => void;
  activeOrder?: StoredOrder | null;
  activeState?: OrderStateContract | null;
  storedOrders?: StoredOrder[];
  storedOrdersCount?: number;
  onSelectOrderId?: (id: string) => void;
  onPayPixClick?: (order: StoredOrder) => void;
  onRefreshOrders?: () => void;
  isRefreshingOrders?: boolean;
  onDismissTrackedOrder?: (orderId: string) => void;
  orderingMessage?: string;
  orderingEnabled?: boolean;
  cartAssemblyEnabled?: boolean;
  onNotify?: (message: string) => void;
  activeDockTab?: "home" | "orders" | "bag" | "account";
  onDockNavigate?: (tab: "home" | "orders" | "bag" | "account") => void;
}

function resolveMenuThemeStorageKey(restaurantScopeId: string): string | null {
  const normalized = restaurantScopeId.trim();
  return normalized ? `@koma:menu-theme:v2:${normalized}` : null;
}

function readInitialThemeMode(restaurantScopeId: string): MenuThemeMode {
  if (typeof window === "undefined") return "dark";
  const params = new URLSearchParams(window.location?.search || "");
  const urlTheme = params.get("tema");
  if (urlTheme === "light" || urlTheme === "dark") return urlTheme;
  const storageKey = resolveMenuThemeStorageKey(restaurantScopeId);
  if (storageKey) {
    try {
      const stored = typeof window.localStorage?.getItem === "function"
        ? window.localStorage.getItem(storageKey)
        : null;
      if (stored === "light" || stored === "dark") return stored;
    } catch {
      // Ignore storage access errors in restricted contexts
    }
  }
  return "dark";
}

function pickBestContrastText(bgHex: string, preferredHex: string, minRatio = 4.5): string {
  if (getContrastRatio(bgHex, preferredHex) >= minRatio) return preferredHex;
  const darkInk = "#0b1a14";
  const lightInk = "#ffffff";
  const darkRatio = getContrastRatio(bgHex, darkInk);
  const lightRatio = getContrastRatio(bgHex, lightInk);
  if (Math.max(darkRatio, lightRatio) >= minRatio) {
    return darkRatio >= lightRatio ? darkInk : lightInk;
  }
  return getContrastRatio(bgHex, "#000000") >= getContrastRatio(bgHex, lightInk) ? "#000000" : lightInk;
}

function enforceMenuWcagContrast<T extends { vars: Record<string, string> }>(tokens: T): T {
  const vars = { ...tokens.vars };
  const accent = vars["--km-accent"];
  if (accent) {
    const safeOnAccent = pickBestContrastText(accent, vars["--km-on-accent"] || "#ffffff", 4.5);
    vars["--km-on-accent"] = safeOnAccent;
    const accentHover = vars["--km-accent-hover"];
    if (!accentHover || getContrastRatio(accentHover, safeOnAccent) < 4.5) {
      vars["--km-accent-hover"] = accent;
    }
  }
  const badgeBg = vars["--km-badge-pastel-bg"];
  if (badgeBg) {
    vars["--km-badge-pastel-ink"] = pickBestContrastText(
      badgeBg,
      vars["--km-badge-pastel-ink"] || vars["--km-ink"] || "#0b1a14",
      4.5,
    );
  }
  const cardBg = vars["--km-card"];
  const pageBg = vars["--km-page"];
  const softBg = vars["--km-accent-soft"];
  const accentText = vars["--km-accent-text"];
  if (
    accentText
    && ((cardBg && getContrastRatio(accentText, cardBg) < 4.5)
      || (pageBg && getContrastRatio(accentText, pageBg) < 4.5)
      || (softBg && getContrastRatio(accentText, softBg) < 4.5))
  ) {
    vars["--km-accent-text"] = vars["--km-ink"] || pickBestContrastText(cardBg || pageBg || "#ffffff", accentText, 4.5);
  }
  const subtle = vars["--km-subtle"];
  if (
    subtle
    && ((pageBg && getContrastRatio(subtle, pageBg) < 4.5)
      || (cardBg && getContrastRatio(subtle, cardBg) < 4.5))
  ) {
    const muted = vars["--km-muted"];
    const ink2 = vars["--km-ink-2"];
    if (muted && (!pageBg || getContrastRatio(muted, pageBg) >= 4.5) && (!cardBg || getContrastRatio(muted, cardBg) >= 4.5)) {
      vars["--km-subtle"] = muted;
    } else if (ink2) {
      vars["--km-subtle"] = ink2;
    }
  }
  return { ...tokens, vars };
}

export default function MenuV2Experience({
  previewMode,
  activeBrand,
  searchQuery,
  setSearchQuery,
  selectedCategory,
  onSelectCategory,
  onSelectProduct,
  onFastAdd,
  onFastRemove,
  getProductCartQuantity,
  onCartToggle,
  cartCount,
  cartTotal = 0,
  onStoreInfoClick,
  onOrdersClick,
  activeOrdersCount = 0,
  hasOpenOverlay = false,
  dockHidden,
  onPromotionSelect,
  user,
  onAuthClick,
  onBenefitsClick,
  activeOrder,
  activeState,
  storedOrders = [],
  onSelectOrderId,
  onPayPixClick,
  onRefreshOrders,
  isRefreshingOrders = false,
  onDismissTrackedOrder,
  orderingMessage,
  orderingEnabled: orderingEnabledProp,
  cartAssemblyEnabled: cartAssemblyEnabledProp,
  onNotify,
  activeDockTab = "home",
  onDockNavigate,
}: MenuV2ExperienceProps) {
  const restaurantThemeScopeId = String(activeBrand.id || activeBrand.slug || "").trim();
  const menuThemeStorageKey = useMemo(
    () => resolveMenuThemeStorageKey(restaurantThemeScopeId),
    [restaurantThemeScopeId],
  );
  const [selectedMode, setThemeMode] = useState<MenuThemeMode>(() => readInitialThemeMode(restaurantThemeScopeId));
  const themeMode = previewMode || selectedMode;

  useEffect(() => {
    if (previewMode) return;
    setThemeMode(readInitialThemeMode(restaurantThemeScopeId));
  }, [restaurantThemeScopeId, previewMode]);

  useEffect(() => {
    if (previewMode || !menuThemeStorageKey || typeof window === "undefined") return undefined;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== menuThemeStorageKey) return;
      if (event.newValue === "light" || event.newValue === "dark") {
        setThemeMode(event.newValue);
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [menuThemeStorageKey, previewMode]);
  const [popularIds, setPopularIds] = useState<string[]>(() => activeBrand.popularProductIds || []);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const closeSearch = useCallback(() => setIsSearchOpen(false), []);
  const [isCategorySheetOpen, setIsCategorySheetOpen] = useState(false);
  const [komaCtaDismissed, setKomaCtaDismissed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.sessionStorage.getItem(`koma-cta-dismissed:${activeBrand.slug || activeBrand.id}`) === "1";
    } catch {
      return false;
    }
  });
  const [linkCopied, setLinkCopied] = useState(false);
  const [bannerFailed, setBannerFailed] = useState(false);
  const closeCategories = useCallback(() => setIsCategorySheetOpen(false), []);
  const linkCopiedTimerRef = useRef<number | null>(null);
  const manualScrollTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (linkCopiedTimerRef.current !== null) window.clearTimeout(linkCopiedTimerRef.current);
    if (manualScrollTimerRef.current !== null) window.clearTimeout(manualScrollTimerRef.current);
  }, []);

  useEffect(() => {
    setBannerFailed(false);
  }, [activeBrand.bannerImage]);

  const themeTransition = useKomaThemeTransition(false);

  const brandColorHex =
    readDevBrandColorOverride() || activeBrand.colors?.primary || KOMA_DEFAULT_BRAND_HEX;
  const themeTokens = useMemo(
    () => enforceMenuWcagContrast(
      storeTokens(brandColorHex, themeMode, activeBrand.colors?.background, activeBrand.menuTheme),
    ),
    [brandColorHex, themeMode, activeBrand.colors?.background, activeBrand.menuTheme],
  );

  useEffect(() => {
    let cancelled = false;
    if (!activeBrand.id) return;
    setPopularIds(activeBrand.popularProductIds || []);
    void fetchPopularProducts({
      apiBaseUrl: API_BASE_URL,
      slug: activeBrand.slug,
      restaurantId: activeBrand.id,
    })
      .then((ids) => {
        if (!cancelled && Array.isArray(ids) && ids.length > 0) {
          setPopularIds(ids);
        }
      })
      .catch(() => {
        // Fallback to activeBrand.popularProductIds / catalog
      });
    return () => {
      cancelled = true;
    };
  }, [activeBrand.id, activeBrand.slug, activeBrand.popularProductIds]);

  useEffect(() => {
    if (previewMode || typeof document === "undefined") return;
    const root = document.documentElement;
    const vars = themeTokens.vars;
    root.setAttribute("data-koma-theme", themeMode);
    for (const [key, value] of Object.entries(vars)) {
      root.style.setProperty(key, value);
    }
    for (const pair of (
      "--koma-surface-page:page --koma-surface-canvas:canvas --koma-surface-shell:shell " +
      "--koma-surface-panel:panel --koma-surface-card:card --koma-surface-raised:raised " +
      "--koma-surface-input:input --koma-surface-dialog:dialog --koma-text-primary:ink " +
      "--koma-text-secondary:ink-2 --koma-text-muted:muted --koma-text-subtle:subtle " +
      "--koma-border-default:line --koma-border-subtle:line-subtle --koma-border-strong:line-strong " +
      "--koma-action-bg:accent --koma-action-hover:accent-hover --koma-action-text:on-accent " +
      "--koma-accent:accent --koma-accent-text:accent-text --koma-accent-soft:accent-soft " +
      "--koma-accent-border:accent-border --menu-surface:dialog --menu-surface-soft:surface-soft " +
      "--menu-text:ink --menu-muted:ink-2 --menu-border:line --color-brand-text:ink --color-brand-card:dialog"
    ).split(" ")) {
      const [target, source] = pair.split(":");
      root.style.setProperty(target, vars[`--km-${source}` as keyof typeof vars]);
    }
    document.body.style.backgroundColor = vars["--km-page"];
    document.body.style.color = vars["--km-ink"];
    if (menuThemeStorageKey) {
      try {
        if (typeof window.localStorage?.setItem === "function") {
          window.localStorage.setItem(menuThemeStorageKey, themeMode);
        }
      } catch {
        // Ignore storage access errors
      }
    }
  }, [themeMode, themeTokens, previewMode, menuThemeStorageKey]);

  const handleToggleTheme = (e: React.MouseEvent<HTMLButtonElement>) => {
    themeTransition.change(e.currentTarget, () => {
      setThemeMode((prev) => (prev === "dark" ? "light" : "dark"));
    });
  };

  const handleShare = useCallback(async () => {
    const url = window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: activeBrand.name, url });
        return;
      } catch {
        // Fallback below
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      onNotify?.("Link do cardápio copiado!");
      if (linkCopiedTimerRef.current !== null) window.clearTimeout(linkCopiedTimerRef.current);
      linkCopiedTimerRef.current = window.setTimeout(() => {
        linkCopiedTimerRef.current = null;
        setLinkCopied(false);
      }, 2000);
    } catch {
      // Ignore clipboard failure
    }
  }, [activeBrand.name, onNotify]);

  const activePromotions = useActivePromotions(activeBrand.promotions);
  const fulfillment = useMemo(() => getFulfillmentAvailability(activeBrand), [activeBrand]);

  const effectivePopularIds = useMemo(
    () => (popularIds.length > 0 ? popularIds : (activeBrand.popularProductIds || [])),
    [popularIds, activeBrand.popularProductIds],
  );

  const highlightProducts = useMemo(() => {
    // A single product already has a complete card and an action in its category.
    if (activeBrand.products.length < 2) return [];
    const available = (activeBrand.products || []).filter((p) => p.isAvailable !== false);
    const byId = new Map(available.map((p) => [String(p.id), p]));
    const ordered: Product[] = [];
    const seen = new Set<string>();
    const pushUnique = (product?: Product | null) => {
      if (!product || seen.has(product.id)) return;
      seen.add(product.id);
      ordered.push(product);
    };

    if (activeBrand.manualHighlightProductId) {
      pushUnique(byId.get(String(activeBrand.manualHighlightProductId)));
    }
    for (const id of effectivePopularIds) {
      pushUnique(byId.get(String(id)));
    }
    for (const product of getCatalogHighlights(available)) {
      pushUnique(product);
    }
    for (const product of available) {
      if (product.destaque) pushUnique(product);
    }
    // Nunca duplicar variantes de uma família. Sem ranking, identificar a curadoria como tal.
    // Keep the beginning of the catalogue in place while the ranking loads.
    if (!ordered.length) {
      const first = available[0];
      pushUnique(available.find(item => item !== first && item.category === first.category) ?? first);
    }
    return resolvePairingDisplay(activeBrand.products, ordered, activeBrand.id, 8);
  }, [activeBrand.products, activeBrand.id, activeBrand.manualHighlightProductId, effectivePopularIds]);

  const promotionCatalogProducts = useMemo(
    () => [...(activeBrand.products || []), ...(activeBrand.promotionProducts || [])],
    [activeBrand.products, activeBrand.promotionProducts],
  );

  const getDisplayItemCartQty = useCallback(
    (item: CatalogDisplayItem) =>
      isGroupedProduct(item)
        ? item.variants.reduce((acc, variant) => acc + getProductCartQuantity(variant.id), 0)
        : getProductCartQuantity(item.id),
    [getProductCartQuantity],
  );

  const sections = useMemo(
    () => buildPublicCatalogSections(
      activeBrand.categories, activeBrand.products, activeBrand.id, searchQuery,
    ),
    [activeBrand.categories, activeBrand.products, activeBrand.id, searchQuery],
  );

  const trackRef = useRef<HTMLDivElement>(null);
  const [slide, setSlide] = useState(0);
  const [positions, setPositions] = useState(1);
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const update = () => {
      const step = (track.children[0]?.getBoundingClientRect().width || 0) + 12;
      setPositions(1 + Math.ceil((track.scrollWidth - track.clientWidth) / step));
      setSlide(Math.round(track.scrollLeft / step));
    };
    const observer = new ResizeObserver(update);
    observer.observe(track);
    update();
    return () => observer.disconnect();
  }, [highlightProducts, searchQuery]);
  const firstFeature = highlightProducts[0];
  const represents = (id?: string | number) => id != null && firstFeature && (
    isGroupedProduct(firstFeature)
      ? firstFeature.variants.some(variant => String(variant.id) === String(id))
      : String(firstFeature.id) === String(id)
  );
  const ranked = effectivePopularIds.some(id => activeBrand.products.some(item => String(item.id) === String(id) && item.isAvailable !== false));
  const featuredIds = useMemo(() => new Set(highlightProducts.map(item => item.id)), [highlightProducts]);
  const groupedCategories = useMemo(() => searchQuery.trim() ? sections : sections.map(section => {
    // Move only the leading duplicates. Preserve the store's order everywhere else.
    const firstFresh = section.items.findIndex(item => !featuredIds.has(item.id));
    if (firstFresh <= 0) return section;
    return { ...section, items: [...section.items.slice(firstFresh), ...section.items.slice(0, firstFresh)] };
  }), [sections, featuredIds, searchQuery]);
  const shiftSlide = (direction: number) => {
    const track = trackRef.current;
    if (!track) return;
    const width = track.children[0]?.getBoundingClientRect().width || 0;
    track.scrollBy({ left: direction * (width + 12), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  const [visibleCategory, setVisibleCategory] = useState<string>(selectedCategory || "");
  const catTrackRef = useRef<HTMLDivElement>(null);
  const catBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const isManualScrollRef = useRef(false);

  useEffect(() => {
    if (previewMode || typeof window === "undefined") return;
    let rafId = 0;

    const updateActiveCategory = () => {
      rafId = 0;
      if (isManualScrollRef.current) return;
      if (groupedCategories.length === 0) return;

      const triggerTop = 145;
      let nextCategory = "";
      // The last matching section is authoritative; stop as soon as it is found.
      for (let index = groupedCategories.length - 1; index >= 0; index--) {
        const { category } = groupedCategories[index];
        const el = document.getElementById(`km-cat-${toSafeCategoryDomId(category)}`);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= triggerTop || (window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2)) {
          nextCategory = category;
          break;
        }
      }
      setVisibleCategory((prev) => (prev === nextCategory ? prev : nextCategory));
    };

    const handleScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(updateActiveCategory);
    };
    const releaseManualScroll = () => {
      isManualScrollRef.current = false;
      if (manualScrollTimerRef.current !== null) {
        window.clearTimeout(manualScrollTimerRef.current);
        manualScrollTimerRef.current = null;
      }
    };
    window.addEventListener("touchstart", releaseManualScroll, { passive: true });
    window.addEventListener("wheel", releaseManualScroll, { passive: true });
    window.addEventListener("scrollend", releaseManualScroll, { passive: true });

    updateActiveCategory();
    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("resize", handleScroll, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", handleScroll);
      window.removeEventListener("touchstart", releaseManualScroll);
      window.removeEventListener("wheel", releaseManualScroll);
      window.removeEventListener("scrollend", releaseManualScroll);
    };
  }, [groupedCategories, previewMode]);

  useEffect(() => {
    if (previewMode) return;
    const feed = document.getElementById("catalog-feed");
    if (!feed) return;
    const updateFeedTail = () => {
      const sections = feed.querySelectorAll<HTMLElement>("section.km-section");
      const lastSection = sections[sections.length - 1];
      const footer = document.querySelector<HTMLElement>("footer.km-footer");
      if (!lastSection) {
        feed.style.setProperty("--km-feed-tail", "24px");
        return;
      }
      const lastHeight = lastSection.getBoundingClientRect().height;
      const footerHeight = footer?.getBoundingClientRect().height ?? 0;
      const availableTail = window.innerHeight - 144 - lastHeight - footerHeight;
      const clampedTail = Math.max(24, Math.min(Math.round(window.innerHeight * 0.25), Math.round(availableTail)));
      feed.style.setProperty("--km-feed-tail", `${clampedTail}px`);
    };
    const raf = window.requestAnimationFrame(updateFeedTail);
    window.addEventListener("resize", updateFeedTail, { passive: true });
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", updateFeedTail);
    };
  }, [groupedCategories, previewMode]);

  useLayoutEffect(() => {
    const track = catTrackRef.current;
    const btn = catBtnRefs.current.get(visibleCategory);
    if (!track || !btn) return;
    const align = () => {
      track.style.setProperty("--chip-x", btn.offsetLeft + "px");
      track.style.setProperty("--chip-w", btn.offsetWidth + "px");
      track.scrollLeft = Math.max(0, btn.offsetLeft - (track.clientWidth - btn.offsetWidth) / 2);
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(track);
    for (const chip of catBtnRefs.current.values()) observer.observe(chip);
    return () => observer.disconnect();
  }, [visibleCategory, groupedCategories]);

  const handleSelectCat = useCallback(
    (category: string) => {
      isManualScrollRef.current = true;
      setVisibleCategory(category);
      onSelectCategory(category);
      window.requestAnimationFrame(() => {
        const targetId = category ? `km-cat-${toSafeCategoryDomId(category)}` : "km-highlights";
        const el = document.getElementById(targetId) || document.getElementById("km-top");
        el?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
      });
      if (manualScrollTimerRef.current !== null) window.clearTimeout(manualScrollTimerRef.current);
      // Fallback caso scrollend não dispare (WebViews antigos); em navegadores modernos
      // a trava é liberada na chegada do smooth scroll via evento scrollend.
      manualScrollTimerRef.current = window.setTimeout(() => {
        manualScrollTimerRef.current = null;
        isManualScrollRef.current = false;
      }, 1500);
    },
    [onSelectCategory],
  );

  const whatsappUrl = useMemo(() => {
    const socialWa = activeBrand.socials?.find(
      (s) => s.active && s.platform.toLowerCase() === "whatsapp" && s.url,
    )?.url;
    if (socialWa) return socialWa;
    return activeBrand.phone ? buildWhatsAppContactUrl(activeBrand.phone) : null;
  }, [activeBrand.socials, activeBrand.phone]);

  const instagramUrl = useMemo(() => {
    return activeBrand.socials?.find(
      (s) => s.active && s.platform.toLowerCase() === "instagram" && s.url,
    )?.url;
  }, [activeBrand.socials]);

  const isOpen =
    orderingEnabledProp ??
    (activeBrand.acceptingOrders !== false && activeBrand.storeStatus !== "closed");
  const canAssembleCart = cartAssemblyEnabledProp ?? isOpen;
  const closedReason = isOpen
    ? undefined
    : activeBrand.availabilitySource === "provisional_preparation"
      ? "Estabelecimento em preparação. Pedidos ainda indisponíveis."
      : activeBrand.availabilitySource === "schedule"
        ? activeBrand.nextOpeningLabel
          ? `Estabelecimento fechado. Abre ${activeBrand.nextOpeningLabel}.`
          : "Estabelecimento fechado."
        : activeBrand.availabilitySource === "cash_closed"
          ? "Estabelecimento fechado. Aguardando abertura do caixa."
          : orderingMessage || "Pedidos pausados no momento.";
  const minOrderAmount = fulfillment.delivery ? Number(activeBrand.pedidoMinimo || 0) : 0;
  const storeModalities: Array<{ key: "delivery" | "pickup" | "dine_in"; label: string }> = [];
  if (fulfillment.delivery) {
    storeModalities.push({ key: "delivery", label: "Entrega" });
    if (fulfillment.pickup) storeModalities.push({ key: "pickup", label: "Retirada" });
  } else if (fulfillment.pickup) {
    storeModalities.push({ key: "pickup", label: "Somente retirada" });
  }
  if (fulfillment.dine_in) {
    storeModalities.push({ key: "dine_in", label: "Consumo local" });
  }

  const attributionUrl = useMemo(
    () => buildKomaAttributionUrl("menu_footer", activeBrand.id),
    [activeBrand.id],
  );
  const komaWhatsappLeadUrl = useMemo(
    () => buildKomaWhatsAppLeadUrl(activeBrand.name, activeBrand.slug),
    [activeBrand.name, activeBrand.slug],
  );

  const showBanner = Boolean(
    activeBrand.menuTheme?.capa !== "cor" && activeBrand.hasCustomBanner
    && activeBrand.bannerImage
    && activeBrand.bannerImage !== LOCAL_BANNER_PLACEHOLDER
    && !bannerFailed,
  );

  return (
    <div
      className={`km-root${cartCount > 0 && !hasOpenOverlay ? " km-root--with-bag" : ""}`}
      id="koma-artistic-canvas"
      data-koma-theme={themeMode}
      style={themeTokens.vars as React.CSSProperties}
    >
      {/* Full-Bleed Integrated Organic Wave Hero */}
      <header className="km-hero-header" id="km-top">
        <div className={`km-hero-wave-wrap${showBanner ? "" : " km-hero-wave-wrap--color"}`} id={activeBrand.hasCustomBanner && showBanner ? "brand-banner-hero" : undefined}>
          {showBanner && (
            <>
              <img
                src={activeBrand.bannerImage}
                alt={`${activeBrand.name} — capa`}
                className="km-hero-banner-bg"
                loading="eager"
                fetchPriority="high"
                decoding="async"
                onError={() => {
                  setBannerFailed(true);
                }}
              />
              <svg
                viewBox="0 0 440 24"
                preserveAspectRatio="none"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                className="km-hero-wave-cutout"
                aria-hidden="true"
              >
                <path
                  d="M0 10C110 24 330 0 440 12V24H0V10Z"
                  fill="var(--km-page)"
                />
              </svg>
            </>
          )}

          <div className="km-hero-topbar">
            <button type="button" className="km-wave-btn km-desktop-only-btn" onClick={onStoreInfoClick}>
              <Clock3 size={16} aria-hidden="true" />
              <span className="sr-only">Taxas de entrega e horários</span>
              <span aria-hidden="true" className="text-xs font-semibold">Taxas e horários</span>
            </button>
            <div className="km-hero-actions">
              <button
                type="button"
                className="km-wave-btn"
                onClick={handleToggleTheme}
                aria-label={themeMode === "dark" ? "Mudar para modo claro" : "Mudar para modo escuro"}
                title={themeMode === "dark" ? "Modo claro" : "Modo escuro"}
              >
                {themeMode === "dark" ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
              </button>

              <button
                type="button"
                id="btn-share-mobile"
                className="km-wave-btn km-mobile-only-btn"
                onClick={handleShare}
                aria-label={linkCopied ? "Link copiado" : "Compartilhar cardápio"}
                title={linkCopied ? "Link copiado" : "Compartilhar"}
              >
                <Share2 size={18} aria-hidden="true" />
              </button>

              {whatsappUrl && (
                <a
                  id="btn-whatsapp-header"
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="km-wave-btn km-desktop-only-btn"
                  aria-label="Falar no WhatsApp"
                  title="WhatsApp"
                >
                  <Phone size={16} aria-hidden="true" />
                </a>
              )}

              {instagramUrl && (
                <a
                  id="btn-instagram-header"
                  href={instagramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="km-wave-btn km-desktop-only-btn"
                  aria-label="Abrir Instagram do restaurante"
                  title="Instagram"
                >
                  <Instagram size={16} aria-hidden="true" />
                </a>
              )}

              <button
                type="button"
                id="btn-share-header"
                className="km-wave-btn km-desktop-only-btn"
                onClick={handleShare}
                aria-label={linkCopied ? "Link copiado" : "Compartilhar cardápio"}
                title={linkCopied ? "Link copiado" : "Compartilhar"}
              >
                <Share2 size={18} aria-hidden="true" />
              </button>

              {(activeBrand.benefits?.coupons || activeBrand.benefits?.loyalty) && onBenefitsClick && (
                <button
                  type="button"
                  id="btn-benefits-header"
                  className="km-wave-btn km-desktop-only-btn"
                  onClick={onBenefitsClick}
                  aria-label="Benefícios e ofertas"
                  title="Benefícios"
                >
                  <Gift size={16} aria-hidden="true" />
                  <span className="text-xs font-bold">Benefícios</span>
                </button>
              )}

              <button
                type="button"
                className="km-wave-btn km-desktop-only-btn"
                onClick={onOrdersClick}
                aria-label="Ver pedidos"
                title="Pedidos"
              >
                <span className="text-xs font-bold">Pedidos</span>
                {activeOrdersCount > 0 && <span className="km-wave-btn__badge">{activeOrdersCount}</span>}
              </button>

              <button
                type="button"
                id="btn-cart-header"
                className="km-wave-btn km-desktop-only-btn"
                onClick={onCartToggle}
                aria-label={`Sua sacola, ${cartCount} ${cartCount === 1 ? "item" : "itens"}`}
                title="Sacola"
              >
                <MenuBagGlyph className="w-[18px] h-[18px]" />
                {cartCount > 0 && <span className="km-wave-btn__badge">{cartCount}</span>}
              </button>

              <button
                type="button"
                id={user ? "btn-user-profile" : "btn-login-trigger"}
                className="km-wave-btn km-desktop-only-btn"
                onClick={onAuthClick}
                aria-label={user ? user.name : "Minha conta"}
                title={user ? user.name : "Conta"}
              >
                <span className="text-xs font-bold">{user?.name ? user.name.split(" ")[0] : "Conta"}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Open-Canvas Compact Store Identity */}
        <div className="km-store-identity">
          <div className="km-store-identity__row">
            <button
              type="button"
              id="header-brand-info-trigger"
              className="km-store-avatar-btn"
              onClick={onStoreInfoClick}
              aria-label={`Abrir opções e informações de ${activeBrand.name}`}
              title="Opções da loja"
            >
              <img
                src={activeBrand.logo || LOCAL_LOGO_PLACEHOLDER}
                alt={activeBrand.name}
                className="km-store-avatar"
                onError={(e) => {
                  e.currentTarget.src = LOCAL_LOGO_PLACEHOLDER;
                }}
              />
            </button>

            <div className="km-store-identity__copy">
              <h1 className="km-store-name">{activeBrand.name}</h1>
              <div className="km-store-status-row">
                <span
                  className={`km-status-inline ${isOpen ? "km-status-inline--open" : "km-status-inline--closed"}`}
                >
                  <span className={`km-status-dot ${isOpen ? "" : "km-status-dot--closed"}`} aria-hidden="true" />
                  <span>{isOpen ? "Aberto" : "Fechado"}</span>
                </span>
                {fulfillment.delivery && activeBrand.deliveryEstimate && <span>· {activeBrand.deliveryEstimate}</span>}
                {fulfillment.delivery && activeBrand.taxaEntregaPadrao != null && <span>· {activeBrand.tipoTaxaEntrega === "fixa"
                  ? activeBrand.taxaEntregaPadrao ? `Entrega ${formatMenuPrice(activeBrand.taxaEntregaPadrao)}` : "Entrega grátis"
                  : "Taxa por endereço"}</span>}
              </div>
            </div>
          </div>

          {(storeModalities.length > 0 || minOrderAmount > 0) && (
            <div className="km-store-facts">
              {storeModalities.length > 0 && (
                <div className="km-store-modalities" role="list" aria-label="Modalidades disponíveis">
                  {storeModalities.map((mod) => (
                    <span key={mod.key} className="km-store-modality" role="listitem">
                      {mod.key === "delivery" ? (
                        <Bike size={14} className="km-store-modality__icon" aria-hidden="true" />
                      ) : mod.key === "pickup" ? (
                        <Store size={14} className="km-store-modality__icon" aria-hidden="true" />
                      ) : (
                        <UtensilsCrossed size={14} className="km-store-modality__icon" aria-hidden="true" />
                      )}
                      <span>{mod.label}</span>
                    </span>
                  ))}
                </div>
              )}

              {minOrderAmount > 0 && (
                <span className="km-store-rule km-tabular">
                  <ReceiptText size={13} className="km-store-rule__icon" aria-hidden="true" />
                  <span className="km-store-rule__label">Pedido mínimo</span>
                  <strong className="km-store-rule__value">{formatMenuPrice(minOrderAmount)}</strong>
                </span>
              )}
            </div>
          )}

          <div className="km-store-actions-row">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="km-fees-link km-mobile-only-btn"
                onClick={onStoreInfoClick}
              >
                <Clock3 size={13} aria-hidden="true" />
                <span>Taxas e horários</span>
              </button>
              {(activeBrand.benefits?.coupons || activeBrand.benefits?.loyalty) && onBenefitsClick && (
                <button
                  type="button"
                  id="mobile-nav-benefits"
                  className="km-fees-link"
                  onClick={onBenefitsClick}
                  aria-label="Abrir benefícios"
                >
                  <Gift size={13} aria-hidden="true" />
                  <span>Benefícios</span>
                </button>
              )}

              {user && onAuthClick && (
                <button
                  type="button"
                  id="btn-order-again-home"
                  className="km-fees-link"
                  onClick={onAuthClick}
                >
                  <span>Peça novamente</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              )}
            </div>

            {(whatsappUrl || instagramUrl) && (
              <nav className="km-store-socials km-mobile-only-flex" aria-label="Contatos do restaurante">
                {whatsappUrl && (
                  <a
                    id="btn-whatsapp-mobile"
                    href={whatsappUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="km-soft-icon-btn"
                    aria-label="Falar no WhatsApp"
                    title="WhatsApp"
                  >
                    <Phone size={17} aria-hidden="true" />
                  </a>
                )}
                {instagramUrl && (
                  <a
                    id="btn-instagram-mobile"
                    href={instagramUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="km-soft-icon-btn"
                    aria-label="Abrir Instagram do restaurante"
                    title="Instagram"
                  >
                    <Instagram size={17} aria-hidden="true" />
                  </a>
                )}
              </nav>
            )}
          </div>
        </div>
      </header>

      <main className="km-container">
        {/* Airy Inline Search Bar */}
        <div className="km-search-bar">
          <button type="button" className="km-search-bar__open" ref={searchTriggerRef}
            onClick={() => setIsSearchOpen(true)} aria-label="Buscar no cardápio">
            <MenuSearchGlyph className="w-[18px] h-[18px]" />
          </button>
          <input
            type="search"
            role="searchbox"
            aria-label="Campo de busca de produtos"
            placeholder="Buscar no cardápio"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="km-search-bar__input"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="km-search-bar__clear"
              aria-label="Limpar busca"
            >
              <X size={14} aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Store Availability Notice (real closed / schedule / cash status) */}
        {!isOpen && (
          <div id="menu-availability" className="km-availability-banner" role="status">
            <Clock3 size={16} className="mt-0.5 shrink-0" style={{ color: "var(--km-alert-text)" }} aria-hidden="true" />
            <div className="min-w-0">
              <strong>
                {activeBrand.availabilitySource === "provisional_preparation"
                  ? "Estabelecimento em fase de preparação."
                  : activeBrand.availabilitySource === "schedule"
                    ? activeBrand.nextOpeningLabel
                      ? `Estabelecimento fechado. Abre ${activeBrand.nextOpeningLabel}.`
                      : "Estabelecimento fechado."
                    : activeBrand.availabilitySource === "cash_closed"
                      ? "Estabelecimento fechado. Aguardando abertura do caixa."
                      : "Pedidos pausados."}
              </strong>
              <span>
                {!["schedule", "cash_closed"].includes(activeBrand.availabilitySource || "") && orderingMessage
                  ? ` ${orderingMessage}`
                  : ""}
                {activeBrand.availabilitySource !== "schedule" && activeBrand.nextOpeningLabel
                  ? ` Próxima abertura: ${activeBrand.nextOpeningLabel}.`
                  : ""}
                {cartCount > 0
                  ? " Sua sacola continua salva e você pode consultar os produtos."
                  : " O cardápio continua disponível para consulta."}
              </span>
            </div>
          </div>
        )}

        {/* Active Order Banner */}
        {activeOrder && activeState && (
          <MenuActiveOrderCard
            id="active-order-banner"
            activeOrder={activeOrder}
            activeState={activeState}
            statusLabel={customerOrderLabel(activeState)}
            fulfillmentLabel={orderFulfillmentLabel(activeState.fulfillment)}
            storedOrders={storedOrders}
            isRefreshingOrders={isRefreshingOrders}
            onSelectOrderId={onSelectOrderId}
            onPayPixClick={onPayPixClick}
            onRefreshOrders={onRefreshOrders}
            onDismissTrackedOrder={onDismissTrackedOrder}
            onOrdersClick={onOrdersClick}
          />
        )}


        <nav className="km-sticky-nav" aria-label="Categorias do cardápio">
          <div className="km-cat-tabs" ref={catTrackRef}>
            <button
              type="button"
              ref={(el) => {
                if (el) catBtnRefs.current.set("", el);
                else catBtnRefs.current.delete("");
              }}
              className={`km-cat-tab ${visibleCategory === "" ? "is-active" : ""}`}
              aria-current={visibleCategory === "" ? "true" : undefined}
              onClick={() => handleSelectCat("")}
            >
              Início
            </button>

            {groupedCategories.map(({ category }) => {
              const isActive = visibleCategory === category;
              return (
                <button
                  key={category}
                  type="button"
                  ref={(el) => {
                    if (el) catBtnRefs.current.set(category, el);
                    else catBtnRefs.current.delete(category);
                  }}
                  className={`km-cat-tab ${isActive ? "is-active" : ""}`}
                  aria-current={isActive ? "true" : undefined}
                  onClick={() => handleSelectCat(category)}
                >
                  {category}
                </button>
              );
            })}
          </div>

          <div className="km-nav-tools">
            <button
              type="button"
              className="km-icon-btn"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setIsCategorySheetOpen(true);
              }}
              aria-label="Ver todas as categorias"
              title="Todas as categorias"
            >
              <MenuCategoriesGlyph className="w-[18px] h-[18px]" />
            </button>
          </div>
        </nav>

        {/* Curved Variable Promo Showcase (0 / 1 / 2 / 3+) */}
        <MenuPromotionsShowcase
          id="cardapio-promotions-home"
          promotions={activePromotions}
          promotionCatalogProducts={promotionCatalogProducts}
          formatPrice={formatMenuPrice}
          onPromotionSelect={onPromotionSelect}
          orderingEnabled={canAssembleCart}
          closedReason={closedReason}
        />


        {!searchQuery.trim() && highlightProducts.length > 0 && (
          <section
            className="km-section"
            id="popular-products-home"
          >
            <div className="km-section__head" id={activePromotions.length === 0 ? "km-highlights" : undefined}>
              <h2 className="km-section__title">{ranked ? "Populares" : "Destaques"}</h2>
              {positions > 1 && <div className="km-slide-controls">
                <button type="button" aria-label="Destaque anterior" disabled={slide === 0} onClick={() => shiftSlide(-1)}><ChevronRight className="rotate-180" size={18} /></button>
                <span aria-live="polite">{Math.min(slide + 1, positions)} / {positions}</span>
                <button type="button" aria-label="Próximo destaque" disabled={slide >= positions - 1} onClick={() => shiftSlide(1)}><ChevronRight size={18} /></button>
              </div>}
            </div>
            <div className="km-highlight-grid" role="list" ref={trackRef} onScroll={({ currentTarget: track }) => {
              const width = track.children[0]?.getBoundingClientRect().width || 0;
              const atEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 1;
              setSlide(atEnd ? positions - 1 : Math.round(track.scrollLeft / (width + 12)));
            }}>
              {highlightProducts.map((product, index) => (
                <div role="listitem" key={product.id} aria-label={`Abrir ${product.name}`}>
                  <MenuProductCard
                    product={product}
                    variant={index ? "highlight" : "hero"}
                    featureLabel={index ? undefined : represents(activeBrand.manualHighlightProductId) ? "Destaque da casa" : represents(effectivePopularIds[0]) ? "Nº 1 mais pedido" : "Em destaque"}
                    priority={index === 0}
                    cartQuantity={getDisplayItemCartQty(product)}
                    orderingEnabled={canAssembleCart}
                    closedReason={closedReason}
                    onSelectProduct={onSelectProduct}
                    onFastAdd={onFastAdd}
                    onFastRemove={onFastRemove}
                  />
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Category Product Sections (#catalog-feed) */}
        <div id="catalog-feed" className="flex flex-col gap-5">
          {groupedCategories.length === 0 ? (
            <div className="rounded-2xl border border-[var(--km-line)] bg-[var(--km-card)] p-8 text-center" role="status">
              {searchQuery.trim() ? (
                <>
                  <MenuSearchGlyph className="mx-auto mb-2 h-6 w-6 text-[var(--km-muted)]" />
                  <p className="text-sm font-bold text-[var(--km-ink)]">
                    Nenhum item encontrado para &ldquo;{searchQuery}&rdquo;
                  </p>
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="mt-3 rounded-full border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] px-4 py-2 text-xs font-bold text-[var(--km-accent-text)] cursor-pointer"
                  >
                    Limpar busca
                  </button>
                </>
              ) : (
                <p className="text-xs text-[var(--km-muted)]">
                  Este restaurante ainda não publicou produtos no cardápio.
                </p>
              )}
            </div>
          ) : (
            groupedCategories.map(({ category, items }, catIndex) => (
              <section
                key={category}
                className={`km-section ${catIndex >= 4 ? "km-section--deferred" : ""}`}
                id={`km-cat-${toSafeCategoryDomId(category)}`}
                data-category={category}
                data-menu-category={category}
              >
                <div className="km-section__head">
                  <h2 className="km-section__title">
                    <span className="km-section__accent" aria-hidden="true" />
                    {category}
                  </h2>
                  <span className="km-section__count">
                    {items.length} {items.length === 1 ? "opção" : "opções"}
                  </span>
                </div>

                <div className={activeBrand.products.length === 1 ? "km-product-grid km-single-product" : "km-product-grid"}>
                  {items.map((item: CatalogDisplayItem, itemIndex) => (
                    <MenuProductCard
                      key={item.id}
                      product={item as any}
                      variant="row"
                      priority={highlightProducts.length === 0 && catIndex === 0 && itemIndex === 0}
                      cartQuantity={getDisplayItemCartQty(item)}
                      orderingEnabled={canAssembleCart}
                      closedReason={closedReason}
                      onSelectProduct={onSelectProduct as any}
                      onFastAdd={onFastAdd as any}
                      onFastRemove={onFastRemove as any}
                    />
                  ))}
                </div>
              </section>
            ))
          )}
        </div>

        {/* Footer with direct WhatsApp lead CTA for restaurant owners (no modal interruption) */}
        <footer className="km-footer">
          <span className="km-footer-note">
            {activeBrand.name} · Preços e disponibilidade atualizados pelo restaurante.
          </span>

          {!komaCtaDismissed && (
            <div className="km-koma-cta-wrap">
              <a
                id="koma-powered-by-footer"
                href={komaWhatsappLeadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="km-koma-cta-card"
                data-attribution-url={attributionUrl}
                onClick={() => {
                  window.dispatchEvent(new CustomEvent("koma:attribution-click", {
                    detail: {
                      surface: "menu_footer",
                      channel: "whatsapp",
                      restaurantId: activeBrand.id,
                      slug: activeBrand.slug,
                      attributionUrl,
                    },
                  }));
                }}
              >
                <span className="km-koma-cta-card__left">
                  <span className="km-koma-cta-card__brand-row">
                    <img src={KOMA_WORDMARK_ON_DARK_SRC} alt="KÔMA" className="km-koma-cta-card__wordmark" />
                    <span className="km-koma-cta-card__badge">Para restaurantes</span>
                  </span>
                  <span className="km-koma-cta-card__title">Quer um cardápio assim no seu restaurante?</span>
                  <span className="km-koma-cta-card__sub">
                    Cardápio digital, Caixa, Garçom e Impressão integrados. Chame no WhatsApp com mensagem pronta.
                  </span>
                </span>
                <span className="km-koma-cta-card__pill">
                  <span>WhatsApp</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </span>
              </a>
              <button
                type="button"
                className="km-koma-cta-dismiss"
                aria-label="Fechar aviso"
                onClick={() => {
                  setKomaCtaDismissed(true);
                  try {
                    window.sessionStorage.setItem(`koma-cta-dismissed:${activeBrand.slug || activeBrand.id}`, "1");
                  } catch {
                    // noop
                  }
                  window.dispatchEvent(new CustomEvent("koma:attribution-dismiss", {
                    detail: { surface: "menu_footer", restaurantId: activeBrand.id, slug: activeBrand.slug },
                  }));
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          )}
        </footer>
      </main>


      {!hasOpenOverlay && activeDockTab === "home" && cartCount > 0 && (
        <div className="km-bag-fab-wrap">
          <button
            type="button"
            className="km-bag-fab"
            onClick={onCartToggle}
            aria-label={`Ver sacola com ${cartCount} ${cartCount === 1 ? "item" : "itens"}`}
          >
            <span className="km-bag-fab__icon" aria-hidden="true">
              <MenuBagGlyph className="w-4 h-4" />
              <span key={cartCount} className="km-bag-count">{cartCount}</span>
            </span>
            <span className="sr-only">{cartCount} {cartCount === 1 ? "item" : "itens"}</span>
            <span key={cartTotal} className="km-bag-fab__total km-tabular">{formatMenuPrice(cartTotal)}</span>
            <ChevronRight size={15} className="opacity-75" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Physics-Driven Floating Mobile Dock */}
      <MenuBottomDock
        activeTab={activeDockTab}
        cartCount={cartCount}
        cartTotal={cartTotal}
        activeOrdersCount={activeOrdersCount}
        userFirstName={user?.name ? user.name.split(" ")[0] : null}
        userFullName={user?.name || null}
        hidden={Boolean(dockHidden ?? hasOpenOverlay)}
        onNavigate={(tab) => {
          if (onDockNavigate) {
            onDockNavigate(tab);
          } else if (tab === "orders") {
            onOrdersClick?.();
          } else if (tab === "bag") {
            onCartToggle();
          } else if (tab === "account") {
            onAuthClick?.();
          }
          if (tab === "home") {
            window.scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
          }
        }}
      />

      {/* Category Bottom Sheet */}
      {isCategorySheetOpen && createPortal(
        <React.Suspense fallback={<span className="sr-only" role="status">Carregando categorias…</span>}>
          <CategorySheet onClose={closeCategories} groupedCategories={groupedCategories}
            visibleCategory={visibleCategory} handleSelectCat={handleSelectCat} />
        </React.Suspense>,
        document.body,
      )}

      {/* Search Overlay */}
      {isSearchOpen && (
        <React.Suspense fallback={<span role="status" className="sr-only">Carregando…</span>}>
          <MenuSearchOverlay
            open={isSearchOpen}
            triggerRef={searchTriggerRef}
            query={searchQuery}
            onQueryChange={setSearchQuery}
            onClose={closeSearch}
            products={activeBrand.products}
            promotions={activePromotions}
            onSelectPromotion={onPromotionSelect}
            getProductCartQuantity={getProductCartQuantity}
            orderingEnabled={canAssembleCart}
            closedReason={closedReason}
            onSelectProduct={onSelectProduct as any}
            onFastAdd={onFastAdd as any}
            onFastRemove={onFastRemove as any}
          />
        </React.Suspense>
      )}
    </div>
  );
}
