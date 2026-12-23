import "./menuSearch.css";
import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { ArrowLeft, Tag, X } from "lucide-react";
import { CatalogPromotion, Product } from "../CardapioTypes";
import { smartSearchMatch } from "../../domain";
import MenuProductCard, { formatMenuPrice } from "./MenuProductCard";
import { MenuSearchGlyph } from "./MenuSvgAssets";

interface MenuSearchOverlayProps {
  open: boolean;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  query: string;
  onQueryChange: (value: string) => void;
  onClose: () => void;
  products: Product[];
  promotions?: CatalogPromotion[];
  onSelectPromotion?: (promo: CatalogPromotion) => void;
  getProductCartQuantity: (productId: string) => number;
  orderingEnabled?: boolean;
  closedReason?: string;
  onSelectProduct: (product: Product) => void;
  onFastAdd: (product: Product, event?: React.MouseEvent) => void;
  onFastRemove: (product: Product, event?: React.MouseEvent) => void;
}

export default function MenuSearchOverlay({
  open,
  triggerRef,
  query,
  onQueryChange,
  onClose,
  products,
  promotions = [],
  onSelectPromotion,
  getProductCartQuantity,
  orderingEnabled = true,
  closedReason,
  onSelectProduct,
  onFastAdd,
  onFastRemove,
}: MenuSearchOverlayProps) {
  const inputRef = useRef<HTMLInputElement>(null);

  const dismissSearch = useCallback(() => {
    onClose();
    triggerRef.current?.focus({ preventScroll: true });
  }, [onClose, triggerRef]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      dismissSearch();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, dismissSearch]);

  const results = useMemo(() => {
    if (!open) return [];
    const trimmed = query.trim();
    if (!trimmed) return products.slice(0, 12);
    return products.filter(
      (p) => smartSearchMatch(p.name, trimmed) || smartSearchMatch(p.description || "", trimmed),
    );
  }, [open, products, query]);

  const matchingPromotions = useMemo(() => {
    if (!open || !onSelectPromotion) return [];
    const trimmed = query.trim();
    if (!trimmed) return [];
    return promotions.filter(
      (promo) =>
        smartSearchMatch(promo.nome, trimmed)
        || smartSearchMatch(promo.descricao || "", trimmed)
        || smartSearchMatch(promo.brinde_nome || "", trimmed),
    );
  }, [open, promotions, query, onSelectPromotion]);

  const totalMatches = results.length + matchingPromotions.length;

  const selectSearchResult = useCallback((product: Product) => {
    // Details take focus themselves; this is a handoff, not a dismissal.
    onClose();
    onSelectProduct(product);
  }, [onClose, onSelectProduct]);

  const selectPromotionResult = useCallback((promo: CatalogPromotion) => {
    onClose();
    onSelectPromotion?.(promo);
  }, [onClose, onSelectPromotion]);

  if (!open) return null;

  return (
    <div className="km-search-overlay" role="dialog" aria-modal="true" aria-label="Buscar no cardápio">
      <div className="km-search-overlay__head">
        <button
          type="button"
          className="km-icon-btn"
          onClick={dismissSearch}
          aria-label="Voltar ao cardápio"
        >
          <ArrowLeft size={20} aria-hidden="true" />
        </button>

        <div className="km-search-input-wrap">
          <MenuSearchGlyph size={18} className="km-search-input-wrap__icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            inputMode="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="Buscar prato, ingrediente ou bebida..."
            aria-label="Buscar prato, ingrediente ou bebida"
          />
          {query && (
            <button
              type="button"
              className="km-qty-btn"
              onClick={() => onQueryChange("")}
              aria-label="Limpar busca"
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <div className="km-search-overlay__body">
        <p className="km-search-overlay__meta">
          {query.trim()
            ? `${totalMatches} ${totalMatches === 1 ? "resultado encontrado" : "resultados encontrados"}`
            : "Sugestões do cardápio"}
        </p>

        {totalMatches === 0 ? (
          <div className="km-search-empty">
            <p className="km-search-empty__title">Nenhum item encontrado</p>
            <p className="km-search-empty__desc">
              Tente buscar por outro nome ou categoria.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {matchingPromotions.length > 0 && (
              <div className="flex flex-col gap-2" aria-label="Ofertas encontradas">
                {matchingPromotions.map((promo) => {
                  const isItemDiscount = promo.tipo === "desconto_item";
                  const canOpen = orderingEnabled || isItemDiscount;
                  return (
                  <button
                    key={promo.id}
                    type="button"
                    disabled={!canOpen}
                    title={orderingEnabled ? undefined : closedReason}
                    aria-label={
                      orderingEnabled
                        ? undefined
                        : isItemDiscount
                          ? `Consultar ${promo.nome} por ${formatMenuPrice(promo.preco)} — ${closedReason || "Estabelecimento fechado para pedidos no momento."}`
                          : `${promo.nome} por ${formatMenuPrice(promo.preco)} — ${closedReason || "Estabelecimento fechado para pedidos no momento."}`
                    }
                    onClick={() => {
                      if (!canOpen) return;
                      selectPromotionResult(promo);
                    }}
                    className={`flex min-h-12 w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition ${
                      canOpen
                        ? "border-[var(--km-accent-border)] bg-[var(--km-card)] hover:bg-[var(--km-raised)] cursor-pointer"
                        : "border-[var(--km-line)] bg-[var(--km-raised)] opacity-75 cursor-not-allowed"
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--km-accent-text)]">
                        <Tag size={11} aria-hidden="true" />
                        {promo.tipo === "compre_ganhe" ? "Compre e ganhe" : promo.tipo === "desconto_item" ? "Oferta no item" : "Oferta"}
                      </span>
                      <strong className="block truncate text-sm font-bold text-[var(--km-ink)]">{promo.nome}</strong>
                    </span>
                    <span className="shrink-0 text-sm font-extrabold text-[var(--km-ink)] km-tabular">
                      {formatMenuPrice(promo.preco)}
                    </span>
                  </button>
                  );
                })}
              </div>
            )}
            {results.length > 0 && (
              <div className="km-product-grid">
                {results.map((product) => (
                  <MenuProductCard
                    key={product.id}
                    product={product}
                    cartQuantity={getProductCartQuantity(product.id)}
                    orderingEnabled={orderingEnabled}
                    closedReason={closedReason}
                    onSelectProduct={selectSearchResult}
                    onFastAdd={onFastAdd as any}
                    onFastRemove={onFastRemove as any}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
