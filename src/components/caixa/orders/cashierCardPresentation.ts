import { normalizeOperationalTimestamp } from '../../../domain/operationalTime';
import type { DeliveryOrderView } from './cashierWorkspaceTypes';

/** Only unambiguous destination fragments. Full legacy address stays in the detail and print. */
export function getCardDestination(order: Pick<DeliveryOrderView, 'endereco' | 'deliveryNeighborhood'>): string {
  const address = order.endereco?.trim() ?? '';
  const reference = address.match(/(?:^|,\s*)Ref\.?\s*:\s*(.+)$/i)?.[1]?.trim();
  const neighborhood = order.deliveryNeighborhood?.trim();
  if (neighborhood || reference) return [neighborhood, reference].filter(Boolean).join(' · ');
  // Known legacy street/number form: never infer a neighborhood from arbitrary comma segments.
  const streetNumber = address.match(/^((?:Rua|Av(?:enida)?\.?|Travessa|Alameda|Estrada|Praça|Rodovia)\s+[^,]+,\s*(?:\d+[\p{L}]?|s\/?n))(?=\s*(?:[,·—-]|$))/iu)?.[1];
  return streetNumber || 'Ver endereço no detalhe';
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
