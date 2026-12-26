/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Minus,
  Plus,
  Search,
  Share2,
  Star,
  Tag,
  X,
} from "lucide-react";
import { getEffectiveProductPrice, getProductBadgeLabel } from "../../domain/productMerchandising";
import {
  calculateModifierGroupSurcharge,
  calculateSelectedOptionsSurcharge,
  meioAMeioPricingRuleLabel,
} from "../../domain/modifierPricing";
import {
  canIncrementSelectionQuantity,
  changeSelectionQuantity,
  modifierOptionQuantity,
  selectionCount,
  selectionTypeCount,
  selectionWithinRules,
  type ModifierQuantityRules,
} from "../../domain/modifierQuantity";
import {
  Product,
  ProductOption,
  getProductImageUrl,
  LOCAL_PRODUCT_PLACEHOLDER,
} from "../CardapioTypes";
import { isGroupedProduct, type GroupedDisplayProduct } from "../catalogGrouping";
import { getCatalogDisplayEffectivePrice } from "../cartPricing";
import { trackAnalyticsEvent } from "../../analytics";
import { isMarmitariaSaladGroup } from "../../domain/marmitariaSalad";
import { containModalFocus } from "../../utils/modalFocus";

import {
  shouldExpandModifierByDefault,
  type QuantityModifier,
} from "../modifierExpansion";

interface CardapioProductModalProps {
  product: Product | GroupedDisplayProduct;
  initialItem?: { quantity: number; selectedOptions: Record<string, ProductOption[]>; notes: string };
  onClose: () => void;
  onAddToCart: (
    product: Product,
    quantity: number,
    selectedOptions: Record<string, ProductOption[]>,
    notes: string,
  ) => void;
  restaurantId?: string | number;
  orderingEnabled?: boolean;
  orderingMessage?: string;
  nextOpeningLabel?: string;
  availabilitySource?: string;
  // Reutiliza a montagem existente quando um pacote exige produtos em sequência.
  compositionStep?: {
    current: number;
    total: number;
    actionLabel: string;
    stepLabel: string;
    onBack?: () => void;
    unitMultiplier?: number;
    headerSlot?: React.ReactNode;
  };
}

// Reutiliza o formatador durante toques rápidos em listas extensas.
const priceFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});
const formatPrice = (value: number) => priceFormatter.format(value);

const rulesForModifier = (modifier: QuantityModifier): ModifierQuantityRules => ({
  optionIds: modifier.options.map((option) => option.id),
  minSelection: modifier.minSelection ?? (modifier.required ? 1 : 0),
  maxSelection: Math.max(1, Number(modifier.maxSelection || 1)),
  selectionMode: modifier.selectionMode,
});

export interface ModifierCounterPresentation {
  label: string;
  ariaLabel: string;
  hintSuffix: string;
}

export function formatModifierCounter(params: {
  selectedTypes: number;
  totalUnits: number;
  max: number;
  selectionMode?: "porcoes" | "tipos";
  freeGarnishes?: boolean;
}): ModifierCounterPresentation {
  const { selectedTypes, totalUnits, max, selectionMode, freeGarnishes = false } = params;
  if (freeGarnishes) {
    return {
      label: totalUnits > 0 ? `${totalUnits}` : "Livre",
      ariaLabel: totalUnits > 0
        ? `${totalUnits} selecionado${totalUnits === 1 ? "" : "s"} (escolha livre)`
        : "Escolha livre",
      hintSuffix: "",
    };
  }
  if (selectionMode === "porcoes") {
    return {
      label: `${totalUnits}/${max}`,
      ariaLabel: `${totalUnits} de ${max} ${max === 1 ? "porção selecionada" : "porções selecionadas"}`,
      hintSuffix: max > 1 ? " · Pode repetir" : "",
    };
  }
  if (selectionMode === "tipos" || max === 1) {
    return {
      label: `${selectedTypes}/${max}`,
      ariaLabel: `${selectedTypes} de ${max} ${max === 1 ? "escolha selecionada" : "tipos selecionados"}`,
      hintSuffix: "",
    };
  }
  // Modo padrão com max > 1: o limite vale para tipos diferentes, com repetição livre por item.
  return {
    label: totalUnits > selectedTypes ? `${selectedTypes}/${max} · ${totalUnits} un.` : `${selectedTypes}/${max}`,
    ariaLabel: totalUnits > selectedTypes
      ? `${selectedTypes} de ${max} tipos diferentes selecionados, ${totalUnits} unidades no total (repetição livre por item)`
      : `${selectedTypes} de ${max} tipos diferentes selecionados (repetição livre por item)`,
    hintSuffix: " tipos · Repetição livre",
  };
}

export interface ScrollSpyGroupMetric {
  id: string;
  top: number;
  bottom: number;
  height: number;
}

export function resolveScrollSpyActiveModifierId(params: {
  groups: readonly ScrollSpyGroupMetric[];
  containerTop: number;
  containerBottom: number;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): string | null {
  const { groups, containerTop, containerBottom, scrollTop, scrollHeight, clientHeight } = params;
  if (groups.length === 0) return null;

  const topAnchor = containerTop + 56;
  let candidateId: string | null = null;
  let firstVisibleId: string | null = null;

  for (const group of groups) {
    if (group.height <= 0) continue;
    if (firstVisibleId === null) {
      firstVisibleId = group.id;
    }
    if (group.top <= topAnchor) {
      candidateId = group.id;
    }
  }

  const isScrolledToBottom = scrollHeight > clientHeight + 4
    && scrollTop + clientHeight >= scrollHeight - 4;
  if (isScrolledToBottom) {
    for (let idx = groups.length - 1; idx >= 0; idx--) {
      const group = groups[idx];
      if (group.height > 0 && group.bottom > containerTop && group.top < containerBottom) {
        candidateId = group.id;
        break;
      }
    }
  }

  return candidateId ?? firstVisibleId ?? groups[0]?.id ?? null;
}

export default function CardapioProductModal({
  product,
  initialItem,
  onClose,
  onAddToCart,
  restaurantId,
  orderingEnabled = true,
  orderingMessage,
  nextOpeningLabel,
  availabilitySource,
  compositionStep,
}: CardapioProductModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y: number } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!dialogRef.current) return;
    const dialog = dialogRef.current;
    return containModalFocus(dialog, () => closeRef.current(), dialog.querySelector<HTMLElement>('#btn-close-modal') || dialog);
  }, []);
  const isGrouped = isGroupedProduct(product);
  const requiresExplicitVariant = isGrouped && product.requiresExplicitVariantSelection === true;
  // Native families carry their own selection axis. Never infer this from a
  // tenant-specific product name or from the generic display kind.
  const isSizeVariant = isGrouped && product.familia_eixo === 'tamanho';
  const defaultVariantId = useMemo(() => {
    if (!isGrouped || requiresExplicitVariant) return "";
    const avail = product.variants.find((v) => v.isAvailable);
    return avail ? avail.id : (product.variants[0]?.id || "");
  }, [isGrouped, product, requiresExplicitVariant]);

  const [selectedVariantId, setSelectedVariantId] = useState<string>(defaultVariantId);

  useEffect(() => {
    if (isGrouped) {
      const avail = product.variants.find((v) => v.isAvailable);
      setSelectedVariantId(requiresExplicitVariant ? "" : (avail ? avail.id : (product.variants[0]?.id || "")));
    }
  }, [isGrouped, product, requiresExplicitVariant]);

  const activeVariant = useMemo(() => {
    if (!isGrouped || (requiresExplicitVariant && !selectedVariantId)) return null;
    return product.variants.find((v) => v.id === selectedVariantId)
      || (requiresExplicitVariant ? null : product.variants[0] || null);
  }, [isGrouped, product, selectedVariantId, requiresExplicitVariant]);
  const needsVariantSelection = requiresExplicitVariant && !activeVariant;

  // A family may have one commercial photo; switching the sellable SKU
  // must not blank the customer's image when that SKU has no separate photo.
  const effectiveProduct = useMemo<Product>(() => activeVariant ? {
    ...activeVariant.product,
    image: activeVariant.product.image || product.image,
    imagesGallery: (activeVariant.product.imagesGallery || []).some(Boolean)
      ? activeVariant.product.imagesGallery
      : [product.image].filter(Boolean),
  } : (product as Product), [activeVariant, product]);

  const groupRefs = useRef(new Map<string, HTMLElement>());
  const notesSectionRef = useRef<HTMLLabelElement | null>(null);
  const pendingAdvance = useRef<{ group: QuantityModifier; before: number } | null>(null);
  const userManualScrollRef = useRef(false);
  const [ctaPulse, setCtaPulse] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const stepPillRefs = useRef(new Map<string, HTMLButtonElement>());
  const variantRef = useRef<HTMLDivElement>(null);
  const navFocusTimerRef = useRef<number | null>(null);
  const errorTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const scrollTargetRef = useRef<{ id: string; expiresAt: number; prevTop: number | null } | null>(null);
  const prevActiveStepIdRef = useRef<string | null>(null);
  const [navFocusedGroupId, setNavFocusedGroupId] = useState<string | null>(null);
  const [errorGroupId, setErrorGroupId] = useState<string | null>(null);
  const [activeModifierId, setActiveModifierId] = useState<string | null>(null);
  const [quantity, setQuantity] = useState(1);
  const [selectedOptions, setSelectedOptions] = useState<Record<string, ProductOption[]>>({});
  const [notes, setNotes] = useState("");
  const [currentImgIndex, setCurrentImgIndex] = useState(0);
  const [feedback, setFeedback] = useState("");
  const [showToast, setShowToast] = useState(false);
  const [expandedExtras, setExpandedExtras] = useState<Record<string, boolean>>({});
  const [groupSearch, setGroupSearch] = useState<Record<string, string>>({});
  const draftOptionsRef = useRef(selectedOptions);
  const [draftIdentity, setDraftIdentity] = useState<{ productId: Product['id']; restaurantId: typeof restaurantId; initialItem: typeof initialItem } | null>(null);
  useEffect(() => { draftOptionsRef.current = selectedOptions; }, [selectedOptions]);
  useEffect(() => () => {
    if (navFocusTimerRef.current !== null) {
      window.clearTimeout(navFocusTimerRef.current);
    }
    if (errorTimerRef.current !== null) {
      window.clearTimeout(errorTimerRef.current);
    }
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
  }, []);

  const triggerNavFocus = (groupId: string) => {
    setNavFocusedGroupId(groupId);
    if (navFocusTimerRef.current !== null) {
      window.clearTimeout(navFocusTimerRef.current);
    }
    navFocusTimerRef.current = window.setTimeout(() => {
      setNavFocusedGroupId((current) => (current === groupId ? null : current));
      navFocusTimerRef.current = null;
    }, 1600);
  };

  const triggerErrorFocus = (groupId: string) => {
    setNavFocusedGroupId((current) => (current === groupId ? null : current));
    setErrorGroupId(groupId);
    if (errorTimerRef.current !== null) {
      window.clearTimeout(errorTimerRef.current);
    }
    errorTimerRef.current = window.setTimeout(() => {
      setErrorGroupId((current) => (current === groupId ? null : current));
      errorTimerRef.current = null;
    }, 2200);
  };

  const scrollToModifierGroup = (groupId: string, mode: "navigate" | "error" = "navigate") => {
    setExpandedExtras((current) => (current[groupId] ? current : { ...current, [groupId]: true }));
    setActiveModifierId(groupId);
    scrollTargetRef.current = {
      id: groupId,
      expiresAt: performance.now() + 700,
      prevTop: scrollContainerRef.current?.scrollTop ?? null,
    };
    const pill = stepPillRefs.current.get(groupId);
    if (pill && typeof pill.scrollIntoView === "function") {
      pill.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
    if (mode === "error") {
      triggerErrorFocus(groupId);
    } else {
      triggerNavFocus(groupId);
    }
    window.requestAnimationFrame(() => {
      const group = groupRefs.current.get(groupId);
      const reducedMotion = typeof window.matchMedia === "function"
        && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const container = scrollContainerRef.current;
      if (!group || !container) return;
      // A barra de etapas já está fora do scroller. Alinhar o grupo à borda
      // interna evita a faixa com parte da opção anterior e não move a página.
      container.scrollTo({
        top: container.scrollTop + group.getBoundingClientRect().top - container.getBoundingClientRect().top,
        behavior: reducedMotion ? "auto" : "smooth",
      });
      group.focus({ preventScroll: true });
    });
  };

  const reportedViewRef = useRef(false);
  useEffect(() => {
    // Famílias visuais não são produtos reais: aguardar a escolha do SKU.
    if (reportedViewRef.current || needsVariantSelection) return;
    reportedViewRef.current = true;
    const effectiveViewedPrice = getEffectiveProductPrice(
      effectiveProduct.price,
      effectiveProduct.promotionalPrice,
    ).effectivePrice;
    trackAnalyticsEvent('public_product_viewed', {
      restaurant_id: restaurantId || '',
      product_id: effectiveProduct.id,
      product_name: effectiveProduct.name,
      category: effectiveProduct.category,
      price: effectiveViewedPrice,
      has_modifiers: Boolean(
        (effectiveProduct.modifiers && effectiveProduct.modifiers.length > 0)
        || (effectiveProduct.modifierGroups && effectiveProduct.modifierGroups.length > 0)
      ),
    });
  }, [effectiveProduct.id, effectiveProduct.name, effectiveProduct.category, effectiveProduct.price, effectiveProduct.promotionalPrice, effectiveProduct.modifiers, effectiveProduct.modifierGroups, restaurantId, needsVariantSelection]);

  const galleryImages = useMemo(() => {
    const rawList =
      effectiveProduct.imagesGallery && effectiveProduct.imagesGallery.length > 0
        ? effectiveProduct.imagesGallery
        : [effectiveProduct.image];
    const deduped = Array.from(
      new Set(rawList.map((item) => (item || "").trim()).filter(item => Boolean(item) && getProductImageUrl(item) !== LOCAL_PRODUCT_PLACEHOLDER)),
    ).slice(0, 4);
    return deduped;
  }, [effectiveProduct]);

  const allModifiers = useMemo<QuantityModifier[]>(() => {
    if (effectiveProduct.modifiers && effectiveProduct.modifiers.length > 0) {
      return effectiveProduct.modifiers.map((modifier) => ({
        ...modifier,
        minSelection: modifier.required ? 1 : 0,
      })).sort((a, b) => Number(b.required) - Number(a.required));
    }
    if (effectiveProduct.modifierGroups && effectiveProduct.modifierGroups.length > 0) {
      return effectiveProduct.modifierGroups.map((g) => ({
        id: g.id,
        title: g.name,
        required: typeof g.minSelection === "number" ? g.minSelection > 0 : g.type === "obrigatorio",
        maxSelection: g.maxSelection,
        minSelection: g.minSelection,
        selectionMode: g.selectionMode ?? (g.type === "meio_a_meio" ? "tipos" : undefined),
        groupType: g.type,
        meioAMeioPricingRule: g.meioAMeioPricingRule,
        options: g.options
          .filter((option) => option.active !== false)
          .map((o) => ({
            id: o.id,
            name: o.name,
            extraPrice: o.extraPrice,
          })),
      })).sort((a, b) => Number(b.required) - Number(a.required));
    }
    return [];
  }, [effectiveProduct]);

  useEffect(() => {
    const previous = draftIdentity;
    const newDraft = !previous || previous.productId !== effectiveProduct.id
      || previous.restaurantId !== restaurantId || previous.initialItem !== initialItem;
    const source = newDraft ? initialItem?.selectedOptions || {} : draftOptionsRef.current;
    const initial: Record<string, ProductOption[]> = {};
    allModifiers.forEach((modifier) => {
      const options = new Map(modifier.options.map(option => [option.id, option]));
      initial[modifier.id] = (source[modifier.id] || []).flatMap(option => options.has(option.id) ? [options.get(option.id)!] : []);
    });
    setSelectedOptions(initial);
    const previousCount = Object.values(source).flat().length;
    if (previousCount > Object.values(initial).flat().length) {
      setFeedback("Algumas opções não estão mais disponíveis. Confira a montagem antes de salvar.");
    } else if (newDraft) {
      setFeedback("");
    }
    if (newDraft) {
      setQuantity(initialItem?.quantity || 1);
      setNotes(initialItem?.notes || "");
      setCurrentImgIndex(0);
      setNavFocusedGroupId(null);
      setErrorGroupId(null);
      const defaultExpanded: Record<string, boolean> = {};
      allModifiers.forEach((m) => {
        if (shouldExpandModifierByDefault(m, allModifiers.length)) {
          defaultExpanded[m.id] = true;
        }
      });
      setExpandedExtras(defaultExpanded);
      setGroupSearch({});
      // Estado, em vez de ref, mantém a inicialização idempotente no replay
      // de efeitos do StrictMode antes do primeiro commit das escolhas.
      setDraftIdentity({ productId: effectiveProduct.id, restaurantId, initialItem });
    }
  }, [allModifiers, effectiveProduct, initialItem, restaurantId, draftIdentity]);

  const effectiveActiveModifierId = useMemo(() => {
    if (allModifiers.length === 0) return null;
    if (activeModifierId && allModifiers.some((m) => m.id === activeModifierId)) {
      return activeModifierId;
    }
    return allModifiers[0].id;
  }, [activeModifierId, allModifiers]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || allModifiers.length === 0) {
      setActiveModifierId(null);
      return;
    }

    let rafId: number | null = null;

    const detectActiveModifier = () => {
      rafId = null;
      const currentContainer = scrollContainerRef.current;
      if (!currentContainer || allModifiers.length === 0) return;

      const pendingTarget = scrollTargetRef.current;
      if (pendingTarget) {
        const now = performance.now();
        const targetEl = groupRefs.current.get(pendingTarget.id);
        if (now < pendingTarget.expiresAt && targetEl) {
          const cRect = currentContainer.getBoundingClientRect();
          const tRect = targetEl.getBoundingClientRect();
          const targetRelTop = tRect.top - cRect.top;
          const currentScrollTop = currentContainer.scrollTop;
          const prevTop = pendingTarget.prevTop;
          pendingTarget.prevTop = currentScrollTop;

          const isMovingAway = prevTop !== null && (
            (targetRelTop > 36 && currentScrollTop < prevTop - 2)
            || (targetRelTop < 0 && currentScrollTop > prevTop + 2)
          );
          const arrived = Math.abs(targetRelTop - 24) <= 28;
          if (!arrived && !isMovingAway) {
            setActiveModifierId((current) => (current === pendingTarget.id ? current : pendingTarget.id));
            return;
          }
        }
        scrollTargetRef.current = null;
      }

      const containerRect = currentContainer.getBoundingClientRect();
      const metrics: ScrollSpyGroupMetric[] = [];
      for (const modifier of allModifiers) {
        const el = groupRefs.current.get(modifier.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        metrics.push({
          id: modifier.id,
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
        });
      }

      const nextActiveId = resolveScrollSpyActiveModifierId({
        groups: metrics,
        containerTop: containerRect.top,
        containerBottom: containerRect.bottom,
        scrollTop: currentContainer.scrollTop,
        scrollHeight: currentContainer.scrollHeight,
        clientHeight: currentContainer.clientHeight,
      });
      setActiveModifierId((current) => (current === nextActiveId ? current : nextActiveId));
    };

    detectActiveModifier();

    const handleScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(detectActiveModifier);
    };

    const clearScrollTarget = () => {
      scrollTargetRef.current = null;
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    container.addEventListener("wheel", clearScrollTarget, { passive: true });
    container.addEventListener("touchstart", clearScrollTarget, { passive: true });
    container.addEventListener("pointerdown", clearScrollTarget, { passive: true });
    container.addEventListener("scrollend", clearScrollTarget, { passive: true });

    return () => {
      container.removeEventListener("scroll", handleScroll);
      container.removeEventListener("wheel", clearScrollTarget);
      container.removeEventListener("touchstart", clearScrollTarget);
      container.removeEventListener("pointerdown", clearScrollTarget);
      container.removeEventListener("scrollend", clearScrollTarget);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [allModifiers]);

  useEffect(() => {
    const prev = prevActiveStepIdRef.current;
    prevActiveStepIdRef.current = effectiveActiveModifierId;
    if (!effectiveActiveModifierId || !prev || prev === effectiveActiveModifierId) return;
    const pill = stepPillRefs.current.get(effectiveActiveModifierId);
    if (pill && typeof pill.scrollIntoView === "function") {
      pill.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [effectiveActiveModifierId]);

  const effectivePriceInfo = useMemo(
    () => (needsVariantSelection
      ? getCatalogDisplayEffectivePrice(product)
      : getEffectiveProductPrice(effectiveProduct.price, effectiveProduct.promotionalPrice, {
          allowZeroPromo: effectiveProduct.em_oferta === true,
        })),
    [effectiveProduct.price, effectiveProduct.promotionalPrice, effectiveProduct.em_oferta, needsVariantSelection, product],
  );

  const extrasPerUnit = useMemo(
    () =>
      calculateSelectedOptionsSurcharge(
        selectedOptions,
        allModifiers.map((m) => ({
          id: m.id,
          type: m.groupType,
          meioAMeioPricingRule: m.meioAMeioPricingRule,
        })),
      ),
    [allModifiers, selectedOptions],
  );

  const unitPrice = useMemo(
    () => Math.round((effectivePriceInfo.effectivePrice + extrasPerUnit) * 100) / 100,
    [effectivePriceInfo.effectivePrice, extrasPerUnit],
  );

  const totalPrice = unitPrice * quantity;

  const handleShare = async () => {
    const shareData = {
      title: product.name,
      text: product.description ? `${product.name} — ${product.description}` : product.name,
      url: window.location.href,
    };

    if (navigator.share) {
      try {
        await navigator.share(shareData);
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }

    try {
      await navigator.clipboard.writeText(window.location.href);
      setShowToast(true);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setShowToast(false);
        toastTimerRef.current = null;
      }, 2200);
    } catch {
      // O produto continua acessível pelo cardápio mesmo sem clipboard.
    }
  };

  const handleOptionQuantity = (
    modifier: QuantityModifier,
    option: ProductOption,
    delta: -1 | 1,
  ) => {
    setFeedback("");
    if (errorGroupId === modifier.id) {
      setErrorGroupId(null);
    }
    if (navFocusedGroupId === modifier.id) {
      setNavFocusedGroupId(null);
    }
    const currentSelections = selectedOptions[modifier.id] || [];
    const currentIds = currentSelections.map((selected) => selected.id);
    const rules = rulesForModifier(modifier);

    if (delta > 0 && !canIncrementSelectionQuantity(rules, currentIds, option.id)) {
      const max = Math.max(1, Number(modifier.maxSelection || 1));
      if (max === 1) {
        // Em grupos exclusivos, o + de outra opção substitui a seleção atual.
      } else {
        setFeedback(modifier.selectionMode
          ? `Respeite o limite de ${max} ${modifier.selectionMode === "porcoes" ? "porções" : "tipos diferentes, sem repetir"} em ${modifier.title}.`
          : `Você pode escolher até ${max} tipos diferentes em ${modifier.title}. A quantidade de cada adicional continua livre.`);
        return;
      }
    }

    pendingAdvance.current = delta > 0 ? { group: modifier, before: selectionCount(rules, currentIds) } : null;
    userManualScrollRef.current = false;
    // O cálculo deve partir do estado mais recente, não do render anterior.
    // Dois toques no mesmo frame precisam somar duas porções sem ultrapassar o máximo.
    setSelectedOptions((current) => {
      const latestIds = (current[modifier.id] || []).map((selected) => selected.id);
      const nextIds = changeSelectionQuantity(rules, latestIds, option.id, delta);
      if (latestIds.length === nextIds.length && latestIds.every((id, index) => id === nextIds[index])) {
        return current;
      }
      const optionsById = new Map(modifier.options.map((candidate) => [candidate.id, candidate] as const));
      const nextMap = {
        ...current,
        [modifier.id]: nextIds.flatMap((id) => {
          const selected = optionsById.get(id);
          return selected ? [selected] : [];
        }),
      };

      return nextMap;
    });
  };

  // Só a seleção confirmada pelo React pode iniciar o avanço. Uma nova seleção,
  // troca de SKU, atualização de catálogo ou desmontagem cancela o timer anterior.
  useEffect(() => {
    const pending = pendingAdvance.current;
    pendingAdvance.current = null;
    if (!pending || !allModifiers.includes(pending.group)) return;
    const { group, before } = pending;
    const ids = (m: QuantityModifier) => (selectedOptions[m.id] || []).map(option => option.id);
    const threshold = group.required ? Math.max(1, group.minSelection || 1) : group.maxSelection || 0;
    if (before >= threshold || selectionCount(rulesForModifier(group), ids(group)) < threshold) return;

    const timer = window.setTimeout(() => {
      if (userManualScrollRef.current) return;
      const incomplete = (m: QuantityModifier) => m.required
        ? !selectionWithinRules(rulesForModifier(m), ids(m))
        : selectionCount(rulesForModifier(m), ids(m)) < (m.maxSelection || 0);
      const next = allModifiers.slice(allModifiers.indexOf(group) + 1).find(incomplete)
        || allModifiers.find(m => m !== group && m.required && incomplete(m));
      if (next) {
        scrollToModifierGroup(next.id);
      } else {
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        notesSectionRef.current?.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
        setCtaPulse(true);
      }
    }, 260);
    return () => window.clearTimeout(timer);
  }, [selectedOptions, allModifiers]);

  useEffect(() => {
    if (!ctaPulse) return;
    const timer = window.setTimeout(() => setCtaPulse(false), 700);
    return () => window.clearTimeout(timer);
  }, [ctaPulse]);

  const unsatisfiedModifiers = useMemo(() => {
    return allModifiers.filter((modifier) => {
      const selections = selectedOptions[modifier.id] || [];
      return !selectionWithinRules(
        rulesForModifier(modifier),
        selections.map((selection) => selection.id),
      );
    });
  }, [allModifiers, selectedOptions]);

  const hasUnsatisfied = needsVariantSelection || unsatisfiedModifiers.length > 0;

  const handleAdd = () => {
    if (!orderingEnabled && !compositionStep) {
      const closedSummary = availabilitySource === "schedule" && nextOpeningLabel
        ? `Estabelecimento fechado. Abre ${nextOpeningLabel}.`
        : orderingMessage || "Pedidos pausados no momento.";
      setFeedback(`${closedSummary} Você ainda pode consultar opções e preços.`);
      return;
    }
    if (needsVariantSelection) {
      setFeedback(isSizeVariant
        ? 'Escolha o tamanho antes de adicionar.'
        : 'Escolha o sabor antes de adicionar.');
      triggerErrorFocus("__variant__");
      variantRef.current?.scrollIntoView({
        block: "center",
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
      });
      return;
    }
    if (unsatisfiedModifiers.length > 0) {
      const firstUnsatisfied = unsatisfiedModifiers[0];
      const firstRules = rulesForModifier(firstUnsatisfied);
      const firstSelected = (selectedOptions[firstUnsatisfied.id] || []).map((s) => s.id);
      const missingCount = Math.max(0, (firstRules.minSelection || 0) - selectionCount(firstRules, firstSelected));
      const missingHint = missingCount > 0 ? ` (falta${missingCount === 1 ? "" : "m"} ${missingCount})` : "";
      setFeedback(`Confira as escolhas em ${unsatisfiedModifiers.map((m) => m.title).join(", ")}${missingHint} antes de ${compositionStep ? "continuar" : initialItem ? "salvar" : "adicionar"}.`);
      scrollToModifierGroup(unsatisfiedModifiers[0].id, "error");
      return;
    }

    onAddToCart(effectiveProduct, compositionStep ? 1 : quantity, selectedOptions, notes.trim());
    // Um passo de promoção só coleta as escolhas: não fecha nem grava na sacola.
    // Quem coordena o pacote controla o próximo passo e o envio atômico ao backend.
    if (!compositionStep) onClose();
  };

  // O portal impede que transform/overflow em ancestrais do catálogo desloquem
  // o contexto de posicionamento do sheet fixo no navegador mobile.
  return createPortal(
    <div
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[70] flex items-end justify-center overflow-hidden p-0 sm:items-center sm:p-4 cursor-pointer"
      style={{ backgroundColor: "var(--km-overlay)" }}
      id="product-details-modal"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        onPointerDownCapture={() => { userManualScrollRef.current = true; }}
        onKeyDownCapture={() => { userManualScrollRef.current = true; }}
        aria-modal="true"
        aria-labelledby="modal-product-name"
        className="koma-art-modal-sheet absolute inset-x-0 bottom-0 top-3 flex min-h-0 w-full flex-col overflow-hidden rounded-t-[32px] border shadow-2xl sm:relative sm:inset-auto sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:max-w-lg sm:rounded-[36px]"
        style={{
          backgroundColor: "var(--km-dialog)",
          color: "var(--km-ink)",
          borderColor: "var(--km-line)",
        }}
      >
        <div
          className="absolute top-0 left-1/2 -translate-x-1/2 z-20 grid h-5 w-28 touch-none cursor-grab active:cursor-grabbing place-items-center sm:hidden"
          aria-hidden="true"
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0 || !dialogRef.current) return;
            dialogRef.current.dataset.dragging = "true";
            drag.current = { id: event.pointerId, y: event.clientY };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            if (drag.current?.id !== event.pointerId || !dialogRef.current || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
            dialogRef.current.style.translate = `0 ${Math.max(0, event.clientY - drag.current.y)}px`;
          }}
          onPointerUp={event => {
            if (drag.current?.id !== event.pointerId) return;
            if (event.clientY - drag.current.y >= 80) onClose();
          }}
          onLostPointerCapture={() => {
            drag.current = null;
            if (dialogRef.current) {
              delete dialogRef.current.dataset.dragging;
              dialogRef.current.style.removeProperty("translate");
            }
          }}
        >
          <span className="h-1 w-10 rounded-full bg-[var(--km-line-strong)]" />
        </div>

        <header data-testid="product-modal-header" className="km-product-modal-header relative z-10 grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-[var(--km-line-subtle)] bg-[var(--km-panel)] px-4 pb-3 pt-6 sm:px-6 sm:pt-4">
          <div className="min-w-0">
            <h2 className="break-words text-lg font-bold leading-tight tracking-tight text-[var(--km-ink)] sm:text-xl" id="modal-product-name">{product.name}</h2>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 tabular-nums" data-testid="product-unit-price">
              {!compositionStep && !needsVariantSelection && effectivePriceInfo.hasDiscount && effectivePriceInfo.originalPrice != null && (
                <span className="text-[11px] text-[var(--km-muted)] line-through">
                  De {formatPrice(effectivePriceInfo.originalPrice + extrasPerUnit)}
                </span>
              )}
              <strong className="text-sm font-extrabold text-[var(--km-accent-text)] sm:text-base">
                {compositionStep
                  ? "Incluso na promoção"
                  : needsVariantSelection
                    ? `A partir de ${formatPrice(unitPrice)}`
                    : effectivePriceInfo.hasDiscount
                      ? `Por ${formatPrice(unitPrice)}`
                      : formatPrice(unitPrice)}
              </strong>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleShare}
              className="km-modal-icon-button"
              title="Compartilhar produto"
              aria-label="Compartilhar produto"
              id="btn-share-product"
            >
              <Share2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="km-modal-icon-button"
              aria-label="Fechar detalhes do produto"
              id="btn-close-modal"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

        </header>

        {showToast && (
          <div className="absolute left-1/2 top-4 z-50 -translate-x-1/2 rounded-full border border-[var(--km-accent-border)] bg-[var(--km-dialog)] px-4 py-2 text-xs font-bold text-[var(--km-accent-text)] shadow-xl">
            Link copiado
          </div>
        )}

        {allModifiers.length > 0 && (
          <nav
            aria-label="Etapas da montagem"
            className="shrink-0 relative z-20 flex items-center gap-2 overflow-x-auto overflow-y-hidden border-b border-[var(--km-line-subtle)] bg-[var(--km-dialog)] px-4 py-2.5 sm:px-6 no-scrollbar"
            data-testid="modifier-steps-bar"
          >
            {allModifiers.map((modifier) => {
              const selections = selectedOptions[modifier.id] || [];
              const selectedIds = selections.map((selection) => selection.id);
              const rules = rulesForModifier(modifier);
              const selectedTotal = selectionCount(rules, selectedIds);
              const satisfied = selectionWithinRules(rules, selectedIds);
              const missingCount = Math.max(0, (rules.minSelection || 0) - selectedTotal);
              const isComplete = modifier.required && satisfied;
              const hasOptionalSelections = !modifier.required && selections.length > 0;
              const isPendingRequired = modifier.required && !satisfied;
              const isActiveStep = effectiveActiveModifierId === modifier.id;
              const tabCounter = modifier.maxSelection && modifier.maxSelection > 0
                ? formatModifierCounter({
                    selectedTypes: new Set(selectedIds).size,
                    totalUnits: selectedIds.length,
                    max: Number(modifier.maxSelection),
                    selectionMode: modifier.selectionMode,
                  }).label
                : selectedTotal > 0 ? String(selectedTotal) : "";

              const statusStyle: React.CSSProperties | undefined = isActiveStep
                ? {
                    backgroundColor: "var(--km-accent)",
                    borderColor: "var(--km-accent)",
                    color: "var(--km-on-accent)",
                  }
                : isComplete || hasOptionalSelections
                  ? {
                      backgroundColor: "var(--km-accent-soft)",
                      borderColor: "var(--km-accent-border)",
                      color: "var(--km-accent-text)",
                    }
                  : isPendingRequired
                    ? {
                        backgroundColor: "var(--km-alert-soft)",
                        borderColor: "var(--km-alert-border)",
                        color: "var(--km-alert-text)",
                      }
                    : undefined;

              const stepAriaLabel = isComplete
                ? `${modifier.title}: concluído (${tabCounter})`
                : isPendingRequired
                  ? `${modifier.title}: ${missingCount > 0 ? `falta ${missingCount}` : "obrigatório"} (${tabCounter})`
                  : `${modifier.title}: opcional (${tabCounter})`;

              return (
                <button
                  key={modifier.id}
                  ref={(node) => {
                    if (node) stepPillRefs.current.set(modifier.id, node);
                    else stepPillRefs.current.delete(modifier.id);
                  }}
                  type="button"
                  onClick={() => scrollToModifierGroup(modifier.id, "navigate")}
                  aria-label={stepAriaLabel}
                  aria-current={isActiveStep ? "step" : undefined}
                  data-step-active={isActiveStep ? "true" : "false"}
                  data-step-state={isComplete ? "complete" : isPendingRequired ? "pending" : hasOptionalSelections ? "selected" : "optional"}
                  style={statusStyle}
                  className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition-all cursor-pointer active:scale-[0.98] ${
                    !isActiveStep && !isComplete && !isPendingRequired && !hasOptionalSelections
                      ? "border-[var(--km-line)] bg-[var(--km-raised)] text-[var(--km-muted)] hover:border-[var(--km-line-strong)] hover:text-[var(--km-ink)]"
                      : "hover:opacity-95"
                  }`}
                >
                  <span className="whitespace-nowrap">{modifier.title}</span>
                  {tabCounter && (
                    <span className={`text-[10px] font-extrabold tabular-nums ${isActiveStep ? "opacity-90" : "opacity-80"}`}>
                      {tabCounter}
                    </span>
                  )}
                  {isComplete && (
                    <Check className="h-3 w-3 shrink-0" strokeWidth={3} aria-hidden="true" />
                  )}
                  {isPendingRequired && !isActiveStep && (
                    <span
                      className="rounded-full px-1.5 py-0.5 text-[10px] font-extrabold leading-none tabular-nums"
                      style={{
                        backgroundColor: "var(--km-alert-dot)",
                        color: "var(--km-on-alert)",
                      }}
                    >
                      {missingCount > 0 ? `Falta ${missingCount}` : "Ajustar"}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        )}

        <div
          ref={scrollContainerRef}
          onWheel={() => { userManualScrollRef.current = true; }}
          onTouchStart={() => { userManualScrollRef.current = true; }}
          className="relative z-0 min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-pt-3 px-4 pt-4 pb-10 sm:px-6 sm:pt-5 sm:pb-10 no-scrollbar"
          data-testid="product-modal-scroll"
        >
          {galleryImages.length > 0 && (
          <div className="relative mb-4 aspect-[16/9] max-h-64 w-full overflow-hidden rounded-xl border border-[var(--km-line)] bg-[var(--km-panel)]" data-testid="product-photo-gallery">
          <img
            src={getProductImageUrl(galleryImages[Math.min(currentImgIndex, galleryImages.length - 1)])}
            alt={effectiveProduct.name}
            className="h-full w-full object-cover transition duration-300"
            decoding="async"
            crossOrigin="anonymous"
            referrerPolicy="no-referrer"
            onError={(event) => {
              event.currentTarget.onerror = null;
              event.currentTarget.src = LOCAL_PRODUCT_PLACEHOLDER;
            }}
          />
          {galleryImages.length > 1 && (
            <>
              <button
                type="button"
                onClick={() => setCurrentImgIndex((current) => current > 0 ? current - 1 : galleryImages.length - 1)}
                className="koma-art-glass-btn absolute left-3 top-1/2 -translate-y-1/2 z-10 !w-11 !h-11"
                aria-label="Foto anterior"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => setCurrentImgIndex((current) => current < galleryImages.length - 1 ? current + 1 : 0)}
                className="koma-art-glass-btn absolute right-3 top-1/2 -translate-y-1/2 z-10 !w-11 !h-11"
                aria-label="Próxima foto"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
              <div className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 gap-1.5 rounded-full border border-[var(--km-line)] bg-[var(--km-dialog)] px-2.5 py-1.5 shadow-md">
                {galleryImages.map((_, index) => (
                  <button
                    key={index}
                    type="button"
                    onClick={() => setCurrentImgIndex(index)}
                    className={`h-1.5 rounded-full transition-all ${index === currentImgIndex ? "w-4 bg-[var(--km-accent)]" : "w-1.5 bg-[var(--km-line-strong)]"}`}
                    aria-label={`Ver foto ${index + 1}`}
                  />
                ))}
              </div>
            </>
          )}
        </div>
          )}
          {compositionStep && (
            <div className="mb-3" aria-label={`Etapa ${compositionStep.current} de ${compositionStep.total}`}>
              <p className="text-xs font-bold text-[var(--km-accent-text)]">
                Etapa {compositionStep.current} de {compositionStep.total} · {compositionStep.stepLabel}
              </p>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--km-raised)]" aria-hidden="true">
                <div className="h-full rounded-full bg-[var(--km-accent)]" style={{ width: `${(compositionStep.current / compositionStep.total) * 100}%` }} />
              </div>
              {compositionStep.headerSlot && (
                <div className="mt-3">{compositionStep.headerSlot}</div>
              )}
            </div>
          )}
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              {((effectiveProduct.em_oferta || product.em_oferta) || effectiveProduct.destaque || product.destaque || getProductBadgeLabel(effectiveProduct.selo || product.selo)) && (
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                  {(effectiveProduct.em_oferta || product.em_oferta) && effectivePriceInfo.hasDiscount && (
                    <span
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[var(--km-accent-text)]"
                    >
                      <Tag size={11} aria-hidden="true" /> {effectiveProduct.oferta_selo || product.oferta_selo || "Oferta"}
                    </span>
                  )}
                  {(effectiveProduct.destaque || product.destaque) && (
                    <span
                      className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider"
                      style={{
                        background: "var(--koma-info-bg)",
                        borderColor: "var(--koma-info-border)",
                        color: "var(--koma-info-text)",
                      }}
                    >
                      <Star size={11} aria-hidden="true" /> Destaque
                    </span>
                  )}
                  {getProductBadgeLabel(effectiveProduct.selo || product.selo) && (
                    <span
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[var(--km-accent-text)]"
                    >
                      <Tag size={11} aria-hidden="true" /> {getProductBadgeLabel(effectiveProduct.selo || product.selo)}
                    </span>
                  )}
                </div>
              )}
              {(effectiveProduct.oferta_fim_em || product.oferta_fim_em) && effectivePriceInfo.hasDiscount && (() => {
                const rawEnd = effectiveProduct.oferta_fim_em || product.oferta_fim_em;
                const parsed = rawEnd ? Date.parse(rawEnd) : NaN;
                if (!Number.isFinite(parsed) || parsed <= Date.now()) return null;
                const label = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit" }).format(new Date(parsed));
                return (
                  <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-[var(--km-muted)] km-tabular">
                    <Clock3 size={12} aria-hidden="true" /> Válida até {label}
                  </p>
                );
              })()}
              {(activeVariant?.description || effectiveProduct.description || product.description) && (
                <p className="mt-2 text-sm leading-relaxed text-[var(--km-muted)]">{activeVariant?.description || effectiveProduct.description || product.description}</p>
              )}
            </div>

          </div>

          {!orderingEnabled && !compositionStep && (
            <div
              className="mt-4 flex items-start gap-2.5 rounded-2xl border p-3.5 text-xs leading-relaxed"
              style={{
                backgroundColor: "var(--km-alert-soft)",
                borderColor: "var(--km-alert-border)",
                color: "var(--km-ink)",
              }}
              role="status"
            >
              <Clock3 className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--km-alert-text)" }} aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-extrabold" style={{ color: "var(--km-alert-text)" }}>
                  {availabilitySource === "schedule" && nextOpeningLabel
                    ? `Estabelecimento fechado · Abre ${nextOpeningLabel}`
                    : availabilitySource === "cash_closed"
                      ? "Estabelecimento fechado no momento"
                      : "Pedidos pausados no momento"}
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--km-muted)]">
                  {orderingMessage || "Você pode consultar itens e valores enquanto a loja não recebe pedidos."}
                  {availabilitySource !== "schedule" && nextOpeningLabel ? ` Próxima abertura: ${nextOpeningLabel}.` : ""}
                </p>
              </div>
            </div>
          )}

          {isGrouped && product.variants && product.variants.length > 0 && (
            <div
              ref={variantRef}
              className={`mt-4 rounded-2xl border p-3.5 transition-all ${
                errorGroupId === "__variant__"
                  ? ""
                  : "border-[var(--km-line)] bg-[var(--km-panel)]"
              }`}
              style={
                errorGroupId === "__variant__"
                  ? {
                      backgroundColor: "var(--km-alert-soft)",
                      borderColor: "var(--km-alert-border)",
                      boxShadow: "0 0 0 2px var(--km-alert-dot)",
                    }
                  : undefined
              }
              id="modal-variants-selector"
            >
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <h3 className="text-xs font-black uppercase tracking-wider text-[var(--km-ink)]">
                  {product.groupDescription || "Escolha uma opção"}
                </h3>
                {needsVariantSelection ? (
                  <span
                    className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide"
                    style={{
                      backgroundColor: "var(--km-alert-soft)",
                      borderColor: "var(--km-alert-border)",
                      color: "var(--km-alert-text)",
                    }}
                  >
                    Obrigatório
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] px-2.5 py-0.5 text-[11px] font-bold text-[var(--km-accent-text)]">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    Pronto
                  </span>
                )}
              </div>
              <div className={requiresExplicitVariant ? "grid grid-cols-1 gap-2" : "grid grid-cols-1 sm:grid-cols-2 gap-2"}>
                {product.variants.map((v) => {
                  const isSelected = v.id === selectedVariantId;
                  const isAvail = v.isAvailable;
                  const variantPriceInfo = getEffectiveProductPrice(v.product.price, v.product.promotionalPrice, {
                    allowZeroPromo: v.product.em_oferta === true,
                  });
                  const mandatoryExtraOffset = Math.max(0, v.price - variantPriceInfo.effectivePrice);
                  const variantOriginalPrice =
                    variantPriceInfo.hasDiscount && variantPriceInfo.originalPrice != null
                      ? variantPriceInfo.originalPrice + mandatoryExtraOffset
                      : null;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      disabled={!isAvail}
                      onClick={() => {
                        if (isSelected) return;
                        setSelectedVariantId(v.id);
                        setSelectedOptions({});
                        setFeedback("");
                        if (errorGroupId === "__variant__") setErrorGroupId(null);
                      }}
                      className={`flex min-h-[52px] flex-row items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 text-left transition-all cursor-pointer ${
                        isSelected
                          ? "bg-[var(--km-accent-soft)] border-[var(--km-accent-border)] text-[var(--km-ink)] shadow-sm"
                          : isAvail
                            ? "bg-[var(--km-card)] hover:border-[var(--km-line-strong)] border-[var(--km-line)] text-[var(--km-ink)]"
                            : "bg-[var(--km-panel)] border-[var(--km-line-subtle)] text-[var(--km-subtle)] opacity-60 line-through cursor-not-allowed"
                      }`}
                      id={`variant-btn-${v.id}`}
                    >
                      <div className="min-w-0 flex-1">
                        <span className={requiresExplicitVariant ? "block text-sm font-bold leading-snug whitespace-normal" : "block text-xs font-bold truncate"}>{v.label}</span>
                        {v.description && (
                          <p className={requiresExplicitVariant ? "mt-0.5 text-xs text-[var(--km-muted)] leading-relaxed" : "mt-0.5 text-[10px] text-[var(--km-muted)] line-clamp-1"}>{v.description}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2.5">
                        <div className="flex flex-col items-end leading-tight tabular-nums">
                          {variantOriginalPrice != null && (
                            <span className="text-[10px] font-medium text-[var(--km-muted)] line-through">
                              {formatPrice(variantOriginalPrice)}
                            </span>
                          )}
                          <strong className={`text-xs font-black tabular-nums ${isSelected ? "text-[var(--km-accent-text)]" : "text-[var(--km-muted)]"}`}>
                            {formatPrice(v.price)}
                          </strong>
                        </div>
                        {!isAvail && (
                          <span className="rounded-full border border-[var(--km-line)] bg-[var(--km-raised)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--km-muted)]">
                            Esgotado
                          </span>
                        )}
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition-colors ${
                            isSelected
                              ? "border-[var(--km-accent)] bg-[var(--km-accent)] text-[var(--km-on-accent)]"
                              : "border-[var(--km-line-strong)] bg-transparent"
                          }`}
                          aria-hidden="true"
                        >
                          {isSelected && <Check className="h-3 w-3" strokeWidth={3} />}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {allModifiers.length > 0 && (
            <div className="mt-4 space-y-5 border-t border-[var(--km-line-subtle)] pt-4 sm:mt-5 sm:space-y-6 sm:pt-5">
              {allModifiers.map((modifier, modifierIndex) => {
                const selections = selectedOptions[modifier.id] || [];
                const selectedIds = selections.map((selection) => selection.id);
                const rules = rulesForModifier(modifier);
                const selectedTypes = selectionTypeCount(rules, selectedIds);
                const totalUnits = selections.length;
                const max = Math.max(1, Number(modifier.maxSelection || 1));
                const freeGarnishes = product.marmitaria === true
                  && modifier.title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase() === "guarnicoes"
                  && max >= 20 && (modifier.minSelection ?? 0) === 0;

                const min = rules.minSelection || 0;
                const optionalSalad = product.marmitaria === true && min === 0 && isMarmitariaSaladGroup(modifier.title);
                const instruction = freeGarnishes
                  ? "À vontade"
                  : min === max
                    ? `Escolha ${max}`
                    : min > 0
                      ? `Escolha ${min} a ${max}`
                      : `Escolha até ${max}`;
                const counterPresentation = formatModifierCounter({
                  selectedTypes,
                  totalUnits,
                  max,
                  selectionMode: modifier.selectionMode,
                  freeGarnishes,
                });
                const simpleSelection = modifier.selectionMode === "tipos" || max === 1;
                const complete = modifier.required && selectionWithinRules(rules, selectedIds);
                const showCounter = max > 1 || (modifier.required && !complete);
                const collapsible = min === 0 && modifier.options.length > 0;
                const expanded = !collapsible || expandedExtras[modifier.id] === true;
                const isMeioAMeio = modifier.groupType === "meio_a_meio";
                const surcharge = calculateModifierGroupSurcharge(
                  selections.map((option) => option.extraPrice),
                  modifier.groupType,
                  modifier.meioAMeioPricingRule,
                );
                const Heading = collapsible ? "button" : "div";
                const showInlineSearch = expanded && modifier.options.length > 8;
                const rawQuery = groupSearch[modifier.id] || "";
                const normalizedQuery = rawQuery.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
                const visibleOptions = normalizedQuery
                  ? modifier.options.filter((option) =>
                      option.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().includes(normalizedQuery),
                    )
                  : modifier.options;
                const isErrorFocused = errorGroupId === modifier.id;
                const isNavFocused = !isErrorFocused && navFocusedGroupId === modifier.id;

                return (
                  <section
                    key={modifier.id}
                    tabIndex={-1}
                    aria-label={modifier.title}
                    data-focus-state={isErrorFocused ? "error" : isNavFocused ? "navigate" : "idle"}
                    ref={node => { if (node) groupRefs.current.set(modifier.id, node); else groupRefs.current.delete(modifier.id); }}
                    className={`scroll-mt-3 rounded-xl focus:outline-none transition-colors motion-reduce:transition-none ${
                      isErrorFocused
                        ? "bg-[var(--km-alert-soft)]"
                        : ""
                    }`}
                    style={
                      isErrorFocused
                        ? {
                            boxShadow: "0 0 0 2px var(--km-alert-dot)",
                          }
                        : undefined
                    }
                  >
                    <Heading
                      {...(collapsible
                        ? {
                            type: "button" as const,
                            "aria-expanded": expanded,
                            "aria-controls": `modifier-options-${modifier.id}`,
                            onClick: () => setExpandedExtras((current) => ({ ...current, [modifier.id]: !expanded })),
                          }
                        : {})}
                      className={`grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 rounded-t-lg border-b text-left transition-colors motion-reduce:transition-none ${
                        collapsible && !expanded
                          ? "rounded-xl border border-[var(--km-line)] bg-[var(--km-panel)] p-3 cursor-pointer hover:border-[var(--km-accent-border)]"
                          : `py-2.5 ${isErrorFocused
                              ? "border-[var(--km-alert-border)]"
                              : isNavFocused
                                ? "border-[var(--km-accent-border)]"
                                : "border-[var(--km-line-subtle)]"}${collapsible ? " cursor-pointer" : ""}`
                      }`}
                    >
                      <div className="contents">
                        <h3 className="km-modifier-title col-start-1 row-start-1 min-w-0 self-center break-words text-base font-bold leading-snug tracking-tight text-[var(--km-ink)]">
                          <span className="mr-1.5 text-[var(--km-muted)] tabular-nums text-xs font-semibold">{String(modifierIndex + 1).padStart(2, "0")}</span>{modifier.title}
                        </h3>
                        <p className="col-span-2 row-start-2 min-w-0 text-xs font-medium leading-relaxed text-[var(--km-muted)]">
                          {instruction}
                          {isMeioAMeio && max > 1 ? ` · ${meioAMeioPricingRuleLabel(modifier.meioAMeioPricingRule)}` : ""}
                          {counterPresentation.hintSuffix}
                        </p>
                        {collapsible && !expanded && (
                          <p className="col-span-2 row-start-3 text-xs font-bold text-[var(--km-accent-text)]">
                            {selections.length === 0
                              ? "Nenhum selecionado"
                              : `${selections.length} selecionado${selections.length === 1 ? "" : "s"}${surcharge > 0 ? ` · + ${formatPrice(surcharge)}` : ""}`}
                          </p>
                        )}
                      </div>
                      <div className="col-start-2 row-start-1 flex shrink-0 items-center gap-1.5">
                        {collapsible && <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-[var(--km-muted)] transition-transform ${expanded ? "rotate-180" : ""}`} />}
                        {showCounter && (
                          <span
                            aria-label={counterPresentation.ariaLabel}
                            data-testid={`modifier-counter-${modifier.id}`}
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-extrabold tabular-nums whitespace-nowrap ${
                              totalUnits > 0
                                ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] text-[var(--km-accent-text)]"
                                : "border-[var(--km-line)] bg-[var(--km-raised)] text-[var(--km-ink-2)]"
                            }`}
                          >
                            {counterPresentation.label}
                          </span>
                        )}
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold whitespace-nowrap ${
                            complete
                              ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] text-[var(--km-accent-text)]"
                              : modifier.required
                                ? ""
                                : "border-[var(--km-line)] bg-[var(--km-raised)] text-[var(--km-muted)]"
                          }`}
                          style={
                            !complete && modifier.required
                              ? {
                                  backgroundColor: "var(--km-alert-soft)",
                                  borderColor: "var(--km-alert-border)",
                                  color: "var(--km-alert-text)",
                                }
                              : undefined
                          }
                        >
                          {complete && <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden="true" />}
                          {complete ? "Pronto" : modifier.required ? "Obrigatório" : "Opcional"}
                        </span>
                      </div>
                    </Heading>

                    <div id={`modifier-options-${modifier.id}`} hidden={!expanded} className="mt-3 space-y-2">
                      {showInlineSearch && (
                        <div className="relative mb-2.5">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--km-muted)]" aria-hidden="true" />
                          <input
                            type="search"
                            value={rawQuery}
                            onChange={(event) =>
                              setGroupSearch((current) => ({ ...current, [modifier.id]: event.target.value }))
                            }
                            placeholder={`Buscar em ${modifier.title.toLowerCase()}...`}
                            aria-label={`Buscar em ${modifier.title}`}
                            className="min-h-10 w-full rounded-xl border border-[var(--km-line)] bg-[var(--km-input)] py-2 pl-9 pr-9 text-xs font-medium text-[var(--km-ink)] placeholder:text-[var(--km-subtle)] outline-none transition focus:border-[var(--km-focus)]"
                          />
                          {rawQuery && (
                            <button
                              type="button"
                              onClick={() => setGroupSearch((current) => ({ ...current, [modifier.id]: "" }))}
                              aria-label={`Limpar busca em ${modifier.title}`}
                              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-[var(--km-muted)] hover:text-[var(--km-ink)]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                      {optionalSalad && (
                        <label
                          className={`relative flex min-h-[52px] w-full flex-row items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 transition-all cursor-pointer ${
                            selections.length === 0
                              ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)]"
                              : "border-[var(--km-line)] bg-[var(--km-card)] hover:border-[var(--km-line-strong)]"
                          }`}
                        >
                          <span className="min-w-0 flex-1 text-left text-sm font-bold text-[var(--km-ink)]">Sem salada</span>
                          <span className="relative flex h-6 w-6 shrink-0 items-center justify-center">
                            <input
                              type="checkbox"
                              aria-label="Sem salada"
                              checked={selections.length === 0}
                              onChange={() => {
                                // Estado derivado das escolhas reais: não adiciona um complemento fictício.
                                setSelectedOptions(current => ({ ...current, [modifier.id]: [] }));
                                setFeedback("");
                                if (errorGroupId === modifier.id) setErrorGroupId(null);
                                if (navFocusedGroupId === modifier.id) setNavFocusedGroupId(null);
                              }}
                              className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0"
                            />
                            <span
                              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--km-focus)] peer-focus-visible:ring-offset-1 ${
                                selections.length === 0
                                  ? "border-[var(--km-accent)] bg-[var(--km-accent)] text-[var(--km-on-accent)]"
                                  : "border-[var(--km-line-strong)] bg-transparent"
                              }`}
                              aria-hidden="true"
                            >
                              {selections.length === 0 && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                            </span>
                          </span>
                        </label>
                      )}
                      {visibleOptions.length === 0 && !normalizedQuery && (
                        <p
                          className="rounded-xl border px-3.5 py-3 text-xs font-medium"
                          style={modifier.required
                            ? {
                                backgroundColor: "var(--km-alert-soft)",
                                borderColor: "var(--km-alert-border)",
                                color: "var(--km-alert-text)",
                              }
                            : {
                                backgroundColor: "var(--km-panel)",
                                borderColor: "var(--km-line-subtle)",
                                color: "var(--km-muted)",
                              }}
                        >
                          {modifier.required
                            ? "Nenhuma opção disponível neste grupo obrigatório no momento. Escolha outro produto ou fale com o restaurante."
                            : "Nenhuma opção disponível no momento."}
                        </p>
                      )}
                      {visibleOptions.length === 0 && normalizedQuery && (
                        <p className="rounded-xl border border-[var(--km-line-subtle)] bg-[var(--km-panel)] px-3.5 py-3 text-xs text-[var(--km-muted)]">
                          Nenhuma opção encontrada para "{rawQuery}".
                        </p>
                      )}
                      {visibleOptions.map((option) => {
                        const optionQuantity = modifierOptionQuantity(selectedIds, option.id);
                        const selected = optionQuantity > 0;
                        const canIncrement = canIncrementSelectionQuantity(rules, selectedIds, option.id)
                          || (max === 1 && optionQuantity === 0);
                        const isRowDisabled = simpleSelection && !selected && !canIncrement;

                        const OptionRow = simpleSelection ? "label" : "div";
                        return (
                          <OptionRow
                            key={option.id}
                            className={`relative flex min-h-[52px] w-full flex-row items-center justify-between gap-3 rounded-2xl border px-3.5 py-2.5 transition-all ${
                              simpleSelection
                                ? (isRowDisabled ? "cursor-not-allowed opacity-50" : "cursor-pointer")
                                : ""
                            } ${
                              selected
                                ? "border-[var(--km-accent-border)] bg-[var(--km-accent-soft)]"
                                : optionalSalad && selections.length === 0
                                  ? "border-[var(--km-line)] bg-[var(--km-card)] opacity-65 hover:opacity-100"
                                  : "border-[var(--km-line)] bg-[var(--km-card)] hover:border-[var(--km-line-strong)]"
                            }`}
                          >
                            {!simpleSelection && (
                              <button
                                type="button"
                                aria-label={`Escolher ${option.name}`}
                                disabled={!canIncrement}
                                onClick={() => handleOptionQuantity(modifier, option, 1)}
                                className="absolute inset-0 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--km-focus)]"
                              />
                            )}
                            <span className={`relative min-w-0 flex-1 text-left ${!simpleSelection ? "pointer-events-none" : ""}`}>
                              <span className={`block text-sm font-bold leading-snug ${optionalSalad && !selected && selections.length === 0 ? "text-[var(--km-muted)]" : "text-[var(--km-ink)]"}`}>
                                {option.name}
                                {isMeioAMeio && selected && (
                                  <span className="ml-2 inline-flex items-center rounded-md border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] px-1.5 py-0.5 text-[10px] font-extrabold text-[var(--km-accent-text)] tabular-nums">
                                    {selections.length === 1 ? "Inteira" : `1/${selections.length}`}
                                  </span>
                                )}
                              </span>
                            </span>
                              {option.extraPrice > 0 && (
                                <span className="pointer-events-none ml-auto text-right text-xs font-bold text-[var(--km-ink)] tabular-nums">
                                  + {formatPrice(option.extraPrice)}{modifier.selectionMode === "porcoes" && max > 1 ? " cada" : ""}
                                </span>
                              )}
                            {simpleSelection ? (
                              <span className="relative flex h-6 w-6 shrink-0 items-center justify-center">
                                <input
                                  type="checkbox"
                                  aria-label={`Selecionar ${option.name}`}
                                  checked={selected}
                                  disabled={!selected && !canIncrement}
                                  onChange={() => handleOptionQuantity(modifier, option, selected ? -1 : 1)}
                                  className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
                                />
                                <span
                                  className={`flex h-6 w-6 items-center justify-center border-2 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--km-focus)] peer-focus-visible:ring-offset-1 ${
                                    max === 1 ? "rounded-full" : "rounded-lg"
                                  } ${
                                    selected
                                      ? "border-[var(--km-accent)] bg-[var(--km-accent)] text-[var(--km-on-accent)]"
                                      : "border-[var(--km-line-strong)] bg-transparent"
                                  }`}
                                  aria-hidden="true"
                                >
                                  {selected && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                                </span>
                              </span>
                            ) : (
                            <span className={`${!simpleSelection ? "relative z-[1] " : ""}flex shrink-0 items-center koma-art-stepper-pill`}>
                              <button
                                type="button"
                                onClick={() => handleOptionQuantity(modifier, option, -1)}
                                disabled={optionQuantity <= 0}
                                className="koma-art-stepper-btn hover:text-[var(--km-alert-text)] disabled:opacity-35"
                                aria-label={`Remover uma unidade de ${option.name}`}
                              >
                                <Minus className="h-4 w-4" />
                              </button>
                              <span className="koma-art-stepper-val min-w-[24px] text-center text-xs font-black text-[var(--km-ink)] tabular-nums" aria-label={`${optionQuantity} unidade(s) de ${option.name}`}>
                                {optionQuantity}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleOptionQuantity(modifier, option, 1)}
                                disabled={!canIncrement}
                                className="koma-art-stepper-btn hover:text-[var(--km-accent-text)] disabled:opacity-35"
                                aria-label={`Adicionar uma unidade de ${option.name}`}
                              >
                                <Plus className="h-4 w-4" />
                              </button>
                            </span>
                            )}
                          </OptionRow>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}

          <label ref={notesSectionRef} className="mt-6 block border-t border-[var(--km-line-subtle)] pt-5">
            <span className="text-sm font-black text-[var(--km-ink)]">Alguma observação?</span>
            <span className="mt-0.5 block text-xs text-[var(--km-muted)]">Opcional · até 200 caracteres</span>
            <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Sugestões rápidas de observação">
              {["Sem cebola", "Molho à parte", "Sem salada", "Bem passado"].map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => {
                    setNotes((prev) => {
                      const trimmed = prev.trim();
                      if (trimmed.toLowerCase().includes(chip.toLowerCase())) return prev;
                      const next = trimmed ? `${trimmed}, ${chip.toLowerCase()}` : chip;
                      return next.slice(0, 200);
                    });
                  }}
                  className="min-h-9 rounded-full border border-[var(--km-line)] bg-[var(--km-raised)] px-3 py-1 text-xs font-semibold text-[var(--km-ink-2)] transition hover:border-[var(--km-accent-border)] hover:text-[var(--km-ink)] active:scale-[0.97] cursor-pointer"
                >
                  + {chip}
                </button>
              ))}
            </div>
            <textarea
              id="notes-textarea"
              placeholder="Ex.: sem cebola, massa bem assada..."
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              className="mt-2.5 min-h-[84px] w-full resize-none rounded-2xl border border-[var(--km-line)] bg-[var(--km-input)] p-3.5 text-sm leading-relaxed text-[var(--km-ink)] outline-none transition placeholder:text-[var(--km-subtle)] focus:border-[var(--km-focus)]"
              maxLength={200}
            />
          </label>

          {feedback && (
            <div
              className="mt-4 flex items-start gap-2 rounded-2xl border p-3.5 text-xs font-semibold leading-relaxed"
              style={{
                backgroundColor: "var(--km-alert-soft)",
                borderColor: "var(--km-alert-border)",
                color: "var(--km-alert-text)",
              }}
              role="alert"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{feedback}</span>
            </div>
          )}
        </div>

        <div className="shrink-0 relative z-20 border-t border-[var(--km-line-subtle)] bg-[var(--km-panel)] px-4 pt-3.5 pb-[calc(0.85rem+env(safe-area-inset-bottom,0px))] sm:p-5 sm:px-6" data-testid="product-modal-footer" data-cta-highlight={ctaPulse ? "true" : "false"}>
          {compositionStep ? (
            <div>
              {hasUnsatisfied && (
                <p
                  id="km-missing-choice"
                  className="mb-2 flex items-center gap-1.5 text-xs font-bold"
                  style={{ color: "var(--km-alert-text)" }}
                  role="status"
                >
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  {needsVariantSelection
                    ? (isSizeVariant ? "Escolha o tamanho para continuar" : "Escolha o sabor para continuar")
                    : `Escolha ${unsatisfiedModifiers[0]?.title} para continuar`}
                </p>
              )}
              {compositionStep.unitMultiplier && compositionStep.unitMultiplier > 1 && extrasPerUnit > 0 && (
                <p className="mb-2 text-xs font-medium text-[var(--km-ink-2)] tabular-nums">
                  Adicionais desta montagem: + {formatPrice(extrasPerUnit)} × {compositionStep.unitMultiplier} ={' '}
                  <strong className="text-[var(--km-ink)]">+ {formatPrice(extrasPerUnit * compositionStep.unitMultiplier)}</strong>
                </p>
              )}
              <div className="flex items-center gap-2">
                {compositionStep.onBack && (
                  <button type="button" onClick={compositionStep.onBack} className="min-h-12 rounded-full border border-[var(--km-line)] bg-[var(--km-raised)] px-5 text-sm font-bold text-[var(--km-ink)] transition hover:opacity-90">
                    Voltar
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleAdd}
                  aria-disabled={hasUnsatisfied || !orderingEnabled ? "true" : undefined}
                  aria-describedby={hasUnsatisfied ? "km-missing-choice" : undefined}
                  className={`min-h-12 min-w-0 flex-1 rounded-full px-6 text-sm font-black transition-all cursor-pointer ${
                    hasUnsatisfied || !orderingEnabled
                      ? "bg-[var(--km-raised)] text-[var(--km-muted)] border border-[var(--km-line)]"
                      : "bg-[var(--km-accent)] text-[var(--km-on-accent)] hover:bg-[var(--km-accent-hover)]"
                  }`}
                  style={hasUnsatisfied || !orderingEnabled ? undefined : { boxShadow: "var(--km-shadow-cta)" }}
                  aria-label={compositionStep.actionLabel}
                >
                  {compositionStep.actionLabel}
                </button>
              </div>
            </div>
          ) : (
          <>
          {hasUnsatisfied ? (
            <p
              id="km-missing-choice"
              className="mb-2 flex items-center gap-1.5 text-xs font-bold"
              style={{ color: "var(--km-alert-text)" }}
              role="status"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {needsVariantSelection
                ? (isSizeVariant ? 'Escolha o tamanho para continuar' : 'Escolha o sabor para continuar')
                : `Escolha ${unsatisfiedModifiers[0]?.title} para continuar`}
            </p>
          ) : (
            <p className="mb-2 text-xs text-[var(--km-muted)]">Quantidade{quantity > 1 ? " · Mesma montagem para todas" : ""}</p>
          )}
          <div className="flex items-center gap-3">
          <div className="flex shrink-0 items-center koma-art-stepper-pill">
            <button
              type="button"
              onClick={() => setQuantity((current) => Math.max(1, current - 1))}
              className="koma-art-stepper-btn disabled:opacity-35"
              disabled={quantity <= 1}
              id="btn-qty-minus"
              aria-label="Diminuir quantidade"
            >
              <Minus className="h-4 w-4" />
            </button>
            <span className="koma-art-stepper-val min-w-[28px] text-center text-sm font-black text-[var(--km-ink)] tabular-nums">{quantity}</span>
            <button
              type="button"
              onClick={() => setQuantity((current) => current + 1)}
              className="koma-art-stepper-btn"
              id="btn-qty-plus"
              aria-label="Aumentar quantidade"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleAdd}
            className={`flex min-h-[52px] min-w-0 touch-manipulation flex-1 flex-wrap items-center justify-center gap-x-2 rounded-full px-2 transition active:scale-[0.99] cursor-pointer ${
              !orderingEnabled || hasUnsatisfied
                ? "border"
                : "koma-action-primary bg-[var(--km-accent)] text-[var(--km-on-accent)] hover:bg-[var(--km-accent-hover)]"
            }`}
            style={
              !orderingEnabled
                ? {
                    backgroundColor: "var(--km-raised)",
                    borderColor: "var(--km-line)",
                    color: "var(--km-muted)",
                  }
                : hasUnsatisfied
                  ? {
                      backgroundColor: "var(--km-alert-soft)",
                      borderColor: "var(--km-alert-border)",
                      color: "var(--km-alert-text)",
                    }
                  : { boxShadow: "var(--km-shadow-cta)" }
            }
            id="btn-add-to-cart-action"
            aria-describedby={hasUnsatisfied ? "km-missing-choice" : undefined}
            aria-label={`${initialItem ? "Salvar" : "Adicionar"} ${quantity} × ${product.name} · ${formatPrice(totalPrice)}`}
          >
            <span className="flex items-center gap-2 text-xs font-black">
              <span>{!orderingEnabled ? "Loja fechada" : hasUnsatisfied ? "Escolher" : initialItem ? "Salvar" : "Adicionar"}</span>
            </span>
            <span aria-hidden="true">•</span>
            <strong aria-live="polite" className="text-sm font-bold tabular-nums">
              {!orderingEnabled
                ? (nextOpeningLabel ? `Abre ${nextOpeningLabel}` : "Só consulta")
                : needsVariantSelection
                  ? "Escolha uma opção"
                  : formatPrice(totalPrice)}
            </strong>
          </button>
          </div>
          </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
