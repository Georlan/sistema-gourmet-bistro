import { normalizeOperationalTimestamp } from '../../../domain/operationalTime';
import type { DeliveryOrderView } from './cashierWorkspaceTypes';

const BRAZIL_UF = /^(?:AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$/;
const CITY_WITH_UF = /^[\p{L}][\p{L} .'-]*?\s+-\s+([A-Z]{2})$/u;
const POSTAL_CODE = /^CEP\s*:?\s*\d{5}-?\d{3}$/i;

/** Preserve the local route; remove only a recognizable municipality suffix from the canonical legacy format. */
export function getCardDestination(order: Pick<DeliveryOrderView, 'endereco' | 'deliveryNeighborhood'>): string {
  const address = order.endereco?.trim() ?? '';
  if (!address) return '';
  // References can contain commas, city names and arbitrary instructions: do not parse their contents.
  const referenceMatch = address.match(/(?:^|,\s*)(Ref\.?\s*:\s*.+)$/is);
  const reference = referenceMatch?.[1];
  const prefix = referenceMatch ? address.slice(0, referenceMatch.index).trim() : address;
  const parts = prefix.split(',').map(part => part.trim()).filter(Boolean);
  const postalIndex = parts.findIndex(part => POSTAL_CODE.test(part));
  const cityIndex = (postalIndex < 0 ? parts.length : postalIndex) - 1;
  const candidate = parts[cityIndex] ?? '';
  const neighborhood = order.deliveryNeighborhood?.trim();
  const same = (left: string, right: string) => left.localeCompare(right, 'pt-BR', { sensitivity: 'base' }) === 0;
  const cityWithUf = candidate.match(CITY_WITH_UF);
  if (cityIndex >= 2 && cityWithUf && BRAZIL_UF.test(cityWithUf[1]) && !/^Bairro\b/i.test(candidate)) {
    parts.splice(cityIndex, 1);
  } else if (cityIndex >= 3 && BRAZIL_UF.test(candidate) && /^[\p{L}][\p{L} .'-]*$/u.test(parts[cityIndex - 1]) && neighborhood && same(parts[cityIndex - 2], neighborhood)) {
    parts.splice(cityIndex - 1, 2);
  } else if (cityIndex >= 3 && postalIndex >= 0 && neighborhood && same(parts[cityIndex - 1], neighborhood) && /^[\p{L}][\p{L} .'-]*$/u.test(candidate)) {
    // The canonical serializer writes city after the persisted neighborhood and before the labeled CEP.
    parts.splice(cityIndex, 1);
  }
  // A legacy order can carry its neighborhood separately. Preserve it without duplicating existing data.
  if (neighborhood && !parts.some(part => same(part.replace(/^Bairro\s*:?\s*/i, ''), neighborhood))) {
    const cepIndex = parts.findIndex(part => POSTAL_CODE.test(part));
    parts.splice(cepIndex < 0 ? parts.length : cepIndex, 0, neighborhood);
  }
  return [...parts, reference].filter(Boolean).join(', ');
}

export function getCardUrgency(minutes: number, now: number, scheduledFor?: string | null, preparationStartsAt?: string | null) {
  const scheduledTime = normalizeOperationalTimestamp(preparationStartsAt ?? scheduledFor, now);
  if (scheduledTime != null && scheduledTime > now) return { kind: 'scheduled', label: 'Agendado' } as const;
  if (minutes >= 120) return { kind: 'old', label: 'Antigo' } as const;
  if (minutes > 25) return { kind: 'late', label: 'Atrasado' } as const;
  if (minutes >= 15) return { kind: 'attention', label: 'Atenção' } as const;
  return { kind: 'new', label: 'Novo' } as const;
}

/** Bounded bands avoid major reflow on every arrival while giving busier lanes more room. */
export function getOrderLaneWeight(count: number): number {
  if (count === 0) return .68;
  if (count === 1) return 1;
  if (count < 5) return 1.15;
  return 1.4;
}
