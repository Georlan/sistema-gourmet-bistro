import type { CardapioMenu, Product } from '../../../types';
import type { CatalogCategory } from '../../../catalog/catalog';
import { getEffectiveProductPrice } from '../../../domain/productMerchandising';

export type CatalogSortOption = 'padrao' | 'nome_asc' | 'preco_asc' | 'preco_desc';

export interface CategoryStat {
  total: number;
  available: number;
  paused: number;
}

export interface ProductCategoryGroup {
  id: string;
  nome: string;
  products: Product[];
}

export interface SplitBRLPrice {
  currency: string;
  integer: string;
  decimals: string;
}

const IGNORED_INITIAL_WORDS = new Set([
  'a', 'as', 'o', 'os', 'de', 'da', 'das', 'do', 'dos', 'e', 'em', 'com', 'para', 'por', 'sem', 'ao', 'aos',
]);

export function getProductInitials(name: string): string {
  const cleaned = String(name || '').trim();
  if (!cleaned) return 'PR';

  const words = cleaned
    .split(/[\s\-_/]+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);

  const meaningful = words.filter(
    (word) => /^\p{L}/u.test(word) && !IGNORED_INITIAL_WORDS.has(word.toLowerCase()),
  );
  const candidates = meaningful.length > 0 ? meaningful : words.filter((word) => /[\p{L}\p{N}]/u.test(word));

  if (candidates.length === 0) return 'PR';
  if (candidates.length === 1) {
    const letters = Array.from(candidates[0].replace(/[^\p{L}\p{N}]/gu, ''));
    return letters.slice(0, 2).join('').toLocaleUpperCase('pt-BR') || 'PR';
  }
  const first = Array.from(candidates[0])[0] ?? '';
  const second = Array.from(candidates[1])[0] ?? '';
  return `${first}${second}`.toLocaleUpperCase('pt-BR') || 'PR';
}

export function formatBRL(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function splitBRLPrice(value: number): SplitBRLPrice {
  const safe = Number.isFinite(value) ? value : 0;
  const fixed = Math.abs(safe).toFixed(2);
  const [rawInt, rawDec] = fixed.split('.');
  const formattedInt = Number(rawInt).toLocaleString('pt-BR');
  return {
    currency: safe < 0 ? '-R$' : 'R$',
    integer: formattedInt,
    decimals: `,${rawDec}`,
  };
}

export function parsePriceInput(raw: string): number | null {
  const normalized = raw.trim().replace(/\s+/g, '').replace(',', '.');
  if (!normalized) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 100) / 100;
}

export function productMediaCount(product: Product): number {
  const urls = [product.imagem, ...(product.imagens_galeria || [])]
    .map((url) => String(url || '').trim())
    .filter(Boolean);
  return new Set(urls).size;
}

export function isProductMissingPrice(product: Product): boolean {
  return !product.somente_promocao && !product.familia_id && Number(product.preco || 0) <= 0;
}

export function sortCatalogProducts(products: Product[], sort: CatalogSortOption): Product[] {
  return [...products].sort((a, b) => {
    if (sort === 'nome_asc') {
      return a.nome.localeCompare(b.nome, 'pt-BR');
    }
    if (sort === 'preco_asc' || sort === 'preco_desc') {
      const priceA = getEffectiveProductPrice(a.preco, a.preco_promocional).effectivePrice;
      const priceB = getEffectiveProductPrice(b.preco, b.preco_promocional).effectivePrice;
      if (priceA !== priceB) {
        return sort === 'preco_asc' ? priceA - priceB : priceB - priceA;
      }
      return a.nome.localeCompare(b.nome, 'pt-BR');
    }
    const orderA = a.ordem_exibicao;
    const orderB = b.ordem_exibicao;
    if (orderA != null && orderB != null) {
      if (orderA !== orderB) return orderA - orderB;
    } else if (orderA != null) {
      return -1;
    } else if (orderB != null) {
      return 1;
    }
    return a.nome.localeCompare(b.nome, 'pt-BR');
  });
}

export function partitionCategoriesByPopulation(
  categorias: CatalogCategory[],
  categoryStats: ReadonlyMap<string, CategoryStat>,
): { populated: CatalogCategory[]; empty: CatalogCategory[] } {
  const populated: CatalogCategory[] = [];
  const empty: CatalogCategory[] = [];
  for (const category of categorias) {
    const count = categoryStats.get(String(category.id))?.total ?? 0;
    if (count > 0) populated.push(category);
    else empty.push(category);
  }
  return { populated, empty };
}

export function groupProductsByCategory(
  products: Product[],
  categorias: CatalogCategory[],
): ProductCategoryGroup[] {
  const byCategoryId = new Map<string, Product[]>();
  const uncategorized: Product[] = [];
  const knownIds = new Set(categorias.map((c) => String(c.id)));

  for (const product of products) {
    const categoryId = String(product.categoria_id || '');
    if (categoryId && knownIds.has(categoryId)) {
      const list = byCategoryId.get(categoryId) ?? [];
      list.push(product);
      byCategoryId.set(categoryId, list);
    } else {
      uncategorized.push(product);
    }
  }

  const groups: ProductCategoryGroup[] = [];
  for (const category of categorias) {
    const items = byCategoryId.get(String(category.id));
    if (items && items.length > 0) {
      groups.push({ id: String(category.id), nome: category.nome, products: items });
    }
  }

  if (uncategorized.length > 0) {
    groups.push({ id: '__sem_categoria__', nome: 'Sem categoria', products: uncategorized });
  }

  return groups;
}

export function formatLiveMenuNames(menus: CardapioMenu[] | undefined, activeIds: string[]): string[] {
  if (!menus || menus.length === 0 || activeIds.length === 0) return [];
  const byId = new Map(menus.map((menu) => [menu.id, menu.nome]));
  return activeIds.map((id) => byId.get(id)).filter((name): name is string => Boolean(name));
}
