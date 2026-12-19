import type { PublicMenuPayload } from "./publicMenuClient";
import { buildWhatsAppContactUrl } from "../config/whatsappUtils";
import { normalizeProductBadge } from "../domain/productMerchandising";
import { type BrandConfig, type OperatingHours, type PaymentMethodGroup, type Product, type SocialNetwork, getProductImageUrl, getRestaurantAssetUrl } from "./CardapioTypes";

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

export function mapPublicMenuBrand(payload: PublicMenuPayload, localSimulationUnlock = false): BrandConfig {
  const restaurant = payload.restaurante;
  const categoryMap: Record<string, string> = {};
  payload.categorias.forEach((category) => {
    categoryMap[String(category.id)] = String(category.nome || "");
  });

  const mapPublicProduct = (product: Record<string, any>): Product => {
    const regularPrice = Number(product.preco || 0);
    const rawPromo = product.preco_promocional == null ? null : Number(product.preco_promocional);
    const validPromo = rawPromo != null && Number.isFinite(rawPromo) && rawPromo > 0 && rawPromo < regularPrice
      ? rawPromo
      : null;
    return {
    marmitaria: product.marmitaria === true,
    checkoutRevision: product.revisao_checkout || undefined,
    familia_id: product.familia_id ? String(product.familia_id) : null,
    familia_nome: product.familia_nome ? String(product.familia_nome) : null,
    familia_descricao: product.familia_descricao ? String(product.familia_descricao) : null,
    familia_eixo: product.familia_eixo || null,
    familia_imagem: product.familia_imagem ? getProductImageUrl(String(product.familia_imagem)) : null,
    variacao_rotulo: product.variacao_rotulo ? String(product.variacao_rotulo) : null,
    id: String(product.id),
    name: String(product.nome || ""),
    description: String(product.descricao || ""),
    price: regularPrice,
    promotionalPrice: validPromo,
    destaque: product.destaque === true,
    selo: normalizeProductBadge(product.selo),
    image: getProductImageUrl(String(product.imagem_url || "")),
    imagesGallery: Array.isArray(product.imagens_galeria) && product.imagens_galeria.length > 0
      ? product.imagens_galeria.map((url: string) => getProductImageUrl(url))
      : [getProductImageUrl(String(product.imagem_url || ""))],
    category: categoryMap[String(product.categoria_id)] || "Outros",
    modifiers: [],
    modifierGroups: Array.isArray(product.grupos_modificadores)
      ? product.grupos_modificadores.map((g: any) => ({
          id: String(g.id),
          name: String(g.nome || ""),
          minSelection: Number(g.min_selecoes || 0),
          maxSelection: Number(g.max_selecoes || 1),
          selectionMode: g.modo_selecao === 'porcoes' || g.modo_selecao === 'tipos' ? g.modo_selecao : undefined,
          type: g.tipo || "opcional",
          meioAMeioPricingRule: g.regra_preco_meio_a_meio || "maior_preco",
          options: Array.isArray(g.opcoes)
            ? g.opcoes.map((o: any) => ({
                id: String(o.id || ""),
                name: String(o.nome || ""),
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
  const primaryColor = resolveConfiguredColor(restaurant.cor_primaria, KOMA_PRIMARY);
  const backgroundColor = resolveConfiguredColor(restaurant.cor_fundo, KOMA_BACKGROUND);
  const brand: BrandConfig = {
    id: String(restaurant.id),
    slug: String(restaurant.slug || ""),
    name: String(restaurant.nome || "Restaurante"),
    slogan: String(restaurant.subtitulo || ""),
    logo: getRestaurantAssetUrl(restaurant.logo_url || "", true),
    bannerImage: getRestaurantAssetUrl(restaurant.banner_url || "", false),
    hasCustomBanner: getRestaurantAssetUrl(restaurant.banner_url || "", false) !== getRestaurantAssetUrl("", false),
    phone: whatsappNumber,
    address: String(restaurant.endereco || ""),
    colors: {
      primary: primaryColor,
      background: backgroundColor,
      secondary: "#121420",
      text: "#ffffff",
      card: "#121420",
      accent: primaryColor,
    },
    categories: payload.categorias.map((category) => String(category.nome || "")).filter(Boolean),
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
        descricao: String(p.descricao || ''),
        tipo: p.tipo === 'compre_ganhe' || p.tipo === 'desconto_item' || p.tipo === 'combo' ? p.tipo : undefined,
        brinde_nome: typeof p.brinde_nome === 'string' && p.brinde_nome.trim() ? p.brinde_nome.trim() : null,
        inicio_em: typeof p.inicio_em === 'string' ? p.inicio_em : null,
        fim_em: typeof p.fim_em === 'string' ? p.fim_em : null,
        imagem_url: typeof p.imagem_url === 'string' && p.imagem_url.trim() ? p.imagem_url.trim() : null,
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
    about: String(restaurant.sobre_nos || ""),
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
    googleMapsUrl: String(restaurant.google_maps_url || ""),
    deliveryEnabled: restaurant.delivery_ativo !== false,
    pedidoMinimo: Number(restaurant.pedido_minimo || 0),
    pedidoMinimoRetirada: Boolean(restaurant.pedido_minimo_retirada),
    freteGratisValor: Number(restaurant.frete_gratis_valor || 0),
    tipoTaxaEntrega: String(restaurant.tipo_taxa_entrega || "fixa"),
    tabelaTaxasBairros: Array.isArray(restaurant.tabela_taxas_bairros)
      ? restaurant.tabela_taxas_bairros.map((b: any) => ({
          bairro: String(b.bairro || ""),
          taxa: Number(b.taxa || 0),
        }))
      : [],
    tabelaTaxasKm: Array.isArray(restaurant.tabela_taxas_km)
      ? restaurant.tabela_taxas_km.map((row: any) => ({
          taxa_minima: Number(row.taxa_minima || 0),
          valor_por_km: row.valor_por_km == null ? undefined : Number(row.valor_por_km),
          km_inclusos: row.km_inclusos == null ? undefined : Number(row.km_inclusos),
          incremento_valor: row.incremento_valor == null ? undefined : Number(row.incremento_valor),
          incremento_km: row.incremento_km == null ? undefined : Number(row.incremento_km),
          taxa_maxima: row.taxa_maxima == null ? null : Number(row.taxa_maxima),
          distancia_maxima_km: row.distancia_maxima_km == null ? null : Number(row.distancia_maxima_km),
          fallback_sem_localizacao: 'minima' as const,
        }))
      : [],
    taxaEntregaPadrao: Number(restaurant.taxa_entrega_fixa ?? restaurant.taxa_entrega_padrao ?? 0),
    storeStatus: acceptingOrders ? "open" : "closed",
    acceptingOrders,
    orderingMessage: localSimulationUnlock ? "" : String(restaurant.motivo_indisponibilidade || ""),
    availabilitySource: localSimulationUnlock && !rawAcceptingOrders
      ? "local_simulation"
      : String(restaurant.origem_disponibilidade || "automatic"),
    nextOpening: restaurant.proxima_abertura ? String(restaurant.proxima_abertura) : undefined,
    nextOpeningLabel: restaurant.proxima_abertura_texto ? String(restaurant.proxima_abertura_texto) : undefined,
  };
  return brand;
}
