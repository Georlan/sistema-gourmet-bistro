import { ProductEditorSectionHeader } from './ProductEditorSectionHeader';
import { useActionDialog, userMessage } from '../../shared/useActionDialog';
import { snapshotFetch as fetch } from '../../../utils/snapshotFetch';

import { MAX_IMAGE_UPLOAD_SOURCE_BYTES, prepareImageUpload } from '../../../utils/imageUpload';
import { buildMultipartUploadHeaders } from '../../../utils/multipartUpload';
import { ArrowUpRight, CheckCircle2, ChefHat, Eye, Globe, Image as ImageIcon, Layers, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { productIsInMenu, type CatalogCategory } from '../../../catalog/catalog';
import { Product, CardapioMenu } from '../../../types';
import {
  getEffectiveProductPrice,
  normalizeProductBadge,
  PRODUCT_BADGE_OPTIONS,
  type ProductBadge,
} from '../../../domain/productMerchandising';
import { CardapioCategoriasTab } from '../../cardapio/CardapioCategoriasTab';
import { CardapioProdutosTab, type BatchEditPayload } from '../../cardapio/CardapioProdutosTab';
import { CategoriaModal } from '../../cardapio/CategoriaModal';
import { QuickMenuImportModal } from '../../cardapio/QuickMenuImportModal';
import ComplementosTab from '../../cardapio/ComplementosTab';
import MoneyInput from '../../MoneyInput';
import MarmitariaTamanhos from '../../cardapio/MarmitariaTamanhos';
import { OperationalBanner } from '../../shared/OperationalBanner';
import { usePublicMenuSlug } from '../online-menu/usePublicMenuSlug';
import type { CaixaPanelProps, CashierNotice, CashierTab } from '../cashierContracts';
import CashierPromotionsHub from './CashierPromotionsHub';

interface Props {
  catalogReady: boolean;
  restauranteConfig: CaixaPanelProps['restauranteConfig'];
  onRefreshCategorias: CaixaPanelProps['onRefreshCategorias'];
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  activeTab: string;
  activeSubTab: string;
  promotionsFocusPending?: RefObject<boolean>;
  setActiveTab?: (tab: CashierTab) => void;
  setActiveSubTab: (tab: string) => void;
  showToast: CashierNotice;
  apiProdutos: Product[];
  apiCategorias: CatalogCategory[];
  suggestedProductCode: string;
  hasOnlineMenu: boolean;
  hasPrinting: boolean;
  hasLoyalty?: boolean;
  hasCoupons?: boolean;
  fetchProdutos: () => Promise<void>;
  fetchCategorias: () => Promise<void>;
  cardapios?: CardapioMenu[];
  cardapioAtivoId?: string | null;
  cardapiosAtivosIds?: string[];
  cardapioAtivoNome?: string | null;
}

interface ProductCustomizationGroup {
  id: string;
  nome: string;
  min_selecoes: number;
  max_selecoes: number;
  opcoes: { id: string; nome: string; preco_adicional: number; ativo: boolean }[];
  produto_ids: string[];
  categoria_ids: string[];
}

interface FamilyVariantDraft {
  produto_id?: string;
  rotulo: string;
  preco: number | '';
  ativo: boolean;
}
interface CatalogProductFamily {
  id: string;
  nome: string;
  descricao: string;
  eixo: 'sabor' | 'tamanho' | 'outra';
  categoria_id: string;
  cardapio_id: string | null;
  imagem: string;
  variantes: { produto_id: string; rotulo: string; preco: number; ativo: boolean }[];
}
const PRODUCT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
const PRODUCT_IMAGE_MAX_SIZE = MAX_IMAGE_UPLOAD_SOURCE_BYTES;

export default function CashierCatalog({
  apiBaseUrl,
  authHeaders,
  activeTab,
  activeSubTab,
  promotionsFocusPending,
  setActiveTab,
  setActiveSubTab,
  showToast,
  apiProdutos,
  apiCategorias,
  suggestedProductCode,
  hasOnlineMenu,
  hasPrinting,
  hasLoyalty = false,
  hasCoupons = false,
  fetchProdutos,
  fetchCategorias,
  catalogReady,
  restauranteConfig,
  onRefreshCategorias,
  cardapios,
  cardapioAtivoId,
  cardapiosAtivosIds,
  cardapioAtivoNome,
}: Props) {
  // O catálogo é carregado sob demanda. Só o atalho do Cardápio online solicita foco.
  useEffect(() => {
    if (activeSubTab !== 'promocoes' || !promotionsFocusPending?.current) return;
    promotionsFocusPending.current = false;
    const heading = document.getElementById('menu-promotions-heading');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [activeSubTab, promotionsFocusPending]);

  const actionDialog = useActionDialog(authHeaders.Authorization);
  const isMarmitaria = restauranteConfig?.operation_profile === 'marmitaria';
  const authorization = authHeaders.Authorization || authHeaders.authorization;
  const configuredSlug = usePublicMenuSlug(
    apiBaseUrl, authorization, restauranteConfig?.restaurante_id ?? null, hasOnlineMenu,
  );
  const [focusMarmitaId, setFocusMarmitaId] = useState<string | null>(null);
  const [showProductType, setShowProductType] = useState(false);
  const [showMarmitaCreate, setShowMarmitaCreate] = useState(false);
  const [creatingType, setCreatingType] = useState(false);
  const [showProductModal, setShowProductModal] = useState(false);
  // One editor and one draft: tabs only organize the existing fields.
  const productEditorSections = [
    ['produto', 'Produto'],
    ['venda', 'Venda'],
    ['variacoes', 'Variações'],
    ['adicionais', 'Adicionais'],
    ['fotos', 'Fotos'],
  ] as const;
  const editorSectionId = useId();
  const [productEditorTab, setProductEditorTab] = useState<(typeof productEditorSections)[number][0]>('produto');
  const sectionProps = (section: typeof productEditorTab) => ({
    hidden: isMarmitaria ? section === 'variacoes' || section === 'adicionais' : productEditorTab !== section,
    id: `${editorSectionId}-panel-${section}`,
    role: isMarmitaria ? undefined : 'tabpanel',
    'aria-labelledby': isMarmitaria ? undefined : `${editorSectionId}-tab-${section}`,
  });
  const [editorIssue, setEditorIssue] = useState<{ section: typeof productEditorTab; field: string; message: string } | null>(null);
  const productModalRef = useRef<HTMLDivElement | null>(null);
  const lastProductTriggerRef = useRef<HTMLElement | null>(null);
  const wasProductModalOpenRef = useRef(false);
  useEffect(() => {
    if (showProductModal) {
      wasProductModalOpenRef.current = true;
      setProductEditorTab('produto');
      setEditorIssue(null);
      setCustomizationSearch('');
      const frame = requestAnimationFrame(() => {
        const nameInput = document.getElementById('product-name');
        if (nameInput && !nameInput.hasAttribute('readonly')) {
          nameInput.focus();
        } else {
          productModalRef.current?.focus();
        }
      });
      return () => cancelAnimationFrame(frame);
    }
    if (wasProductModalOpenRef.current) {
      wasProductModalOpenRef.current = false;
      const trigger = lastProductTriggerRef.current;
      if (trigger && trigger.isConnected) {
        requestAnimationFrame(() => trigger.focus());
      }
      lastProductTriggerRef.current = null;
    }
  }, [showProductModal]);
  useEffect(() => {
    if (!editorIssue) return;
    document.getElementById(editorIssue.field)?.focus();
  }, [editorIssue]);
  const flagField = (section: typeof productEditorTab, field: string, message: string) => {
    setProductEditorTab(section);
    setEditorIssue({ section, field, message });
  };
  const issueProps = (id: string) => ({
    'aria-invalid': editorIssue?.field === id || undefined,
    'aria-describedby': editorIssue?.field === id ? `${editorSectionId}-issue` : undefined,
  });
  const renderSectionIntro = (section: typeof productEditorTab) => (
    <>
      {!isMarmitaria && <ProductEditorSectionHeader section={section} hintOverride={hasVariants
        ? section === 'produto' ? 'Cada opção tem seu preço em Variações.'
          : section === 'venda' ? 'A disponibilidade de cada opção fica em Variações.' : undefined
        : undefined} />}
      {editorIssue?.section === section && (
        <p id={`${editorSectionId}-issue`} role="alert" className="koma-product-editor-error rounded-xl px-3 py-2 text-sm">
          {editorIssue.message}
        </p>
      )}
    </>
  );

  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [showQuickImportModal, setShowQuickImportModal] = useState(false);

  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [hasVariants, setHasVariants] = useState(false);
  const [variantAxis, setVariantAxis] = useState<'sabor' | 'tamanho'>('sabor');
  const [variantRows, setVariantRows] = useState<FamilyVariantDraft[]>([]);
  const [editingFamilyId, setEditingFamilyId] = useState<string | null>(null);
  const [familyImage, setFamilyImage] = useState('');
  const [loadingFamily, setLoadingFamily] = useState(false);
  const [familyError, setFamilyError] = useState('');
  const [existingVariantId, setExistingVariantId] = useState('');

  const [cardapioCategoryFocus, setCardapioCategoryFocus] = useState<string | null>(null);

  const [prodFormId, setProdFormId] = useState('');

  const [prodFormNome, setProdFormNome] = useState('');

  const [prodFormPreco, setProdFormPreco] = useState<number | ''>('');

  const [prodFormCategoriaId, setProdFormCategoriaId] = useState('');

  const [prodFormDescricao, setProdFormDescricao] = useState('');

  const [prodFormImagem, setProdFormImagem] = useState('');
  const [prodFormOriginalImagem, setProdFormOriginalImagem] = useState('');
  const [prodFormImageFile, setProdFormImageFile] = useState<File | null>(null);
  const [prodFormImagePreview, setProdFormImagePreview] = useState('');
  const [prodFormImageRemoveRequested, setProdFormImageRemoveRequested] = useState(false);
  const [prodFormImageError, setProdFormImageError] = useState('');
  const productImageInputRef = useRef<HTMLInputElement | null>(null);

  const [prodFormAtivo, setProdFormAtivo] = useState(true);
  const [prodFormSomentePromocao, setProdFormSomentePromocao] = useState(false);
  const [prodFormDestaque, setProdFormDestaque] = useState(false);
  const [prodFormSelo, setProdFormSelo] = useState<ProductBadge | ''>('');
  const [prodFormPrecoPromocional, setProdFormPrecoPromocional] = useState<number | ''>('');
  const [isLoading, setIsLoading] = useState(false);
  useEffect(() => {
    if (!showProductModal) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isLoading && !showCategoryModal) {
        event.preventDefault();
        setShowProductModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showProductModal, isLoading, showCategoryModal]);
  const [optimisticOverrides, setOptimisticOverrides] = useState<Record<string, Partial<Product>>>({});
  const [customizationGroups, setCustomizationGroups] = useState<ProductCustomizationGroup[]>([]);
  const [selectedCustomizationIds, setSelectedCustomizationIds] = useState<string[]>([]);
  const [previousCustomizationIds, setPreviousCustomizationIds] = useState<string[]>([]);
  const [inheritedCustomizationIds, setInheritedCustomizationIds] = useState<string[]>([]);
  const [loadingCustomizations, setLoadingCustomizations] = useState(false);
  const [customizationError, setCustomizationError] = useState('');
  const [customizationsLoaded, setCustomizationsLoaded] = useState(false);
  const [customizationSearch, setCustomizationSearch] = useState('');

  const cacheScopeKey = `${apiBaseUrl}|${authorization || ''}`;
  const customizationGroupsCacheRef = useRef<{ key: string; data: ProductCustomizationGroup[] } | null>(null);
  const productFamiliesCacheRef = useRef<{ key: string; data: CatalogProductFamily[] } | null>(null);

  const invalidateCatalogCaches = () => {
    customizationGroupsCacheRef.current = null;
    productFamiliesCacheRef.current = null;
  };

  useEffect(() => {
    setOptimisticOverrides({});
  }, [apiProdutos]);

  const [selectedCardapioId, setSelectedCardapioId] = useState<string | null>(
    () => cardapioAtivoId || (cardapios && cardapios.length > 0 ? cardapios[0].id : null),
  );
  const [isPublishingMenu, setIsPublishingMenu] = useState(false);
  const [prodFormCardapioId, setProdFormCardapioId] = useState<string>('');
  const [prodFormExtraMenuIds, setProdFormExtraMenuIds] = useState<string[]>([]);
  const [reuseMenuId, setReuseMenuId] = useState<string | null>(null);
  const [reuseSearch, setReuseSearch] = useState('');
  const [reuseProductId, setReuseProductId] = useState<string | null>(null);
  const [reuseSaving, setReuseSaving] = useState(false);
  const [reuseError, setReuseError] = useState('');

  useEffect(() => {
    if (cardapios && cardapios.length > 0) {
      if (!selectedCardapioId || !cardapios.some((c) => c.id === selectedCardapioId)) {
        setSelectedCardapioId(cardapioAtivoId || cardapios[0].id);
      }
    }
  }, [cardapios, cardapioAtivoId]);

  // Pré-carrega grupos de complementos para associação em lote na aba de produtos.
  useEffect(() => {
    if (activeTab !== 'cardapio' || activeSubTab !== 'produtos' || isMarmitaria) return;
    if (customizationGroupsCacheRef.current?.key === cacheScopeKey) {
      setCustomizationGroups(customizationGroupsCacheRef.current.data);
      return;
    }
    let cancelled = false;
    const headers = authorization ? { Authorization: authorization } : authHeaders;
    fetch(`${apiBaseUrl}/cardapio/modificadores/grupos`, { headers })
      .then(async (response) => {
        if (!response.ok) return;
        const data = await response.json();
        const normalized = Array.isArray(data) ? data : [];
        customizationGroupsCacheRef.current = { key: cacheScopeKey, data: normalized };
        if (!cancelled) setCustomizationGroups(normalized);
      })
      .catch(() => {
        // Falha silenciosa: a barra em lote apenas oculta associação de complementos.
      });
    return () => { cancelled = true; };
  }, [activeTab, activeSubTab, apiBaseUrl, authorization, cacheScopeKey, isMarmitaria]);

  // Carrega os grupos quando o editor é aberto, reutilizando o cache em memória
  // até ser invalidado por uma mutação ou troca de tenant/auth.
  useEffect(() => {
    if (!showProductModal || isMarmitaria) return;
    let cancelled = false;
    setLoadingCustomizations(true);
    setCustomizationsLoaded(false);
    setCustomizationError('');
    const headers = authorization ? { Authorization: authorization } : authHeaders;
    const cachedGroups = customizationGroupsCacheRef.current?.key === cacheScopeKey
      ? customizationGroupsCacheRef.current.data
      : null;

    const groupsPromise: Promise<ProductCustomizationGroup[]> = cachedGroups
      ? Promise.resolve(cachedGroups)
      : fetch(`${apiBaseUrl}/cardapio/modificadores/grupos`, { headers }).then(async (response) => {
          if (!response.ok) throw new Error('Não foi possível carregar as personalizações.');
          const data = await response.json();
          const normalized = Array.isArray(data) ? data : [];
          customizationGroupsCacheRef.current = { key: cacheScopeKey, data: normalized };
          return normalized;
        });

    const linksPromise: Promise<{ grupo_ids?: string[]; grupos_diretos?: string[]; grupos_herdados?: string[] } | null> =
      hasVariants && editingFamilyId
        ? fetch(`${apiBaseUrl}/produto-familias/${encodeURIComponent(editingFamilyId)}/personalizacoes`, { headers })
            .then(async (response) => {
              if (!response.ok) throw new Error('Não foi possível carregar as personalizações.');
              return response.json();
            })
        : !hasVariants && editingProduct?.id
          ? fetch(`${apiBaseUrl}/produtos/${encodeURIComponent(editingProduct.id)}/personalizacoes`, { headers })
              .then(async (response) => {
                if (!response.ok) throw new Error('Não foi possível carregar as personalizações.');
                return response.json();
              })
          : Promise.resolve(null);

    Promise.all([groupsPromise, linksPromise]).then(([groups, links]) => {
      if (cancelled) return;
      setCustomizationGroups(groups);
      const direct = hasVariants ? (links?.grupo_ids || []) : (links?.grupos_diretos || []);
      setPreviousCustomizationIds(direct);
      setSelectedCustomizationIds(direct);
      setInheritedCustomizationIds(hasVariants ? [] : (links?.grupos_herdados || []));
      setCustomizationsLoaded(true);
    }).catch((error) => {
      if (!cancelled) setCustomizationError(error instanceof Error ? error.message : 'Erro ao carregar personalizações.');
    }).finally(() => { if (!cancelled) setLoadingCustomizations(false); });
    return () => { cancelled = true; };
    // A autorização é a identidade de leitura; mudanças no formulário não disparam novas consultas.
  }, [showProductModal, editingProduct?.id, editingFamilyId, hasVariants, apiBaseUrl, authorization, cacheScopeKey, isMarmitaria]);

  // Existing families load into the same editor; reuse cached families when available.
  useEffect(() => {
    if (!showProductModal || !editingFamilyId || isMarmitaria) return;
    let cancelled = false;
    setLoadingFamily(true);
    setFamilyError('');
    const headers = authorization ? { Authorization: authorization } : authHeaders;
    const cachedFamilies = productFamiliesCacheRef.current?.key === cacheScopeKey
      ? productFamiliesCacheRef.current.data
      : null;

    const applyFamily = (families: CatalogProductFamily[]) => {
      const family = families.find((item) => item.id === editingFamilyId);
      if (!family) throw new Error('Produto com variações não encontrado. Atualize o cardápio.');
      if (cancelled) return;
      setProdFormNome(family.nome);
      setProdFormDescricao(family.descricao || '');
      setProdFormCategoriaId(family.categoria_id);
      setProdFormCardapioId(family.cardapio_id || '');
      setVariantAxis(family.eixo === 'tamanho' ? 'tamanho' : 'sabor');
      setFamilyImage(family.imagem || '');
      setVariantRows(family.variantes.map((variant) => ({
        produto_id: variant.produto_id,
        rotulo: variant.rotulo,
        preco: variant.preco,
        ativo: variant.ativo,
      })));
    };

    const familiesPromise: Promise<CatalogProductFamily[]> = cachedFamilies
      ? Promise.resolve(cachedFamilies)
      : fetch(`${apiBaseUrl}/produto-familias`, { headers }).then(async (response) => {
          if (!response.ok) throw new Error('Não foi possível carregar os sabores ou tamanhos.');
          const data = await response.json() as CatalogProductFamily[];
          const normalized = Array.isArray(data) ? data : [];
          productFamiliesCacheRef.current = { key: cacheScopeKey, data: normalized };
          return normalized;
        });

    familiesPromise
      .then(applyFamily)
      .catch((error) => { if (!cancelled) setFamilyError(error instanceof Error ? error.message : 'Não foi possível carregar o produto.'); })
      .finally(() => { if (!cancelled) setLoadingFamily(false); });
    return () => { cancelled = true; };
  }, [showProductModal, editingFamilyId, isMarmitaria, apiBaseUrl, authorization, cacheScopeKey]);

  const activeMenuIds = cardapiosAtivosIds?.length ? cardapiosAtivosIds : cardapioAtivoId ? [cardapioAtivoId] : [];
  const publishedMenus = useMemo(
    () => (cardapios || []).filter((menu) => activeMenuIds.includes(menu.id)),
    [cardapios, activeMenuIds],
  );

  const handlePublishCardapio = async (targetMenuId: string, targetMenuNome: string) => {
    if (isPublishingMenu) return;
    const currentMenuNames = activeMenuIds.map(
      (id) => cardapios?.find((menu) => menu.id === id)?.nome,
    ).filter(Boolean);
    const regular = apiProdutos.filter(
      (product) => productIsInMenu(product, targetMenuId) && product.ativo === true && !product.somente_promocao,
    );
    const withoutPrice = regular.filter((product) => !(Number(product.preco) > 0) || Number(product.preco_promocional ?? -1) === 0);
    const priced = regular.length - withoutPrice.length;
    const names = withoutPrice.slice(0, 3).map((product) => product.nome).join(', ');
    const overflow = withoutPrice.length > 3 ? ` e mais ${withoutPrice.length - 3}` : '';
    const summary = [
      currentMenuNames.length
        ? `${targetMenuNome} vai substituir ${currentMenuNames.join(', ')}.`
        : `${targetMenuNome} ficará ativo no Caixa e no cardápio digital.`,
      priced > 0
        ? (priced === 1 ? '1 produto avulso à venda.' : `${priced} produtos avulsos à venda.`)
        : 'Nenhum produto avulso ativo com preço.',
      withoutPrice.length > 0 ? `Sem preço para venda: ${names}${overflow}.` : '',
    ].filter(Boolean).join('\n');
    if (!await actionDialog.ask(summary, `Publicar ${targetMenuNome}?`, 'Confirmar publicação')) return;

    setIsPublishingMenu(true);
    try {
      const response = await fetch(`${apiBaseUrl}/produtos/menus/${encodeURIComponent(targetMenuId)}/publicar`, {
        method: 'POST',
        headers: authHeaders,
      });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(userMessage(errorData.detail, 'Não foi possível publicar o cardápio.'));
      }
      showToast(`Cardápio "${targetMenuNome}" publicado com sucesso! Agora ativo no PDV e Cardápio Digital.`);
      await fetchProdutos();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao publicar cardápio.', 'error');
    } finally {
      setIsPublishingMenu(false);
    }
  };

  const toggleAdditionalMenu = async (id: string) => {
    if (isPublishingMenu) return;
    const next = activeMenuIds.includes(id) ? activeMenuIds.filter((value) => value !== id) : [...activeMenuIds, id];
    if (!next.length) { showToast('Mantenha ao menos um cardápio ativo.', 'error'); return; }
    setIsPublishingMenu(true);
    try {
      const response = await fetch(`${apiBaseUrl}/produtos/menus/ativos`, { method: 'PUT', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify(next) });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(userMessage(errorData.detail, 'Não foi possível atualizar os cardápios ativos.'));
      }
      await fetchProdutos();
      showToast('Cardápios ativos atualizados.');
    } catch (err) { showToast(err instanceof Error ? err.message : 'Erro ao atualizar cardápios.', 'error'); }
    finally { setIsPublishingMenu(false); }
  };

  const [familyLabels, setFamilyLabels] = useState<Record<string, string>>({});
  // Reuse the family API that already powers the editor and prime the in-memory cache.
  useEffect(() => {
    if (activeSubTab !== 'produtos' || isMarmitaria) return;
    if (!apiProdutos.some((product) => Boolean(product.familia_id))) {
      setFamilyLabels({});
      productFamiliesCacheRef.current = null;
      return;
    }
    let cancelled = false;
    const headers = authorization ? { Authorization: authorization } : authHeaders;
    fetch(`${apiBaseUrl}/produto-familias`, { headers })
      .then(async (response) => {
        if (!response.ok) throw new Error('Famílias indisponíveis.');
        const families = await response.json() as CatalogProductFamily[];
        const normalized = Array.isArray(families) ? families : [];
        productFamiliesCacheRef.current = { key: cacheScopeKey, data: normalized };
        if (!cancelled) setFamilyLabels(Object.fromEntries(
          normalized.map((family) => [family.id, family.nome]),
        ));
      })
      .catch(() => {
        if (!cancelled) setFamilyLabels({});
      });
    return () => { cancelled = true; };
    // Refreshing the canonical catalog also refreshes the family labels and cache.
  }, [activeSubTab, apiBaseUrl, apiProdutos, authorization, cacheScopeKey, isMarmitaria]);

  const handleToggleHighlight = async (product: Product, destaque: boolean) => {
    setOptimisticOverrides((current) => ({
      ...current,
      [product.id]: { ...current[product.id], destaque },
    }));
    try {
      const response = await fetch(`${apiBaseUrl}/produtos/${product.id}`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ destaque }),
      });
      if (!response.ok) {
        setOptimisticOverrides((current) => {
          const next = { ...current };
          delete next[product.id];
          return next;
        });
        showToast('Não foi possível atualizar o destaque.', 'error');
        return;
      }
      await fetchProdutos();
      showToast(destaque ? 'Produto marcado como destaque.' : 'Destaque removido.');
    } catch {
      setOptimisticOverrides((current) => {
        const next = { ...current };
        delete next[product.id];
        return next;
      });
      showToast('Erro de conexão ao atualizar o destaque.', 'error');
    }
  };

  const handleQuickPriceUpdate = async (product: Product, novoPreco: number): Promise<boolean> => {
    if (!Number.isFinite(novoPreco) || novoPreco < 0) {
      showToast('Informe um preço válido.', 'error');
      return false;
    }
    setOptimisticOverrides((current) => ({
      ...current,
      [product.id]: { ...current[product.id], preco: novoPreco },
    }));
    try {
      const response = await fetch(`${apiBaseUrl}/produtos/${product.id}`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ preco: novoPreco }),
      });
      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        setOptimisticOverrides((current) => {
          const next = { ...current };
          delete next[product.id];
          return next;
        });
        showToast(errorData.detail || 'Não foi possível atualizar o preço.', 'error');
        return false;
      }
      await fetchProdutos();
      showToast('Preço atualizado.');
      return true;
    } catch {
      setOptimisticOverrides((current) => {
        const next = { ...current };
        delete next[product.id];
        return next;
      });
      showToast('Erro de conexão ao atualizar o preço.', 'error');
      return false;
    }
  };

  const displayedProdutos = useMemo(() => {
    const base = !cardapios || cardapios.length === 0 || !selectedCardapioId
      ? apiProdutos
      : apiProdutos.filter((p) => productIsInMenu(p, selectedCardapioId));
    if (Object.keys(optimisticOverrides).length === 0) return base;
    return base.map((product) => (
      optimisticOverrides[product.id]
        ? { ...product, ...optimisticOverrides[product.id] }
        : product
    ));
  }, [apiProdutos, cardapios, optimisticOverrides, selectedCardapioId]);

  const includeExistingProductInMenu = async (product: Product, targetMenuId: string) => {
    const response = await fetch(
      `${apiBaseUrl}/produtos/${encodeURIComponent(product.id)}/cardapios/${encodeURIComponent(targetMenuId)}`,
      { method: 'PUT', headers: authHeaders },
    );
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      showToast(typeof body?.detail === 'string' ? body.detail : 'Não foi possível incluir o produto no cardápio.', 'error');
      return;
    }
    invalidateCatalogCaches();
    await fetchProdutos();
    const targetName = cardapios?.find((menu) => menu.id === targetMenuId)?.nome;
    showToast(targetName ? `"${product.nome}" incluído em ${targetName} sem duplicar cadastro.` : 'Produto incluído no cardápio.', 'success');
  };

  const activeSelectedMenu = cardapios?.find((c) => c.id === selectedCardapioId);
  const isSelectedMenuPublished = Boolean(
    selectedCardapioId && activeMenuIds.includes(selectedCardapioId),
  );

  const resetProductImageState = (url = '') => {
    setProdFormImagem(url);
    setProdFormOriginalImagem(url);
    setProdFormImageFile(null);
    setProdFormImagePreview('');
    setProdFormImageRemoveRequested(false);
    setProdFormImageError('');
    if (productImageInputRef.current) productImageInputRef.current.value = '';
  };

  const selectProductImage = (file: File) => {
    const normalizedType = file.type.toLowerCase();
    if (!PRODUCT_IMAGE_TYPES.includes(normalizedType)) {
      setProdFormImageError('Use uma imagem PNG, JPG ou WEBP.');
      return;
    }
    if (file.size > PRODUCT_IMAGE_MAX_SIZE) {
      setProdFormImageError('A foto deve ter no máximo 20 MB.');
      return;
    }

    setProdFormImageError('');
    setProdFormImageFile(file);
    setProdFormImageRemoveRequested(false);
    const reader = new FileReader();
    reader.onload = () => setProdFormImagePreview(String(reader.result || ''));
    reader.onerror = () => {
      setProdFormImageFile(null);
      setProdFormImagePreview('');
      setProdFormImageError('Não foi possível ler essa imagem.');
    };
    reader.readAsDataURL(file);
  };

  const removeProductImageLocally = () => {
    setProdFormImageFile(null);
    setProdFormImagePreview('');
    setProdFormImagem('');
    setProdFormImageRemoveRequested(Boolean(prodFormOriginalImagem));
    setProdFormImageError('');
    if (productImageInputRef.current) productImageInputRef.current.value = '';
  };

  const productImagePreview = prodFormImagePreview
    || (!prodFormImageRemoveRequested ? prodFormImagem : '');

  const isMarmitaCategory = (category: CatalogCategory) => /^(marmitas?|quentinhas?)$/i.test(category.nome.trim()) || Boolean(category.marmitaria_tamanho);
  const isMarmita = (product: Product) => Boolean(product.marmitaria_tamanho) || apiCategorias.some(category => category.id === product.categoria_id && isMarmitaCategory(category));
  const startProduct = () => {
    lastProductTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditingProduct(null);
    setHasVariants(false);
    setEditingFamilyId(null);
    setVariantRows([]);
    setVariantAxis('sabor');
    setFamilyImage('');
    setFamilyError('');
    setExistingVariantId('');
    setProdFormId(suggestedProductCode);
    setProdFormNome('');
    setProdFormPreco('');
    setProdFormCategoriaId((isMarmitaria ? apiCategorias.find(category => !isMarmitaCategory(category)) : apiCategorias[0])?.id || '');
    setProdFormDescricao('');
    resetProductImageState('');
    setProdFormAtivo(true);
    setProdFormSomentePromocao(false);
    setProdFormDestaque(false);
    setProdFormSelo('');
    setProdFormPrecoPromocional('');
    setProdFormExtraMenuIds([]);
    setProdFormCardapioId(selectedCardapioId || activeMenuIds[0] || cardapios?.[0]?.id || '');
    setShowProductModal(true);
  };

  const editProductDetails = (product: Product) => {
    lastProductTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setEditingProduct(product);
    setHasVariants(Boolean(product.familia_id));
    setEditingFamilyId(product.familia_id || null);
    setVariantRows([]);
    setVariantAxis('sabor');
    setFamilyImage('');
    setFamilyError('');
    setExistingVariantId('');
    setProdFormId(product.id);
    setProdFormNome(product.nome);
    setProdFormPreco(Number(product.preco) || 0);
    setProdFormCategoriaId(product.categoria_id || '');
    setProdFormDescricao(product.descricao || '');
    const gallery = product.imagens_galeria || [];
    resetProductImageState(product.imagem || gallery[0] || '');
    setProdFormAtivo(product.ativo !== false);
    setProdFormSomentePromocao(product.somente_promocao === true);
    setProdFormDestaque(product.destaque === true);
    setProdFormSelo(normalizeProductBadge(product.selo) ?? '');
    setProdFormPrecoPromocional(
      product.preco_promocional != null && Number(product.preco_promocional) > 0
        ? Number(product.preco_promocional)
        : '',
    );
    setProdFormCardapioId(product.cardapio_id || '');
    setProdFormExtraMenuIds(product.cardapios_extras_ids || []);
    setShowProductModal(true);
  };

  return (
    <>
      {actionDialog.dialog}
      {activeTab === 'cardapio' && activeSubTab === 'produtos' && (
        <div className="space-y-1.5 sm:space-y-4">
          <OperationalBanner
            id="menu-products-heading"
            eyebrow="CATÁLOGO"
            title="Produtos"
            accent="fáceis de controlar"
            description="Selecione produtos para pausar, reajustar preços ou mover de categoria sem abrir item por item."
            metrics={[
              { label: 'produtos', value: displayedProdutos.length },
              { label: 'disponíveis', value: displayedProdutos.filter((item) => item.ativo !== false).length },
              {
                label: displayedProdutos.filter((item) => item.ativo === false).length === 1 ? 'pausado' : 'pausados',
                value: displayedProdutos.filter((item) => item.ativo === false).length,
              },
              { label: 'categorias', value: apiCategorias.length },
            ]}
          />
          {cardapios && cardapios.length > 0 && (
            <section
              aria-label="Turnos e publicação do cardápio"
              className="rounded-2xl border border-koma-border bg-koma-card p-1.5 sm:p-3.5 space-y-1.5 sm:space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-koma-border pb-1 text-[11px] sm:pb-1.5 sm:text-xs">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 sm:gap-1.5">
                  {publishedMenus.length > 0 ? (
                    <span
                      data-testid="published-turn-pill"
                      className="inline-flex max-w-full items-center gap-1 rounded-lg border px-1.5 py-0.5 font-semibold sm:px-2"
                      style={{
                        background: 'var(--koma-success-bg)',
                        borderColor: 'var(--koma-success-border)',
                        color: 'var(--koma-success-text)',
                      }}
                    >
                      <Globe size={11} className="shrink-0" aria-hidden="true" />
                      <span>Publicado agora:</span>
                      <strong>{publishedMenus.map((menu) => menu.nome).join(', ')}</strong>
                    </span>
                  ) : (
                    <span
                      data-testid="published-turn-pill"
                      className="inline-flex max-w-full items-center gap-1 rounded-lg border px-1.5 py-0.5 font-semibold sm:px-2"
                      style={{
                        background: 'var(--koma-warning-bg)',
                        borderColor: 'var(--koma-warning-border)',
                        color: 'var(--koma-warning-text)',
                      }}
                    >
                      <Globe size={11} className="shrink-0" aria-hidden="true" />
                      <span>Nenhum cardápio publicado</span>
                    </span>
                  )}

                  {activeSelectedMenu && (
                    <span
                      data-testid="viewing-turn-pill"
                      className="inline-flex max-w-full items-center gap-1 rounded-lg border px-1.5 py-0.5 font-semibold sm:px-2"
                      style={
                        isSelectedMenuPublished
                          ? {
                              background: 'var(--koma-surface-panel)',
                              borderColor: 'var(--koma-border-default)',
                              color: 'var(--koma-text-secondary)',
                            }
                          : {
                              background: 'var(--koma-warning-bg)',
                              borderColor: 'var(--koma-warning-border)',
                              color: 'var(--koma-warning-text)',
                            }
                      }
                    >
                      <Eye size={11} className="shrink-0" aria-hidden="true" />
                      <span>Visualizando:</span>
                      <strong className={isSelectedMenuPublished ? 'text-koma-foreground' : undefined}>
                        {activeSelectedMenu.nome}
                      </strong>
                      <span className="opacity-85">
                        {isSelectedMenuPublished ? '· No ar' : '· Não publicado'}
                      </span>
                    </span>
                  )}
                </div>

                {!isSelectedMenuPublished && publishedMenus[0] && (
                  <button
                    type="button"
                    onClick={() => setSelectedCardapioId(publishedMenus[0].id)}
                    className="hidden sm:inline-flex min-h-8 shrink-0 rounded-lg border border-koma-border bg-koma-panel px-2.5 py-1 text-xs font-semibold text-koma-foreground transition-colors hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                  >
                    Ver publicado ({publishedMenus[0].nome})
                  </button>
                )}
              </div>

              <div className="flex min-w-0 flex-col justify-between gap-2 lg:flex-row lg:items-center">
                <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto pb-0.5 lg:pb-0" role="group" aria-label="Cardápio em edição">
                  <span className="shrink-0 pr-1 text-xs font-semibold text-koma-secondary">
                    Turnos
                  </span>
                  {cardapios.map((menu) => {
                    const isSelected = menu.id === selectedCardapioId;
                    const isPublished = activeMenuIds.includes(menu.id);
                    const itemCount = apiProdutos.filter((p) => productIsInMenu(p, menu.id)).length;
                    return (
                      <button
                        key={menu.id}
                        type="button"
                        onClick={() => setSelectedCardapioId(menu.id)}
                        aria-pressed={isSelected}
                        className={`relative flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap px-2.5 py-2 rounded-xl sm:px-3 text-xs font-semibold transition-colors border cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)] ${
                          isSelected && isPublished
                            ? 'border-transparent font-bold'
                            : isSelected
                              ? 'bg-koma-raised border-koma-border-strong text-koma-foreground font-bold shadow-xs'
                              : isPublished
                                ? 'font-semibold hover:opacity-90'
                                : 'bg-koma-panel border-koma-border text-koma-secondary hover:text-koma-foreground hover:bg-koma-raised'
                        }`}
                        style={
                          isSelected && isPublished
                            ? {
                                background: 'var(--kc-chrome-selected, var(--koma-action-bg))',
                                color: 'var(--kc-chrome-on-selected, var(--koma-action-text))',
                              }
                            : !isSelected && isPublished
                              ? {
                                  background: 'var(--koma-success-bg)',
                                  borderColor: 'var(--koma-success-border)',
                                  color: 'var(--koma-success-text)',
                                }
                              : isSelected && !isPublished
                                ? { boxShadow: 'inset 0 -2px 0 var(--koma-warning-text)' }
                                : undefined
                        }
                      >
                        {isSelected && !isPublished && <Eye size={13} aria-hidden="true" />}
                        <span>{menu.nome}</span>
                        <span className="text-xs font-medium tabular-nums opacity-80">
                          {itemCount}
                        </span>
                        {isPublished && (
                          <span className="border-l border-current/25 pl-1.5 text-[11px] font-semibold">Publicado</span>
                        )}
                        {isSelected && !isPublished && (
                          <span className="border-l border-koma-border pl-1.5 text-[11px] font-semibold text-koma-secondary">
                            Visualizando
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
                  {activeSelectedMenu && (
                    <button
                      type="button"
                      onClick={() => { setReuseSearch(''); setReuseProductId(null); setReuseError(''); setReuseMenuId(activeSelectedMenu.id); }}
                      className="min-h-11 shrink-0 rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-xs font-semibold text-koma-foreground transition-colors hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                    >
                      Adicionar produto existente
                    </button>
                  )}
                  {activeSelectedMenu && (!isSelectedMenuPublished || activeMenuIds.length > 1) && (
                    <>
                      {activeMenuIds.length > 0 && (
                        <button
                          type="button"
                          disabled={isPublishingMenu}
                          onClick={() => toggleAdditionalMenu(activeSelectedMenu.id)}
                          className="min-h-11 rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-xs font-semibold text-koma-foreground transition-colors hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                        >
                          {isSelectedMenuPublished ? `Retirar ${activeSelectedMenu.nome} dos ativos` : `Ativar ${activeSelectedMenu.nome} junto`}
                        </button>
                      )}
                      {!isSelectedMenuPublished && (
                        <button
                          type="button"
                          disabled={isPublishingMenu}
                          onClick={() => handlePublishCardapio(activeSelectedMenu.id, activeSelectedMenu.nome)}
                          className="inline-flex min-h-11 items-center gap-1.5 px-3.5 py-1.5 rounded-xl disabled:opacity-50 text-xs font-semibold transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                          style={{
                            background: 'var(--koma-action-bg)',
                            color: 'var(--koma-action-text)',
                          }}
                        >
                          {isPublishingMenu ? (
                            <RefreshCw size={13} className="animate-spin" />
                          ) : (
                            <CheckCircle2 size={13} />
                          )}
                          <span>Publicar {activeSelectedMenu.nome}</span>
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </section>
          )}
          <CardapioProdutosTab
            produtos={displayedProdutos}
            categorias={apiCategorias}
            menus={cardapios}
            selectedMenuId={selectedCardapioId}
            allProducts={apiProdutos}
            onSelectMenu={(menuId) => setSelectedCardapioId(menuId)}
            onIncludeExistingInMenu={includeExistingProductInMenu}
            customizationGroups={isMarmitaria ? [] : customizationGroups}
            familyLabels={familyLabels}
            catalogReady={catalogReady || apiProdutos.length > 0 || apiCategorias.length > 0}
            previewUrl={
              hasOnlineMenu && configuredSlug
                ? `${window.location.origin}/c/${encodeURIComponent(configuredSlug)}`
                : undefined
            }
            onCreateProduct={() => isMarmitaria ? setShowProductType(true) : startProduct()}
            onCreateCategory={() => setShowCategoryModal(true)}
            onOpenImportModal={isMarmitaria ? undefined : () => setShowQuickImportModal(true)}
            onQuickCreateCategory={async (nome, destino_impressao) => {
              const slug = nome
                .normalize('NFKD')
                .replace(/[\u0300-\u036f]/g, '')
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '');
              const id = `cat-${slug || Date.now()}`;
              const response = await fetch(`${apiBaseUrl}/produtos/categorias`, {
                method: 'POST',
                headers: { ...authHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ id, nome, destino_impressao }),
              });
              const data = await response.json().catch(() => null);
              if (!response.ok) {
                showToast(data?.detail || 'Não foi possível criar a categoria.', 'error');
                return null;
              }
              if (onRefreshCategorias) await onRefreshCategorias();
              else await fetchCategorias();
              return data as CatalogCategory;
            }}
            onEditProduct={(product) => {
              editProductDetails(product);
            }}
            onDuplicateProduct={async (product) => {
              if (isMarmitaria && isMarmita(product)) {
                showToast('Cada tamanho tem um único cadastro. Edite a marmita existente na lista de produtos.', 'error');
                return;
              }
              try {
                const response = await fetch(`${apiBaseUrl}/produtos/${encodeURIComponent(product.id)}/duplicar`, {
                  method: 'POST',
                  headers: authHeaders,
                });
                const payload = await response.json().catch(() => null);
                if (!response.ok) {
                  throw new Error(payload?.detail || 'Não foi possível duplicar o produto.');
                }
                invalidateCatalogCaches();
                await fetchProdutos();
                showToast(`"${product.nome}" duplicado com sucesso.`);
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'Erro ao duplicar produto.', 'error');
              }
            }}
            onRemoveProduct={async (product) => {
              if (product.familia_id) {
                showToast('Esta opção pertence a um produto com sabores ou tamanhos. Edite o produto principal para alterar sua disponibilidade.', 'error');
                return;
              }
              if (!await actionDialog.ask(`Remover "${product.nome}" dos canais de venda? O histórico das vendas será preservado.`))
                return;
              try {
                const response = await fetch(`${apiBaseUrl}/produtos/${product.id}`, {
                  method: 'DELETE',
                  headers: authHeaders,
                });
                if (!response.ok) throw new Error('Não foi possível remover o produto.');
                invalidateCatalogCaches();
                await fetchProdutos();
                showToast('Produto removido dos canais de venda.');
              } catch (error) {
                showToast(error instanceof Error ? error.message : 'Erro ao remover produto.', 'error');
              }
            }}
            onToggleProduct={async (product, ativo) => {
              setOptimisticOverrides((current) => ({
                ...current,
                [product.id]: { ...current[product.id], ativo },
              }));
              const response = await fetch(`${apiBaseUrl}/produtos/${product.id}`, {
                method: 'PUT',
                headers: { ...authHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ ativo }),
              });
              if (!response.ok) {
                setOptimisticOverrides((current) => {
                  const next = { ...current };
                  delete next[product.id];
                  return next;
                });
                showToast('Não foi possível atualizar a disponibilidade.', 'error');
                return;
              }
              await fetchProdutos();
              showToast(ativo ? 'Produto publicado.' : 'Produto pausado.');
            }}
            onToggleHighlight={handleToggleHighlight}
            onQuickPriceUpdate={handleQuickPriceUpdate}
            onSetCategoryAvailability={async (productIds, ativo) => {
              const response = await fetch(`${apiBaseUrl}/produtos/disponibilidade`, {
                method: 'PATCH',
                headers: { ...authHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ produto_ids: productIds, ativo }),
              });
              if (!response.ok) {
                showToast('Não foi possível atualizar a categoria.', 'error');
                return;
              }
              await fetchProdutos();
              showToast(ativo ? 'Produtos disponibilizados.' : 'Produtos pausados.');
            }}
            onBatchEdit={async (productIds, update: BatchEditPayload) => {
              const response = await fetch(`${apiBaseUrl}/produtos/edicao-lote`, {
                method: 'PATCH',
                headers: { ...authHeaders, 'Content-Type': 'application/json' },
                body: JSON.stringify({ produto_ids: productIds, ...update }),
              });
              const payload = await response.json().catch(() => ({}));
              if (!response.ok) {
                showToast(payload.detail || 'Não foi possível editar os produtos selecionados.', 'error');
                return false;
              }
              invalidateCatalogCaches();
              await fetchProdutos();
              if (update.reajuste_percentual !== undefined) {
                const prefix = update.reajuste_percentual > 0 ? '+' : '';
                showToast(`Preços reajustados em ${prefix}${update.reajuste_percentual}%.`);
              } else if (update.reajuste_valor !== undefined) {
                const prefix = update.reajuste_valor > 0 ? '+' : '';
                showToast(`Preços ajustados em ${prefix}R$ ${update.reajuste_valor.toFixed(2)}.`);
              } else if (update.preco_fixo !== undefined) {
                showToast(`Preço fixo R$ ${update.preco_fixo.toFixed(2)} aplicado.`);
              } else if (update.adicionar_grupos_modificadores_ids?.length) {
                showToast('Grupo de complementos vinculado aos produtos.');
              } else if (update.remover_grupos_modificadores_ids?.length) {
                showToast('Grupo de complementos desvinculado dos produtos.');
              } else if (update.destaque !== undefined) {
                showToast(update.destaque ? 'Produtos marcados como destaque.' : 'Destaque removido dos produtos.');
              } else {
                showToast('Produtos movidos de categoria.');
              }
              return true;
            }}
            focusCategoryId={cardapioCategoryFocus}
            onFocusCategoryHandled={() => setCardapioCategoryFocus(null)}
          />
        </div>
      )}
      {activeTab === 'cardapio' && activeSubTab === 'categorias' && (
        <div className="space-y-4">
          <OperationalBanner
            id="menu-categories-heading"
            eyebrow="FLUXO DE PREPARO"
            title="Cada pedido"
            accent="vai ao lugar certo"
            description={hasPrinting
              ? "Escolha quais categorias imprimem na cozinha, no bar ou não precisam de via de preparo."
              : "Escolha quais categorias aparecem na Cozinha, no Bar ou seguem direto sem uma etapa de preparo."}
            metrics={[
              { label: 'categorias', value: apiCategorias.length },
              {
                label: 'cozinha',
                value: apiCategorias.filter((category) => category.destino_impressao === 'COZINHA').length,
              },
              { label: 'bar', value: apiCategorias.filter((category) => category.destino_impressao === 'BAR').length },
              {
                label: hasPrinting ? 'não imprimir' : 'sem preparo',
                value: apiCategorias.filter((category) => category.destino_impressao === 'NENHUM').length,
              },
            ]}
          />
          <CardapioCategoriasTab
            apiCategorias={apiCategorias}
            apiProdutos={apiProdutos}
            apiBaseUrl={apiBaseUrl}
            authHeaders={authHeaders}
            hasPrinting={hasPrinting}
            fetchCategorias={fetchCategorias}
            showToast={showToast}
            onManageProducts={(categoryId) => {
              setCardapioCategoryFocus(categoryId);
              setActiveSubTab('produtos');
            }}
          />
        </div>
      )}
      {activeTab === 'cardapio' && ['complementos', 'adicionais', 'modificadores'].includes(activeSubTab) && (
        <div className="space-y-4">
          <ComplementosTab
            apiBaseUrl={apiBaseUrl}
            authHeaders={authHeaders}
            produtos={apiProdutos}
            marmitariaCadastro={isMarmitaria}
            onShowNotification={(msg, type) => showToast(msg, type === 'error' ? 'error' : 'success')}
            onGroupsChanged={() => {
              customizationGroupsCacheRef.current = null;
            }}
          />
        </div>
      )}
      {activeTab === 'cardapio' && activeSubTab === 'promocoes' && (
        <CashierPromotionsHub
          apiBaseUrl={apiBaseUrl}
          authHeaders={authHeaders}
          produtos={apiProdutos}
          hasCoupons={hasCoupons}
          hasLoyalty={hasLoyalty}
          onNavigate={
            setActiveTab
              ? (tab, subTab) => {
                  setActiveTab(tab);
                  setActiveSubTab(subTab);
                }
              : undefined
          }
        />
      )}
      {reuseMenuId && (() => {
        const search = reuseSearch.trim().toLocaleLowerCase('pt-BR');
        const candidates = apiProdutos.filter(product =>
          !product.familia_id && !(isMarmitaria && isMarmita(product))
          && !productIsInMenu(product, reuseMenuId)
          && product.nome.toLocaleLowerCase('pt-BR').includes(search));
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
            onKeyDown={(event) => { if (event.key === 'Escape' && !reuseSaving) setReuseMenuId(null); }}>
            <div role="dialog" aria-modal="true" aria-labelledby="reuse-product-title"
              className="w-full max-w-md max-h-[80dvh] overflow-y-auto rounded-2xl border border-koma-border bg-koma-card p-4 space-y-3">
              <h3 id="reuse-product-title" className="font-bold">
                Adicionar a {cardapios?.find(menu => menu.id === reuseMenuId)?.nome}
              </h3>
              <p className="text-sm text-koma-muted">O produto mantém o mesmo preço e as mesmas opções.</p>
              <input autoFocus aria-label="Buscar produto existente" value={reuseSearch}
                onChange={(event) => { setReuseSearch(event.target.value); setReuseProductId(null); }}
                placeholder="Buscar pelo nome"
                className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3" />
              <ul className="space-y-1">
                {candidates.slice(0, 20).map(product => (
                  <li key={product.id}>
                    <label className="flex min-h-11 items-center gap-2 rounded-xl border border-koma-border px-3 text-sm hover:bg-koma-raised">
                      <input type="radio" name="reuse-product" disabled={reuseSaving}
                        checked={reuseProductId === product.id} onChange={() => { setReuseProductId(product.id); setReuseError(''); }}
                        className="h-4 w-4 accent-[var(--koma-action-bg)]" />
                      {product.nome}{product.ativo === false ? ' (pausado)' : ''}
                    </label>
                  </li>
                ))}
              </ul>
              {candidates.length > 20 && <p className="text-sm text-koma-muted">Digite o nome para refinar a busca.</p>}
              {!candidates.length && <p className="text-sm text-koma-muted">Nenhum produto disponível para adicionar.</p>}
              {reuseError && <p role="alert" className="text-sm" style={{ color: 'var(--koma-danger-text)' }}>{reuseError}</p>}
              <div className="flex justify-end gap-2">
                <button type="button" disabled={reuseSaving} className="min-h-11 px-2" onClick={() => setReuseMenuId(null)}>Cancelar</button>
                <button type="button" disabled={reuseSaving || !reuseProductId}
                  className="min-h-11 rounded-xl px-4 text-sm font-bold disabled:opacity-50"
                  style={{ background: 'var(--koma-action-bg)', color: 'var(--koma-action-text)' }}
                  onClick={async () => {
                    if (!reuseProductId || reuseSaving) return;
                    setReuseSaving(true);
                    setReuseError('');
                    try {
                      const response = await fetch(
                        `${apiBaseUrl}/produtos/${encodeURIComponent(reuseProductId)}/cardapios/${encodeURIComponent(reuseMenuId)}`,
                        { method: 'PUT', headers: authHeaders },
                      );
                      if (!response.ok) {
                        const body = await response.json().catch(() => null);
                        throw new Error(typeof body?.detail === 'string' ? body.detail : 'Não foi possível adicionar o produto.');
                      }
                      invalidateCatalogCaches();
                      setReuseMenuId(null);
                      showToast('Produto adicionado ao cardápio.', 'success');
                      await fetchProdutos();
                    } catch (error) {
                      setReuseError(error instanceof Error ? error.message : 'Não foi possível adicionar o produto. Tente novamente.');
                    } finally {
                      setReuseSaving(false);
                    }
                  }}>
                  {reuseSaving ? 'Adicionando…' : 'Adicionar ao cardápio'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
      {showProductType && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
        <div role="dialog" aria-modal="true" aria-label="Novo produto" className="w-full max-w-md rounded-2xl border border-koma-border bg-koma-card p-5 space-y-4">
          <h3 className="font-bold">O que você quer adicionar?</h3>
          <div className="grid gap-3">
            <button disabled={creatingType} type="button" className="rounded-xl border border-koma-border p-3 text-left" onClick={() => { setFocusMarmitaId(null); setShowProductType(false); setShowMarmitaCreate(true); }}>Marmita<span className="block text-sm text-koma-muted">Escolha P, M ou G, informe o preço e defina a composição deste tamanho.</span></button>
            {(['Sobremesas', 'Bebidas'] as const).map(kind => <button key={kind} disabled={creatingType} type="button" className="rounded-xl border border-koma-border p-3 text-left" onClick={async () => {
              setCreatingType(true);
              try {
                let category = apiCategorias.find(item => item.nome.trim().toLocaleLowerCase('pt-BR') === kind.toLocaleLowerCase('pt-BR'));
                if (!category) {
                  const response = await fetch(`${apiBaseUrl}/produtos/categorias`, { method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: kind.toLowerCase(), nome: kind, destino_impressao: 'NENHUM' }) });
                  const data = await response.json().catch(() => null);
                  if (!response.ok) throw new Error(data?.detail || 'Não foi possível preparar a categoria. Tente novamente.');
                  category = data;
                  await fetchCategorias();
                }
                startProduct();
                setProdFormCategoriaId(category!.id);
                setShowProductType(false);
              } catch (error) { showToast(error instanceof Error ? error.message : 'Falha ao preparar produto.', 'error'); }
              finally { setCreatingType(false); }
            }}>{kind === 'Sobremesas' ? 'Sobremesa' : 'Bebida'}<span className="block text-sm text-koma-muted">{kind === 'Sobremesas' ? 'Pudim, bolo e outras sobremesas.' : 'Sucos, refrigerantes e outras bebidas.'}</span></button>)}
          </div>
          <button disabled={creatingType} type="button" onClick={() => setShowProductType(false)}>Cancelar</button>
        </div>
      </div>}
      {showMarmitaCreate && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
        <div role="dialog" aria-modal="true" aria-label="Nova marmita" className="w-full max-w-xl max-h-[90dvh] overflow-y-auto rounded-2xl border border-koma-border bg-koma-card p-4 space-y-3">
          <MarmitariaTamanhos createOnly={!focusMarmitaId} apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} notify={showToast} focusProductId={focusMarmitaId} onFocusHandled={() => setFocusMarmitaId(null)} catalogVersion={JSON.stringify(apiProdutos.map(product => [product.id, product.nome, product.preco, product.ativo]))} onSaved={async () => { await Promise.all([fetchProdutos(), fetchCategorias()]); setShowMarmitaCreate(false); }} />
          <button type="button" onClick={() => setShowMarmitaCreate(false)}>Fechar</button>
        </div>
      </div>}
      {showProductModal && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget && !isLoading) setShowProductModal(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !isLoading && !showCategoryModal) {
              e.stopPropagation();
              setShowProductModal(false);
            }
          }}
          className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-0 sm:p-4 overflow-hidden cursor-pointer"
        >
          <div
            ref={productModalRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="product-modal-title"
            onKeyDown={(event) => {
              if (event.key !== 'Tab') return;
              const controls = Array.from(
                event.currentTarget.querySelectorAll<HTMLElement>(
                  'button, input, select, textarea, summary, a[href], [tabindex]:not([tabindex="-1"])',
                ),
              ).filter((control) => !control.matches(':disabled') && control.getClientRects().length > 0);
              const first = controls[0];
              const last = controls.at(-1);
              if (!first) return;
              if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) {
                event.preventDefault();
                last?.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
              }
            }}
            className="cashier-product-modal flex h-[100dvh] w-full max-w-3xl lg:max-w-5xl flex-col overflow-hidden bg-koma-card border-0 sm:h-auto sm:border border-koma-border rounded-none sm:rounded-3xl max-h-[100dvh] sm:max-h-[calc(100dvh-2rem)] text-left shadow-2xl relative animate-scale-in cursor-default focus:outline-none"
          >
            <div className="sticky top-0 z-20 shrink-0 flex min-h-14 items-center justify-between border-b border-koma-border bg-koma-card px-4 py-2.5 sm:min-h-0 sm:px-6 sm:py-3.5">
              <div className="min-w-0 pr-2">
                <div className="flex items-center gap-2">
                  <h3
                    id="product-modal-title"
                    className="text-base font-bold text-koma-foreground"
                    style={{ fontFamily: 'var(--koma-font-display)' }}
                  >
                    {editingProduct ? 'Editar produto' : 'Novo produto'}
                  </h3>
                  {editingProduct && (
                    <span className="rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 font-mono text-xs text-koma-muted">
                      #{editingProduct.id}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate text-xs text-koma-muted">
                  {editingProduct ? editingProduct.nome : 'Nome, categoria e preço para começar.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowProductModal(false)}
                aria-label="Fechar"
                className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-koma-border text-koma-subtle hover:text-koma-foreground transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              >
                <X size={16} />
              </button>
            </div>

            {!isMarmitaria && (() => {
              const selectedCategoryObj = apiCategorias.find((cat) => cat.id === prodFormCategoriaId);
              const routeCode = (selectedCategoryObj?.destino_impressao || 'COZINHA').toUpperCase();
              const routeLabel = routeCode === 'BAR' ? 'Bar' : routeCode === 'NENHUM' ? 'Sem preparo' : 'Cozinha';
              const selectedMenuIds = [prodFormCardapioId, ...prodFormExtraMenuIds].filter(Boolean);
              const menuNames = (cardapios || [])
                .filter((menu) => selectedMenuIds.includes(menu.id))
                .map((menu) => menu.nome);
              const numericPrice = Number(prodFormPreco || 0);
              const missingPrice = !hasVariants && !prodFormSomentePromocao && numericPrice <= 0;
              return (
                <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] px-4 pt-2 sm:flex-wrap sm:px-6 sm:pt-2.5 text-xs" aria-label="Resumo rápido do cadastro">
                  <button
                    type="button"
                    onClick={() => setProductEditorTab('venda')}
                    className="inline-flex min-h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                    style={
                      prodFormAtivo
                        ? { background: 'var(--koma-success-bg)', borderColor: 'var(--koma-success-border)', color: 'var(--koma-success-text)' }
                        : { background: 'var(--koma-danger-bg)', borderColor: 'var(--koma-danger-border)', color: 'var(--koma-danger-text)' }
                    }
                  >
                    {prodFormAtivo ? 'À venda' : 'Pausado'}
                  </button>
                  {!hasVariants && (
                    <button
                      type="button"
                      onClick={() => setProductEditorTab(missingPrice ? 'produto' : 'venda')}
                      className="inline-flex min-h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold tabular-nums transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                      style={
                        missingPrice
                          ? { background: 'var(--koma-warning-bg)', borderColor: 'var(--koma-warning-border)', color: 'var(--koma-warning-text)' }
                          : { background: 'var(--koma-surface-raised)', borderColor: 'var(--koma-border-default)', color: 'var(--koma-text-primary)' }
                      }
                    >
                      {missingPrice
                        ? 'Sem preço'
                        : numericPrice.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                    </button>
                  )}
                  {cardapios && cardapios.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setProductEditorTab('venda')}
                      className="inline-flex min-h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-koma-border bg-koma-raised px-2.5 py-0.5 text-[11px] font-semibold text-koma-secondary transition-colors hover:text-koma-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                    >
                      <Layers size={11} aria-hidden="true" />
                      <span>{menuNames.length > 0 ? menuNames.join(', ') : 'Sem cardápio'}</span>
                    </button>
                  )}
                  {selectedCategoryObj && (
                    <span className="inline-flex min-h-7 shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-koma-border bg-koma-panel px-2.5 py-0.5 text-[11px] font-medium text-koma-muted">
                      <ChefHat size={11} aria-hidden="true" />
                      <span>Preparo: {routeLabel}</span>
                    </span>
                  )}
                </div>
              );
            })()}

            {!isMarmitaria && (
              <div role="tablist" aria-label="Seções do produto"
                className="shrink-0 flex gap-1 overflow-x-auto [scrollbar-width:thin] border-b border-koma-border bg-koma-card px-4 py-1.5 sm:px-6 sm:py-2">
                {productEditorSections.map(([tab, label], index) => (
                  <button key={tab} type="button" role="tab"
                    id={`${editorSectionId}-tab-${tab}`}
                    aria-controls={`${editorSectionId}-panel-${tab}`}
                    aria-selected={productEditorTab === tab}
                    tabIndex={productEditorTab === tab ? 0 : -1}
                    onClick={() => setProductEditorTab(tab)}
                    onKeyDown={event => {
                      const count = productEditorSections.length;
                      const next = event.key === 'ArrowRight' ? (index + 1) % count
                        : event.key === 'ArrowLeft' ? (index + count - 1) % count
                        : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : null;
                      if (next === null) return;
                      event.preventDefault();
                      setProductEditorTab(productEditorSections[next][0]);
                      const button = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next];
                      button?.focus();
                    }}
                    className={`min-h-11 flex-1 shrink-0 rounded-lg border px-2 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)] ${productEditorTab === tab
                      ? 'border-transparent'
                      : 'border-transparent text-koma-secondary hover:bg-koma-raised'}`}
                    style={
                      productEditorTab === tab
                        ? {
                            background: 'var(--kc-chrome-selected, var(--koma-action-bg))',
                            color: 'var(--kc-chrome-on-selected, var(--koma-action-text))',
                          }
                        : undefined
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            <form noValidate
              onChange={() => { if (editorIssue) setEditorIssue(null); }}
              onSubmit={async (e) => {
                e.preventDefault();
                const submitter = (e.nativeEvent as SubmitEvent).submitter;
                const openComposition = submitter instanceof HTMLButtonElement && submitter.value === 'composition';
                if (isLoading) return;
                // Hidden tabs cannot rely on native required-field validation.
                // Validate the basic draft before any request, then show its tab.
                if (!prodFormNome.trim()) return flagField('produto', 'product-name', 'Digite o nome do produto.');
                if (!prodFormCategoriaId) return flagField('produto', 'product-category', 'Escolha uma categoria.');
                if (!hasVariants && (prodFormPreco === '' || !Number.isFinite(Number(prodFormPreco)) || Number(prodFormPreco) < 0)) {
                  return flagField('produto', 'product-price', 'Informe um preço de venda válido.');
                }
                if (hasVariants && !isMarmitaria) {
                  const labels = new Set<string>();
                  if (!variantRows.length) return flagField('variacoes', 'product-add-variant', 'Adicione pelo menos uma variação.');
                  for (const [index, row] of variantRows.entries()) {
                    const label = row.rotulo.trim().toLocaleLowerCase('pt-BR');
                    if (!label) return flagField('variacoes', `variant-name-${index}`, 'Dê um nome a esta variação.');
                    if (labels.has(label)) return flagField('variacoes', `variant-name-${index}`, 'Já existe uma variação com esse nome.');
                    labels.add(label);
                    if (!Number.isFinite(Number(row.preco)) || Number(row.preco) <= 0) {
                      return flagField('variacoes', `variant-price-${index}`, 'Informe um preço maior que zero para esta variação.');
                    }
                  }
                }
                const regularPriceNum = Number(prodFormPreco || 0);
                const hasPromoPriceInput = prodFormPrecoPromocional !== '' && prodFormPrecoPromocional !== null;
                const promoPriceNum = hasPromoPriceInput ? Number(prodFormPrecoPromocional) : null;
                if (!hasVariants && hasPromoPriceInput) {
                  if (!Number.isFinite(promoPriceNum) || promoPriceNum! <= 0 || promoPriceNum! >= regularPriceNum) {
                    return flagField('venda', 'product-promo-price', 'O preço promocional deve ser menor que o preço normal. Você também pode remover o desconto.');
                  }
                }
                setIsLoading(true);
                try {
                  const preparedImage = prodFormImageFile
                    ? await prepareImageUpload(prodFormImageFile, 'products') : null;
                  const payload = {
                    nome: prodFormNome.trim(),
                    categoria_id: prodFormCategoriaId,
                    preco: regularPriceNum,
                    preco_promocional: !hasVariants ? promoPriceNum : null,
                    destaque: prodFormDestaque,
                    selo: prodFormSelo || null,
                    descricao: prodFormDescricao.trim(),
                    imagem: prodFormImageRemoveRequested ? prodFormOriginalImagem : prodFormImagem.trim(),
                    imagens_galeria: [],
                    ativo: prodFormAtivo,
                    somente_promocao: prodFormSomentePromocao,
                    cardapio_id: prodFormCardapioId || null,
                    ...(!editingProduct
                      || prodFormCardapioId !== (editingProduct.cardapio_id || '')
                      || JSON.stringify([...prodFormExtraMenuIds].sort()) !== JSON.stringify([...(editingProduct.cardapios_extras_ids || [])].sort())
                      ? { cardapios_extras_ids: prodFormExtraMenuIds }
                      : {}),
                  };

                  if (hasVariants && !isMarmitaria) {
                    if (prodFormExtraMenuIds.length > 0) {
                      showToast('Deixe o produto em um só cardápio antes de criar variações.', 'error');
                      return;
                    }
                    if (loadingFamily || familyError || loadingCustomizations || !customizationsLoaded || customizationError) {
                      showToast(familyError || customizationError || 'Conclua o carregamento das opções antes de salvar.', 'error');
                      return;
                    }
                    // A family is only presentation. Each variant is a real
                    // sellable SKU with independent price, inventory and order ID.
                    const familyPayload = {
                      nome: payload.nome,
                      descricao: payload.descricao,
                      eixo: variantAxis,
                      categoria_id: payload.categoria_id,
                      cardapio_id: payload.cardapio_id,
                      imagem: familyImage,
                      variantes: variantRows.map(row => ({
                        ...(row.produto_id ? { produto_id: row.produto_id } : {}),
                        rotulo: row.rotulo.trim(),
                        preco: Number(row.preco),
                        ativo: row.ativo,
                      })),
                      grupo_ids: selectedCustomizationIds,
                      grupos_anteriores: previousCustomizationIds,
                    };
                    const familyResponse = await fetch(
                      `${apiBaseUrl}/produto-familias${editingFamilyId ? `/${encodeURIComponent(editingFamilyId)}` : ''}`,
                      {
                        method: editingFamilyId ? 'PUT' : 'POST',
                        headers: { ...authHeaders, 'Content-Type': 'application/json' },
                        body: JSON.stringify(familyPayload),
                      },
                    );
                    const family = await familyResponse.json().catch(() => ({}));
                    if (!familyResponse.ok) {
                      showToast(family.detail || 'Não foi possível salvar os sabores ou tamanhos.', 'error');
                      return;
                    }
                    // The family and shared choices commit together. If an
                    // optional photo upload fails, retry updates the same IDs.
                    setEditingFamilyId(String(family.id));
                    setPreviousCustomizationIds(family.grupo_ids || selectedCustomizationIds);
                    setVariantRows((family.variantes || []).map((variant: {
                      produto_id: string; rotulo: string; preco: number; ativo: boolean;
                    }) => ({
                      produto_id: variant.produto_id, rotulo: variant.rotulo,
                      preco: variant.preco, ativo: variant.ativo,
                    })));
                    const firstSkuId = family.variantes?.[0]?.produto_id;
                    if (firstSkuId && (preparedImage || prodFormImageRemoveRequested)) {
                      const formData = new FormData();
                      if (preparedImage) formData.append('file', preparedImage);
                      const imageResponse = await fetch(
                        `${apiBaseUrl}/api/cardapio-digital/assets/product/${encodeURIComponent(firstSkuId)}`,
                        {
                          method: preparedImage ? 'POST' : 'DELETE',
                          headers: buildMultipartUploadHeaders(authHeaders),
                          ...(preparedImage ? { body: formData } : {}),
                        },
                      );
                      const imageData = await imageResponse.json().catch(() => ({}));
                      if (!imageResponse.ok) {
                        await fetchProdutos();
                        showToast(imageData.detail || 'Opções salvas, mas a foto não foi atualizada. Tente novamente.', 'error');
                        return;
                      }
                      resetProductImageState(String(imageData.imagem || ''));
                    }
                    invalidateCatalogCaches();
                    await fetchProdutos();
                    setShowProductModal(false);
                    showToast('Produto e opções salvos. Cada opção tem seu próprio preço.');
                    return;
                  }

                  let res;
                  if (editingProduct) {
                    res = await fetch(`${apiBaseUrl}/produtos/${editingProduct.id}`, {
                      method: 'PUT',
                      headers: { ...authHeaders, 'Content-Type': 'application/json' },
                      body: JSON.stringify(payload),
                    });
                  } else {
                    res = await fetch(`${apiBaseUrl}/produtos/`, {
                      method: 'POST',
                      headers: { ...authHeaders, 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        id: prodFormId.trim() || suggestedProductCode,
                        ...payload,
                      }),
                    });
                  }

                  const savedProduct = await res.json().catch(() => ({}));
                  if (!res.ok) {
                    if (res.status === 409 && typeof savedProduct.detail === 'string'
                        && savedProduct.detail.includes('último produto à venda')) {
                      flagField('venda', 'product-menu-memberships', savedProduct.detail);
                      return;
                    }
                    showToast(savedProduct.detail || 'Não foi possível salvar o produto.', 'error');
                    return;
                  }

                  const savedProductId = String(
                    savedProduct.id || editingProduct?.id || prodFormId.trim() || suggestedProductCode,
                  );

                  // Um cadastro, dois recursos: o SKU é salvo primeiro; os vínculos
                  // diretos são atualizados com verificação de concorrência.
                  // Se a segunda etapa falhar, mantemos o editor aberto e editamos
                  // o produto recém-criado, evitando criar uma duplicata no retry.
                  const selected = [...selectedCustomizationIds].sort();
                  const previous = [...previousCustomizationIds].sort();
                  const changedLinks = customizationsLoaded
                    && (selected.length !== previous.length
                      || selected.some((id, index) => id !== previous[index]));
                  if (changedLinks) {
                    const linkResponse = await fetch(
                      `${apiBaseUrl}/produtos/${encodeURIComponent(savedProductId)}/personalizacoes`,
                      {
                        method: 'PUT',
                        headers: { ...authHeaders, 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          grupo_ids: selected,
                          grupos_diretos_anteriores: previous,
                        }),
                      },
                    );
                    if (!linkResponse.ok) {
                      const errorPayload = await linkResponse.json().catch(() => ({}));
                      setEditingProduct(savedProduct);
                      setProdFormId(savedProductId);
                      await fetchProdutos();
                      showToast(
                        `Produto salvo, mas as personalizações não foram vinculadas: ${errorPayload.detail || 'Reabra o cadastro e tente novamente.'}`,
                        'error',
                      );
                      return;
                    }
                    setPreviousCustomizationIds(selected);
                    customizationGroupsCacheRef.current = null;
                  }

                  if (preparedImage) {
                    const formData = new FormData();
                    formData.append('file', preparedImage);
                    const imageResponse = await fetch(
                      `${apiBaseUrl}/api/cardapio-digital/assets/product/${encodeURIComponent(savedProductId)}`,
                      {
                        method: 'POST',
                        headers: buildMultipartUploadHeaders(authHeaders),
                        body: formData,
                      },
                    );
                    const imagePayload = await imageResponse.json().catch(() => ({}));
                    if (!imageResponse.ok) {
                      await fetchProdutos();
                      setEditingProduct(savedProduct);
                      setProdFormId(savedProductId);
                      showToast(
                        imagePayload.detail || 'Produto salvo, mas não foi possível enviar a foto. Tente novamente.',
                        'error',
                      );
                      return;
                    }
                    setProdFormImagem(String(imagePayload.imagem || ''));
                    setProdFormOriginalImagem(String(imagePayload.imagem || ''));
                    setProdFormImageFile(null);
                    setProdFormImagePreview('');
                    setProdFormImageRemoveRequested(false);
                  } else if (prodFormImageRemoveRequested && prodFormOriginalImagem) {
                    const imageResponse = await fetch(
                      `${apiBaseUrl}/api/cardapio-digital/assets/product/${encodeURIComponent(savedProductId)}`,
                      {
                        method: 'DELETE',
                        headers: authHeaders,
                      },
                    );
                    const imagePayload = await imageResponse.json().catch(() => ({}));
                    if (!imageResponse.ok) {
                      await fetchProdutos();
                      setEditingProduct(savedProduct);
                      setProdFormId(savedProductId);
                      showToast(
                        imagePayload.detail || 'Produto salvo, mas não foi possível remover a foto. Tente novamente.',
                        'error',
                      );
                      return;
                    }
                    resetProductImageState('');
                  }

                  await fetchProdutos();
                  setShowProductModal(false);
                  showToast(editingProduct ? 'Produto atualizado.' : 'Produto criado.');
                  if (openComposition) { setFocusMarmitaId(savedProductId); setShowMarmitaCreate(true); }
                } catch (err) {
                  console.error(err);
                  showToast('Erro de conexão ao salvar produto.', 'error');
                } finally {
                  setIsLoading(false);
                }
              }}
              className="flex min-h-0 flex-1 flex-col text-xs"
            >
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 sm:px-6 sm:py-4">
              <div className={!isMarmitaria ? 'grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(18rem,1fr)] lg:items-start lg:gap-5' : 'space-y-4'}>
              <div className="min-w-0 space-y-4">
              <div {...sectionProps('produto')} className="space-y-3 sm:space-y-4">
              {renderSectionIntro('produto')}
              {apiCategorias.length === 0 && (
                <div
                  className="flex items-center justify-between gap-3 rounded-xl border p-3 text-xs"
                  style={{
                    background: 'var(--koma-warning-bg)',
                    borderColor: 'var(--koma-warning-border)',
                    color: 'var(--koma-warning-text)',
                  }}
                >
                  <span>{isMarmitaria ? 'Crie uma categoria, como Sobremesas ou Bebidas, para este produto.' : 'Crie uma categoria antes de salvar o primeiro produto.'}</span>
                  <button
                    type="button"
                    onClick={() => setShowCategoryModal(true)}
                    className="shrink-0 font-bold underline underline-offset-2"
                  >
                    Criar categoria
                  </button>
                </div>
              )}

              {isMarmitaria && <p className="text-sm text-koma-muted">{editingProduct && isMarmita(editingProduct) ? 'Edite preço, foto e descrição aqui. A quantidade de proteínas, guarnições e saladas é configurada nesta quentinha, em Produtos.' : 'Cadastre aqui sobremesas e bebidas. Todos aparecem na mesma lista de produtos.'}</p>}
              {isMarmitaria && editingProduct && isMarmita(editingProduct) && (
                <div className="space-y-2">
                  <button
                    type="submit"
                    name="nextAction"
                    value="composition"
                    disabled={isLoading}
                    className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition disabled:cursor-not-allowed disabled:opacity-50"
                    style={{
                      background: 'var(--koma-success-bg)',
                      borderColor: 'var(--koma-success-border)',
                      color: 'var(--koma-success-text)',
                    }}
                  >
                    <span>
                      <strong className="block text-sm">Salvar e configurar composição da quentinha</strong>
                      <span aria-hidden="true" className="mt-0.5 block text-xs font-medium text-koma-muted">Defina os limites de proteínas, guarnições e saladas deste tamanho.</span>
                    </span>
                    <span aria-hidden="true" className="text-lg font-black">→</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFocusMarmitaId(editingProduct.id);
                      setShowProductModal(false);
                      setShowMarmitaCreate(true);
                    }}
                    disabled={isLoading}
                    className="block w-full text-right text-xs font-semibold underline underline-offset-2"
                    style={{ color: 'var(--koma-success-text)' }}
                  >
                    Abrir composição diretamente sem salvar dados básicos
                  </button>
                </div>
              )}
              <div className="space-y-1.5">
                <label
                  htmlFor="product-name"
                  className="text-xs font-bold text-koma-secondary block"
                >
                  Nome do produto
                </label>
                <input
                  type="text"
                  id="product-name"
                  {...issueProps('product-name')}
                  readOnly={isMarmitaria && Boolean(editingProduct) && isMarmita(editingProduct)}
                  required={isMarmitaria || productEditorTab === 'produto'}
                  placeholder={isMarmitaria ? 'Ex: Pudim ou refrigerante' : 'Ex: Cheeseburger Duplo'}
                  value={prodFormNome}
                  onChange={(e) => setProdFormNome(e.target.value)}
                  className="min-h-11 w-full px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-base sm:text-xs text-koma-foreground focus:outline-none focus:border-koma-border-strong"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {!hasVariants && <div className="space-y-1.5">
                  <label
                    htmlFor="product-price"
                    className="text-xs font-bold text-koma-secondary block"
                  >
                    Preço de venda
                  </label>
                  <MoneyInput
                    id="product-price"
                  {...issueProps('product-price')}
                    required={isMarmitaria || productEditorTab === 'produto'}
                    placeholder="25.90"
                    value={prodFormPreco}
                    onValueChange={setProdFormPreco}
                    className="min-h-11 w-full px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-sm text-koma-foreground tabular-nums focus:outline-none focus:border-koma-border-strong"
                  />
                </div>}
                <div className="space-y-1.5">
                  <label
                    htmlFor="product-category"
                    className="text-xs font-bold text-koma-secondary block"
                  >
                    Categoria
                  </label>
                  <div className="flex gap-1.5">
                    <select
                      id="product-category"
                  {...issueProps('product-category')}
                      disabled={Boolean(editingFamilyId) || (isMarmitaria && Boolean(editingProduct) && isMarmita(editingProduct))}
                      required={isMarmitaria || productEditorTab === 'produto'}
                      value={prodFormCategoriaId}
                      onChange={(e) => setProdFormCategoriaId(e.target.value)}
                      className="min-h-11 flex-1 px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-sm text-koma-foreground focus:outline-none focus:border-koma-border-strong"
                    >
                      <option value="" disabled>
                        Selecione...
                      </option>
                      {apiCategorias.filter(cat => !isMarmitaria || !isMarmitaCategory(cat) || editingProduct?.categoria_id === cat.id).map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.nome}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setShowCategoryModal(true)}
                      disabled={Boolean(editingFamilyId)}
                      title="Criar nova categoria"
                      aria-label="Criar nova categoria"
                      className="inline-flex min-h-11 items-center gap-1 px-3 border rounded-xl font-bold text-xs cursor-pointer transition-colors"
                      style={{
                        background: 'var(--koma-success-bg)',
                        borderColor: 'var(--koma-success-border)',
                        color: 'var(--koma-success-text)',
                      }}
                    >
                      <Plus size={14} /> Nova
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="product-description"
                  className="text-xs font-bold text-koma-secondary block"
                >
                  Descrição para o cliente
                </label>
                <textarea
                  id="product-description"
                  placeholder={isMarmitaria ? 'Ex: Pudim caseiro, fatia individual.' : 'Hambúrguer bovino 150g, queijo cheddar derretido...'}
                  value={prodFormDescricao}
                  onChange={(e) => setProdFormDescricao(e.target.value)}
                  rows={2}
                  className="w-full px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-base sm:text-xs text-koma-foreground focus:outline-none focus:border-koma-border-strong"
                />
                <p className="hidden text-xs text-koma-muted sm:block">
                  {isMarmitaria ? 'Descreva o produto que o cliente vai receber.' : 'Use uma frase curta com os principais ingredientes. Ela também ajuda na busca.'}
                </p>
              </div>



              </div>
              <div {...sectionProps('variacoes')} className="space-y-3 sm:space-y-4">
              {renderSectionIntro('variacoes')}
              {!isMarmitaria && (
                <section aria-label="Sabores e tamanhos do produto" className="space-y-3 rounded-xl border border-koma-border bg-koma-panel p-3">
                  <label className="flex min-h-11 items-center justify-between gap-3 text-xs font-bold text-koma-foreground">
                    <span>Este produto tem sabores ou tamanhos?</span>
                    <input type="checkbox" role="switch" aria-label="Este produto tem sabores ou tamanhos?"
                      className="h-4 w-4 accent-[var(--koma-action-bg)]" checked={hasVariants} disabled={Boolean(editingFamilyId) || isLoading}
                      onChange={event => {
                        const enabled = event.target.checked;
                        setHasVariants(enabled);
                        setVariantRows(enabled
                          ? [{ ...(editingProduct?.id ? { produto_id: editingProduct.id } : {}),
                              rotulo: editingProduct ? editingProduct.nome : '',
                              preco: editingProduct ? Number(editingProduct.preco) : '', ativo: true }]
                          : []);
                        setExistingVariantId('');
                      }} />
                  </label>
                  {editingFamilyId && <p className="text-xs text-koma-muted">As opções estão vinculadas a este produto. Edite-as sem alterar os pedidos anteriores.</p>}
                  {loadingFamily && <p className="text-xs text-koma-muted">Carregando sabores e tamanhos…</p>}
                  {familyError && <p role="alert" className="text-xs" style={{ color: 'var(--koma-danger-text)' }}>{familyError}</p>}
                  {hasVariants && !loadingFamily && (
                    <>
                      <div className="flex gap-2" aria-label="Tipo de variação">
                        {(['sabor', 'tamanho'] as const).map(axis => (
                          <button key={axis} type="button" aria-pressed={variantAxis === axis}
                            onClick={() => setVariantAxis(axis)}
                            className={`min-h-11 flex-1 rounded-xl border px-3 text-xs font-bold transition-colors ${variantAxis === axis
                              ? 'border-transparent'
                              : 'border-koma-border bg-koma-card text-koma-secondary hover:text-koma-foreground'}`}
                            style={
                              variantAxis === axis
                                ? {
                                    background: 'var(--kc-chrome-selected, var(--koma-action-bg))',
                                    color: 'var(--kc-chrome-on-selected, var(--koma-action-text))',
                                  }
                                : undefined
                            }
                          >
                            {axis === 'sabor' ? 'Sabores' : 'Tamanhos'}
                          </button>
                        ))}
                      </div>
                      <div className="space-y-2">
                        {variantRows.map((row, index) => (
                          <div key={row.produto_id || `novo-${index}`} className="flex flex-col gap-2 rounded-xl border border-koma-border bg-koma-card p-2 sm:flex-row sm:items-center">
                            <label className="min-w-0 flex-1 text-xs font-bold text-koma-muted">
                              {variantAxis === 'sabor' ? 'Sabor' : 'Tamanho'} {index + 1}
                              <input id={`variant-name-${index}`} {...issueProps(`variant-name-${index}`)} required={productEditorTab === 'variacoes'} value={row.rotulo} aria-label={`Nome da opção ${index + 1}`}
                                onChange={event => setVariantRows(rows => rows.map((v, i) => i === index ? { ...v, rotulo: event.target.value } : v))}
                                placeholder={variantAxis === 'sabor' ? 'Carne de Sol' : 'Média · 300 g'}
                                className="mt-1 h-11 w-full rounded-lg border border-koma-border bg-koma-input px-3 text-sm font-normal text-koma-foreground" />
                            </label>
                            <label className="w-full text-xs font-bold text-koma-muted sm:w-32">
                              Preço
                              <MoneyInput id={`variant-price-${index}`} {...issueProps(`variant-price-${index}`)} value={row.preco} required={productEditorTab === 'variacoes'}
                                onValueChange={value => setVariantRows(rows => rows.map((v, i) => i === index ? { ...v, preco: value } : v))}
                                className="mt-1 h-11 w-full rounded-lg border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground tabular-nums" />
                            </label>
                            <label className="flex items-center gap-2 text-xs text-koma-muted sm:pt-4">
                              <input type="checkbox" checked={row.ativo}
                                onChange={event => setVariantRows(rows => rows.map((v, i) => i === index ? { ...v, ativo: event.target.checked } : v))} />
                              À venda
                            </label>
                            {!row.produto_id && variantRows.length > 1 && (
                              <button type="button" aria-label={`Remover opção ${index + 1}`}
                                onClick={() => setVariantRows(rows => rows.filter((_, i) => i !== index))}
                                className="grid h-11 w-11 place-items-center self-end rounded-lg hover:bg-koma-raised sm:self-auto"
                                style={{ color: 'var(--koma-danger-text)' }}>
                                <Trash2 size={15} />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                      <button type="button" id="product-add-variant" className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-card text-xs font-bold text-koma-secondary hover:text-koma-foreground"
                        onClick={() => setVariantRows(rows => [...rows, { rotulo: '', preco: '', ativo: true }])}>
                        <Plus size={15} /> Adicionar {variantAxis === 'sabor' ? 'sabor' : 'tamanho'}
                      </button>
                      {(() => {
                        const reusableVariants = apiProdutos.filter(product => !product.familia_id && !product.marmitaria_tamanho
                          && !product.somente_promocao && product.categoria_id === prodFormCategoriaId
                          && (product.cardapio_id || null) === (prodFormCardapioId || null)
                          && !variantRows.some(row => row.produto_id === product.id)
                          && product.id !== editingProduct?.id);
                        if (reusableVariants.length === 0) return null;
                        return (
                        <details className="rounded-xl border border-koma-border px-3 py-2">
                          <summary className="cursor-pointer text-xs font-bold text-koma-secondary">
                            Vincular produto já cadastrado ({reusableVariants.length} {reusableVariants.length === 1 ? 'disponível' : 'disponíveis'})
                          </summary>
                          <p className="mt-2 text-xs text-koma-muted">Mantém o cadastro, estoque e histórico do produto existente sem duplicar SKU.</p>
                          <div className="mt-2 flex flex-wrap gap-2">
                            <select aria-label="Selecionar produto existente" value={existingVariantId}
                              onChange={event => setExistingVariantId(event.target.value)}
                              className="min-h-11 min-w-0 flex-1 rounded-xl border border-koma-border bg-koma-input px-2 text-sm text-koma-foreground">
                              <option value="">Escolha um produto…</option>
                              {reusableVariants.map(product => (
                                <option key={product.id} value={product.id}>{product.nome} · R$ {Number(product.preco).toFixed(2).replace('.', ',')}</option>
                              ))}
                            </select>
                            <button type="button" disabled={!existingVariantId}
                              onClick={() => {
                                const product = apiProdutos.find(item => item.id === existingVariantId);
                                if (!product) return;
                                const linked = {
                                  produto_id: product.id, rotulo: product.nome,
                                  preco: Number(product.preco), ativo: product.ativo !== false,
                                };
                                // An empty starter row is a prompt, not a
                                // mandatory extra SKU when reusing existing items.
                                setVariantRows(rows => rows.length === 1
                                  && !rows[0].produto_id && !rows[0].rotulo.trim() && rows[0].preco === ''
                                  ? [linked] : [...rows, linked]);
                                setExistingVariantId('');
                              }}
                              className="min-h-11 rounded-xl px-3 text-xs font-bold disabled:opacity-50"
                              style={{
                                background: 'var(--koma-action-bg)',
                                color: 'var(--koma-action-text)',
                              }}>
                              Vincular
                            </button>
                          </div>
                        </details>
                        );
                      })()}
                      <p className="text-xs text-koma-muted">No cardápio, o cliente escolhe a variação dentro do produto.</p>
                    </>
                  )}
                </section>
              )}
              {!isMarmitaria && (
                <details className="rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-xs">
                  <summary className="flex min-h-10 cursor-pointer items-center justify-between font-bold text-koma-secondary">
                    <span>Quando usar variação, escolha inclusa ou adicional?</span>
                  </summary>
                  <div className="mt-2 grid grid-cols-1 gap-2 border-t border-koma-border pt-2 sm:grid-cols-3" aria-label="Diferença entre variação, escolha inclusa e adicional pago">
                    <div className="rounded-lg border border-koma-border bg-koma-card p-2">
                      <strong className="block text-koma-foreground">Variação (aqui)</strong>
                      <span className="mt-0.5 block text-koma-muted">Versão vendável com preço próprio (ex.: P/M/G ou sabor).</span>
                    </div>
                    <div className="rounded-lg border border-koma-border bg-koma-card p-2">
                      <strong className="block text-koma-foreground">Escolha inclusa</strong>
                      <span className="mt-0.5 block text-koma-muted">Personalização R$ 0,00 (ex.: ponto da carne).</span>
                    </div>
                    <div className="rounded-lg border border-koma-border bg-koma-card p-2">
                      <strong className="block text-koma-foreground">Adicional pago</strong>
                      <span className="mt-0.5 block text-koma-muted">Item extra (+R$) vinculado em Adicionais.</span>
                    </div>
                  </div>
                </details>
              )}

              </div>
              <div {...sectionProps('venda')} className="space-y-3 sm:space-y-4">
              {renderSectionIntro('venda')}
              <div className={!isMarmitaria ? 'grid grid-cols-1 gap-3 md:grid-cols-2 md:items-start' : 'space-y-3'}>
              <div className="min-w-0 space-y-3">
              {!hasVariants && <div className="flex items-center justify-between gap-3 rounded-xl border border-koma-border bg-koma-panel p-3">
                <span>
                  <strong className="block text-xs text-koma-foreground">Produto à venda</strong>
                  <span className="mt-0.5 block text-xs text-koma-muted">
                    {prodFormAtivo
                      ? 'O produto aparece normalmente nos canais de venda.'
                      : 'Pausado: continua cadastrado e pode ser reativado a qualquer momento.'}
                  </span>
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <span
                    className="text-xs font-bold"
                    style={{ color: prodFormAtivo ? 'var(--koma-success-text)' : 'var(--koma-danger-text)' }}
                  >
                    {prodFormAtivo ? 'À venda' : 'Pausado'}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prodFormAtivo}
                    aria-label="Produto à venda"
                    onClick={() => setProdFormAtivo((current) => !current)}
                    className="relative inline-flex h-6 w-11 items-center rounded-full border transition-colors"
                    style={
                      prodFormAtivo
                        ? { background: 'var(--koma-action-bg)', borderColor: 'var(--koma-action-bg)' }
                        : { background: 'var(--koma-surface-raised)', borderColor: 'var(--koma-border-default)' }
                    }
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full shadow-sm transition-transform ${prodFormAtivo ? 'translate-x-6' : 'translate-x-1'}`}
                      style={{ background: 'var(--koma-surface-card)' }}
                    />
                  </button>
                </div>
              </div>}

              {cardapios && cardapios.length > 0 && !hasVariants && (() => {
                const selectedIds = [prodFormCardapioId, ...prodFormExtraMenuIds].filter(Boolean);
                return (
                <fieldset id="product-menu-memberships" tabIndex={-1} {...issueProps('product-menu-memberships')}
                  className="space-y-2 rounded-xl border border-koma-border bg-koma-panel p-3">
                  <legend className="px-1 text-xs font-bold text-koma-secondary">Disponível em</legend>
                  <p className="text-xs text-koma-muted">
                    Marque os cardápios/turnos onde este item aparece. Preço, opções e histórico permanecem únicos.
                  </p>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {cardapios.map(menu => {
                      const isPublished = activeMenuIds.includes(menu.id);
                      const checked = selectedIds.includes(menu.id);
                      return (
                        <label key={menu.id} className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-koma-border bg-koma-card px-3 text-sm cursor-pointer">
                          <span className="flex items-center gap-2 min-w-0">
                            <input type="checkbox" checked={checked}
                              className="h-4 w-4 accent-[var(--koma-action-bg)]"
                              onChange={event => {
                                const next = event.target.checked ? [...selectedIds, menu.id] : selectedIds.filter(id => id !== menu.id);
                                setProdFormCardapioId(next[0] || '');
                                setProdFormExtraMenuIds(next.slice(1));
                              }} />
                            <span className="truncate font-medium text-koma-foreground">{menu.nome}</span>
                          </span>
                          {isPublished && (
                            <span className="shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold" style={{ background: 'var(--koma-success-bg)', borderColor: 'var(--koma-success-border)', color: 'var(--koma-success-text)' }}>
                              Publicado
                            </span>
                          )}
                        </label>
                      );
                    })}
                  </div>
                  {selectedIds.length > 1 && (
                    <p className="text-xs font-medium" style={{ color: 'var(--koma-success-text)' }}>
                      Item compartilhado em {selectedIds.length} cardápios sem duplicar SKU.
                    </p>
                  )}
                  {!prodFormCardapioId && <p className="text-xs text-koma-muted">Não aparece em cardápios publicados.</p>}
                </fieldset>
                );
              })()}

              {cardapios && cardapios.length > 0 && hasVariants && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="product-cardapio"
                    className="text-xs font-bold text-koma-secondary block"
                  >
                    Cardápio Operacional
                  </label>
                  <select
                    id="product-cardapio"
                    value={prodFormCardapioId}
                    disabled={Boolean(editingFamilyId)}
                    onChange={(e) => setProdFormCardapioId(e.target.value)}
                    className="min-h-11 w-full px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-sm text-koma-foreground focus:outline-none focus:border-koma-border-strong"
                  >
                    <option value="">Sem cardápio específico</option>
                    {cardapios.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nome} {activeMenuIds.includes(c.id) ? '(Ativo no momento)' : ''}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-koma-muted">
                    Escolha o cardápio em que este item aparece.
                  </p>
                </div>
              )}


              {!hasVariants && !(isMarmitaria && editingProduct && isMarmita(editingProduct)) && (
                <label className="flex items-start gap-3 rounded-xl border border-koma-border bg-koma-card p-3 text-xs text-koma-foreground">
                  <input type="checkbox" checked={prodFormSomentePromocao}
                    onChange={event => setProdFormSomentePromocao(event.target.checked)}
                    aria-label="Vender somente em promoções" />
                  <span><strong className="block">Vender somente em promoções</strong>
                    <span className="mt-1 block text-koma-muted">O cliente não verá o item avulso no cardápio online.</span>
                  </span>
                </label>
              )}

              {!hasVariants && !editingProduct && (
                <details className="group overflow-hidden rounded-xl border border-koma-border bg-koma-panel">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-3 text-xs font-bold text-koma-secondary">
                    <span>Mais opções</span>
                    <span className="text-xs font-medium text-koma-muted group-open:hidden">Código e ajustes avançados</span>
                    <span className="hidden text-xs font-medium text-koma-muted group-open:inline">Ocultar</span>
                  </summary>
                  <div className="space-y-1.5 border-t border-koma-border p-3">
                    <label
                      htmlFor="product-code"
                      className="text-xs font-bold text-koma-secondary block"
                    >
                      Código de busca / PDV
                    </label>
                    <input
                      type="text"
                      id="product-code"
                      aria-label="Código do produto"
                      placeholder="Ex.: 001"
                      value={prodFormId}
                      onChange={(e) => setProdFormId(e.target.value)}
                      className="min-h-11 w-full px-3 py-2 bg-koma-input border border-koma-border rounded-xl text-sm text-koma-foreground focus:outline-none focus:border-koma-border-strong"
                    />
                    <p className="text-xs leading-relaxed text-koma-muted">
                      O KÔMA já sugere um código. Altere apenas se sua operação usa código curto, etiqueta ou leitura no PDV.
                    </p>
                  </div>
                </details>
              )}
              </div>

              <div className="min-w-0 space-y-3">
              <section
                aria-label="Vitrine e preço promocional"
                className="space-y-2.5 rounded-xl border border-koma-border bg-koma-panel p-2.5 sm:p-3"
              >
                <div>
                  <strong className="block text-xs font-bold text-koma-foreground">Vitrine e preço promocional</strong>
                  <p className="mt-0.5 text-xs text-koma-muted">
                    Destaque no cardápio, selo ou desconto direto (De / Por).
                  </p>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-koma-border bg-koma-card px-3 py-2">
                  <span className="min-w-0">
                    <strong className="block text-xs font-semibold text-koma-foreground">Destaque no cardápio</strong>
                    <span className="mt-0.5 block text-xs text-koma-muted">
                      Sinaliza o produto como destaque nas vitrines e filtros.
                    </span>
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prodFormDestaque}
                    aria-label="Destaque no cardápio"
                    onClick={() => setProdFormDestaque((current) => !current)}
                    className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors"
                    style={
                      prodFormDestaque
                        ? { background: 'var(--koma-action-bg)', borderColor: 'var(--koma-action-bg)' }
                        : { background: 'var(--koma-surface-raised)', borderColor: 'var(--koma-border-default)' }
                    }
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full transition-transform ${
                        prodFormDestaque ? 'translate-x-6' : 'translate-x-1'
                      }`}
                      style={{ background: 'var(--koma-surface-card)' }}
                    />
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {!hasVariants && (
                    <div className="space-y-1">
                      <label
                        htmlFor="product-sale-price-venda"
                        className="block whitespace-nowrap text-xs font-semibold text-koma-secondary"
                      >
                        Preço normal (De R$)
                      </label>
                      <MoneyInput
                        id="product-sale-price-venda"
                        placeholder="25.90"
                        value={prodFormPreco}
                        onValueChange={setProdFormPreco}
                        className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground tabular-nums outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                      />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="product-badge"
                      className="block text-xs font-semibold text-koma-secondary"
                    >
                      Selo de vitrine
                    </label>
                    <select
                      id="product-badge"
                      value={prodFormSelo}
                      onChange={(event) => setProdFormSelo(event.target.value as ProductBadge | '')}
                      className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                    >
                      {PRODUCT_BADGE_OPTIONS.map((option) => (
                        <option key={option.value || 'nenhum'} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {!hasVariants && (
                    <div className="space-y-1.5 sm:col-span-2">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="product-promo-price"
                          className="block text-xs font-semibold text-koma-secondary"
                        >
                          Preço promocional (Por R$)
                        </label>
                        {prodFormPrecoPromocional !== '' && (
                          <button
                            type="button"
                            onClick={() => {
                              setProdFormPrecoPromocional('');
                              if (editorIssue?.field === 'product-promo-price') setEditorIssue(null);
                            }}
                            className="min-h-11 shrink-0 rounded-lg px-2 text-xs font-semibold text-koma-secondary underline underline-offset-2 hover:text-koma-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                          >
                            Remover desconto
                          </button>
                        )}
                      </div>
                      <MoneyInput
                        id="product-promo-price"
                  {...issueProps('product-promo-price')}
                        placeholder="Opcional"
                        value={prodFormPrecoPromocional}
                        onValueChange={(value) => setProdFormPrecoPromocional(value === 0 ? '' : value)}
                        className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground tabular-nums outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                      />
                      {prodFormPrecoPromocional === '' && (
                        <p className="text-xs text-koma-muted">
                          Sem desconto: será cobrado o preço normal do produto.
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {!hasVariants && prodFormPrecoPromocional !== '' && (() => {
                  const base = Number(prodFormPreco || 0);
                  const promo = Number(prodFormPrecoPromocional);
                  const resolution = getEffectiveProductPrice(base, promo);
                  if (!resolution.hasDiscount) {
                    return (
                      <p
                        role="alert"
                        className="rounded-lg border px-2.5 py-1.5 text-xs font-semibold"
                        style={{
                          background: 'var(--koma-danger-bg)',
                          borderColor: 'var(--koma-danger-border)',
                          color: 'var(--koma-danger-text)',
                        }}
                      >
                        O preço promocional precisa ser menor que o preço de venda.
                      </p>
                    );
                  }
                  return (
                    <p
                      className="rounded-lg border px-2.5 py-1.5 text-xs font-semibold tabular-nums"
                      style={{
                        background: 'var(--koma-success-bg)',
                        borderColor: 'var(--koma-success-border)',
                        color: 'var(--koma-success-text)',
                      }}
                    >
                      Desconto ativo: -{resolution.discountPercent}% (de{' '}
                      {base.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} por{' '}
                      {promo.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })})
                    </p>
                  );
                })()}
              </section>
              {!isMarmitaria && (() => {
                const selectedCategoryObj = apiCategorias.find((cat) => cat.id === prodFormCategoriaId);
                const routeCode = (selectedCategoryObj?.destino_impressao || 'COZINHA').toUpperCase();
                const routeLabel = routeCode === 'BAR' ? 'Bar' : routeCode === 'NENHUM' ? 'Sem preparo / direto' : 'Cozinha';
                return (
                  <section aria-label="Operação e preparo" className="space-y-2.5 rounded-xl border border-koma-border bg-koma-panel p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <strong className="block text-xs font-bold text-koma-foreground">Operação e preparo</strong>
                        <p className="mt-0.5 text-xs text-koma-muted">
                          Destino herdado da categoria: <strong className="text-koma-foreground">{routeLabel}</strong>
                          {selectedCategoryObj ? ` (${selectedCategoryObj.nome})` : ''}.
                        </p>
                      </div>
                      {editingProduct && (
                        <span className="rounded-full border border-koma-border bg-koma-card px-2.5 py-1 font-mono text-xs text-koma-secondary">
                          Código: #{editingProduct.id}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-koma-border bg-koma-card px-3 py-2">
                      <div className="min-w-0">
                        <strong className="block text-xs font-semibold text-koma-foreground">Ficha técnica e estoque por produto</strong>
                        <span className="hidden text-xs text-koma-muted sm:block">
                          Vínculo direto de insumos neste formulário sem sair do cardápio.
                        </span>
                      </div>
                      <span className="shrink-0 rounded-full border border-koma-border bg-koma-raised px-2.5 py-0.5 text-xs font-semibold text-koma-secondary">
                        Em breve
                      </span>
                    </div>
                  </section>
                );
              })()}
              </div>
              </div>

              </div>
              <div {...sectionProps('fotos')} className="space-y-3 sm:space-y-4">
              {renderSectionIntro('fotos')}
              <section className="rounded-xl border border-koma-border bg-koma-panel p-3">
                <div className="mb-3">
                  <strong className="block text-xs text-koma-foreground">Foto do produto <span className="font-normal text-koma-muted">(opcional)</span></strong>
                </div>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <button
                    type="button"
                    onClick={() => productImageInputRef.current?.click()}
                    disabled={isLoading}
                    className="grid h-24 w-full shrink-0 place-items-center overflow-hidden rounded-xl border border-dashed border-koma-border bg-koma-raised transition hover:border-koma-border-strong sm:h-32 sm:w-44"
                    aria-label={productImagePreview ? 'Trocar foto do produto' : 'Adicionar foto do produto'}
                  >
                    {productImagePreview ? (
                      <img src={productImagePreview} alt="Prévia do produto" className="h-full w-full object-cover" />
                    ) : (
                      <span className="flex flex-col items-center gap-2 text-koma-muted">
                        <ImageIcon size={24} />
                        <span className="text-xs font-bold">Adicionar foto</span>
                      </span>
                    )}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-koma-muted">PNG, JPG ou WEBP · até 20 MB · otimização automática</p>
                    {productImagePreview && <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => productImageInputRef.current?.click()}
                        disabled={isLoading}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-xs font-bold text-koma-secondary transition hover:bg-koma-raised disabled:opacity-50"
                      >
                        <RefreshCw size={14} /> Trocar foto
                      </button>
                        <button
                          type="button"
                          onClick={removeProductImageLocally}
                          disabled={isLoading}
                          className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition disabled:opacity-50"
                          style={{
                            background: 'var(--koma-danger-bg)',
                            borderColor: 'var(--koma-danger-border)',
                            color: 'var(--koma-danger-text)',
                          }}
                        >
                          <Trash2 size={14} /> Remover foto
                        </button>
                    </div>}
                    {prodFormImageFile && (
                      <p className="mt-2 truncate text-xs font-semibold" style={{ color: 'var(--koma-success-text)' }}>
                        {prodFormImageFile.name}
                      </p>
                    )}
                    {prodFormImageError && (
                      <p className="mt-2 text-xs font-semibold" style={{ color: 'var(--koma-danger-text)' }}>
                        {prodFormImageError}
                      </p>
                    )}
                  </div>
                </div>
                <input
                  ref={productImageInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/jpg,image/webp"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) selectProductImage(file);
                    event.currentTarget.value = '';
                  }}
                />
              </section>

              </div>
              <div {...sectionProps('adicionais')} className="space-y-3 sm:space-y-4">
              {renderSectionIntro('adicionais')}
              {!isMarmitaria && (
                <section aria-label="Personalizações deste produto" className="space-y-3 rounded-xl border border-koma-border bg-koma-panel p-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span
                      className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold"
                      style={{
                        background: 'var(--koma-info-bg)',
                        borderColor: 'var(--koma-info-border)',
                        color: 'var(--koma-info-text)',
                      }}
                    >
                      Escolha inclusa (R$ 0)
                    </span>
                    <span
                      className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold"
                      style={{
                        background: 'var(--koma-warning-bg)',
                        borderColor: 'var(--koma-warning-border)',
                        color: 'var(--koma-warning-text)',
                      }}
                    >
                      Adicional pago (+R$)
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full border border-koma-border bg-koma-card px-2 py-0.5 font-medium text-koma-muted">
                      Sabores/Tamanhos ficam em Variações
                    </span>
                  </div>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <h4 className="text-sm font-bold text-koma-foreground">{hasVariants ? 'Personalizações compartilhadas' : 'O cliente pode personalizar?'}</h4>
                      <p className="text-xs text-koma-muted">
                        {hasVariants ? 'A seleção vale para todas as variações deste produto.' :
                          'Reutilize grupos existentes abaixo sem recriar opções.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setShowProductModal(false);
                        setActiveSubTab('complementos');
                      }}
                      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-3 text-xs font-bold text-koma-foreground transition hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                    >
                      <span>Gerenciar em Complementos</span>
                      <ArrowUpRight size={14} aria-hidden="true" />
                    </button>
                  </div>
                  {customizationsLoaded && customizationGroups.length > 0 && (
                    <div className="relative">
                      <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-koma-muted" aria-hidden="true" />
                      <input
                        type="search"
                        value={customizationSearch}
                        onChange={(event) => setCustomizationSearch(event.target.value)}
                        aria-label="Filtrar grupos de opções"
                        placeholder="Filtrar grupo ou opção (ex.: ponto, bacon)"
                        className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input pl-9 pr-3 text-sm sm:text-xs text-koma-foreground placeholder:text-koma-muted outline-none focus:border-koma-border-strong"
                      />
                    </div>
                  )}
                  {loadingCustomizations && <p className="text-xs text-koma-muted">Carregando escolhas e adicionais…</p>}
                  {customizationError && <p role="alert" className="text-xs" style={{ color: 'var(--koma-danger-text)' }}>{customizationError} {hasVariants ? 'Reabra o produto antes de salvar.' : 'O produto simples pode ser salvo sem alterar seus vínculos.'}</p>}
                  {!loadingCustomizations && customizationsLoaded && customizationGroups.length === 0 && (
                    <p className="text-xs text-koma-muted">Ainda não há escolhas cadastradas. Crie grupos reutilizáveis na aba Complementos.</p>
                  )}
                  {customizationsLoaded && (() => {
                    const query = customizationSearch.trim().toLocaleLowerCase('pt-BR');
                    const visibleGroups = query
                      ? customizationGroups.filter(group =>
                          group.nome.toLocaleLowerCase('pt-BR').includes(query)
                          || group.opcoes.some(option => option.nome.toLocaleLowerCase('pt-BR').includes(query)))
                      : customizationGroups;
                    if (customizationGroups.length > 0 && visibleGroups.length === 0) {
                      return (
                        <div className="rounded-xl border border-koma-border bg-koma-card p-3 text-xs text-koma-muted flex items-center justify-between gap-2">
                          <span>Nenhum grupo encontrado para “{customizationSearch}”.</span>
                          <button type="button" onClick={() => setCustomizationSearch('')} className="min-h-11 px-2 font-bold text-koma-foreground underline">Limpar</button>
                        </div>
                      );
                    }
                    return (
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      {visibleGroups.map(group => {
                        const inherited = inheritedCustomizationIds.includes(group.id);
                        const selected = selectedCustomizationIds.includes(group.id);
                        const activeOptions = group.opcoes.filter(option => option.ativo !== false);
                        const hasPaid = activeOptions.some(option => Number(option.preco_adicional) > 0);
                        const hasFree = activeOptions.some(option => Number(option.preco_adicional) <= 0);
                        const pricingLabel = hasPaid && hasFree
                          ? 'Inclusas + adicionais pagos'
                          : hasPaid
                            ? 'Adicional pago (+R$)'
                            : 'Escolha inclusa (R$ 0)';
                        const previewOptions = activeOptions.slice(0, 4).map(option => {
                          const extra = Number(option.preco_adicional || 0);
                          return extra > 0
                            ? `${option.nome} (+R$ ${extra.toFixed(2).replace('.', ',')})`
                            : `${option.nome} (incluso)`;
                        }).join(', ');
                        return (
                          <label key={group.id} className="flex min-h-12 items-start gap-3 rounded-xl border border-koma-border bg-koma-card px-3 py-2.5 text-xs cursor-pointer">
                            <input
                              type="checkbox"
                              className="mt-0.5 h-4 w-4 accent-[var(--koma-action-bg)]"
                              checked={selected || inherited}
                              disabled={isLoading || inherited}
                              onChange={event => setSelectedCustomizationIds(ids =>
                                event.target.checked ? [...ids, group.id] : ids.filter(id => id !== group.id)
                              )}
                              aria-label={`Associar ${group.nome} ao produto`}
                            />
                            <span className="min-w-0 flex-1 space-y-1.5">
                              <span className="flex flex-wrap items-center gap-1.5">
                                <strong className="text-sm font-bold text-koma-foreground">{group.nome}</strong>
                                <span
                                  className="rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                                  style={
                                    hasPaid
                                      ? { background: 'var(--koma-warning-bg)', borderColor: 'var(--koma-warning-border)', color: 'var(--koma-warning-text)' }
                                      : { background: 'var(--koma-info-bg)', borderColor: 'var(--koma-info-border)', color: 'var(--koma-info-text)' }
                                  }
                                >
                                  {pricingLabel}
                                </span>
                                <span className="rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-[11px] font-semibold text-koma-secondary">
                                  {group.min_selecoes > 0 ? 'Obrigatória' : 'Opcional'}
                                </span>
                              </span>
                              <span className="block text-koma-secondary leading-relaxed">
                                {inherited ? 'Já vinculada pela categoria — altere em Complementos.' :
                                  previewOptions || 'Sem opções disponíveis'}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                    );
                  })()}
                  {customizationGroups.length > 0 && (
                    <p className="text-xs text-koma-muted">Para editar grupos ou limites, use Cardápio → Complementos.</p>
                  )}
                </section>
              )}

              </div>
              </div>

              {!isMarmitaria && (() => {
                const selectedCategoryObj = apiCategorias.find((cat) => cat.id === prodFormCategoriaId);
                const selectedMenuIds = [prodFormCardapioId, ...prodFormExtraMenuIds].filter(Boolean);
                const basePrice = Number(prodFormPreco || 0);
                const promoPrice = prodFormPrecoPromocional !== '' ? Number(prodFormPrecoPromocional) : null;
                const priceInfo = getEffectiveProductPrice(basePrice, promoPrice);
                const missingPrice = !hasVariants && !prodFormSomentePromocao && basePrice <= 0;
                const variantPrices = variantRows
                  .map((row) => Number(row.preco))
                  .filter((value) => Number.isFinite(value) && value > 0);
                const minVariantPrice = variantPrices.length ? Math.min(...variantPrices) : 0;
                const maxVariantPrice = variantPrices.length ? Math.max(...variantPrices) : 0;
                const linkedGroupCount = new Set([...selectedCustomizationIds, ...inheritedCustomizationIds]).size;
                return (
                  <aside
                    aria-label="Comparativo do produto"
                    className="hidden lg:block lg:sticky lg:top-0 space-y-3 rounded-2xl border border-koma-border bg-koma-panel p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-koma-border pb-2.5">
                      <div>
                        <h4
                          className="text-sm font-bold text-koma-foreground"
                          style={{ fontFamily: 'var(--koma-font-display)' }}
                        >
                          Comparativo e impacto
                        </h4>
                        <p className="text-[11px] text-koma-muted">
                          Conferência ao vivo antes de salvar.
                        </p>
                      </div>
                      <span
                        className="rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                        style={
                          prodFormAtivo
                            ? { background: 'var(--koma-success-bg)', borderColor: 'var(--koma-success-border)', color: 'var(--koma-success-text)' }
                            : { background: 'var(--koma-danger-bg)', borderColor: 'var(--koma-danger-border)', color: 'var(--koma-danger-text)' }
                        }
                      >
                        {prodFormAtivo ? 'À venda' : 'Pausado'}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 rounded-xl border border-koma-border bg-koma-card p-2.5">
                      <button
                        type="button"
                        onClick={() => setProductEditorTab('fotos')}
                        className="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-xl border border-koma-border bg-koma-raised text-koma-muted hover:border-koma-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                        aria-label="Abrir aba Fotos"
                      >
                        {productImagePreview ? (
                          <img src={productImagePreview} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <ImageIcon size={18} aria-hidden="true" />
                        )}
                      </button>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-koma-muted">
                          <span>{selectedCategoryObj?.nome || 'Sem categoria'}</span>
                          <span>·</span>
                          <span>{productImagePreview ? 'Com imagem' : 'Sem imagem'}</span>
                        </div>
                        {hasVariants ? (
                          <p className="text-sm font-bold text-koma-foreground tabular-nums">
                            {variantPrices.length > 0
                              ? minVariantPrice === maxVariantPrice
                                ? minVariantPrice.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
                                : `${minVariantPrice.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} – ${maxVariantPrice.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}`
                              : `${variantRows.length} variações`}
                          </p>
                        ) : missingPrice ? (
                          <p className="text-xs font-bold" style={{ color: 'var(--koma-warning-text)' }}>
                            Pendente: defina o preço para vender
                          </p>
                        ) : (
                          <div className="flex flex-wrap items-baseline gap-2 tabular-nums">
                            {priceInfo.hasDiscount ? (
                              <>
                                <span className="text-xs text-koma-muted line-through">
                                  {basePrice.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                                </span>
                                <span className="text-sm font-bold" style={{ color: 'var(--koma-success-text)' }}>
                                  {priceInfo.effectivePrice.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                                </span>
                                {priceInfo.discountPercent != null && (
                                  <span
                                    className="rounded-full border px-1.5 py-0.5 text-[10px] font-bold"
                                    style={{ background: 'var(--koma-success-bg)', borderColor: 'var(--koma-success-border)', color: 'var(--koma-success-text)' }}
                                  >
                                    -{priceInfo.discountPercent}%
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="text-sm font-bold text-koma-foreground">
                                {basePrice.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {cardapios && cardapios.length > 0 && (
                      <div className="space-y-1.5 rounded-xl border border-koma-border bg-koma-card p-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-koma-muted">
                            Visibilidade por turno
                          </span>
                          <button
                            type="button"
                            onClick={() => setProductEditorTab('venda')}
                            className="text-[11px] font-semibold text-koma-secondary underline underline-offset-2 hover:text-koma-foreground"
                          >
                            Ajustar
                          </button>
                        </div>
                        <ul className="space-y-1">
                          {cardapios.map((menu) => {
                            const isMenuPublished = activeMenuIds.includes(menu.id);
                            const isInMenu = selectedMenuIds.includes(menu.id);
                            const liveToCustomer = isInMenu && isMenuPublished && prodFormAtivo && !missingPrice;
                            return (
                              <li
                                key={menu.id}
                                className="flex items-center justify-between gap-2 rounded-lg border border-koma-border bg-koma-panel px-2.5 py-1.5 text-xs"
                              >
                                <span className="flex min-w-0 items-center gap-1.5">
                                  <span className="truncate font-semibold text-koma-foreground">{menu.nome}</span>
                                  {isMenuPublished && (
                                    <span
                                      className="shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold"
                                      style={{ background: 'var(--koma-success-bg)', borderColor: 'var(--koma-success-border)', color: 'var(--koma-success-text)' }}
                                    >
                                      No ar
                                    </span>
                                  )}
                                </span>
                                <span
                                  className="shrink-0 text-[11px] font-semibold"
                                  style={
                                    liveToCustomer
                                      ? { color: 'var(--koma-success-text)' }
                                      : isInMenu
                                        ? { color: 'var(--koma-warning-text)' }
                                        : { color: 'var(--koma-text-muted)' }
                                  }
                                >
                                  {!isInMenu
                                    ? 'Não incluído'
                                    : !prodFormAtivo
                                      ? 'Pausado'
                                      : missingPrice
                                        ? 'Sem preço'
                                        : isMenuPublished
                                          ? 'Visível agora'
                                          : 'Só neste turno'}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setProductEditorTab('variacoes')}
                        className="rounded-xl border border-koma-border bg-koma-card p-2 text-left transition-colors hover:bg-koma-raised"
                      >
                        <span className="block text-[11px] text-koma-muted">Variações</span>
                        <strong className="mt-0.5 block font-bold text-koma-foreground tabular-nums">
                          {hasVariants ? `${variantRows.length} opções` : 'Item único'}
                        </strong>
                      </button>
                      <button
                        type="button"
                        onClick={() => setProductEditorTab('adicionais')}
                        className="rounded-xl border border-koma-border bg-koma-card p-2 text-left transition-colors hover:bg-koma-raised"
                      >
                        <span className="block text-[11px] text-koma-muted">Personalizações</span>
                        <strong className="mt-0.5 block font-bold text-koma-foreground tabular-nums">
                          {linkedGroupCount} {linkedGroupCount === 1 ? 'grupo' : 'grupos'}
                        </strong>
                      </button>
                    </div>
                  </aside>
                );
              })()}

              </div>
              </div>

              <div className="shrink-0 flex gap-2 border-t border-koma-border bg-koma-card px-4 py-2.5 pb-[calc(.625rem+env(safe-area-inset-bottom))] sm:px-6 sm:py-3">
                <button
                  type="button"
                  onClick={() => setShowProductModal(false)}
                  className="flex-1 min-h-11 py-2 bg-koma-card hover:bg-koma-raised border border-koma-border text-koma-foreground rounded-xl font-bold cursor-pointer transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isLoading || apiCategorias.length === 0 || (hasVariants && (loadingFamily || loadingCustomizations || !customizationsLoaded || Boolean(familyError) || Boolean(customizationError)))}
                  className="flex-1 min-h-11 py-2 rounded-xl font-bold cursor-pointer transition-colors disabled:opacity-50"
                  style={{
                    background: 'var(--koma-action-bg)',
                    color: 'var(--koma-action-text)',
                  }}
                >
                  {isLoading ? 'Salvando…' : editingProduct || editingFamilyId ? 'Salvar alterações' : 'Criar produto'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <CategoriaModal
        isOpen={showCategoryModal}
        suggestedName={isMarmitaria ? 'Sobremesas' : undefined}
        onClose={() => setShowCategoryModal(false)}
        apiBaseUrl={apiBaseUrl}
        authHeaders={authHeaders}
        onSuccess={async (category) => {
          if (onRefreshCategorias) {
            await onRefreshCategorias();
          } else {
            await fetchCategorias();
          }
          setProdFormCategoriaId(category.id);
        }}
        showToast={showToast}
      />
      <QuickMenuImportModal
        open={showQuickImportModal}
        onClose={() => setShowQuickImportModal(false)}
        apiBaseUrl={apiBaseUrl}
        authHeaders={authHeaders}
        existingCategories={apiCategorias}
        activeCardapioId={selectedCardapioId || cardapioAtivoId || null}
        onImported={async (result) => {
          invalidateCatalogCaches();
          if (onRefreshCategorias) await onRefreshCategorias();
          else await fetchCategorias();
          await fetchProdutos();
          showToast(
            result?.mode === 'draft'
              ? 'Rascunho salvo com itens pausados (sem publicação).'
              : 'Cardápio importado e publicado.'
          );
        }}
      />
    </>
  );
}
