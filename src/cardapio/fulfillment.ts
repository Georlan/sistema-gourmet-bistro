import type { BrandConfig } from "./CardapioTypes";

export type CardapioFulfillment = "delivery" | "pickup" | "dine_in";

// Preserve the existing public configuration rules, waiting until it is loaded.
export function getFulfillmentAvailability(brand?: BrandConfig) {
  const types = brand?.activeOrderTypes;
  return {
    delivery: Boolean(brand) && brand?.deliveryEnabled !== false && (!types || types.includes("delivery")),
    pickup: Boolean(brand) && (!types || types.includes("retirada")),
    dine_in: Boolean(brand) && (!types || types.includes("consumo_local")),
  };
}

export function resolveFulfillmentSelection(brand?: BrandConfig, selected?: CardapioFulfillment | null): CardapioFulfillment | null {
  const available = getFulfillmentAvailability(brand);
  if (selected && available[selected]) return selected;
  return available.delivery ? "delivery" : available.pickup ? "pickup" : available.dine_in ? "dine_in" : null;
}

/** Use the fresh public API snapshot before creating a new order (legacy omissions stay compatible). */
export function isPublicFulfillmentAvailable(restaurant: { tipos_pedido_ativos?: unknown; delivery_ativo?: unknown } | undefined, mode: CardapioFulfillment): boolean {
  const publicType = mode === "pickup" ? "retirada" : mode === "dine_in" ? "consumo_local" : "delivery";
  const types = restaurant?.tipos_pedido_ativos;
  return (!Array.isArray(types) || types.includes(publicType)) && (mode !== "delivery" || restaurant?.delivery_ativo !== false);
}

export function fulfillmentUnavailableMessage(mode: CardapioFulfillment): string {
  const label = mode === "dine_in" ? "Consumo local" : mode === "pickup" ? "Retirada" : "Entrega";
  return `${label} não está mais disponível. Escolha outra modalidade para continuar.`;
}

/**
 * Resolves the active fulfillment mode inside an open checkout drawer without
 * silently switching to another modality if the initially presented mode is
 * turned off mid-checkout.
 */
export function resolveActiveCheckoutFulfillment(
  brand: BrandConfig | undefined,
  selected: CardapioFulfillment | null | undefined,
): {
  method: CardapioFulfillment | null;
  latchedSelection: CardapioFulfillment | null;
  unavailableSelection: boolean;
} {
  const available = getFulfillmentAvailability(brand);
  if (selected) {
    if (!brand) {
      return { method: null, latchedSelection: selected, unavailableSelection: false };
    }
    if (available[selected]) {
      return { method: selected, latchedSelection: selected, unavailableSelection: false };
    }
    return { method: null, latchedSelection: selected, unavailableSelection: true };
  }
  const resolved = resolveFulfillmentSelection(brand, null);
  return {
    method: resolved,
    latchedSelection: resolved,
    unavailableSelection: false,
  };
}

export function isPublicStoreAcceptingImmediateOrders(
  restaurant: { aceitando_pedidos?: unknown } | undefined,
): boolean {
  return restaurant?.aceitando_pedidos !== false;
}

export function isPublicModeDisabledConflict(status: number, detail: unknown): boolean {
  if (status !== 409 || typeof detail !== "string") return false;
  const normalized = detail.trim();
  return (
    normalized === "Esta modalidade de pedido está desativada para o restaurante."
    || normalized === "O delivery está desativado para este restaurante."
  );
}
