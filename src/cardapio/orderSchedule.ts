import { campaignInstant, campaignLocalTime } from '../utils/promotionSchedule';

const MINUTE = 60_000;
const MIN_LEAD = 30 * MINUTE;
const MAX_HORIZON = 7 * 24 * 60 * MINUTE;

// Reject missing or unsupported zones instead of interpreting the clock on the customer's device.
export function publicScheduleTimeZone(feature: unknown): string | null {
  if (!feature || typeof feature !== 'object' || !('enabled' in feature) || feature.enabled !== true
      || !('time_zone' in feature) || typeof feature.time_zone !== 'string' || !feature.time_zone.trim()) return null;
  try {
    return new Intl.DateTimeFormat('pt-BR', { timeZone: feature.time_zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export function scheduleInputLimits(zone: string, now = Date.now()) {
  const earliest = Math.ceil((now + MIN_LEAD) / MINUTE) * MINUTE;
  return {
    min: campaignLocalTime(new Date(earliest).toISOString(), zone),
    max: campaignLocalTime(new Date(now + MAX_HORIZON).toISOString(), zone),
  };
}

export function validateScheduledTime(local: string, zone: string, now = Date.now()): { iso: string } | { error: string } {
  let iso: string | null;
  try {
    iso = campaignInstant(local, zone);
  } catch {
    return { error: 'Horário inválido no fuso da loja. Escolha outro horário.' };
  }
  if (!iso) return { error: 'Escolha a data e o horário do pedido.' };
  const target = Date.parse(iso);
  if (target < now + MIN_LEAD) return { error: 'Escolha um horário com pelo menos 30 minutos de antecedência.' };
  if (target > now + MAX_HORIZON) return { error: 'O pedido pode ser agendado com no máximo 7 dias de antecedência.' };
  return { iso };
}
