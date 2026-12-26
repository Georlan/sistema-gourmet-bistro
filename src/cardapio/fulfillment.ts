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

const PRE_PERSISTENCE_CONFLICT_DETAILS = new Set([
  "Esta modalidade de pedido está desativada para o restaurante.",
  "O delivery está desativado para este restaurante.",
  "A retirada está desativada para este restaurante.",
  "Pedidos temporariamente pausados. Tente novamente em alguns minutos.",
  "O restaurante está fechado para novos pedidos online no momento.",
  "O estabelecimento está fechado até a abertura do caixa.",
  "Escolha um horário dentro do funcionamento do restaurante para agendar.",
  "O restaurante não está aceitando pedidos online no momento.",
  "Restaurante em fase de preparação. Operação comercial não liberada.",
  "Restaurante ainda não está pronto para receber pedidos online.",
]);

/**
 * Returns true only for 409 conflicts known to be rejected before order
 * persistence (store paused, modality disabled, closed hours). Post-commit
 * conflicts such as online payment / Mercado Pago OAuth configuration errors
 * must return false so the submission key is preserved for idempotent recovery.
 */
export function isPrePersistenceOrderConflict(status: number, detail: unknown): boolean {
  if (status !== 409 || typeof detail !== "string") return false;
  const normalized = detail.trim();
  if (!normalized) return false;
  if (PRE_PERSISTENCE_CONFLICT_DETAILS.has(normalized)) return true;
  if (isPublicModeDisabledConflict(status, normalized)) return true;
  return (
    normalized.startsWith("Pedidos temporariamente pausados")
    || normalized.startsWith("O restaurante está fechado")
    || normalized.startsWith("O estabelecimento está fechado")
  );
}
