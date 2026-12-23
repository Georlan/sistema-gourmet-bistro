import React, { useMemo } from "react";
import { Clock3, Gift, Tag } from "lucide-react";
import {
  CatalogPromotion,
  LOCAL_PRODUCT_PLACEHOLDER,
  Product,
} from "../CardapioTypes";
import CatalogProductImage from "../components/CatalogProductImage";
import "./menuPromotions.css";

export interface MenuPromotionsShowcaseProps {
  id?: string;
  promotions: CatalogPromotion[];
  promotionCatalogProducts: Product[];
  formatPrice: (price: number) => string;
  onPromotionSelect?: (promo: CatalogPromotion) => void;
  orderingEnabled?: boolean;
  closedReason?: string;
}

const validityDateFormatter = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
});

function formatPromotionValidity(fimEm?: string | null): string | null {
  if (!fimEm || typeof fimEm !== "string") return null;
  const trimmed = fimEm.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed) || parsed <= Date.now()) return null;
  return `Válida até ${validityDateFormatter.format(new Date(parsed))}`;
}

function getPromotionTagLabel(tipo?: CatalogPromotion["tipo"]): string {
  if (tipo === "compre_ganhe") return "Compre e ganhe";
  if (tipo === "desconto_item") return "Oferta no item";
  return "Oferta especial";
}

function buildCompositionSummary(
  promo: CatalogPromotion,
  productNameById: Map<string, string>,
): string | null {
  const slots = promo.componentes;
  if (!Array.isArray(slots) || slots.length === 0) return null;
  const quantities = Array.isArray(promo.quantidades) ? promo.quantidades : [];
  const parts: string[] = [];

  for (let i = 0; i < slots.length; i += 1) {
    const group = slots[i];
    if (!Array.isArray(group) || group.length !== 1) return null;
    const productName = productNameById.get(String(group[0]));
    if (!productName) return null;
    const qty = quantities[i];
    const safeQty = typeof qty === "number" && Number.isInteger(qty) && qty > 0 ? qty : 1;
    parts.push(safeQty > 1 ? `${safeQty}× ${productName}` : productName);
  }

  return parts.length > 0 ? parts.join(" + ") : null;
}

export function MenuPromotionsShowcase({
  id = "cardapio-promotions-home",
  promotions,
  promotionCatalogProducts,
  formatPrice,
  onPromotionSelect,
  orderingEnabled = true,
  closedReason,
}: MenuPromotionsShowcaseProps) {
  const { productImageById, productNameById, productPriceById } = useMemo(() => {
    const imageMap = new Map<string, string>();
    const nameMap = new Map<string, string>();
    const priceMap = new Map<string, number>();
    for (const candidate of promotionCatalogProducts) {
      const idKey = String(candidate.id);
      if (candidate.image && candidate.image !== LOCAL_PRODUCT_PLACEHOLDER) {
        imageMap.set(idKey, candidate.image);
      }
      if (candidate.name?.trim()) {
        nameMap.set(idKey, candidate.name.trim());
      }
      if (Number.isFinite(Number(candidate.price)) && Number(candidate.price) > 0) {
        priceMap.set(idKey, Number(candidate.price));
      }
    }
    return { productImageById: imageMap, productNameById: nameMap, productPriceById: priceMap };
  }, [promotionCatalogProducts]);

  if (!promotions || promotions.length === 0) {
    return null;
  }

  const effectiveClosedReason =
    closedReason?.trim() || "Estabelecimento fechado para pedidos no momento.";

  const layout =
    promotions.length === 1
      ? "single"
      : promotions.length === 2
        ? "pair"
        : "carousel";
  const countLabel =
    promotions.length === 1 ? "1 oferta" : `${promotions.length} ofertas`;

  const mediaSizes =
    layout === "single"
      ? "(max-width: 519px) 100vw, 236px"
      : layout === "pair"
        ? "(max-width: 559px) 78vw, 370px"
        : "(max-width: 767px) 72vw, 252px";

  return (
    <section
      className={`km-promo-showcase km-promo-showcase--${layout}`}
      id={id}
      data-promo-layout={layout}
      aria-label="Promoções da Casa"
    >
      <div className="km-promo-showcase__inner" id="km-highlights">
        <div className="km-section__head km-promo-showcase__head">
          <h2 className="km-promo-showcase__title">Promoções da Casa</h2>
          <span className="km-promo-showcase__count km-tabular">{countLabel}</span>
        </div>

        <div className={`km-promo-track km-promo-track--${layout}`}>
          {promotions.map((promo, index) => {
            let fallbackComponentImage: string | undefined;
            if (promo.componentes) {
              for (const group of promo.componentes) {
                for (const componentId of group) {
                  const candidateImage = productImageById.get(String(componentId));
                  if (candidateImage) {
                    fallbackComponentImage = candidateImage;
                    break;
                  }
                }
                if (fallbackComponentImage) break;
              }
            }

            const explicitImage = promo.imagem_url?.trim();
            const offerImage =
              explicitImage && explicitImage !== LOCAL_PRODUCT_PLACEHOLDER
                ? explicitImage
                : fallbackComponentImage;
            const description = promo.descricao?.trim();
            const giftName =
              promo.tipo === "compre_ganhe" ? promo.brinde_nome?.trim() || null : null;
            const validityLabel = formatPromotionValidity(promo.fim_em);
            const compositionSummary =
              !description && promo.componentes?.length
                ? buildCompositionSummary(promo, productNameById)
                : null;
            const displayText = description || compositionSummary;

            const isItemDiscount =
              promo.tipo === "desconto_item"
              && Array.isArray(promo.componentes)
              && promo.componentes.length === 1
              && Array.isArray(promo.componentes[0])
              && promo.componentes[0].length === 1
              && (!promo.quantidades?.length || (promo.quantidades.length === 1 && Number(promo.quantidades[0]) === 1));
            const linkedOriginalPrice = isItemDiscount
              ? productPriceById.get(String(promo.componentes[0][0])) ?? null
              : null;
            const hasStrikePrice = linkedOriginalPrice != null && linkedOriginalPrice > promo.preco;
            const canOpenCard = orderingEnabled || isItemDiscount;

            return (
              <button
                key={promo.id}
                type="button"
                disabled={!canOpenCard}
                className={`km-promo-card km-promo-card--${layout}${orderingEnabled ? "" : " km-promo-card--closed"}`}
                aria-label={
                  orderingEnabled
                    ? isItemDiscount
                      ? `Ver oferta ${promo.nome} por ${formatPrice(promo.preco)}`
                      : `Montar promoção ${promo.nome} por ${formatPrice(promo.preco)}`
                    : isItemDiscount
                      ? `Consultar oferta ${promo.nome} por ${formatPrice(promo.preco)} — ${effectiveClosedReason}`
                      : `${promo.nome} por ${formatPrice(promo.preco)} — ${effectiveClosedReason}`
                }
                title={orderingEnabled ? undefined : effectiveClosedReason}
                onClick={() => {
                  if (!canOpenCard) return;
                  onPromotionSelect?.(promo);
                }}
              >
                <div
                  className={`km-promo-card__media${offerImage ? "" : " km-promo-card__media--empty"}`}
                >
                  <CatalogProductImage
                    image={offerImage}
                    alt={promo.nome}
                    priority={index < 2}
                    sizes={mediaSizes}
                  />
                </div>

                <div className="km-promo-card__body">
                  <span className="km-promo-tag">
                    <Tag size={11} aria-hidden="true" />
                    {getPromotionTagLabel(promo.tipo)}
                  </span>
                  <h3 className="km-promo-card__title">{promo.nome}</h3>
                  {displayText ? (
                    <p className="km-promo-card__desc">{displayText}</p>
                  ) : null}

                  {(giftName || validityLabel) && (
                    <div className="km-promo-card__meta">
                      {giftName ? (
                        <span className="km-promo-card__meta-item km-promo-card__meta-item--gift">
                          <Gift size={11} aria-hidden="true" />
                          <span>Brinde: {giftName}</span>
                        </span>
                      ) : null}
                      {validityLabel ? (
                        <span className="km-promo-card__meta-item">
                          <Clock3 size={11} aria-hidden="true" />
                          <span>{validityLabel}</span>
                        </span>
                      ) : null}
                    </div>
                  )}

                  <div className="km-promo-card__footer">
                    <span className="flex flex-wrap items-baseline gap-1.5 min-w-0">
                      {hasStrikePrice && linkedOriginalPrice != null && (
                        <span className="km-price--strike km-tabular text-xs">
                          {formatPrice(linkedOriginalPrice)}
                        </span>
                      )}
                      <span className="km-price km-promo-card__price km-tabular">
                        {formatPrice(promo.preco)}
                      </span>
                    </span>
                    <span
                      className={`km-cta-mini km-promo-card__cta${orderingEnabled ? "" : " km-promo-card__cta--closed"}`}
                    >
                      {orderingEnabled ? "Aproveitar" : isItemDiscount ? "Ver detalhes" : "Fechado"}
                    </span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export default React.memo(MenuPromotionsShowcase);
