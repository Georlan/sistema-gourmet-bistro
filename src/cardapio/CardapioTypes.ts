/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { KOMA_SYMBOL_ON_LIGHT_SRC } from '../brand/komaBrand';
import type { MeioAMeioPricingRule } from '../domain/modifierPricing';
import type { ProductBadge } from '../domain/productMerchandising';

export type { ProductBadge };

export interface ProductOption {
  id: string;
  name: string;
  extraPrice: number;
}

export interface ModifierOption {
  id: string;
  name: string;
  extraPrice: number;
  active?: boolean;
}

export interface ModifierGroup {
  selectionMode?: 'porcoes' | 'tipos';
  id: string;
  name: string;
  minSelection: number;
  maxSelection: number;
  type: 'obrigatorio' | 'opcional' | 'meio_a_meio';
  meioAMeioPricingRule?: MeioAMeioPricingRule;
  options: ModifierOption[];
}

export interface ProductModifier {
  selectionMode?: 'porcoes' | 'tipos';
  id: string;
  title: string;
  required: boolean;
  maxSelection: number;
  groupType?: 'obrigatorio' | 'opcional' | 'meio_a_meio';
  meioAMeioPricingRule?: MeioAMeioPricingRule;
  options: ProductOption[];
}

export interface Product {
  marmitaria?: boolean;
  familia_id?: string | null;
  familia_nome?: string | null;
  familia_descricao?: string | null;
  familia_eixo?: 'tamanho' | 'sabor' | 'outra' | null;
  familia_imagem?: string | null;
  variacao_rotulo?: string | null;
  id: string;
  name: string;
  description: string;
  price: number;
  promotionalPrice?: number | null;
  destaque?: boolean;
  selo?: ProductBadge | null;
  image: string;
  imagesGallery?: string[];
  category: string;
  modifiers?: ProductModifier[];
  modifierGroups?: ModifierGroup[];
  isAvailable?: boolean;
  ordem_exibicao?: number | null;
}

export type CatalogPromotionType = 'combo' | 'compre_ganhe' | 'desconto_item';

export interface CatalogPromotion {
  id: string;
  nome: string;
  descricao: string;
  preco: number;
  tipo?: CatalogPromotionType;
  brinde_nome?: string | null;
  componentes: string[][];
  quantidades?: number[];
  inicio_em?: string | null;
  fim_em?: string | null;
  imagem_url?: string | null;
}

export interface BairroTaxa {
  bairro: string;
  taxa: number;
}

export interface DistanceFeeConfig {
  taxa_minima: number;
  valor_por_km?: number;
  km_inclusos?: number;
  incremento_valor?: number;
  incremento_km?: number;
  taxa_maxima?: number | null;
  distancia_maxima_km?: number | null;
  fallback_sem_localizacao?: 'minima';
}

export interface SocialNetwork {
  platform: string;
  url: string;
  active: boolean;
}

export interface PaymentMethodGroup {
  type: string;
  accepted: string[];
}

export interface OperatingHours {
  days: string;
  hours: string;
}

export interface BrandConfig {
  id: string;
  slug?: string;
  name: string;
  slogan: string;
  logo: string;
  bannerImage: string;
  hasCustomBanner?: boolean;
  phone: string;
  address: string;
  colors: {
    primary: string;
    secondary?: string;
    background: string;
    text?: string;
    card?: string;
    accent?: string;
  };
  categories: string[];
  products: Product[];
  popularProductIds?: string[];
  manualHighlightProductId?: string | null;
  /** Optional ordered real SKU IDs; absent means automatic cart recommendations. */
  cartRecommendationSkuIds?: string[] | null;
  promotions?: CatalogPromotion[];
  explicitPromotionComposition?: boolean;
  promotionProducts?: Product[];
  socials?: SocialNetwork[];
  about?: string;
  paymentMethods?: PaymentMethodGroup[];
  onlinePaymentEnabled?: boolean;
  pixPayerDocumentRequired?: boolean;
  pixDirect?: boolean;
  pixFeeCoverage?: {
    enabled: boolean;
    policy_mode: 'absorb' | 'cover';
    percent_fee: number;
    fixed_fee: number;
    estimated?: boolean;
  } | null;
  benefits?: { coupons: boolean; loyalty: boolean; cashback: boolean };
  customerAccountRequired?: boolean;
  customerWhatsAppStatusEnabled?: boolean;
  activeOrderTypes?: Array<"consumo_local" | "retirada" | "delivery">;
  operatingHours?: OperatingHours[];
  googleMapsUrl?: string;
  storeStatus?: "open" | "closed" | "automatic";
  acceptingOrders?: boolean;
  orderingMessage?: string;
  availabilitySource?: string;
  nextOpening?: string;
  nextOpeningLabel?: string;
  deliveryEnabled?: boolean;
  pedidoMinimo?: number;
  pedidoMinimoRetirada?: boolean;
  freteGratisValor?: number;
  tipoTaxaEntrega?: string;
  tabelaTaxasBairros?: BairroTaxa[];
  tabelaTaxasKm?: DistanceFeeConfig[];
  taxaEntregaPadrao?: number;
}

export const LOCAL_PRODUCT_PLACEHOLDER = "data:image/svg+xml;utf8," + encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300" fill="none">
  <defs>
    <radialGradient id="cardGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#141923"/>
      <stop offset="100%" stop-color="#0B0D13"/>
    </radialGradient>
    <linearGradient id="strokeGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#334155"/>
      <stop offset="100%" stop-color="#1E293B"/>
    </linearGradient>
  </defs>
  <rect width="400" height="300" fill="url(#cardGlow)"/>
  <!-- Ambient plate silhouette -->
  <ellipse cx="200" cy="180" rx="90" ry="26" fill="#05C49D" fill-opacity="0.03" stroke="url(#strokeGrad)" stroke-width="2"/>
  <ellipse cx="200" cy="178" rx="65" ry="18" fill="#1E293B" fill-opacity="0.25" stroke="#334155" stroke-width="1.5" stroke-dasharray="3 3"/>
  <!-- Sleek cover cloche dome -->
  <path d="M145 168C145 130 170 110 200 110C230 110 255 130 255 168" stroke="#475569" stroke-width="2.5" stroke-linecap="round"/>
  <!-- Top handle -->
  <circle cx="200" cy="102" r="5" fill="#05C49D" fill-opacity="0.8"/>
  <path d="M200 107V110" stroke="#05C49D" stroke-width="2"/>
</svg>
`);

export const LOCAL_LOGO_PLACEHOLDER = KOMA_SYMBOL_ON_LIGHT_SRC;

export const LOCAL_BANNER_PLACEHOLDER = "data:image/svg+xml;utf8," + encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="400" viewBox="0 0 1200 400" fill="none">
  <rect width="1200" height="400" fill="#08100C"/>
  <circle cx="1020" cy="-20" r="360" fill="url(#glow)" opacity="0.48"/>
  <path d="M745 -40L1070 440" stroke="#0F5A43" stroke-width="2" opacity="0.8"/>
  <path d="M820 -40L1145 440" stroke="#10B981" stroke-width="2" opacity="0.18"/>
  <defs>
    <radialGradient id="glow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(1020 -20) rotate(90) scale(360)">
      <stop stop-color="#10B981" stop-opacity="0.55"/>
      <stop offset="1" stop-color="#08100C" stop-opacity="0"/>
    </radialGradient>
  </defs>
</svg>
`);

export function getProductImageUrl(imagePath: string): string {
  if (!imagePath) return LOCAL_PRODUCT_PLACEHOLDER;
  if (
    imagePath.startsWith("http://") ||
    imagePath.startsWith("https://") ||
    imagePath.startsWith("data:") ||
    imagePath.startsWith("/") ||
    imagePath.startsWith("./")
  ) {
    return imagePath;
  }
  const supabaseUrl = (import.meta as any).env?.VITE_SUPABASE_URL;
  if (!supabaseUrl) return LOCAL_PRODUCT_PLACEHOLDER;
  return `${supabaseUrl}/storage/v1/object/public/produtos/${imagePath}`;
}

export function getRestaurantAssetUrl(urlOrPath: string | null | undefined, isLogo: boolean): string {
  if (!urlOrPath) return isLogo ? LOCAL_LOGO_PLACEHOLDER : LOCAL_BANNER_PLACEHOLDER;
  if (
    urlOrPath.startsWith("http://") ||
    urlOrPath.startsWith("https://") ||
    urlOrPath.startsWith("data:") ||
    urlOrPath.startsWith("/") ||
    urlOrPath.startsWith("./")
  ) {
    return urlOrPath;
  }
  const supabaseUrl = (import.meta as any).env?.VITE_SUPABASE_URL;
  if (!supabaseUrl) return isLogo ? LOCAL_LOGO_PLACEHOLDER : LOCAL_BANNER_PLACEHOLDER;
  const cleanPath = urlOrPath.replace(/^\/+/, '');
  return `${supabaseUrl}/storage/v1/object/public/cardapio-assets/${cleanPath}`;
}
