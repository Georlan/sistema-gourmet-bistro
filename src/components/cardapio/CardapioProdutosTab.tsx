import {
  AlertCircle,
  ArrowUpDown,
  Ban,
  Check,
  ChefHat,
  Copy,
  Edit3,
  Ellipsis,
  Eye,
  FileSpreadsheet,
  GlassWater,
  ImageOff,
  Layers,
  LayoutGrid,
  List,
  ListChecks,
  PackageOpen,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  Search,
  SlidersHorizontal,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { clsx } from 'clsx';
import type { CardapioMenu, Product } from '../../types';
import { productIsInMenu, type CatalogCategory } from '../../catalog/catalog';
import { getEffectiveProductPrice, getProductBadgeLabel } from '../../domain/productMerchandising';
import { smartSearchMatch } from '../../domain';
import {
  formatBRL,
  groupProductsByCategory,
  isProductMissingPrice,
  parsePriceInput,
  partitionCategoriesByPopulation,
  productMediaCount,
  sortCatalogProducts,
  splitBRLPrice,
  type CatalogSortOption,
} from './catalog/catalogProductHelpers';
import { CatalogProductThumbnail } from './catalog/CatalogProductThumbnail';
import { CatalogProductRow } from './catalog/CatalogProductRow';
import { CatalogProductCard } from './catalog/CatalogProductCard';
import { CatalogInlineUndoBar, type CatalogUndoEntry } from './catalog/CatalogInlineUndoBar';

export interface BatchEditPayload {
  reajuste_percentual?: number;
  reajuste_valor?: number;
  preco_fixo?: number;
  categoria_id?: string;
  destaque?: boolean;
  adicionar_grupos_modificadores_ids?: string[];
  remover_grupos_modificadores_ids?: string[];
}

interface CardapioProdutosTabProps {
  produtos: Product[];
  categorias: CatalogCategory[];
  customizationGroups?: Array<{ id: string; nome: string }>;
  catalogReady: boolean;
  previewUrl?: string;
  onCreateProduct: () => void;
  onCreateCategory?: () => void;
  onQuickCreateCategory?: (nome: string, destino: 'COZINHA' | 'BAR' | 'NENHUM') => Promise<CatalogCategory | null>;
  onOpenImportModal?: () => void;
  onEditProduct: (product: Product) => void;
  onDuplicateProduct: (product: Product) => void | Promise<void>;
  onRemoveProduct: (product: Product) => Promise<void>;
  onToggleProduct: (product: Product, ativo: boolean) => Promise<boolean | void>;
  onToggleHighlight?: (product: Product, destaque: boolean) => Promise<void>;
  onQuickPriceUpdate?: (product: Product, novoPreco: number) => Promise<boolean>;
  onSetCategoryAvailability: (productIds: string[], ativo: boolean) => Promise<void>;
  onBatchEdit: (
    productIds: string[],
    update: BatchEditPayload,
  ) => Promise<boolean>;
  focusCategoryId?: string | null;
  onFocusCategoryHandled?: () => void;
  /** Names returned by the existing /produto-familias API. No SKU name parsing. */
  familyLabels?: Record<string, string>;
  menus?: CardapioMenu[];
  selectedMenuId?: string | null;
  allProducts?: Product[];
  onSelectMenu?: (menuId: string) => void;
  canIncludeExistingInMenu?: (product: Product) => boolean;
  onIncludeExistingInMenu?: (product: Product, targetMenuId: string) => Promise<void>;
}

type StatusFilter = 'TODOS' | 'ATIVOS' | 'PAUSADOS' | 'DESTAQUES' | 'EM_PROMOCAO' | 'SEM_PRECO';
type MediaFilter = 'TODAS' | 'SEM_FOTO';
type ViewMode = 'list' | 'cards';

const VIEW_MODE_STORAGE_KEY = 'koma_catalog_view_mode';
const UNDO_TIMEOUT_MS = 5000;

const routeMeta: Record<string, { label: string; icon: typeof ChefHat }> = {
  COZINHA: { label: 'Cozinha', icon: ChefHat },
  BAR: { label: 'Bar', icon: GlassWater },
  NENHUM: { label: 'Sem impressão', icon: Ban },
};

const sortLabels: Record<CatalogSortOption, string> = {
  padrao: 'Ordem padrão',
  nome_asc: 'Nome A–Z',
  preco_asc: 'Menor preço',
  preco_desc: 'Maior preço',
};

function readStoredViewMode(): ViewMode {
  try {
    const raw = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return raw === 'list' ? 'list' : 'cards';
  } catch {
    return 'cards';
  }
}

export function CardapioProdutosTab({
  produtos,
  categorias,
  customizationGroups = [],
  catalogReady,
  previewUrl,
  onCreateProduct,
  onCreateCategory,
  onQuickCreateCategory,
  onOpenImportModal,
  onEditProduct,
  onDuplicateProduct,
  onRemoveProduct,
  onToggleProduct,
  onToggleHighlight,
  onQuickPriceUpdate,
  onSetCategoryAvailability,
  onBatchEdit,
  focusCategoryId,
  onFocusCategoryHandled,
  familyLabels = {},
  menus = [],
  selectedMenuId = null,
  allProducts = [],
  onSelectMenu,
  canIncludeExistingInMenu,
  onIncludeExistingInMenu,
}: CardapioProdutosTabProps) {
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('TODAS');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('TODOS');
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('TODAS');
  const [sortBy, setSortBy] = useState<CatalogSortOption>('padrao');
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const filtersTrigger = useRef<HTMLButtonElement>(null);

  const searchInput = useRef<HTMLInputElement>(null);
  const actionsTrigger = useRef<HTMLButtonElement>(null);
  const actionsPopover = useRef<HTMLDivElement>(null);
  const allCategoriesButton = useRef<HTMLButtonElement>(null);
  const actionsId = useId();
  const sortSelectId = useId();
  const productActionsPrefix = useId();

  const [viewMode, setViewMode] = useState<ViewMode>(readStoredViewMode);
  const [selectionMode, setSelectionMode] = useState(false);
  const [openProductActionsId, setOpenProductActionsId] = useState<string | null>(null);
  const [selectedProductIds, setSelectedProductIds] = useState<Set<string>>(new Set());
  const [pendingBatchAction, setPendingBatchAction] = useState(false);
  const [pendingCategoryAction, setPendingCategoryAction] = useState(false);
  const [pendingProductId, setPendingProductId] = useState<string | null>(null);
  const [pendingHighlightId, setPendingHighlightId] = useState<string | null>(null);
  const [pendingDuplicateId, setPendingDuplicateId] = useState<string | null>(null);
  const duplicatePending = useRef(false);
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
  const [editingPriceValue, setEditingPriceValue] = useState('');
  const [savingPriceId, setSavingPriceId] = useState<string | null>(null);
  const [savedPriceId, setSavedPriceId] = useState<string | null>(null);
  const [undoEntry, setUndoEntry] = useState<CatalogUndoEntry | null>(null);
  const [undoPending, setUndoPending] = useState(false);

  const productAvailabilityPending = useRef(false);
  const priceUpdatePending = useRef(false);
  const priceFocusRestore = useRef<string | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedPriceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [batchPriceMode, setBatchPriceMode] = useState<'percent' | 'delta' | 'fixed'>('percent');
  const [batchPriceAdjustment, setBatchPriceAdjustment] = useState('');
  const [batchCategoryId, setBatchCategoryId] = useState('');
  const [batchModifierGroupId, setBatchModifierGroupId] = useState('');
  const [showInlineCategoryCreate, setShowInlineCategoryCreate] = useState(false);
  const [inlineCategoryName, setInlineCategoryName] = useState('');
  const [inlineCategoryRoute, setInlineCategoryRoute] = useState<'COZINHA' | 'BAR' | 'NENHUM'>('COZINHA');
  const [pendingIncludeProductId, setPendingIncludeProductId] = useState<string | null>(null);
  const [includeError, setIncludeError] = useState<{ productId: string; menuId: string; message: string } | null>(null);
  const includePending = useRef(false);
  const pendingMenuZeroPriceIdRef = useRef<string | null>(null);
  const previousMenuIdRef = useRef<string | null>(selectedMenuId);

  const activeFilterCount = Number(statusFilter !== 'TODOS') + Number(mediaFilter !== 'TODAS') + Number(sortBy !== 'padrao');
  const hasDiagnosticFilters = statusFilter !== 'TODOS' || mediaFilter !== 'TODAS';
  const hasSearchOrDiagnostic = Boolean(search.trim()) || hasDiagnosticFilters;
  const hasFilters = hasSearchOrDiagnostic || categoryFilter !== 'TODAS';

  useEffect(() => () => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    if (savedPriceTimerRef.current) clearTimeout(savedPriceTimerRef.current);
  }, []);

  const dismissUndo = () => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoEntry(null);
  };

  const showUndo = (product: Product, previousActive: boolean, newActive: boolean) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoEntry({ product, previousActive, newActive, key: Date.now() });
    undoTimerRef.current = setTimeout(() => {
      undoTimerRef.current = null;
      setUndoEntry(null);
    }, UNDO_TIMEOUT_MS);
  };

  const handleUndoToggle = async () => {
    if (!undoEntry || undoPending || productAvailabilityPending.current) return;
    const target = undoEntry;
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    productAvailabilityPending.current = true;
    setUndoPending(true);
    setPendingProductId(target.product.id);
    try {
      const reverted = await onToggleProduct(target.product, target.previousActive);
      if (reverted === false) {
        showUndo(target.product, target.previousActive, target.newActive);
      } else {
        dismissUndo();
        requestAnimationFrame(() => {
          if (document.activeElement !== document.body) return;
          const item = Array.from(document.querySelectorAll<HTMLElement>('[data-product-id]'))
            .find((node) => node.dataset.productId === String(target.product.id));
          (item?.querySelector<HTMLElement>('[role="switch"]') ?? searchInput.current)?.focus({ preventScroll: true });
        });
      }
    } finally {
      productAvailabilityPending.current = false;
      setUndoPending(false);
      setPendingProductId(null);
    }
  };

  useLayoutEffect(() => {
    if (!actionsMenuOpen) return;
    const trigger = actionsTrigger.current;
    const panel = actionsPopover.current;
    if (!trigger || !panel) return;

    const position = () => {
      const viewport = window.visualViewport;
      const margin = 8;
      const gap = 6;
      const leftEdge = (viewport?.offsetLeft ?? 0) + margin;
      const rightEdge = leftEdge + (viewport?.width ?? window.innerWidth) - margin * 2;
      const topEdge = (viewport?.offsetTop ?? 0) + margin;
      const viewportBottom = topEdge + (viewport?.height ?? window.innerHeight) - margin * 2;
      const dock = document.querySelector('.cashier-mobile-bottom-bar');
      const dockTop = dock?.getBoundingClientRect().top;
      const bottomEdge = dock?.getClientRects().length && dockTop !== undefined
        ? Math.min(viewportBottom, dockTop - margin)
        : viewportBottom;
      const rect = trigger.getBoundingClientRect();
      if (rect.bottom <= topEdge || rect.top >= bottomEdge) {
        setActionsMenuOpen(false);
        return;
      }

      const width = Math.min(236, rightEdge - leftEdge);
      panel.style.width = `${width}px`;
      const naturalHeight = panel.scrollHeight + 2;
      const below = Math.max(0, bottomEdge - rect.bottom - gap);
      const above = Math.max(0, rect.top - gap - topEdge);
      const flip = below < naturalHeight && above > below;
      const height = Math.min(naturalHeight, flip ? above : below);
      Object.assign(panel.style, {
        left: `${Math.max(leftEdge, Math.min(rect.right - width, rightEdge - width))}px`,
        top: `${flip ? rect.top - gap - height : rect.bottom + gap}px`,
        maxHeight: `${height}px`,
      });
    };

    const closeOnOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !trigger.contains(event.target) && !panel.contains(event.target)) {
        setActionsMenuOpen(false);
      }
    };

    const palette = window.getComputedStyle(trigger);
    for (const token of [
      '--koma-surface-card', '--koma-surface-dialog', '--koma-surface-raised', '--koma-surface-input',
      '--koma-border-default', '--koma-border-strong', '--koma-text-primary',
      '--koma-text-muted', '--koma-focus-ring', '--kc-chrome-selected', '--kc-chrome-on-selected',
    ]) {
      const value = palette.getPropertyValue(token).trim();
      if (value) panel.style.setProperty(token, value);
    }
    position();
    panel.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(position) : null;
    resizeObserver?.observe(trigger);
    document.addEventListener('pointerdown', closeOnOutside, true);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      resizeObserver?.disconnect();
      document.removeEventListener('pointerdown', closeOnOutside, true);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
    };
  }, [actionsMenuOpen]);

  const clearFilters = () => {
    setSearch('');
    setCategoryFilter('TODAS');
    setStatusFilter('TODOS');
    setMediaFilter('TODAS');
    allCategoriesButton.current?.focus();
  };

  const closeActionsMenu = (returnFocus = false) => {
    if (returnFocus) actionsTrigger.current?.focus({ preventScroll: true });
    setActionsMenuOpen(false);
  };

  const handleActionsPopoverKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeActionsMenu(true);
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (current < 0) return;

    if (event.key === 'Tab' && (event.shiftKey ? current === 0 : current === items.length - 1)) {
      if (event.shiftKey) event.preventDefault();
      closeActionsMenu(true);
      return;
    }
    const next = event.key === 'ArrowDown' ? (current + 1) % items.length
      : event.key === 'ArrowUp' ? (current - 1 + items.length) % items.length
        : event.key === 'Home' ? 0
          : event.key === 'End' ? items.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    items[next]?.focus();
  };

  const runToolbarAction = (action: () => void) => {
    closeActionsMenu(true);
    action();
  };

  const handleViewModeChange = (next: ViewMode) => {
    setViewMode(next);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, next);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  };

  useEffect(() => {
    if (!focusCategoryId) return;
    setSearch('');
    setStatusFilter('TODOS');
    setMediaFilter('TODAS');
    setCategoryFilter(focusCategoryId);
    onFocusCategoryHandled?.();
  }, [focusCategoryId, onFocusCategoryHandled]);

  const categoryStats = useMemo(() => {
    const stats = new Map<string, { total: number; available: number; paused: number }>();
    categorias.forEach((category) => stats.set(String(category.id), { total: 0, available: 0, paused: 0 }));
    produtos.forEach((product) => {
      const categoryId = String(product.categoria_id || '');
      if (!categoryId) return;
      const current = stats.get(categoryId) ?? { total: 0, available: 0, paused: 0 };
      current.total += 1;
      if (product.ativo !== false) current.available += 1;
      else current.paused += 1;
      stats.set(categoryId, current);
    });
    return stats;
  }, [categorias, produtos]);

  const { populated: populatedCategories } = useMemo(
    () => partitionCategoriesByPopulation(categorias, categoryStats),
    [categorias, categoryStats],
  );

  const categoryScopedProducts = useMemo(() => {
    if (categoryFilter === 'TODAS') return produtos;
    return produtos.filter((product) => String(product.categoria_id) === categoryFilter);
  }, [categoryFilter, produtos]);

  const mediaStats = useMemo(() => {
    return categoryScopedProducts.reduce(
      (stats, product) => {
        const count = productMediaCount(product);
        if (count === 0) stats.missing += 1;
        else stats.withPhoto += 1;
        return stats;
      },
      { missing: 0, withPhoto: 0 },
    );
  }, [categoryScopedProducts]);

  const statusCounts = useMemo(() => {
    let active = 0;
    let paused = 0;
    let highlighted = 0;
    let discounted = 0;
    let zeroPrice = 0;
    for (const product of categoryScopedProducts) {
      if (product.ativo !== false) active += 1;
      else paused += 1;
      if (product.destaque === true) highlighted += 1;
      if (
        getEffectiveProductPrice(product.preco, product.preco_promocional).hasDiscount
        || Boolean(product.em_oferta && product.oferta_preco != null)
      ) {
        discounted += 1;
      }
      if (isProductMissingPrice(product)) zeroPrice += 1;
    }
    return {
      total: categoryScopedProducts.length,
      active,
      paused,
      highlighted,
      discounted,
      zeroPrice,
    };
  }, [categoryScopedProducts]);

  useEffect(() => {
    if (previousMenuIdRef.current !== selectedMenuId) {
      previousMenuIdRef.current = selectedMenuId;
      if (pendingMenuZeroPriceIdRef.current && pendingMenuZeroPriceIdRef.current === selectedMenuId) {
        pendingMenuZeroPriceIdRef.current = null;
      } else if (statusFilter === 'SEM_PRECO') {
        setStatusFilter('TODOS');
      }
    } else if (statusFilter === 'SEM_PRECO' && statusCounts.zeroPrice === 0 && !pendingMenuZeroPriceIdRef.current) {
      setStatusFilter('TODOS');
    }
  }, [selectedMenuId, statusFilter, statusCounts.zeroPrice]);

  const filteredProducts = useMemo(() => {
    const normalizedSearch = search.trim();
    const matches = categoryScopedProducts.filter((product) => {
      const categoryName = categorias.find(
        (category) => String(category.id) === String(product.categoria_id),
      )?.nome || product.categoria || '';
      const matchesSearch = !normalizedSearch
        || smartSearchMatch(product.nome, normalizedSearch)
        || smartSearchMatch(product.descricao || '', normalizedSearch)
        || smartSearchMatch(product.id, normalizedSearch)
        || smartSearchMatch(categoryName, normalizedSearch)
        || (product.familia_id != null
          && smartSearchMatch(familyLabels[product.familia_id] || '', normalizedSearch));
      const isAvailable = product.ativo !== false;
      const hasPromoPrice = getEffectiveProductPrice(product.preco, product.preco_promocional).hasDiscount
        || Boolean(product.em_oferta && product.oferta_preco != null);
      const matchesStatus = statusFilter === 'TODOS'
        || (statusFilter === 'ATIVOS' && isAvailable)
        || (statusFilter === 'PAUSADOS' && !isAvailable)
        || (statusFilter === 'DESTAQUES' && product.destaque === true)
        || (statusFilter === 'EM_PROMOCAO' && hasPromoPrice)
        || (statusFilter === 'SEM_PRECO' && isProductMissingPrice(product));
      const mediaCount = productMediaCount(product);
      const matchesMedia = mediaFilter === 'TODAS' || (mediaFilter === 'SEM_FOTO' && mediaCount === 0);
      return matchesSearch && matchesStatus && matchesMedia;
    });
    return sortCatalogProducts(matches, sortBy);
  }, [categorias, categoryScopedProducts, familyLabels, mediaFilter, search, sortBy, statusFilter]);

  // In normal editing mode, one family is one commercial item.
  // Selection/batch mode deliberately exposes real SKUs for individual operations.
  const familyMembers = useMemo(() => {
    const result = new Map<string, Product[]>();
    for (const product of produtos) {
      if (!product.familia_id) continue;
      const members = result.get(product.familia_id) || [];
      members.push(product);
      result.set(product.familia_id, members);
    }
    return result;
  }, [produtos]);

  const displayProducts = useMemo(() => {
    if (selectionMode) return filteredProducts;
    const familiesShown = new Set<string>();
    return filteredProducts.filter((product) => {
      if (!product.familia_id) return true;
      if (familiesShown.has(product.familia_id)) return false;
      familiesShown.add(product.familia_id);
      return true;
    });
  }, [filteredProducts, selectionMode]);

  const groupedDisplayProducts = useMemo(() => {
    if (viewMode !== 'list' || categoryFilter !== 'TODAS') return null;
    return groupProductsByCategory(displayProducts, categorias);
  }, [categorias, categoryFilter, displayProducts, viewMode]);

  const selectedCategory = categoryFilter === 'TODAS'
    ? null
    : categorias.find((category) => String(category.id) === categoryFilter) ?? null;
  const selectedCategoryStats = selectedCategory
    ? categoryStats.get(String(selectedCategory.id)) ?? { total: 0, available: 0, paused: 0 }
    : null;
  const selectedRoute = selectedCategory
    ? routeMeta[selectedCategory.destino_impressao || 'NENHUM'] ?? routeMeta.NENHUM
    : null;
  const SelectedRouteIcon = selectedRoute?.icon;

  const currentMenuName = useMemo(
    () => menus.find((menu) => menu.id === selectedMenuId)?.nome || null,
    [menus, selectedMenuId],
  );

  const getProductMenus = (product: Product): CardapioMenu[] => {
    if (menus.length <= 1) return [];
    return menus.filter((menu) => productIsInMenu(product, menu.id));
  };

  const otherMenusZeroPrice = useMemo(() => {
    if (menus.length <= 1 || !allProducts.length) return [];
    return menus
      .filter((menu) => menu.id !== selectedMenuId)
      .map((menu) => ({
        menu,
        count: allProducts.filter(
          (product) =>
            productIsInMenu(product, menu.id)
            && isProductMissingPrice(product),
        ).length,
      }))
      .filter((entry) => entry.count > 0);
  }, [allProducts, menus, selectedMenuId]);

  const outsideMenuMatches = useMemo(() => {
    const normalizedSearch = search.trim();
    if (!normalizedSearch || !selectedMenuId || !menus.some((menu) => menu.id === selectedMenuId)) return [];
    return allProducts
      .filter((product) => {
        if (productIsInMenu(product, selectedMenuId)) return false;
        const categoryName = categorias.find(
          (category) => String(category.id) === String(product.categoria_id),
        )?.nome || product.categoria || '';
        return smartSearchMatch(product.nome, normalizedSearch)
          || smartSearchMatch(product.descricao || '', normalizedSearch)
          || smartSearchMatch(product.id, normalizedSearch)
          || smartSearchMatch(categoryName, normalizedSearch)
          || (product.familia_id != null
            && smartSearchMatch(familyLabels[product.familia_id] || '', normalizedSearch));
      })
      .map((product) => ({
        product,
        productMenus: menus.filter((menu) => productIsInMenu(product, menu.id)),
      }));
  }, [allProducts, categorias, familyLabels, menus, search, selectedMenuId]);

  const externalResultsTitle = outsideMenuMatches.some((match) => match.productMenus.length === 0)
    ? 'Encontrado fora deste cardápio'
    : 'Encontrado em outros cardápios';
  const canSearchOtherProducts = Boolean(currentMenuName && allProducts.length > 0);
  const visibleIds = filteredProducts.map((product) => product.id);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedProductIds.has(id));
  const selectedCount = selectedProductIds.size;
  const mediaCoverage = produtos.length > 0
    ? Math.round((produtos.filter((p) => productMediaCount(p) > 0).length / produtos.length) * 100)
    : 100;

  const parsedBatchPriceAdjustment = Number(batchPriceAdjustment.replace(',', '.'));
  const batchPriceAdjustmentValid = batchPriceAdjustment.trim() !== ''
    && Number.isFinite(parsedBatchPriceAdjustment)
    && (
      batchPriceMode === 'percent'
        ? parsedBatchPriceAdjustment >= -90 && parsedBatchPriceAdjustment <= 500
        : batchPriceMode === 'fixed'
          ? parsedBatchPriceAdjustment >= 0 && parsedBatchPriceAdjustment <= 100_000
          : parsedBatchPriceAdjustment >= -10_000 && parsedBatchPriceAdjustment <= 10_000
    );

  useEffect(() => {
    const validProductIds = new Set(produtos.map((product) => String(product.id)));
    setSelectedProductIds((current) => {
      const next = new Set(Array.from(current).filter((id) => validProductIds.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [produtos]);

  const clearSelection = () => {
    setSelectedProductIds(new Set());
    setBatchPriceAdjustment('');
    setBatchCategoryId('');
    setBatchModifierGroupId('');
    setShowInlineCategoryCreate(false);
    setInlineCategoryName('');
  };

  const leaveSelectionMode = () => {
    clearSelection();
    setSelectionMode(false);
  };

  const toggleProductSelection = (productId: string) => {
    setSelectedProductIds((current) => {
      const next = new Set(current);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  };

  const toggleAllVisible = () => {
    setSelectedProductIds((current) => {
      const next = new Set(current);
      if (allVisibleSelected) visibleIds.forEach((id) => next.delete(id));
      else visibleIds.forEach((id) => next.add(id));
      return next;
    });
  };

  const applyBatchAvailability = async (available: boolean) => {
    if (!selectedCount || pendingBatchAction) return;
    setPendingBatchAction(true);
    try {
      await onSetCategoryAvailability(Array.from(selectedProductIds), available);
      leaveSelectionMode();
    } finally {
      setPendingBatchAction(false);
    }
  };

  const applyBatchEdit = async (update: BatchEditPayload) => {
    if (!selectedCount || pendingBatchAction) return;
    setPendingBatchAction(true);
    try {
      const updated = await onBatchEdit(Array.from(selectedProductIds), update);
      if (updated) leaveSelectionMode();
    } finally {
      setPendingBatchAction(false);
    }
  };

  const applyQuickCreateAndMove = async () => {
    const cleanName = inlineCategoryName.trim();
    if (!cleanName || !onQuickCreateCategory || !selectedCount || pendingBatchAction) return;
    setPendingBatchAction(true);
    try {
      const created = await onQuickCreateCategory(cleanName, inlineCategoryRoute);
      if (!created) return;
      const updated = await onBatchEdit(Array.from(selectedProductIds), { categoria_id: created.id });
      if (updated) leaveSelectionMode();
    } finally {
      setPendingBatchAction(false);
    }
  };

  const applyCategoryAvailability = async (available: boolean) => {
    if (!selectedCategory || pendingCategoryAction) return;
    setPendingCategoryAction(true);
    try {
      const productIds = produtos
        .filter((product) => String(product.categoria_id) === String(selectedCategory.id))
        .map((product) => product.id);
      await onSetCategoryAvailability(productIds, available);
    } finally {
      setPendingCategoryAction(false);
    }
  };

  const handleProductAvailability = async (product: Product) => {
    if (productAvailabilityPending.current) return;
    const previousActive = product.ativo !== false;
    const nextActive = !previousActive;
    productAvailabilityPending.current = true;
    setPendingProductId(product.id);
    try {
      const result = await onToggleProduct(product, nextActive);
      if (result !== false) {
        showUndo(product, previousActive, nextActive);
      }
    } finally {
      productAvailabilityPending.current = false;
      setPendingProductId(null);
    }
  };

  const handleProductHighlight = async (product: Product) => {
    if (!onToggleHighlight || pendingHighlightId) return;
    setPendingHighlightId(product.id);
    try {
      await onToggleHighlight(product, product.destaque !== true);
    } finally {
      setPendingHighlightId(null);
    }
  };

  const startInlinePriceEdit = (product: Product) => {
    if (!onQuickPriceUpdate || selectionMode || priceUpdatePending.current) return;
    setEditingPriceId(product.id);
    const numeric = Number(product.preco || 0);
    setEditingPriceValue(numeric > 0 ? numeric.toFixed(2).replace('.', ',') : '');
  };

  const cancelInlinePriceEdit = (productId?: string, restoreFocus = true) => {
    if (productId && restoreFocus) priceFocusRestore.current = productId;
    setEditingPriceId(null);
    setEditingPriceValue('');
  };

  const commitInlinePriceEdit = async (product: Product) => {
    if (!onQuickPriceUpdate || priceUpdatePending.current) return;
    const parsed = parsePriceInput(editingPriceValue);
    if (parsed === null) return;
    if (Math.abs(parsed - Number(product.preco || 0)) < 0.001) {
      cancelInlinePriceEdit(product.id);
      return;
    }
    priceUpdatePending.current = true;
    setSavingPriceId(product.id);
    try {
      const saved = await onQuickPriceUpdate(product, parsed);
      const active = document.activeElement;
      const inPriceForm = active === document.body || Boolean(active?.closest('.koma-catalog-price-form'));
      if (saved) {
        cancelInlinePriceEdit(product.id, inPriceForm);
        if (savedPriceTimerRef.current) clearTimeout(savedPriceTimerRef.current);
        setSavedPriceId(product.id);
        savedPriceTimerRef.current = setTimeout(() => {
          savedPriceTimerRef.current = null;
          setSavedPriceId((current) => (current === product.id ? null : current));
        }, 1600);
      } else if (inPriceForm) {
        priceFocusRestore.current = product.id;
      }
    } finally {
      priceUpdatePending.current = false;
      setSavingPriceId(null);
    }
  };

  const renderFormattedPrice = (value: number, tone: 'default' | 'promo' = 'default') => {
    const parts = splitBRLPrice(value);
    return (
      <span
        className={clsx(
          'koma-catalog-price-value inline-flex items-baseline tabular-nums',
          tone === 'promo' && 'koma-catalog-price-value--promo',
        )}
      >
        <span className="text-xs font-medium opacity-75 mr-0.5">{parts.currency}</span>
        <span className="text-base font-semibold tracking-tight">{parts.integer}</span>
        <span className="text-xs font-medium opacity-75">{parts.decimals}</span>
      </span>
    );
  };

  const renderInlinePrice = (product: Product) => {
    const priceInfo = getEffectiveProductPrice(product.preco, product.preco_promocional);
    const isEditing = editingPriceId === product.id;
    const isSaving = savingPriceId === product.id;
    const justSaved = savedPriceId === product.id;
    const parsedDraft = parsePriceInput(editingPriceValue);

    if (isEditing && onQuickPriceUpdate) {
      return (
        <div className="koma-catalog-price-form flex items-center gap-1.5" aria-busy={isSaving}>
          <div className="relative w-28 min-w-0">
            <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-koma-muted">
              R$
            </span>
            <input
              type="text"
              inputMode="decimal"
              autoFocus
              ref={(input) => {
                if (input && !isSaving && priceFocusRestore.current === product.id) {
                  priceFocusRestore.current = null;
                  input.focus({ preventScroll: true });
                }
              }}
              value={editingPriceValue}
              disabled={isSaving}
              aria-label={`Novo preço de ${product.nome}`}
              onChange={(event) => setEditingPriceValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void commitInlinePriceEdit(product);
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  if (!priceUpdatePending.current) cancelInlinePriceEdit(product.id);
                }
              }}
              className="min-h-11 w-full rounded-xl border border-koma-border-strong bg-koma-input pl-8 pr-2 text-sm font-bold text-koma-foreground tabular-nums outline-none"
            />
          </div>
          <button
            type="button"
            disabled={isSaving || parsedDraft === null}
            onClick={() => void commitInlinePriceEdit(product)}
            aria-label={`Salvar preço de ${product.nome}`}
            className="grid min-h-11 min-w-11 shrink-0 place-items-center rounded-xl transition disabled:opacity-40"
            style={{
              background: 'var(--koma-action-bg)',
              color: 'var(--koma-action-text)',
            }}
          >
            <Check size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => cancelInlinePriceEdit(product.id)}
            aria-label="Cancelar edição de preço"
            className="grid h-[44px] w-[44px] shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-raised text-koma-secondary transition hover:text-koma-foreground disabled:opacity-40"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      );
    }

    const isMissingPrice = !product.somente_promocao && Number(product.preco || 0) <= 0;
    const priceContent = isMissingPrice ? (
      <span
        className="inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 text-xs font-semibold"
        style={{
          background: 'var(--koma-warning-bg)',
          borderColor: 'var(--koma-warning-border)',
          color: 'var(--koma-warning-text)',
        }}
      >
        <AlertCircle size={13} aria-hidden="true" />
        <span>Sem preço</span>
      </span>
    ) : priceInfo.hasDiscount && priceInfo.originalPrice != null ? (
      <span className="koma-catalog-price-discount flex flex-wrap items-baseline gap-1.5 tabular-nums">
        <span className="text-xs text-koma-muted line-through">
          {formatBRL(priceInfo.originalPrice)}
        </span>
        {renderFormattedPrice(priceInfo.effectivePrice, 'promo')}
      </span>
    ) : (
      renderFormattedPrice(priceInfo.effectivePrice)
    );

    if (!onQuickPriceUpdate || selectionMode) {
      return <div className="inline-flex min-h-11 items-center">{priceContent}</div>;
    }

    return (
      <button
        type="button"
        onClick={() => startInlinePriceEdit(product)}
        ref={(button) => {
          if (button && priceFocusRestore.current === product.id) {
            priceFocusRestore.current = null;
            button.focus({ preventScroll: true });
          }
        }}
        data-price-saved={justSaved ? 'true' : undefined}
        title={isMissingPrice ? 'Definir preço rapidamente' : 'Clique para editar o preço rapidamente'}
        aria-label={isMissingPrice ? `Definir preço de ${product.nome}` : `Editar preço de ${product.nome}: ${formatBRL(priceInfo.effectivePrice)}`}
        className="koma-catalog-price group inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-transparent px-2 text-left transition hover:border-koma-border hover:bg-koma-raised"
      >
        {priceContent}
        {justSaved ? (
          <Check size={14} className="shrink-0" style={{ color: 'var(--koma-success-text)' }} aria-hidden="true" />
        ) : isMissingPrice ? (
          <span className="koma-catalog-define-price text-xs font-semibold text-koma-secondary underline underline-offset-2">
            Definir
          </span>
        ) : (
          <Pencil size={13} className="shrink-0 text-koma-muted opacity-50 transition group-hover:opacity-100" aria-hidden="true" />
        )}
      </button>
    );
  };

  const renderAvailabilitySwitch = (product: Product) => {
    const isAvailable = product.ativo !== false;
    const isBusy = Boolean(pendingProductId) || pendingBatchAction || pendingCategoryAction;
    return (
      <button
        type="button"
        role="switch"
        aria-checked={isAvailable}
        aria-busy={pendingProductId === product.id || undefined}
        aria-label={`Disponibilidade de ${product.nome}`}
        title={isAvailable ? 'Pausar venda' : 'Voltar a vender'}
        aria-disabled={isBusy || undefined}
        data-state={isAvailable ? 'selling' : 'paused'}
        onClick={() => { if (!isBusy) void handleProductAvailability(product); }}
        className="koma-catalog-availability inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl px-3 text-xs font-semibold transition"
      >
        {isAvailable ? (
          <span className="koma-catalog-availability__dot" aria-hidden="true" />
        ) : (
          <PauseCircle size={14} className="shrink-0" aria-hidden="true" />
        )}
        <span>
          {pendingProductId === product.id ? 'Salvando…' : isAvailable ? 'Vendendo' : 'Pausado'}
        </span>
      </button>
    );
  };

  const handleDuplicateProduct = async (product: Product) => {
    if (duplicatePending.current) return;
    duplicatePending.current = true;
    setPendingDuplicateId(product.id);
    try {
      await onDuplicateProduct(product);
    } finally {
      duplicatePending.current = false;
      setPendingDuplicateId(null);
    }
  };

  const renderProductActions = (product: Product, direct = false) => {
    const isOpen = openProductActionsId === product.id;
    const productActionsId = `${productActionsPrefix}-${product.id}`;
    const actionClass = 'inline-flex min-h-[44px] items-center gap-2 rounded-lg px-2 text-left text-xs font-semibold transition hover:bg-koma-raised';
    const closeActions = () => setOpenProductActionsId(null);
    const runAction = (button: HTMLButtonElement, action: () => void) => {
      button.closest<HTMLElement>('[data-catalog-product-actions]')?.querySelector('button')?.focus({ preventScroll: true });
      closeActions();
      action();
    };
    return (
      <div
        className="relative shrink-0"
        data-catalog-product-actions=""
        onBlur={(event) => {
          if (isOpen && !event.currentTarget.contains(event.relatedTarget)) closeActions();
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !isOpen) return;
          event.stopPropagation();
          closeActions();
          event.currentTarget.querySelector('button')?.focus();
        }}
      >
        <button
          type="button"
          aria-label={`Ações de ${product.nome}`}
          aria-expanded={isOpen}
          aria-controls={productActionsId}
          onClick={() => setOpenProductActionsId(isOpen ? null : product.id)}
          className="koma-catalog-button koma-catalog-more grid h-11 w-11 place-items-center text-koma-secondary"
        >
          <Ellipsis size={18} aria-hidden="true" />
        </button>
        <div
          id={productActionsId}
          role="group"
          aria-label={`Atalhos de ${product.nome}`}
          hidden={!isOpen}
          className={clsx('absolute right-0 top-full z-20 mt-1 w-44 rounded-xl border border-koma-border-strong bg-koma-panel p-1 shadow-lg', isOpen && 'grid')}
        >
          {!direct && onToggleHighlight && (
            <button
              type="button"
              aria-label={product.destaque ? `Remover destaque de ${product.nome}` : `Destacar ${product.nome}`}
              disabled={pendingHighlightId === product.id}
              onClick={(event) => runAction(event.currentTarget, () => { void handleProductHighlight(product); })}
              className={`${actionClass} text-koma-foreground`}
            >
              <Star size={15} aria-hidden="true" /> {product.destaque ? 'Tirar destaque' : 'Destacar'}
            </button>
          )}
          {!direct && <button
            type="button"
            aria-label={`Duplicar ${product.nome}`}
            disabled={pendingDuplicateId !== null}
            onClick={(event) => runAction(event.currentTarget, () => { void handleDuplicateProduct(product); })}
            className={`${actionClass} text-koma-foreground`}
          >
            <Copy size={15} aria-hidden="true" /> Duplicar
          </button>}
          <button
            type="button"
            aria-label={`Excluir ${product.nome}`}
            onClick={(event) => runAction(event.currentTarget, () => { void onRemoveProduct(product); })}
            className={actionClass}
            style={{ color: 'var(--koma-danger-text)' }}
          >
            <Trash2 size={15} aria-hidden="true" /> Excluir
          </button>
        </div>
      </div>
    );
  };

  const renderQuickActions = (product: Product) => (
    <>
      {onToggleHighlight && (
        <button
          type="button"
          aria-label={product.destaque ? `Remover destaque de ${product.nome}` : `Destacar ${product.nome}`}
          title={product.destaque ? 'Tirar destaque' : 'Destacar'}
          aria-pressed={product.destaque === true}
          disabled={pendingHighlightId === product.id}
          onClick={() => void handleProductHighlight(product)}
          className="koma-catalog-button koma-product-quick-action border border-koma-border bg-koma-panel text-koma-secondary hover:text-koma-foreground"
        >
          <Star size={15} fill={product.destaque ? 'currentColor' : 'none'} aria-hidden="true" />
        </button>
      )}
      <button
        type="button"
        aria-label={`Duplicar ${product.nome}`}
        title="Duplicar produto"
        disabled={pendingDuplicateId !== null}
        aria-busy={pendingDuplicateId === product.id || undefined}
        onClick={() => { void handleDuplicateProduct(product); }}
        className="koma-catalog-button koma-product-quick-action border border-koma-border bg-koma-panel text-koma-secondary hover:text-koma-foreground"
      >
        <Copy size={15} aria-hidden="true" />
      </button>
    </>
  );

  // Max 1 compact metadata line, strictly for real exceptions (never repeat current menu name).
  const renderProductMetaLine = (product: Product) => {
    const badgeLabel = getProductBadgeLabel(product.selo);
    const priceInfo = getEffectiveProductPrice(product.preco, product.preco_promocional);
    const hasActiveOffer = Boolean(product.em_oferta && product.oferta_preco != null);
    const offerDateLabel = (() => {
      if (!hasActiveOffer || !product.oferta_fim_em) return null;
      const parsed = Date.parse(product.oferta_fim_em);
      if (!Number.isFinite(parsed) || parsed <= Date.now()) return null;
      return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' }).format(new Date(parsed));
    })();
    const productMenus = getProductMenus(product);
    const isShared = productMenus.length > 1;

    if (!isShared && !product.somente_promocao && !product.destaque && !badgeLabel && !priceInfo.hasDiscount && !hasActiveOffer) {
      return null;
    }

    const tags: Array<{ key: string; label: string; icon?: typeof Star; promo?: boolean; title?: string }> = [];
    if (hasActiveOffer && product.oferta_preco != null) tags.push({ key: 'offer', label: `Em oferta · ${formatBRL(Number(product.oferta_preco))}${offerDateLabel ? ` até ${offerDateLabel}` : ''}`, promo: true });
    else if (priceInfo.hasDiscount && priceInfo.discountPercent != null) tags.push({ key: 'discount', label: `-${priceInfo.discountPercent}%`, promo: true });
    if (product.somente_promocao) tags.push({ key: 'promotion-only', label: 'Só em promoções' });
    if (isShared) tags.push({ key: 'shared', label: `Compartilhado: ${productMenus.map((menu) => menu.nome).join(', ')}`, icon: Layers, title: `Item compartilhado em ${productMenus.map((menu) => menu.nome).join(', ')}` });
    if (product.destaque) tags.push({ key: 'featured', label: 'Destaque', icon: Star });
    if (badgeLabel) tags.push({ key: 'badge', label: badgeLabel, icon: Tag });
    const visibleTags = tags.length > 3 ? tags.slice(0, 2) : tags;
    const hiddenTags = tags.slice(visibleTags.length);
    return (
      <div className="koma-catalog-item-tags">
        {visibleTags.map(({ key, label, icon: Icon, promo, title }) => (
          <span key={key} title={title} className={clsx('koma-catalog-exception-tag', promo && 'koma-catalog-exception-tag--promo', 'min-w-0')}>
            {Icon && <Icon size={11} aria-hidden="true" className="shrink-0" />}
            <span className="truncate">{label}</span>
          </span>
        ))}
        {hiddenTags.length > 0 && (
          <span className="koma-catalog-exception-tag" title={hiddenTags.map((tag) => tag.title ?? tag.label).join(' · ')} aria-label={hiddenTags.map((tag) => tag.title ?? tag.label).join(' · ')}>+{hiddenTags.length}</span>
        )}
      </div>
    );
  };

  const renderFamilyItem = (product: Product, members: Product[]) => {
    const familyId = product.familia_id!;
    const availableMembers = members.filter((item) => item.ativo !== false);
    const basePrices = (availableMembers.length ? availableMembers : members)
      .map((item) => Number(item.preco));
    const lowestPrice = Math.min(...basePrices);
    const highestPrice = Math.max(...basePrices);
    const familyName = familyLabels[familyId] || 'Produto com variações';
    const allPaused = availableMembers.length === 0;

    return (
      <article
        key={`family-${familyId}`}
        data-family-id={familyId}
        data-paused={allPaused ? 'true' : undefined}
        className="koma-catalog-product-card koma-catalog-item koma-catalog-family-card koma-catalog-interactive-card relative flex min-w-0 flex-col gap-2.5 border border-koma-border"
      >
        <div className="koma-catalog-item-head flex min-w-0 items-start gap-3">
          <CatalogProductThumbnail
            src={product.imagem}
            name={familyName}
            size={viewMode === 'list' ? 'list' : 'grid'}
            paused={allPaused}
          />
          <div className="min-w-0 flex-1">
            <h3
              className="koma-catalog-item-title text-koma-foreground"
              style={{ fontFamily: 'var(--koma-font-display)' }}
            >
              {familyName}
            </h3>
            <p className="koma-catalog-item-meta mt-0.5 tabular-nums">
              {members.length} {members.length === 1 ? 'variação' : 'variações'} · {availableMembers.length} ativos
            </p>
          </div>
        </div>

        <div className="koma-catalog-family-variants">
          {members.map((item) => (
            <div key={item.id} className="koma-catalog-family-variant flex items-start justify-between gap-3 text-xs">
              <span
                className={clsx(
                  'min-w-0 [overflow-wrap:anywhere]',
                  item.ativo === false ? 'text-koma-muted' : 'text-koma-secondary',
                )}
              >
                {item.variacao_rotulo || item.nome}
                {item.ativo === false && <span className="koma-catalog-variant-paused"> · Pausado</span>}
              </span>
              <span className="shrink-0 font-semibold text-koma-foreground tabular-nums">
                {formatBRL(Number(item.preco))}
              </span>
            </div>
          ))}
        </div>

        <div className="koma-catalog-item-footer mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-koma-border-subtle pt-2.5">
          <span className="text-sm font-semibold text-koma-foreground tabular-nums">
            {highestPrice > lowestPrice ? 'A partir de ' : ''}
            {formatBRL(lowestPrice)}
          </span>
          <button
            type="button"
            onClick={(event) => {
              event.currentTarget.focus({ preventScroll: true });
              onEditProduct(product);
            }}
            aria-label={`Editar variações de ${familyName}`}
            className="koma-catalog-open inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-panel"
          >
            <Edit3 size={14} aria-hidden="true" /> Editar variações
          </button>
        </div>
      </article>
    );
  };

  const renderProductElement = (product: Product) => {
    const members = !selectionMode && product.familia_id
      ? familyMembers.get(product.familia_id) || []
      : [];

    if (members.length > 0 && product.familia_id) {
      return renderFamilyItem(product, members);
    }

    const isSelected = selectedProductIds.has(product.id);
    const categoryName = categorias.find(
      (category) => String(category.id) === String(product.categoria_id),
    )?.nome || product.categoria;

    if (viewMode === 'list') {
      return (
        <CatalogProductRow
          key={product.id}
          product={product}
          selectionMode={selectionMode}
          isSelected={isSelected}
          onToggleSelect={toggleProductSelection}
          onEdit={(item) => onEditProduct(item)}
          metaLine={renderProductMetaLine(product)}
          priceControl={renderInlinePrice(product)}
          availabilitySwitch={renderAvailabilitySwitch(product)}
          overflowActions={renderProductActions(product)}
        />
      );
    }

    return (
      <CatalogProductCard
        key={product.id}
        product={product}
        categoryLabel={categoryFilter === 'TODAS' ? categoryName : null}
        selectionMode={selectionMode}
        isSelected={isSelected}
        onToggleSelect={toggleProductSelection}
        onEdit={(item) => onEditProduct(item)}
        metaLine={renderProductMetaLine(product)}
        priceControl={renderInlinePrice(product)}
        availabilitySwitch={renderAvailabilitySwitch(product)}
        quickActions={renderQuickActions(product)}
        overflowActions={renderProductActions(product, true)}
      />
    );
  };

  const renderCategoryChip = (category: CatalogCategory) => {
    const stats = categoryStats.get(String(category.id)) ?? { total: 0, available: 0, paused: 0 };
    const active = categoryFilter === String(category.id);
    const pausedLabel = `${stats.paused} pausado${stats.paused === 1 ? '' : 's'}`;
    return (
      <button
        key={category.id}
        type="button"
        onClick={() => setCategoryFilter(String(category.id))}
        aria-pressed={active}
        aria-label={`${category.nome}: ${stats.total} ${stats.total === 1 ? 'item' : 'itens'}${stats.paused > 0 ? `, ${pausedLabel}` : ''}`}
        title={category.nome}
        data-empty={stats.total === 0 ? 'true' : undefined}
        className="koma-catalog-button koma-catalog-category"
      >
        <span className="min-w-0 max-w-40 truncate lg:max-w-56">{category.nome}</span>
        {stats.paused > 0 && (
          <span title={pausedLabel} className="koma-catalog-category-paused flex shrink-0" aria-hidden="true">
            <PauseCircle size={13} />
          </span>
        )}
        <span className="koma-catalog-category-count">{stats.total}</span>
      </button>
    );
  };

  if (!catalogReady && produtos.length === 0) {
    return (
      <div className="grid min-h-64 place-items-center rounded-2xl border border-koma-border bg-koma-panel text-xs font-bold uppercase tracking-widest text-koma-muted">
        Carregando catálogo...
      </div>
    );
  }

  const isEmptyCategoryOnly = Boolean(
    selectedCategory
    && selectedCategoryStats?.total === 0
    && !hasSearchOrDiagnostic,
  );

  const selectedEmptyCategory = selectedCategory && (selectedCategoryStats?.total ?? 0) === 0
    ? selectedCategory
    : null;

  return (
    <div className="cardapio-products-mobile grid grid-cols-1">
      <div className="min-w-0 space-y-2.5 sm:space-y-3">
        <section
          aria-label="Ferramentas de produtos"
          className="cardapio-products-toolbar min-w-0 space-y-2"
          onBlur={(event) => {
            if (
              actionsMenuOpen && event.relatedTarget &&
              !event.currentTarget.contains(event.relatedTarget) &&
              !actionsPopover.current?.contains(event.relatedTarget)
            ) {
              closeActionsMenu();
            }
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || !actionsMenuOpen) return;
            event.stopPropagation();
            closeActionsMenu(true);
          }}
        >
          {/* Primary bar: permanent visible search + primary CTA + separated view/sort/category controls */}
          <div className="koma-catalog-primary-bar">
          {/* Smart category bar: populated first, empty collapsed into a single toggle chip */}
          {categorias.length > 0 && (
            <aside className="cardapio-products-categories flex min-w-0 items-center gap-1.5">
              <div
                className="koma-catalog-category-strip flex min-w-0 items-center overflow-x-auto"
                role="group"
                aria-label="Categorias do cardápio"
              >
                <button
                  type="button"
                  ref={allCategoriesButton}
                  onClick={() => setCategoryFilter('TODAS')}
                  aria-pressed={categoryFilter === 'TODAS'}
                  aria-label={`Todos os produtos: ${produtos.length} ${produtos.length === 1 ? 'item' : 'itens'}`}
                  className="koma-catalog-button koma-catalog-category"
                >
                  <span>Todos</span>
                  <span className="koma-catalog-category-count">{produtos.length}</span>
                </button>

                {populatedCategories.map(renderCategoryChip)}

                {/* Keep an explicitly selected new category; all other empty categories belong to the other cardápios/preparo. */}
                {selectedEmptyCategory && renderCategoryChip(selectedEmptyCategory)}

              </div>
            </aside>
          )}


            <div className="koma-catalog-toolbar-tools flex min-w-0 flex-wrap items-center justify-end gap-1.5">
              <button
                type="button"
                onClick={onCreateProduct}
                aria-label="Novo produto"
                className="cardapio-products-create koma-catalog-button koma-catalog-primary inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 px-3 text-sm font-bold"
              >
                <Plus size={16} className="shrink-0" aria-hidden="true" />
                <span>Novo produto</span>
              </button>

              {previewUrl && (
                <a
                  href={previewUrl}
                  target="_blank"
                  rel="noreferrer"
                  title="Ver cardápio (nova aba)"
                  className="koma-catalog-button koma-catalog-quiet cardapio-products-preview inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 border border-koma-border bg-koma-card px-2.5 text-xs font-semibold text-koma-secondary hover:text-koma-foreground"
                >
                  <Eye size={16} aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">Ver cardápio</span>
                </a>
              )}

              <button
                type="button"
                ref={filtersTrigger}
                aria-expanded={filtersOpen}
                aria-controls={filtersId}
                aria-label={activeFilterCount ? `Filtros (${activeFilterCount} ativos)` : 'Filtros'}
                onClick={() => { setFiltersOpen((open) => !open); closeActionsMenu(); }}
                className="koma-catalog-button koma-catalog-filter-trigger inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 border border-koma-border bg-koma-card px-2.5 text-xs font-semibold text-koma-secondary"
              >
                <SlidersHorizontal size={16} aria-hidden="true" />
                <span>Filtros</span>
                {activeFilterCount > 0 && <span title="Filtros ativos" className="tabular-nums">{activeFilterCount}</span>}
              </button>

              <button
                type="button"
                ref={actionsTrigger}
                aria-label="Mais ações"
                title="Mais ações"
                aria-controls={actionsId}
                aria-expanded={actionsMenuOpen}
                onClick={() => { setActionsMenuOpen((open) => !open); setFiltersOpen(false); }}
                className="koma-catalog-button koma-catalog-more grid min-h-[44px] min-w-[44px] place-items-center border border-koma-border bg-koma-card text-koma-secondary"
              >
                <Ellipsis size={19} aria-hidden="true" />
              </button>




            </div>
            <div className="koma-catalog-search-wrap" role="search" aria-label="Pesquisa de produtos do catálogo">
              <div className="koma-catalog-search-field">
                <Search size={17} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={searchInput}
                  type="search"
                  autoComplete="off"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Buscar produto"
                  aria-label="Buscar produtos"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      searchInput.current?.focus({ preventScroll: true });
                    }}
                    aria-label="Limpar busca"
                    className="koma-catalog-button absolute inset-y-0 right-0 inline-flex w-[44px] items-center justify-center"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                )}
              </div>
              {(hasFilters || produtos.length > 0) && (
                <span className="sr-only" aria-live="polite">
                  {hasFilters
                    ? `Mostrando ${filteredProducts.length} de ${produtos.length}`
                    : `${produtos.length} ${produtos.length === 1 ? 'item' : 'itens'}`}
                </span>
              )}
            </div>

          </div>

          {/* On-demand diagnostic filters: collapsed at rest, controls remain in one panel. */}
          <div
            id={filtersId}
            hidden={!filtersOpen}
            role="group"
            aria-label="Filtros do catálogo"
            onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setFiltersOpen(false); filtersTrigger.current?.focus(); } }}
            className="koma-catalog-diagnostic-strip koma-catalog-filters-inline"
          >
            <div role="group" aria-label="Filtrar por disponibilidade" className="koma-catalog-diagnostic-group">
              <button
                type="button"
                onClick={() => { setStatusFilter('TODOS'); setMediaFilter('TODAS'); }}
                aria-pressed={statusFilter === 'TODOS' && mediaFilter === 'TODAS'}
                className="koma-catalog-button koma-catalog-diag-chip"
              >
                <span>Todos</span>
                <span className="koma-catalog-diag-chip__count tabular-nums">{statusCounts.total}</span>
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter(statusFilter === 'ATIVOS' ? 'TODOS' : 'ATIVOS')}
                aria-pressed={statusFilter === 'ATIVOS'}
                className="koma-catalog-button koma-catalog-diag-chip"
              >
                <span className="koma-catalog-scope-dot koma-catalog-scope-dot--live" aria-hidden="true" />
                <span>Vendendo</span>
                <span className="koma-catalog-diag-chip__count tabular-nums">{statusCounts.active}</span>
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter(statusFilter === 'PAUSADOS' ? 'TODOS' : 'PAUSADOS')}
                aria-pressed={statusFilter === 'PAUSADOS'}
                className="koma-catalog-button koma-catalog-diag-chip"
              >
                <PauseCircle size={13} aria-hidden="true" className="shrink-0 opacity-75" />
                <span>Pausados</span>
                <span className="koma-catalog-diag-chip__count tabular-nums">{statusCounts.paused}</span>
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter(statusFilter === 'EM_PROMOCAO' ? 'TODOS' : 'EM_PROMOCAO')}
                aria-pressed={statusFilter === 'EM_PROMOCAO'}
                className="koma-catalog-button koma-catalog-diag-chip"
              >
                <Tag size={13} aria-hidden="true" className="shrink-0 opacity-75" />
                <span>Em promoção</span>
                <span className="koma-catalog-diag-chip__count tabular-nums">{statusCounts.discounted}</span>
              </button>
              {statusCounts.highlighted > 0 && (
                <button
                  type="button"
                  onClick={() => setStatusFilter(statusFilter === 'DESTAQUES' ? 'TODOS' : 'DESTAQUES')}
                  aria-pressed={statusFilter === 'DESTAQUES'}
                  className="koma-catalog-button koma-catalog-diag-chip"
                >
                  <Star size={13} aria-hidden="true" className="shrink-0 opacity-75" />
                  <span>Destaques</span>
                  <span className="koma-catalog-diag-chip__count tabular-nums">{statusCounts.highlighted}</span>
                </button>
              )}
            </div>

            <div role="group" aria-label="Filtrar por fotos do produto" className="koma-catalog-diagnostic-group">
              <button
                type="button"
                onClick={() => setMediaFilter(mediaFilter === 'SEM_FOTO' ? 'TODAS' : 'SEM_FOTO')}
                aria-pressed={mediaFilter === 'SEM_FOTO'}
                title={`${mediaCoverage}% dos produtos têm foto`}
                className="koma-catalog-button koma-catalog-diag-chip"
              >
                <ImageOff size={13} aria-hidden="true" className="shrink-0 opacity-75" />
                <span>{'Sem foto'}</span>
                <span className="koma-catalog-diag-chip__count tabular-nums">{mediaStats.missing}</span>
              </button>
            </div>

            {(statusCounts.zeroPrice > 0 || otherMenusZeroPrice.length > 0) && (
              <div role="group" aria-label="Revisar preços" className="koma-catalog-diagnostic-group">
                {statusCounts.zeroPrice > 0 && (
                  <button
                    type="button"
                    onClick={() => setStatusFilter(statusFilter === 'SEM_PRECO' ? 'TODOS' : 'SEM_PRECO')}
                    aria-pressed={statusFilter === 'SEM_PRECO'}
                    className="koma-catalog-button koma-catalog-diag-chip koma-catalog-diag-chip--warning tabular-nums"
                  >
                    <AlertCircle size={13} className="shrink-0" aria-hidden="true" />
                    <span>
                      {statusCounts.zeroPrice} sem preço{currentMenuName ? ` em ${currentMenuName}` : ''}
                    </span>
                  </button>
                )}
                {otherMenusZeroPrice.map(({ menu, count }) => (
                  <button
                    key={menu.id}
                    type="button"
                    onClick={() => {
                      pendingMenuZeroPriceIdRef.current = menu.id;
                      setSearch('');
                      setCategoryFilter('TODAS');
                      setStatusFilter('SEM_PRECO');
                      onSelectMenu?.(menu.id);
                    }}
                    className="koma-catalog-button koma-catalog-diag-chip koma-catalog-diag-chip--warning tabular-nums"
                  >
                    <AlertCircle size={13} className="shrink-0" aria-hidden="true" />
                    <span>{count} sem preço em {menu.nome}</span>
                  </button>
                ))}
              </div>
            )}
              <div className="koma-catalog-sort-control">
                <ArrowUpDown size={14} aria-hidden="true" className="pointer-events-none text-koma-muted shrink-0" />
                <label htmlFor={sortSelectId} className="sr-only">Ordenar produtos</label>
                <select
                  id={sortSelectId}
                  value={sortBy}
                  onChange={(event) => setSortBy(event.target.value as CatalogSortOption)}
                  aria-label="Ordenar produtos"
                  className="koma-catalog-sort-select"
                >
                  {(Object.keys(sortLabels) as CatalogSortOption[]).map((option) => (
                    <option key={option} value={option}>{sortLabels[option]}</option>
                  ))}
                </select>
              </div>


          </div>

          {/* Overflow menu: strictly secondary / bulk actions */}
          {typeof document !== 'undefined' && createPortal(
            <div
              ref={actionsPopover}
              id={actionsId}
              hidden={!actionsMenuOpen}
              role="group"
              aria-label="Ações do catálogo"
              className="koma-catalog-actions-popover"
              onKeyDown={handleActionsPopoverKeys}
            >
              <button
                type="button"
                onClick={() => runToolbarAction(() => {
                  cancelInlinePriceEdit();
                  if (selectionMode) leaveSelectionMode();
                  else setSelectionMode(true);
                })}
                aria-pressed={selectionMode}
                className="koma-catalog-button koma-catalog-action-option"
              >
                {selectionMode ? <X size={16} aria-hidden="true" /> : <ListChecks size={16} aria-hidden="true" />}
                {selectionMode ? 'Cancelar seleção' : 'Selecionar produtos'}
              </button>
              {onOpenImportModal && (
                <button
                  type="button"
                  onClick={() => runToolbarAction(onOpenImportModal)}
                  className="koma-catalog-button koma-catalog-action-option"
                >
                  <FileSpreadsheet size={16} aria-hidden="true" /> Importar em massa
                </button>
              )}
              {onCreateCategory && (
                <button type="button" onClick={() => runToolbarAction(onCreateCategory)} className="koma-catalog-button koma-catalog-action-option">
                  <Plus size={16} aria-hidden="true" /> Nova categoria
                </button>
              )}
              <div role="group" aria-label="Modo de visualização" className="koma-catalog-actions-display">
                {([{ value: 'cards', label: 'Grade', icon: LayoutGrid }, { value: 'list', label: 'Lista', icon: List }] as const).map(({ value, label, icon: Icon }) => (
                  <button key={value} type="button" onClick={() => runToolbarAction(() => handleViewModeChange(value))} aria-pressed={viewMode === value} aria-label={`Exibir em ${label.toLowerCase()}`} className="koma-catalog-button koma-catalog-action-option">
                    <Icon size={16} aria-hidden="true" /> {label}
                    {viewMode === value && <Check size={16} className="ml-auto" aria-hidden="true" />}
                  </button>
                ))}
              </div>
            </div>,
            document.body,
          )}
        </section>

        {selectedCategory && selectedCategoryStats && selectedCategoryStats.total > 0 && selectedRoute && SelectedRouteIcon && (
          <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-koma-border bg-koma-panel px-3 py-2">
            <div className="flex min-w-0 items-center gap-2 text-xs text-koma-muted">
              <SelectedRouteIcon size={15} className="shrink-0" style={{ color: 'var(--koma-success-text)' }} aria-hidden="true" />
              <strong
                className="truncate text-sm text-koma-foreground"
                style={{ fontFamily: 'var(--koma-font-display)' }}
              >
                {selectedCategory.nome}
              </strong>
              <span className="tabular-nums">
                · {selectedCategoryStats.available} de {selectedCategoryStats.total} vendendo · {selectedRoute.label}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {selectedCategoryStats.paused > 0 && (
                <button
                  type="button"
                  onClick={() => void applyCategoryAvailability(true)}
                  disabled={pendingCategoryAction}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold disabled:opacity-50"
                  style={{
                    background: 'var(--koma-success-bg)',
                    borderColor: 'var(--koma-success-border)',
                    color: 'var(--koma-success-text)',
                  }}
                >
                  <PlayCircle size={14} aria-hidden="true" /> Voltar todos
                </button>
              )}
              {selectedCategoryStats.available > 0 && (
                <button
                  type="button"
                  onClick={() => void applyCategoryAvailability(false)}
                  disabled={pendingCategoryAction}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-raised px-3 text-xs font-semibold text-koma-foreground hover:border-koma-border-strong disabled:opacity-50"
                >
                  <PauseCircle size={14} aria-hidden="true" /> Pausar categoria
                </button>
              )}
            </div>
          </section>
        )}

        {selectionMode && (
          <section
            className="rounded-2xl border p-3"
            style={{
              background: 'var(--koma-success-bg)',
              borderColor: 'var(--koma-success-border)',
            }}
          >
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div>
                <p
                  className="text-sm font-bold text-koma-foreground tabular-nums"
                  style={{ fontFamily: 'var(--koma-font-display)' }}
                >
                  {selectedCount > 0
                    ? `${selectedCount} produto${selectedCount === 1 ? '' : 's'} selecionado${selectedCount === 1 ? '' : 's'}`
                    : 'Selecione os produtos que deseja alterar'}
                </p>
                <p className="text-xs text-koma-secondary">
                  Marque os itens abaixo para pausar, reajustar preço ou mover de categoria em lote.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={toggleAllVisible}
                  disabled={visibleIds.length === 0}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-card px-3 text-xs font-semibold text-koma-foreground disabled:opacity-40"
                >
                  <ListChecks size={14} aria-hidden="true" />{' '}
                  {allVisibleSelected ? 'Desmarcar todos' : `Selecionar todos os ${filteredProducts.length}`}
                </button>
                <button
                  type="button"
                  onClick={leaveSelectionMode}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-card px-3 text-xs font-semibold text-koma-secondary hover:text-koma-foreground"
                >
                  <X size={14} aria-hidden="true" /> Cancelar
                </button>
              </div>
            </div>

            {selectedCount > 0 && (
              <div className="mt-3 space-y-2 border-t border-koma-border pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void applyBatchAvailability(false)}
                    disabled={pendingBatchAction}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-4 text-xs font-semibold text-koma-foreground hover:border-koma-border-strong disabled:opacity-50"
                  >
                    <PauseCircle size={15} aria-hidden="true" /> Pausar
                  </button>
                  <button
                    type="button"
                    onClick={() => void applyBatchAvailability(true)}
                    disabled={pendingBatchAction}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-xs font-semibold disabled:opacity-50"
                    style={{
                      background: 'var(--koma-action-bg)',
                      color: 'var(--koma-action-text)',
                    }}
                  >
                    <PlayCircle size={15} aria-hidden="true" /> Voltar a vender
                  </button>
                  <button
                    type="button"
                    onClick={() => void applyBatchEdit({ destaque: true })}
                    disabled={pendingBatchAction}
                    className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3 text-xs font-semibold text-koma-foreground disabled:opacity-50"
                  >
                    <Star size={14} aria-hidden="true" /> Destacar
                  </button>
                  <button
                    type="button"
                    onClick={() => void applyBatchEdit({ destaque: false })}
                    disabled={pendingBatchAction}
                    className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3 text-xs font-semibold text-koma-secondary disabled:opacity-50"
                  >
                    Tirar destaque
                  </button>
                </div>

                <div className="grid gap-2 lg:grid-cols-2">
                  <div className="flex min-w-0 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-card p-1.5">
                    <select
                      value={batchPriceMode}
                      onChange={(e) => setBatchPriceMode(e.target.value as 'percent' | 'delta' | 'fixed')}
                      aria-label="Modo de alteração de preço em lote"
                      className="h-10 rounded-lg border border-koma-border bg-koma-panel px-2 text-xs font-semibold text-koma-foreground outline-none"
                    >
                      <option value="percent">%</option>
                      <option value="delta">+/- R$</option>
                      <option value="fixed">R$ fixo</option>
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      value={batchPriceAdjustment}
                      onChange={(event) => setBatchPriceAdjustment(event.target.value)}
                      placeholder={
                        batchPriceMode === 'percent'
                          ? 'Ex.: 10 ou -5'
                          : batchPriceMode === 'delta'
                            ? 'Ex.: 2.00 ou -1.50'
                            : 'Novo preço (R$)'
                      }
                      aria-label="Valor da alteração de preço em lote"
                      className="h-10 min-w-0 flex-1 rounded-lg border border-koma-border bg-koma-input px-3 text-xs font-semibold text-koma-foreground tabular-nums outline-none focus:border-koma-border-strong"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const payload: BatchEditPayload =
                          batchPriceMode === 'percent'
                            ? { reajuste_percentual: parsedBatchPriceAdjustment }
                            : batchPriceMode === 'delta'
                              ? { reajuste_valor: parsedBatchPriceAdjustment }
                              : { preco_fixo: parsedBatchPriceAdjustment };
                        void applyBatchEdit(payload);
                      }}
                      disabled={pendingBatchAction || !batchPriceAdjustmentValid}
                      className="h-10 shrink-0 rounded-lg px-3 text-xs font-semibold disabled:opacity-40"
                      style={{
                        background: 'var(--koma-action-bg)',
                        color: 'var(--koma-action-text)',
                      }}
                    >
                      Ajustar preço
                    </button>
                  </div>

                  <div className="flex min-w-0 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-card p-1.5">
                    <select
                      value={batchCategoryId}
                      onChange={(event) => setBatchCategoryId(event.target.value)}
                      aria-label="Nova categoria dos produtos selecionados"
                      className="h-10 min-w-0 flex-1 rounded-lg border border-koma-border bg-koma-input px-3 text-xs font-semibold text-koma-foreground outline-none focus:border-koma-border-strong"
                    >
                      <option value="">Mover para categoria...</option>
                      {categorias.map((category) => (
                        <option key={category.id} value={category.id}>{category.nome}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => void applyBatchEdit({ categoria_id: batchCategoryId })}
                      disabled={pendingBatchAction || !batchCategoryId}
                      className="h-10 shrink-0 rounded-lg px-3 text-xs font-semibold disabled:opacity-40"
                      style={{
                        background: 'var(--koma-action-bg)',
                        color: 'var(--koma-action-text)',
                      }}
                    >
                      Mover
                    </button>
                    {onQuickCreateCategory && (
                      <button
                        type="button"
                        onClick={() => setShowInlineCategoryCreate((v) => !v)}
                        title="Criar nova categoria e mover os selecionados"
                        className="h-10 shrink-0 rounded-lg border border-koma-border bg-koma-raised px-2.5 text-xs font-semibold text-koma-foreground"
                      >
                        + Nova
                      </button>
                    )}
                  </div>
                </div>

                {showInlineCategoryCreate && onQuickCreateCategory && (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-koma-border bg-koma-card p-2">
                    <input
                      type="text"
                      value={inlineCategoryName}
                      onChange={(e) => setInlineCategoryName(e.target.value)}
                      placeholder="Nome da nova categoria..."
                      aria-label="Nome da nova categoria em lote"
                      className="h-10 min-w-[12rem] flex-1 rounded-lg border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground outline-none"
                    />
                    <select
                      value={inlineCategoryRoute}
                      onChange={(e) => setInlineCategoryRoute(e.target.value as 'COZINHA' | 'BAR' | 'NENHUM')}
                      aria-label="Destino de preparo da nova categoria"
                      className="h-10 rounded-lg border border-koma-border bg-koma-input px-2.5 text-xs font-semibold text-koma-foreground outline-none"
                    >
                      <option value="COZINHA">Cozinha</option>
                      <option value="BAR">Bar</option>
                      <option value="NENHUM">Sem preparo</option>
                    </select>
                    <button
                      type="button"
                      disabled={pendingBatchAction || !inlineCategoryName.trim()}
                      onClick={() => void applyQuickCreateAndMove()}
                      className="h-10 rounded-lg px-3 text-xs font-bold disabled:opacity-40"
                      style={{ background: 'var(--koma-action-bg)', color: 'var(--koma-action-text)' }}
                    >
                      Criar e mover selecionados
                    </button>
                  </div>
                )}

                {customizationGroups.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-koma-border bg-koma-card p-1.5">
                    <select
                      value={batchModifierGroupId}
                      onChange={(e) => setBatchModifierGroupId(e.target.value)}
                      aria-label="Grupo de complementos para os selecionados"
                      className="h-10 min-w-[12rem] flex-1 rounded-lg border border-koma-border bg-koma-input px-3 text-xs font-semibold text-koma-foreground outline-none"
                    >
                      <option value="">Grupo de complementos / adicionais...</option>
                      {customizationGroups.map((group) => (
                        <option key={group.id} value={group.id}>{group.nome}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={pendingBatchAction || !batchModifierGroupId}
                      onClick={() => void applyBatchEdit({ adicionar_grupos_modificadores_ids: [batchModifierGroupId] })}
                      className="h-10 rounded-lg px-3 text-xs font-semibold disabled:opacity-40"
                      style={{ background: 'var(--koma-action-bg)', color: 'var(--koma-action-text)' }}
                    >
                      + Vincular grupo
                    </button>
                    <button
                      type="button"
                      disabled={pendingBatchAction || !batchModifierGroupId}
                      onClick={() => void applyBatchEdit({ remover_grupos_modificadores_ids: [batchModifierGroupId] })}
                      className="h-10 rounded-lg border border-koma-border bg-koma-raised px-3 text-xs font-semibold text-koma-secondary disabled:opacity-40"
                    >
                      Remover grupo
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {filteredProducts.length === 0 ? (
          outsideMenuMatches.length > 0 ? null : (
            <section className="grid min-h-64 place-items-center rounded-2xl border border-koma-border bg-koma-panel p-8 text-center">
              <div className="max-w-md space-y-3">
                <div className="mx-auto grid h-12 w-12 place-items-center rounded-2xl border border-koma-border bg-koma-raised text-koma-muted">
                  <PackageOpen size={22} aria-hidden="true" />
                </div>
                {isEmptyCategoryOnly && selectedCategory ? (
                  <>
                    <h3
                      className="text-base font-bold text-koma-foreground"
                      style={{ fontFamily: 'var(--koma-font-display)' }}
                    >
                      Nenhum item em {selectedCategory.nome} neste cardápio
                    </h3>
                    <p className="text-sm text-koma-muted">
                      Adicione um novo produto nesta categoria ou volte para ver todas as categorias.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={onCreateProduct}
                        className="koma-catalog-button koma-catalog-primary inline-flex min-h-11 items-center justify-center gap-1.5 px-4 text-sm font-bold"
                      >
                        <Plus size={15} aria-hidden="true" />
                        Adicionar produto nesta categoria
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCategoryFilter('TODAS');
                          allCategoriesButton.current?.focus();
                        }}
                        className="koma-catalog-button inline-flex min-h-[44px] items-center justify-center border border-koma-border bg-koma-card px-4 text-sm font-semibold text-koma-foreground hover:border-koma-border-strong hover:bg-koma-raised"
                      >
                        Ver todas as categorias
                      </button>
                    </div>
                  </>
                ) : produtos.length === 0 ? (
                  <>
                    <h3
                      className="text-base font-bold text-koma-foreground"
                      style={{ fontFamily: 'var(--koma-font-display)' }}
                    >
                      {canSearchOtherProducts ? 'Nenhum produto neste cardápio' : 'Nenhum produto cadastrado'}
                    </h3>
                    <p className="text-sm text-koma-muted">
                      {canSearchOtherProducts
                        ? 'Crie um novo item ou busque um produto já cadastrado para incluir sem duplicar.'
                        : 'Use “Novo produto” para começar seu cardápio.'}
                    </p>
                    {canSearchOtherProducts && (
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            searchInput.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                            searchInput.current?.focus({ preventScroll: true });
                          }}
                          className="koma-catalog-button inline-flex min-h-11 items-center justify-center gap-2 border border-koma-border bg-koma-card px-4 text-sm font-semibold text-koma-foreground hover:border-koma-border-strong hover:bg-koma-raised"
                        >
                          <Search size={15} aria-hidden="true" />
                          Buscar produto existente
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <h3
                      className="text-base font-bold text-koma-foreground"
                      style={{ fontFamily: 'var(--koma-font-display)' }}
                    >
                      Nenhum produto encontrado
                    </h3>
                    <p className="text-sm text-koma-muted">
                      Nenhum produto corresponde à busca ou aos filtros ativos.
                    </p>
                    {hasFilters && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={clearFilters}
                          className="koma-catalog-button inline-flex min-h-[44px] items-center justify-center border border-koma-border bg-koma-card px-4 text-sm font-semibold text-koma-foreground hover:border-koma-border-strong hover:bg-koma-raised"
                        >
                          Limpar filtros
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </section>
          )
        ) : (
          <section aria-label="Lista de produtos">
            {viewMode === 'list' && groupedDisplayProducts ? (
              <div className="space-y-4">
                {groupedDisplayProducts.map((group) => (
                  <div key={group.id} className="koma-catalog-category-group">
                    <div className="koma-catalog-category-group__header">
                      <h3
                        className="koma-catalog-category-group__title"
                        style={{ fontFamily: 'var(--koma-font-display)' }}
                      >
                        {group.nome}
                      </h3>
                      <span className="koma-catalog-category-group__count tabular-nums">
                        {group.products.length}
                      </span>
                    </div>
                    <div className="koma-catalog-grouped-list">
                      {group.products.map(renderProductElement)}
                    </div>
                  </div>
                ))}
              </div>
            ) : viewMode === 'list' ? (
              <div className="koma-catalog-grouped-list">
                {displayProducts.map(renderProductElement)}
              </div>
            ) : (
              <div className="koma-catalog-grid grid gap-3">
                {displayProducts.map(renderProductElement)}
              </div>
            )}
          </section>
        )}

        {outsideMenuMatches.length > 0 && (
          <section
            aria-label={externalResultsTitle}
            className="rounded-xl border border-koma-border bg-koma-panel p-2.5 space-y-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers size={15} className="text-koma-secondary" aria-hidden="true" />
                <h3
                  className="text-sm font-bold text-koma-foreground"
                  style={{ fontFamily: 'var(--koma-font-display)' }}
                >
                  {externalResultsTitle} ({outsideMenuMatches.length})
                </h3>
              </div>
              <p className="text-xs text-koma-muted">
                O preço e o status ativo ou pausado são mantidos.
              </p>
            </div>
            <div className="space-y-2">
              {outsideMenuMatches.slice(0, 8).map(({ product, productMenus }) => {
                const isMissing = !product.somente_promocao && Number(product.preco || 0) <= 0;
                const canInclude = Boolean(
                  onIncludeExistingInMenu
                  && selectedMenuId
                  && canIncludeExistingInMenu?.(product),
                );
                const firstMenu = productMenus[0];
                return (
                  <div
                    key={`cross-${product.id}`}
                    className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-koma-border bg-koma-card px-2.5 py-2 sm:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm font-bold text-koma-foreground [overflow-wrap:anywhere]">{product.nome}</strong>
                        <span
                          className="rounded-full border px-2 py-0.5 text-xs font-semibold tabular-nums"
                          style={
                            isMissing
                              ? { background: 'var(--koma-warning-bg)', borderColor: 'var(--koma-warning-border)', color: 'var(--koma-warning-text)' }
                              : { background: 'var(--koma-surface-raised)', borderColor: 'var(--koma-border-default)', color: 'var(--koma-text-primary)' }
                          }
                        >
                          {isMissing ? 'Sem preço' : formatBRL(Number(product.preco || 0))}
                        </span>
                      </div>
                      <p className="text-xs text-koma-muted">
                        {productMenus.length > 0
                          ? <>Cadastrado em: <span className="font-semibold text-koma-secondary">{productMenus.map((m) => m.nome).join(', ')}</span></>
                          : <span className="font-semibold text-koma-secondary">Sem cardápio</span>}
                        {product.ativo === false ? ' · Pausado' : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {canInclude && currentMenuName && (
                        <button
                          type="button"
                          aria-disabled={pendingIncludeProductId !== null}
                          aria-label={`Incluir ${product.nome} em ${currentMenuName}`}
                          onClick={async (event) => {
                            if (!onIncludeExistingInMenu || !selectedMenuId || includePending.current) return;
                            const control = event.currentTarget;
                            includePending.current = true;
                            setPendingIncludeProductId(product.id);
                            setIncludeError(null);
                            let included = false;
                            try {
                              await onIncludeExistingInMenu(product, selectedMenuId);
                              included = true;
                            } catch (error) {
                              setIncludeError({
                                productId: product.id,
                                menuId: selectedMenuId,
                                message: error instanceof Error ? error.message : 'Não foi possível incluir agora. Tente novamente.',
                              });
                            } finally {
                              includePending.current = false;
                              setPendingIncludeProductId(null);
                              requestAnimationFrame(() => {
                                if (document.activeElement !== document.body && document.activeElement !== control) return;
                                (included || !control.isConnected ? searchInput.current : control)?.focus({ preventScroll: true });
                              });
                            }
                          }}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 text-xs font-bold aria-disabled:opacity-50"
                          style={{ background: 'var(--koma-action-bg)', color: 'var(--koma-action-text)' }}
                        >
                          {pendingIncludeProductId === product.id ? 'Incluindo…' : `Incluir em ${currentMenuName}`}
                        </button>
                      )}
                      {!canInclude && (
                        firstMenu && onSelectMenu ? (
                          <button type="button" onClick={() => onSelectMenu(firstMenu.id)}
                            className="koma-catalog-button inline-flex min-h-11 items-center gap-1.5 px-2 text-xs font-semibold text-koma-foreground">
                            Ir para {firstMenu.nome}
                          </button>
                        ) : (
                          <button type="button" onClick={() => onEditProduct(product)}
                            className="koma-catalog-button inline-flex min-h-11 items-center gap-1.5 px-2 text-xs font-semibold text-koma-foreground">
                            <Edit3 size={14} aria-hidden="true" /> Editar
                          </button>
                        )
                      )}
                    </div>
                    {includeError?.productId === product.id && includeError.menuId === selectedMenuId && (
                      <p role="alert" className="basis-full text-xs text-koma-danger-text">{includeError.message}</p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <CatalogInlineUndoBar
        entry={undoEntry}
        pending={undoPending}
        onUndo={() => void handleUndoToggle()}
        onDismiss={dismissUndo}
      />
    </div>
  );
}
