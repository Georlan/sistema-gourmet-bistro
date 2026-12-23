import { readStoreTheme } from "./theme/storeTheme";
import type { PublicMenuPayload } from "./publicMenuClient";
import { buildWhatsAppContactUrl } from "../config/whatsappUtils";
import { normalizeProductBadge } from "../domain/productMerchandising";
import {
  type BrandConfig,
  type OperatingHours,
  type PaymentMethodGroup,
  type Product,
  type SocialNetwork,
  getProductImageUrl,
  getRestaurantAssetUrl,
} from "./CardapioTypes";

export const KOMA_PRIMARY = "#00b894";
export const KOMA_BACKGROUND = "#090a0f";
// A consulta pública de CEP é apenas conveniência progressiva; o checkout
// permanece totalmente utilizável com preenchimento manual.

function resolveConfiguredColor(value: unknown, fallback: string): string {
  const raw = String(value || "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) {
    return `#${raw.toLowerCase()}`;
  }
  return fallback;
}

function parseStructuredValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const asStr = (v: unknown, fb = "") => String(v || fb);
const asNum = (v: unknown) => Number(v || 0);
const optStr = (v: unknown) => (v ? String(v) : null);
const trimStr = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const optNum = (v: unknown) => (v == null ? undefined : Number(v));
const nullNum = (v: unknown) => (v == null ? null : Number(v));

export function mapPublicMenuBrand(
  payload: PublicMenuPayload,
  localSimulationUnlock = false,
): BrandConfig {
  const restaurant = payload.restaurante;
  const categoryMap: Record<string, string> = {};
  payload.categorias.forEach((category) => {
    categoryMap[String(category.id)] = asStr(category.nome);
  });

  const mapPublicProduct = (product: Record<string, any>): Product => {
    const regularPrice = Number(product.preco || 0);
    const rawPromo = product.preco_promocional == null ? null : Number(product.preco_promocional);
    const offerEndRaw = typeof product.oferta_fim_em === "string" && product.oferta_fim_em.trim()
      ? product.oferta_fim_em.trim()
      : null;
    const offerEndMs = offerEndRaw ? Date.parse(offerEndRaw) : NaN;
    const isOfferExpired = Boolean(offerEndRaw && Number.isFinite(offerEndMs) && offerEndMs <= Date.now());
    const isOfferActive = product.em_oferta === true && !isOfferExpired;
    const validPromo = !isOfferExpired && rawPromo != null && Number.isFinite(rawPromo) && rawPromo >= 0 && rawPromo < regularPrice
      ? rawPromo
      : null;
    const imgUrl = getProductImageUrl(asStr(product.imagem_url));
    return {
      marmitaria: product.marmitaria === true,
      checkoutRevision: product.revisao_checkout || undefined,
      familia_id: optStr(product.familia_id),
      familia_nome: optStr(product.familia_nome),
      familia_descricao: optStr(product.familia_descricao),
      familia_eixo: product.familia_eixo || null,
      familia_imagem: product.familia_imagem ? getProductImageUrl(String(product.familia_imagem)) : null,
      variacao_rotulo: optStr(product.variacao_rotulo),
      id: String(product.id),
      name: asStr(product.nome),
      description: asStr(product.descricao),
      price: regularPrice,
      promotionalPrice: validPromo,
      em_oferta: isOfferActive && validPromo != null,
      oferta_selo: isOfferActive && validPromo != null ? trimStr(product.oferta_selo) || "Oferta" : null,
      oferta_fim_em: isOfferActive && validPromo != null ? offerEndRaw : null,
      oferta_id: isOfferActive && validPromo != null ? optStr(product.oferta_id) : null,
      oferta_nome: isOfferActive && validPromo != null ? optStr(product.oferta_nome) : null,
      destaque: product.destaque === true,
      selo: normalizeProductBadge(product.selo),
      image: imgUrl,
      imagesGallery: Array.isArray(product.imagens_galeria) && product.imagens_galeria.length > 0
        ? product.imagens_galeria.map((url: string) => getProductImageUrl(url))
        : [imgUrl],
      category: categoryMap[String(product.categoria_id)] || "Outros",
      modifiers: [],
      modifierGroups: Array.isArray(product.grupos_modificadores)
        ? product.grupos_modificadores.map((g: any) => ({
            id: String(g.id),
            name: asStr(g.nome),
            minSelection: Number(g.min_selecoes || 0),
            maxSelection: Number(g.max_selecoes || 1),
            selectionMode: g.modo_selecao === 'porcoes' || g.modo_selecao === 'tipos' ? g.modo_selecao : undefined,
            type: g.tipo || "opcional",
            meioAMeioPricingRule: g.regra_preco_meio_a_meio || "maior_preco",
            options: Array.isArray(g.opcoes)
              ? g.opcoes.map((o: any) => ({
                  id: asStr(o.id),
                  name: asStr(o.nome),
                  extraPrice: Number(o.preco_adicional || 0),
                  active: o.ativo !== false,
                }))
              : [],
          }))
        : [],
      isAvailable: true,
      ordem_exibicao: product.ordem_exibicao != null ? Number(product.ordem_exibicao) : null,
    };
  };
  const products: Product[] = payload.produtos.map(mapPublicProduct);
  const promotionProducts: Product[] = (payload.produtos_promocionais || []).map(mapPublicProduct);

  let socials: SocialNetwork[] = [];
  let whatsappNumber = "";
  const socialsConfig = parseStructuredValue(restaurant.socials);
  if (socialsConfig && typeof socialsConfig === "object" && !Array.isArray(socialsConfig)) {
    socials = Object.entries(socialsConfig as Record<string, unknown>)
      .filter(([, value]) => Boolean(value))
      .map(([platform, value]) => {
        let url = String(value || "");
        if (platform === "instagram" && !url.startsWith("http")) url = `https://instagram.com/${url.replace("@", "")}`;
        if (platform === "whatsapp") {
          url = buildWhatsAppContactUrl(url);
          whatsappNumber = url ? url.slice('https://wa.me/'.length) : '';
        }
        return {
          platform: platform === "instagram" ? "Instagram" : platform === "whatsapp" ? "WhatsApp" : platform,
          url,
          active: Boolean(url),
        };
      });
  }

  let operatingHours: OperatingHours[] = [];
  const hoursConfig = parseStructuredValue(restaurant.horarios_funcionamento);
  if (Array.isArray(hoursConfig)) {
    operatingHours = hoursConfig
      .filter((item) => item && typeof item === "object")
      .map((item: Record<string, unknown>) => ({ days: String(item.days || ""), hours: String(item.hours || "") }))
      .filter((item) => item.days && item.hours);
  } else if (hoursConfig && typeof hoursConfig === "object") {
    operatingHours = Object.entries(hoursConfig as Record<string, unknown>)
      .map(([days, hours]) => ({ days, hours: String(hours || "") }))
      .filter((item) => item.days && item.hours);
  }

  const paymentMethods: PaymentMethodGroup[] = [];
  const paymentConfig = parseStructuredValue(restaurant.formas_pagamento_aceitas);
  if (Array.isArray(paymentConfig)) {
    const names = paymentConfig.filter((item): item is string => typeof item === "string");
    names.forEach((name) => {
      if (name.trim()) paymentMethods.push({ type: name.trim(), accepted: [] });
    });
  }

  const rawAcceptingOrders = restaurant.aceitando_pedidos === true;
  const acceptingOrders = localSimulationUnlock ? true : rawAcceptingOrders;
  const menuTheme = readStoreTheme(restaurant.tema_cardapio);
  const primaryColor = resolveConfiguredColor(restaurant.cor_primaria, KOMA_PRIMARY);
  const backgroundColor = resolveConfiguredColor(restaurant.cor_fundo, KOMA_BACKGROUND);
  const resolvedBanner = getRestaurantAssetUrl(restaurant.banner_url || "", false);

  return {
    id: String(restaurant.id),
    slug: asStr(restaurant.slug),
    name: asStr(restaurant.nome, "Restaurante"),
    slogan: asStr(restaurant.subtitulo),
    logo: getRestaurantAssetUrl(restaurant.logo_url || "", true),
    bannerImage: resolvedBanner,
    hasCustomBanner: resolvedBanner !== getRestaurantAssetUrl("", false),
    phone: whatsappNumber,
    address: asStr(restaurant.endereco),
    colors: {
      primary: primaryColor,
      background: backgroundColor,
      secondary: "#121420",
      text: "#ffffff",
      card: "#121420",
      accent: primaryColor,
    },
    categories: payload.categorias.map((category) => asStr(category.nome)).filter(Boolean),
    products,
    manualHighlightProductId: typeof restaurant.destaque_cardapio_produto_id === 'string'
      ? restaurant.destaque_cardapio_produto_id : null,
    cartRecommendationSkuIds: Array.isArray(restaurant.recomendacoes_sacola_ids)
      ? restaurant.recomendacoes_sacola_ids.filter((value: unknown): value is string => typeof value === 'string')
      : null,
    promotionProducts,
    explicitPromotionComposition: payload.promocao_composicao_explicita === true,
    promotions: Array.isArray(payload.promocoes) ? payload.promocoes
      .filter(p => p && Array.isArray(p.componentes) && p.componentes.length >= 1 && p.componentes.length <= 4)
      .map(p => ({
        id: String(p.id),
        revisao_checkout: p.revisao_checkout || undefined,
        nome: String(p.nome),
        descricao: asStr(p.descricao),
        tipo: p.tipo === 'compre_ganhe' || p.tipo === 'desconto_item' || p.tipo === 'combo' ? p.tipo : undefined,
        brinde_nome: trimStr(p.brinde_nome),
        inicio_em: typeof p.inicio_em === 'string' ? p.inicio_em : null,
        fim_em: typeof p.fim_em === 'string' ? p.fim_em : null,
        imagem_url: trimStr(p.imagem_url),
        preco: Number(p.preco),
        componentes: p.componentes.map((ids: unknown) =>
          Array.isArray(ids) ? ids.map(String) : []),
        quantidades: Array.isArray(p.quantidades) && p.quantidades.length === p.componentes.length
          ? p.quantidades.map((qty: unknown) => {
              const parsed = Math.trunc(Number(qty));
              return Number.isFinite(parsed) && parsed >= 1 ? Math.min(20, parsed) : 1;
            })
          : p.componentes.map(() => 1),
      })) : [],
    socials,
    about: asStr(restaurant.sobre_nos),
    paymentMethods,
    onlinePaymentEnabled: restaurant.pagamento_online_ativo === true,
    pixPayerDocumentRequired: restaurant.documento_pix_obrigatorio === true,
    pixDirect: restaurant.pix_proprio === true,
    benefits: {
      coupons: restaurant.beneficios?.coupons === true,
      loyalty: restaurant.beneficios?.loyalty === true,
      cashback: restaurant.beneficios?.cashback === true,
    },
    customerAccountRequired: restaurant.conta_cliente_obrigatoria === true,
    customerWhatsAppStatusEnabled: restaurant.avisos_whatsapp_disponiveis === true,
    activeOrderTypes: Array.isArray(restaurant.tipos_pedido_ativos)
      ? restaurant.tipos_pedido_ativos.filter((item: unknown): item is "consumo_local" | "retirada" | "delivery" =>
          item === "consumo_local" || item === "retirada" || item === "delivery"
        )
      : undefined,
    operatingHours,
    googleMapsUrl: asStr(restaurant.google_maps_url),
    deliveryEnabled: restaurant.delivery_ativo !== false,
    pedidoMinimo: asNum(restaurant.pedido_minimo),
    pedidoMinimoRetirada: Boolean(restaurant.pedido_minimo_retirada),
    freteGratisValor: asNum(restaurant.frete_gratis_valor),
    tipoTaxaEntrega: asStr(restaurant.tipo_taxa_entrega, "fixa"),
    tabelaTaxasBairros: Array.isArray(restaurant.tabela_taxas_bairros)
      ? restaurant.tabela_taxas_bairros.map((b: any) => ({
          areaId: asStr(b.area_id) || undefined,
          cidade: asStr(b.cidade) || undefined,
          uf: asStr(b.uf) || undefined,
          bairro: asStr(b.bairro),
          taxa: asNum(b.taxa),
        }))
      : [],
    tabelaTaxasKm: Array.isArray(restaurant.tabela_taxas_km)
      ? restaurant.tabela_taxas_km.map((row: any) => ({
          taxa_minima: asNum(row.taxa_minima),
          valor_por_km: optNum(row.valor_por_km),
          km_inclusos: optNum(row.km_inclusos),
          incremento_valor: optNum(row.incremento_valor),
          incremento_km: optNum(row.incremento_km),
          taxa_maxima: nullNum(row.taxa_maxima),
          distancia_maxima_km: nullNum(row.distancia_maxima_km),
          fallback_sem_localizacao: 'minima' as const,
        }))
      : [],
    menuTheme,
    deliveryEstimate: menuTheme.entrega_minutos ? `~${menuTheme.entrega_minutos} min` : undefined,
    taxaEntregaPadrao: asNum(restaurant.taxa_entrega_fixa ?? restaurant.taxa_entrega_padrao),
    storeStatus: acceptingOrders ? "open" : "closed",
    acceptingOrders,
    orderingMessage: localSimulationUnlock ? "" : asStr(restaurant.motivo_indisponibilidade),
    availabilitySource: localSimulationUnlock && !rawAcceptingOrders
      ? "local_simulation"
      : asStr(restaurant.origem_disponibilidade, "automatic"),
    nextOpening: restaurant.proxima_abertura ? String(restaurant.proxima_abertura) : undefined,
    nextOpeningLabel: restaurant.proxima_abertura_texto ? String(restaurant.proxima_abertura_texto) : undefined,
  };
}
