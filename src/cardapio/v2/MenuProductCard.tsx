import React from "react";
import { Minus, Plus } from "lucide-react";
import { Product } from "../CardapioTypes";
import { isGroupedProduct, type GroupedDisplayProduct } from "../catalogGrouping";
import { getCatalogDisplayEffectivePrice } from "../cartPricing";
import { getProductBadgeLabel } from "../../domain/productMerchandising";
import { getProductCatalogSignalLabel } from "../cardapioMerchandising";
import CatalogProductImage from "../components/CatalogProductImage";

const currencyFormatter = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

const validityDateFormatter = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
});

function formatOfferValidityShort(fimEm?: string | null): string | null {
  if (!fimEm || typeof fimEm !== "string") return null;
  const trimmed = fimEm.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed) || parsed <= Date.now()) return null;
  return `Válida até ${validityDateFormatter.format(new Date(parsed))}`;
}

export const formatMenuPrice = (value: number): string => currencyFormatter.format(value);

interface MenuProductCardProps {
  product: Product | GroupedDisplayProduct;
  cartQuantity: number;
  variant?: "row" | "highlight" | "hero";
  priority?: boolean;
  orderingEnabled?: boolean;
  closedReason?: string;
  featureLabel?: string;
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
  featureLabel,
  onSelectProduct,
  onFastAdd,
  onFastRemove,
}: MenuProductCardProps) {
  const available = product.isAvailable !== false;
  const effectiveClosedReason =
    closedReason?.trim() || "Estabelecimento fechado para pedidos no momento.";
  const isGrouped = isGroupedProduct(product);
  const priceInfo = getCatalogDisplayEffectivePrice(product);
  const badgeLabel = featureLabel || getProductBadgeLabel(product.selo);
  const offerBadgeLabel = product.em_oferta && priceInfo.hasDiscount ? (product.oferta_selo || "Oferta") : null;
  const offerValidityLabel = product.em_oferta && priceInfo.hasDiscount
    ? formatOfferValidityShort(product.oferta_fim_em)
    : null;
  const catalogSignal = getProductCatalogSignalLabel(product.category);

  const formattedEffective = formatMenuPrice(priceInfo.effectivePrice);
  const formattedOriginal =
    priceInfo.hasDiscount && priceInfo.originalPrice != null
      ? formatMenuPrice(priceInfo.originalPrice)
      : null;

  const displayPrice =
    priceInfo.isFromPrice ? `A partir de ${formattedEffective}` : formattedEffective;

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

  const isHighlight = variant !== "row";
  const hero = variant === "hero";

  const cardId = hero ? "koma-art-hero-showcase" : isHighlight
    ? `highlight-product-card-${product.id}`
    : `product-card-${product.id}`;
  const actionId = hero ? `btn-hero-fast-add-${product.id}` : isHighlight
    ? `btn-highlight-fast-add-${product.id}`
    : `btn-fast-add-${product.id}`;
  const qtyId = hero ? `hero-qty-${product.id}` : isHighlight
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
            hero ? `Ver ${product.name}` : isHighlight
              ? `Abrir destaque ${product.name}, ${displayPrice}`
              : `${product.name}, ${displayPrice}, ver detalhes`
          }
        />
      )}

      <div className="km-product-card__media">
        <CatalogProductImage image={product.image} alt={product.name} priority={priority} width={320} height={240} />
      </div>

      <div className="km-product-card__info">
        <h3 className="km-product-card__title">{product.name}</h3>
        {(!available || offerBadgeLabel || badgeLabel || catalogSignal || product.destaque) && (
          <div className="km-product-card__signal">
            {!available && <span className="km-badge km-badge--muted">Esgotado</span>}
            {available && offerBadgeLabel && <span className="km-badge km-badge--accent">{offerBadgeLabel}</span>}
            {available && badgeLabel && <span className="km-badge">{badgeLabel}</span>}
            {available && !badgeLabel && catalogSignal && (
              <span className="km-badge" title="Sinal publicado na categoria do catálogo">{catalogSignal}</span>
            )}
            {available && !badgeLabel && !catalogSignal && product.destaque && (
              <span className="km-badge">Destaque</span>
            )}
          </div>
        )}

        {product.description && (
          <p className="km-product-card__desc">{product.description}</p>
        )}

        {available && offerValidityLabel && (
          <p className="text-[11px] font-medium text-[var(--km-muted)] km-tabular">{offerValidityLabel}</p>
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
                aria-label={hero ? "Diminuir quantidade" : `Remover uma unidade de ${product.name}`}
              >
                <Minus size={13} aria-hidden="true" />
              </button>
              <span aria-live="polite" className="km-qty-value" id={qtyId}>{cartQuantity}</span>
              <button
                type="button"
                id={hero ? actionId : undefined}
                disabled={!orderingEnabled}
                className="km-qty-btn km-qty-btn--add"
                onClick={handleQuickAdd}
                title={orderingEnabled ? undefined : effectiveClosedReason}
                aria-label={
                  orderingEnabled
                    ? hero
                      ? "Aumentar quantidade"
                      : `Adicionar mais uma unidade de ${product.name}`
                    : `${product.name} — ${effectiveClosedReason}`
                }
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            </div>
          )}

          {available && (cartQuantity === 0 || hasModifiers) && (
            <button
              type="button"
              id={actionId}
              disabled={!orderingEnabled}
              className="km-add-circle"
              style={{ marginLeft: "auto" }}
              onClick={handleQuickAdd}
              title={orderingEnabled ? undefined : effectiveClosedReason}
              aria-label={
                orderingEnabled
                  ? `Adicionar ${product.name} à sacola`
                  : `${product.name} — ${effectiveClosedReason}`
              }
            >
              <Plus size={22} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

    </article>
  );
});

export default MenuProductCard;
