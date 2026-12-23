import React from "react";
import { Minus, Plus } from "lucide-react";
import { Product } from "../CardapioTypes";
import { isGroupedProduct, type GroupedDisplayProduct } from "../catalogGrouping";
import { getEffectiveProductPrice, getProductBadgeLabel } from "../../domain/productMerchandising";
import { getProductCatalogSignalLabel } from "../cardapioMerchandising";
import CatalogProductImage from "../components/CatalogProductImage";

const currencyFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

export const formatMenuPrice = (value: number): string => currencyFormatter.format(value);

interface MenuProductCardProps {
  product: Product | GroupedDisplayProduct;
  cartQuantity: number;
  variant?: "row" | "highlight";
  priority?: boolean;
  orderingEnabled?: boolean;
  closedReason?: string;
  onSelectProduct: (product: Product | GroupedDisplayProduct) => void;
  onFastAdd: (product: Product | GroupedDisplayProduct, event?: React.MouseEvent) => void;
  onFastRemove: (product: Product | GroupedDisplayProduct, event?: React.MouseEvent) => void;
}

const MenuProductCard = React.memo(function MenuProductCard({
  product,
  cartQuantity,
  variant = "row",
  priority = false,
  orderingEnabled = true,
  closedReason,
  onSelectProduct,
  onFastAdd,
  onFastRemove,
}: MenuProductCardProps) {
  const available = product.isAvailable !== false;
  const effectiveClosedReason =
    closedReason?.trim() || "Estabelecimento fechado para pedidos no momento.";
  const isGrouped = isGroupedProduct(product);
  const badgeLabel = getProductBadgeLabel(product.selo);
  const catalogSignal = getProductCatalogSignalLabel(product.category);
  const priceInfo = getEffectiveProductPrice(product.price, product.promotionalPrice);

  const formattedEffective = formatMenuPrice(priceInfo.effectivePrice);
  const formattedOriginal =
    priceInfo.hasDiscount && priceInfo.originalPrice != null
      ? formatMenuPrice(priceInfo.originalPrice)
      : null;

  const displayPrice =
    isGrouped && product.hasVariablePrice ? `A partir de ${formattedEffective}` : formattedEffective;

  const hasModifiers = Boolean(
    isGrouped ||
      (product.modifiers && product.modifiers.length > 0) ||
      (product.modifierGroups && product.modifierGroups.length > 0),
  );

  const handleQuickAdd = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!available || !orderingEnabled) return;
    if (isGrouped || hasModifiers) {
      onSelectProduct(product);
      return;
    }
    onFastAdd(product, e);
  };

  const handleQuickRemove = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!available) return;
    onFastRemove(product, e);
  };

  const isHighlight = variant === "highlight";

  const cardId = isHighlight
    ? `highlight-product-card-${product.id}`
    : `product-card-${product.id}`;
  const actionId = isHighlight
    ? `btn-highlight-fast-add-${product.id}`
    : `btn-fast-add-${product.id}`;
  const qtyId = isHighlight
    ? `highlight-qty-${product.id}`
    : `qty-${product.id}`;

  return (
    <article
      className={`km-product-card ${isHighlight ? "km-product-card--highlight" : ""} ${available ? "" : "is-unavailable"}`}
      id={cardId}
    >
      {available && (
        <button
          type="button"
          className="km-product-card__hitbox"
          onClick={() => onSelectProduct(product)}
          aria-label={
            isHighlight
              ? `Abrir destaque ${product.name}, ${displayPrice}`
              : `${product.name}, ${displayPrice}, ver detalhes`
          }
        />
      )}

      {isHighlight && (
        <div className="km-product-card__media">
          <CatalogProductImage image={product.image} alt={product.name} priority={priority} width={160} height={136} />
          {available && (cartQuantity === 0 || hasModifiers) && (
            <button
              type="button"
              id={actionId}
              disabled={!orderingEnabled}
              className="km-add-fab"
              onClick={handleQuickAdd}
              title={orderingEnabled ? undefined : effectiveClosedReason}
              aria-label={
                orderingEnabled
                  ? `Adicionar ${product.name} à sacola`
                  : `${product.name} — ${effectiveClosedReason}`
              }
            >
              <Plus size={17} aria-hidden="true" />
            </button>
          )}
        </div>
      )}

      <div className="km-product-card__info">
        {(!available || badgeLabel || catalogSignal || product.destaque) && (
          <div>
            {!available && <span className="km-badge km-badge--muted">Esgotado</span>}
            {available && badgeLabel && <span className="km-badge">{badgeLabel}</span>}
            {available && !badgeLabel && catalogSignal && (
              <span className="km-badge" title="Sinal publicado na categoria do catálogo">{catalogSignal}</span>
            )}
            {available && !badgeLabel && !catalogSignal && product.destaque && (
              <span className="km-badge">Destaque</span>
            )}
          </div>
        )}

        <h3 className="km-product-card__title">{product.name}</h3>

        {!isHighlight && product.description && (
          <p className="km-product-card__desc">{product.description}</p>
        )}

        <div className="km-product-card__price-row">
          <span className="km-price">{displayPrice}</span>
          {formattedOriginal && <span className="km-price--strike">{formattedOriginal}</span>}

          {available && cartQuantity > 0 && !hasModifiers && (
            <div className="km-qty-control" style={{ marginLeft: "auto" }}>
              <button
                type="button"
                className="km-qty-btn"
                onClick={handleQuickRemove}
                aria-label={`Remover uma unidade de ${product.name}`}
              >
                <Minus size={13} aria-hidden="true" />
              </button>
              <span className="km-qty-value" id={qtyId}>{cartQuantity}</span>
              <button
                type="button"
                disabled={!orderingEnabled}
                className="km-qty-btn km-qty-btn--add"
                onClick={handleQuickAdd}
                title={orderingEnabled ? undefined : effectiveClosedReason}
                aria-label={
                  orderingEnabled
                    ? `Adicionar mais uma unidade de ${product.name}`
                    : `${product.name} — ${effectiveClosedReason}`
                }
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            </div>
          )}

          {!isHighlight && available && (cartQuantity === 0 || hasModifiers) && (
            <button
              type="button"
              id={actionId}
              disabled={!orderingEnabled}
              className="km-add-pill"
              style={{ marginLeft: "auto" }}
              onClick={handleQuickAdd}
              title={orderingEnabled ? undefined : effectiveClosedReason}
              aria-label={
                orderingEnabled
                  ? `Adicionar ${product.name} à sacola`
                  : `${product.name} — ${effectiveClosedReason}`
              }
            >
              <span>{orderingEnabled ? (hasModifiers ? "Escolher" : "Adicionar") : "Fechado"}</span>
              {orderingEnabled && (
                <span className="km-add-pill__circle">
                  <Plus size={14} aria-hidden="true" />
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      {!isHighlight && (
        <div className="km-product-card__media">
          <CatalogProductImage image={product.image} alt={product.name} priority={priority} width={92} height={92} />
        </div>
      )}
    </article>
  );
});

export default MenuProductCard;
