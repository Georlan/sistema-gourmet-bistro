import {
  EMPTY_DELIVERY_ADDRESS,
  normalizeDeliveryAddressDraft,
  type DeliveryAddressDraft,
} from "../domain/deliveryAddress";

export function hasStoredDeliveryAddress(draft: DeliveryAddressDraft | null | undefined): boolean {
  if (!draft) return false;
  return Boolean(
    draft.logradouro.trim() ||
    draft.numero.trim() ||
    draft.bairro.trim() ||
    draft.cidade.trim() ||
    draft.cep.trim() ||
    draft.complemento.trim() ||
    draft.referencia.trim(),
  );
}

export interface GuestCheckoutContact {
  name: string;
  phone: string;
  email: string;
  address: string;
  deliveryAddress?: DeliveryAddressDraft | null;
}

const guestCheckoutKey = (restaurantId: string | number) =>
  `koma_guest_checkout:${String(restaurantId)}`;

export const guestResetKey = (restaurantId: string | number) =>
  `koma_guest_reset:${String(restaurantId)}`;

export function guestResetVersion(restaurantId: string | number): string {
  try { return localStorage.getItem(guestResetKey(restaurantId)) || ""; } catch { return ""; }
}

const rememberedKey = (restaurantId: string | number) =>
  `koma_remembered_contact:${String(restaurantId)}`;

const sanitizeDeliveryAddress = (value: unknown): DeliveryAddressDraft | null => {
  if (!value || typeof value !== "object") return null;
  // Never persist GPS coordinates on device storage.
  const normalized = normalizeDeliveryAddressDraft({
    ...EMPTY_DELIVERY_ADDRESS,
    ...(value as Partial<DeliveryAddressDraft>),
    latitude: null,
    longitude: null,
  });
  return hasStoredDeliveryAddress(normalized) ? normalized : null;
};

const normalizeContact = (value: unknown): GuestCheckoutContact | null => {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<GuestCheckoutContact>;
  const deliveryAddress = sanitizeDeliveryAddress(raw.deliveryAddress);
  const name = String(raw.name || "").slice(0, 100);
  const phone = String(raw.phone || "").replace(/\D/g, "").slice(0, 11);
  const email = String(raw.email || "").trim().toLowerCase().slice(0, 254);
  const address = String(raw.address || "").trim().slice(0, 300);
  if (!name && !phone && !email && !address && !deliveryAddress) return null;
  return {
    name,
    phone,
    email,
    address,
    ...(deliveryAddress ? { deliveryAddress } : {}),
  };
};

export function loadGuestCheckoutContact(
  restaurantId: string | number,
): GuestCheckoutContact | null {
  const key = guestCheckoutKey(restaurantId);

  try {
    // Purge legacy 90-day key format if present.
    try { localStorage.removeItem(rememberedKey(restaurantId)); } catch { /* blocked */ }

    const localRaw = localStorage.getItem(key);
    if (localRaw) {
      const parsed = normalizeContact(JSON.parse(localRaw));
      if (parsed) {
        try { sessionStorage.setItem(key, JSON.stringify(parsed)); } catch { /* blocked */ }
        return parsed;
      }
      localStorage.removeItem(key);
    }
    // localStorage is authoritative across tabs: if cleared in another tab, drop any stale tab copy.
    try { sessionStorage.removeItem(key); } catch { /* blocked */ }
    return null;
  } catch {
    // Fallback to sessionStorage only when localStorage itself is unavailable/blocked.
    try {
      const sessionRaw = sessionStorage.getItem(key);
      if (!sessionRaw) return null;
      const parsed = normalizeContact(JSON.parse(sessionRaw));
      if (parsed) return parsed;
      sessionStorage.removeItem(key);
    } catch {
      /* Storage may be disabled. */
    }
    return null;
  }
}

export function saveGuestCheckoutContact(
  restaurantId: string | number,
  contact: GuestCheckoutContact,
): void {
  const key = guestCheckoutKey(restaurantId);
  const normalized = normalizeContact(contact);
  if (!normalized) {
    try { sessionStorage.removeItem(key); } catch { /* blocked */ }
    try { localStorage.removeItem(key); } catch { /* blocked */ }
    return;
  }
  const serialized = JSON.stringify(normalized);
  try { sessionStorage.setItem(key, serialized); } catch { /* blocked */ }
  try { localStorage.setItem(key, serialized); } catch { /* blocked */ }
}

export function clearGuestCheckoutContact(restaurantId: string | number): void {
  const key = guestCheckoutKey(restaurantId);
  try { sessionStorage.removeItem(key); } catch { /* blocked */ }
  try { localStorage.removeItem(key); } catch { /* blocked */ }
  try { localStorage.removeItem(rememberedKey(restaurantId)); } catch { /* blocked */ }
  // A different tab may be suspended or away from the menu when data is cleared.
  try { localStorage.setItem(guestResetKey(restaurantId), String(Date.now())); } catch { /* blocked */ }
}
