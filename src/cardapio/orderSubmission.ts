import type { CheckoutReview } from './checkoutReview';

interface OrderPriceInputs {
  taxa_entrega: number;
  promocao_preco_esperado?: number;
}

export interface SubmittedOrderQuote {
  priceInputs?: OrderPriceInputs;
  revisao_checkout: CheckoutReview | null;
  total_esperado_centavos: number;
}

export interface PendingOrderSubmission {
  key: string;
  fingerprint: string;
  createdAt: number;
  quote?: SubmittedOrderQuote;
}

export interface PendingOrderSubmissionStore {
  submissions: PendingOrderSubmission[];
}

export const MAX_PENDING_ORDER_SUBMISSIONS = 8;

interface ResolveOrderSubmissionKeyInput {
  fingerprint: string;
  now: number;
  ttlMs: number;
  pending: PendingOrderSubmission | null;
  onlyPending?: boolean;
  currentKey: string;
  currentFingerprint: string | null;
  createKey: () => string;
}

export function buildOrderSubmissionFingerprint(request: Record<string, unknown>): string {
  return JSON.stringify(request);
}

/** Compare only the buyer's choices; calculated values belong to the quote. */
export function buildOrderIntentFingerprint(request: Record<string, unknown>): string {
  const {
    taxa_entrega, promocao_preco_esperado, frete_centavos, cupom_centavos, cashback_centavos, total_centavos,
    cliente_documento, whatsapp_status_opt_in, ...intent
  } = request;
  // A área deriva do bairro e da cidade já presentes no endereço. Um catálogo
  // atualizado não pode transformar uma repetição da mesma tentativa em outro pedido.
  if (intent.address_snapshot && typeof intent.address_snapshot === 'object') {
    const { area_id, ...address } = intent.address_snapshot as Record<string, unknown>;
    intent.address_snapshot = address;
  }
  return buildOrderSubmissionFingerprint(intent);
}

/** Older checkout versions kept these numeric inputs inside the fingerprint. */
export function findPendingOrderIntent(submissions: PendingOrderSubmission[], intentFingerprint: string) {
  for (const submission of submissions) {
    try {
      const stored = JSON.parse(submission.fingerprint) as Record<string, unknown>;
      if (buildOrderIntentFingerprint(stored) !== intentFingerprint) continue;
      const legacyPrice: OrderPriceInputs | undefined = typeof stored.taxa_entrega === 'number'
        ? {
            taxa_entrega: stored.taxa_entrega,
            promocao_preco_esperado: typeof stored.promocao_preco_esperado === 'number'
              ? stored.promocao_preco_esperado : undefined,
          }
        : undefined;
      return { submission, priceInputs: submission.quote?.priceInputs ?? legacyPrice };
    } catch {
      // A stored entry that cannot be interpreted must not be reused.
    }
  }
  return null;
}

export function pendingSubmissionBelongsToRestaurant(submission: PendingOrderSubmission, restaurantId: number): boolean {
  try {
    return JSON.parse(submission.fingerprint)?.restaurante_id === restaurantId;
  } catch {
    return false;
  }
}

export function normalizePendingOrderSubmissions(
  stored: unknown,
  now: number,
  ttlMs: number,
): PendingOrderSubmission[] {
  const legacy = stored as Partial<PendingOrderSubmission> | null;
  const store = stored as Partial<PendingOrderSubmissionStore> | null;
  const candidates = Array.isArray(store?.submissions)
    ? store.submissions
    : legacy?.key && legacy?.fingerprint
      ? [legacy]
      : [];
  const newestByFingerprint = new Map<string, PendingOrderSubmission>();

  for (const candidate of candidates) {
    const createdAt = Number(candidate?.createdAt);
    const age = now - createdAt;
    if (
      typeof candidate?.key !== 'string'
      || !candidate.key
      || typeof candidate.fingerprint !== 'string'
      || !candidate.fingerprint
      || !Number.isFinite(createdAt)
      || age < 0
      || age > ttlMs
    ) {
      continue;
    }
    const current = newestByFingerprint.get(candidate.fingerprint);
    if (!current || createdAt > current.createdAt) {
      newestByFingerprint.set(candidate.fingerprint, {
        key: candidate.key,
        fingerprint: candidate.fingerprint,
        createdAt,
        ...(Number.isSafeInteger(candidate.quote?.total_esperado_centavos) ? { quote: candidate.quote } : {}),
      });
    }
  }

  return [...newestByFingerprint.values()]
    .sort((left, right) => right.createdAt - left.createdAt)
    .slice(0, MAX_PENDING_ORDER_SUBMISSIONS);
}

export function upsertPendingOrderSubmission(
  submissions: PendingOrderSubmission[],
  submission: PendingOrderSubmission,
  now: number,
  ttlMs: number,
): PendingOrderSubmission[] {
  return normalizePendingOrderSubmissions(
    { submissions: [submission, ...submissions.filter((item) => item.key !== submission.key && item.fingerprint !== submission.fingerprint)] },
    now,
    ttlMs,
  );
}

export function resolveOrderSubmissionKey({
  fingerprint,
  now,
  ttlMs,
  pending,
  onlyPending,
  currentKey,
  currentFingerprint,
  createKey,
}: ResolveOrderSubmissionKeyInput): string | null {
  const pendingAge = pending === null ? Number.POSITIVE_INFINITY : now - pending.createdAt;
  const pendingIsFresh = pending !== null
    && Number.isFinite(pending.createdAt)
    && pendingAge >= 0
    && pendingAge <= ttlMs;
  if (pendingIsFresh && pending.key && pending.fingerprint === fingerprint) {
    return pending.key;
  }
  if (onlyPending) return null;
  if (currentKey && currentFingerprint === fingerprint) {
    return currentKey;
  }
  return createKey();
}
