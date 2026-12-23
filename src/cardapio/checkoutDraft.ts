import { guestResetVersion } from "./guestCheckoutSession";
import { normalizeDeliveryAddressDraft, type DeliveryAddressDraft } from '../domain/deliveryAddress';
import { CART_DRAFT_TTL_MS } from './cartDraftStorage';
import type { PaymentMethod } from './paymentMethods';

interface CheckoutDraft {
  address: DeliveryAddressDraft;
  method: PaymentMethod | null;
  changeFor: string;
  needsChange: boolean;
  coupon: string;
}

const key = (shop: string | number) => 'koma_checkout_draft:' + shop;

// Only the current tab and current basket. No coordinates, documents, QR or quoted amounts.
function clean(draft: CheckoutDraft): CheckoutDraft {
  return {
    address: normalizeDeliveryAddressDraft({ ...draft.address, latitude: null, longitude: null }),
    method: draft.method,
    changeFor: String(draft.changeFor || '').slice(0, 12),
    needsChange: draft.needsChange === true,
    coupon: String(draft.coupon || '').slice(0, 100),
  };
}

export function saveCheckoutDraft(shop: string | number, owner: string | undefined, draft: CheckoutDraft) {
  try {
    const current = sessionStorage.getItem(key(shop));
    // A sessão autenticada pode chegar depois do catálogo na recarga.
    if (!owner && current && JSON.parse(current)?.owner) return;
    sessionStorage.setItem(key(shop), JSON.stringify({ owner, reset: owner ? undefined : guestResetVersion(shop), saved: Date.now(), ...clean(draft) }));
  } catch { /* Continue with the in-memory basket. */ }
}

export function clearCheckoutDraft(shop: string | number) {
  try { sessionStorage.removeItem(key(shop)); } catch { /* Private browsing. */ }
}

export function loadCheckoutDraft(shop: string | number, owner: string | undefined): CheckoutDraft | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key(shop)) || 'null');
    if (!value || value.owner !== owner) return null;
    if (!owner && (value.reset ?? "") !== guestResetVersion(shop)) {
      clearCheckoutDraft(shop);
      return null;
    }
    const age = Date.now() - value.saved;
    if (Number.isFinite(age) && age >= 0 && age <= CART_DRAFT_TTL_MS) return clean(value);
  } catch { /* Discard malformed or inaccessible data. */ }
  clearCheckoutDraft(shop);
  return null;
}
