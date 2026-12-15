import type { Product } from '../types';
import type { MeioAMeioPricingRule } from '../domain/modifierPricing';
import { normalizeMeioAMeioPricingRule } from '../domain/modifierPricing';
import { normalizeProductBadge } from '../domain/productMerchandising';

export interface CatalogCategory {
  id: string;
  marmitaria_tamanho?: boolean;
  nome: string;
  destino_impressao: 'COZINHA' | 'BAR' | 'NENHUM' | string;
  ordem_exibicao?: number | null;
}

export interface CatalogModifierOption {
  id: string;
  grupo_id: string;
  nome: string;
  preco_adicional: number;
  ativo: boolean;
}

export interface CatalogModifierGroup {
  id: string;
  nome: string;
  min_selecoes: number;
  max_selecoes: number;
  tipo: 'obrigatorio' | 'opcional' | 'meio_a_meio' | string;
  regra_preco_meio_a_meio?: MeioAMeioPricingRule;
  recomendado?: boolean;
  modo_selecao?: 'porcoes' | 'tipos';
  opcoes: CatalogModifierOption[];
}

export interface CatalogProduct extends Product {
  categoria_id: string;
  categoria: string;
  categoria_detalhes?: CatalogCategory | null;
  imagens_galeria?: string[];
  grupos_modificadores?: CatalogModifierGroup[];
  ativo: boolean;
  cardapio_id?: string | null;
  cardapios_extras_ids?: string[];
}

export interface CatalogSnapshot {
  categorias: CatalogCategory[];
  produtos: CatalogProduct[];
  cardapio_ativo_id?: string | null;
  cardapios_ativos_ids?: string[];
  cardapio_ativo_nome?: string | null;
  cardapios?: import('../types').CardapioMenu[];
}

const byBusinessId = (a: { id: string }, b: { id: string }) =>
  String(a.id).localeCompare(String(b.id), 'pt-BR', {
    numeric: true,
    sensitivity: 'base',
  });

function normalizeModifierGroups(value: unknown): CatalogModifierGroup[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((group): group is Record<string, unknown> => Boolean(group) && typeof group === 'object')
    .map((group): CatalogModifierGroup => ({
      id: String(group.id ?? ''),
      nome: String(group.nome ?? ''),
      min_selecoes: Math.max(0, Number(group.min_selecoes ?? 0)),
      max_selecoes: Math.max(1, Number(group.max_selecoes ?? 1)),
      tipo: group.tipo === 'meio_a_meio'
        ? 'meio_a_meio'
        : (Number(group.min_selecoes ?? 0) > 0 ? String(group.tipo ?? 'obrigatorio') : 'opcional'),
      regra_preco_meio_a_meio: normalizeMeioAMeioPricingRule(group.regra_preco_meio_a_meio),
      recomendado: group.recomendado !== false,
      modo_selecao: group.modo_selecao === 'porcoes' || group.modo_selecao === 'tipos' ? group.modo_selecao : undefined,
      opcoes: (Array.isArray(group.opcoes) ? group.opcoes : [])
        .filter((option): option is Record<string, unknown> => Boolean(option) && typeof option === 'object')
        .map((option) => ({
          id: String(option.id ?? ''),
          grupo_id: String(option.grupo_id ?? group.id ?? ''),
          nome: String(option.nome ?? ''),
          preco_adicional: Number(option.preco_adicional ?? 0),
          ativo: option.ativo !== false,
        }))
        .filter((option) => option.id && option.nome && Number.isFinite(option.preco_adicional)),
    }))
    .filter((group) => group.id && group.nome);
}

export function normalizeCatalogSnapshot(payload: unknown): CatalogSnapshot {
  const source = payload && typeof payload === 'object'
    ? payload as Record<string, unknown>
    : {};
  const rawCategories = Array.isArray(source.categorias) ? source.categorias : [];
  const rawProducts = Array.isArray(source.produtos) ? source.produtos : [];

  const categorias = rawCategories
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      id: String(item.id ?? ''),
      nome: String(item.nome ?? ''),
      destino_impressao: String(item.destino_impressao ?? 'COZINHA'),
      marmitaria_tamanho: item.marmitaria_tamanho === true,
    }))
    .filter((item) => item.id && item.nome);

  const categoryById = new Map(categorias.map((category) => [category.id, category]));
  const produtos = rawProducts
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => {
      const categoriaId = String(item.categoria_id ?? '');
      const nestedCategory = item.categoria && typeof item.categoria === 'object'
        ? item.categoria as Record<string, unknown>
        : null;
      const categoria = categoryById.get(categoriaId) ?? (nestedCategory ? {
        id: String(nestedCategory.id ?? categoriaId),
        nome: String(nestedCategory.nome ?? ''),
        destino_impressao: String(nestedCategory.destino_impressao ?? 'COZINHA'),
      } : null);

      const rawPromoPrice = item.preco_promocional == null ? null : Number(item.preco_promocional);
      const promoPrice = rawPromoPrice != null && Number.isFinite(rawPromoPrice) && rawPromoPrice > 0
        ? rawPromoPrice
        : null;

      return {
        id: String(item.id ?? ''),
        somente_promocao: item.somente_promocao === true,
        destaque: item.destaque === true,
        selo: normalizeProductBadge(item.selo),
        preco_promocional: promoPrice,
        marmitaria_tamanho: typeof item.marmitaria_tamanho === 'string' ? item.marmitaria_tamanho : null,
        nome: String(item.nome ?? ''),
        categoria_id: categoriaId,
        categoria: categoria?.nome ?? '',
        categoria_detalhes: categoria,
        preco: Number(item.preco ?? 0),
        descricao: String(item.descricao ?? ''),
        imagem: String(item.imagem ?? ''),
        imagens_galeria: Array.isArray(item.imagens_galeria)
          ? item.imagens_galeria.map(String)
          : [],
        grupos_modificadores: normalizeModifierGroups(item.grupos_modificadores),
        ativo: item.ativo !== false,
        cardapio_id: typeof item.cardapio_id === 'string' ? item.cardapio_id : null,
        cardapios_extras_ids: Array.isArray(item.cardapios_extras_ids)
          ? item.cardapios_extras_ids.filter((id): id is string => typeof id === 'string')
          : [],
        // Preserve explicit family identity through the one operational catalog
        // owner. Losing this field makes the editor open a variant as a product.
        familia_id: typeof item.familia_id === 'string' ? item.familia_id : null,
        variacao_rotulo: typeof item.variacao_rotulo === 'string' ? item.variacao_rotulo : null,
      } satisfies CatalogProduct;
    })
    .filter((item) => item.id && item.nome && item.categoria_id && Number.isFinite(item.preco))
    .sort(byBusinessId);

  return {
    categorias,
    produtos,
    cardapio_ativo_id: typeof source.cardapio_ativo_id === 'string' ? source.cardapio_ativo_id : null,
    cardapios_ativos_ids: Array.isArray(source.cardapios_ativos_ids) ? source.cardapios_ativos_ids.filter((id): id is string => typeof id === 'string') : [],
    cardapio_ativo_nome: typeof source.cardapio_ativo_nome === 'string' ? source.cardapio_ativo_nome : null,
    cardapios: Array.isArray(source.cardapios) ? (source.cardapios as import('../types').CardapioMenu[]) : [],
  };
}

type ProductMenuMembership = { cardapio_id?: string | null; cardapios_extras_ids?: string[] };
type SellableProduct = ProductMenuMembership & { ativo?: boolean; somente_promocao?: boolean };

export function productIsInMenu(product: ProductMenuMembership, menuId: string): boolean {
  return product.cardapio_id === menuId || product.cardapios_extras_ids?.includes(menuId) === true;
}

export function isProductSellable<T extends SellableProduct>(
  product: T | null | undefined,
  activeCardapioId?: string | null,
  activeIds?: string[],
): boolean {
  if (!product || product.ativo === false || product.somente_promocao === true) return false;
  const ids = (activeIds?.length ? activeIds : activeCardapioId ? [activeCardapioId] : [])
    .filter((id): id is string => Boolean(id && typeof id === 'string' && id.trim()));
  return ids.length === 0 || ids.some((id) => productIsInMenu(product, id));
}

export function getSellableProducts<T extends SellableProduct>(
  products: T[],
  activeCardapioId?: string | null,
  activeIds?: string[],
): T[] {
  return products.filter((product) => isProductSellable(product, activeCardapioId, activeIds));
}