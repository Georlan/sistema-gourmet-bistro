import { KOMA_LANDING_CONFIG } from "../landing/config/landingConfig";

export type KomaAttributionSurface = "menu_footer" | "store_info";

const KOMA_LANDING_URL = "https://komafood.com.br/";

export function buildKomaAttributionUrl(
  surface: KomaAttributionSurface,
  restaurantId?: string | number | null,
): string {
  const url = new URL(KOMA_LANDING_URL);
  url.searchParams.set("utm_source", "cardapio_digital");
  url.searchParams.set("utm_medium", "powered_by");
  url.searchParams.set("utm_campaign", "restaurant_referral");
  url.searchParams.set("utm_content", surface);

  if (restaurantId !== undefined && restaurantId !== null && String(restaurantId).trim()) {
    url.searchParams.set("utm_term", `restaurant_${String(restaurantId).trim()}`);
  }

  return url.toString();
}

export function buildKomaWhatsAppLeadUrl(
  restaurantName?: string | null,
  restaurantSlug?: string | null,
): string {
  const cleanName = String(restaurantName || "").trim();
  const cleanSlug = String(restaurantSlug || "").trim();
  const ref = cleanName
    ? `de ${cleanName}${cleanSlug ? ` (${cleanSlug})` : ""}`
    : cleanSlug
      ? `(${cleanSlug})`
      : "";
  const message = ref
    ? `Olá! Vi o cardápio ${ref} no KÔMA e quero conhecer para o meu restaurante.`
    : "Olá! Vi um cardápio no KÔMA e quero conhecer para o meu restaurante.";
  return `https://wa.me/${KOMA_LANDING_CONFIG.whatsappNumber}?text=${encodeURIComponent(message)}`;
}
