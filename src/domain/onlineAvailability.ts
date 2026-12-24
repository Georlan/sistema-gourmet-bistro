export type OnlineAvailabilityStatus =
  | 'bloqueada_assinatura'
  | 'pausada'
  | 'fechada_horario'
  | 'aberta';

export type OnlineAvailabilityTone = 'danger' | 'warning' | 'neutral' | 'success';

export interface OnlineAvailabilityTokens {
  readonly background: string;
  readonly border: string;
  readonly text: string;
  readonly dot: string;
}

export interface OnlineAvailabilityInput {
  /** Bloqueio comercial/assinatura (ex.: paymentBlock / newSalesBlocked). */
  readonly subscriptionBlocked?: boolean | null;
  /** Pausa operacional vinda de /api/online-orders/control. */
  readonly paused?: boolean | null;
  readonly pauseReason?: string | null;
  readonly pauseUntil?: string | null;
  /** Campos de /api/cardapio-digital/config já devolvidos pela API. */
  readonly statusOverride?: string | null;
  readonly horariosFuncionamento?: unknown;
  readonly origemDisponibilidade?: string | null;
  readonly aceitandoPedidos?: boolean | null;
  /** Resultado já avaliado da grade de horários (sobrescreve o cálculo local quando informado). */
  readonly scheduleOpen?: boolean | null;
  /** Relógio de referência (padrão: Date.now()). */
  readonly now?: Date | number;
}

export interface OnlineAvailabilityState {
  readonly status: OnlineAvailabilityStatus;
  readonly label: string;
  readonly detail: string;
  readonly tone: OnlineAvailabilityTone;
  readonly tokens: OnlineAvailabilityTokens;
  readonly acceptingOrders: boolean;
  readonly pauseReason: string | null;
  readonly pauseUntil: string | null;
}

const DAY_INDEX: Record<string, number> = {
  segunda: 0,
  terca: 1,
  quarta: 2,
  quinta: 3,
  sexta: 4,
  sabado: 5,
  domingo: 6,
};

const DAY_PATTERN = /\b(segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/g;
const TIME_PATTERN = /\b([01]?\d|2[0-3])(?::([0-5]\d))?h?\b/g;

export const AVAILABILITY_TOKENS_BY_STATUS: Readonly<Record<OnlineAvailabilityStatus, OnlineAvailabilityTokens>> = {
  bloqueada_assinatura: {
    background: 'var(--koma-danger-bg)',
    border: 'var(--koma-danger-border)',
    text: 'var(--koma-danger-text)',
    dot: 'var(--koma-danger-text)',
  },
  pausada: {
    background: 'var(--koma-warning-bg)',
    border: 'var(--koma-warning-border)',
    text: 'var(--koma-warning-text)',
    dot: 'var(--koma-warning-text)',
  },
  fechada_horario: {
    background: 'var(--koma-surface-raised)',
    border: 'var(--koma-border-strong)',
    text: 'var(--koma-text-secondary)',
    dot: 'var(--koma-text-muted)',
  },
  aberta: {
    background: 'var(--koma-accent-soft)',
    border: 'var(--koma-accent-border)',
    text: 'var(--koma-accent-text)',
    dot: 'var(--koma-accent-text)',
  },
};

export const AVAILABILITY_LABELS: Readonly<Record<OnlineAvailabilityStatus, string>> = {
  bloqueada_assinatura: 'Bloqueada por assinatura',
  pausada: 'Pausada',
  fechada_horario: 'Fechada por horário',
  aberta: 'Aberta',
};

function normalizeText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/_/g, ' ')
    .replace(/-feira/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseDays(value: unknown): Set<number> {
  const normalized = normalizeText(value);
  if (!normalized) return new Set();
  if (normalized.includes('todos os dias') || normalized.includes('todos dias')) {
    return new Set([0, 1, 2, 3, 4, 5, 6]);
  }
  const names = normalized.match(DAY_PATTERN);
  if (!names || names.length === 0) return new Set();

  const indexes = names.map((name) => DAY_INDEX[name]);
  if (indexes.length === 2 && /\b(?:a|ate)\b/.test(normalized)) {
    const [start, end] = indexes;
    const days = new Set<number>();
    let current = start;
    for (let step = 0; step < 7; step += 1) {
      days.add(current);
      if (current === end) break;
      current = (current + 1) % 7;
    }
    return days;
  }
  return new Set(indexes);
}

function parseHours(value: unknown): Array<[number, number]> | null {
  const normalized = normalizeText(value);
  if (!normalized) return null;
  if (
    normalized.includes('fechado')
    || normalized.includes('nao abre')
    || normalized.includes('indisponivel')
  ) {
    return [];
  }
  if (
    normalized === '24h'
    || normalized === '24 horas'
    || normalized === '24hrs'
    || normalized === '24 hrs'
  ) {
    return [[0, 24 * 60 - 1]];
  }

  const matches = Array.from(normalized.matchAll(TIME_PATTERN));
  if (matches.length < 2) return null;

  const minutes = matches.map((match) => Number(match[1]) * 60 + Number(match[2] || 0));
  const intervals: Array<[number, number]> = [];
  for (let index = 0; index < minutes.length - 1; index += 2) {
    intervals.push([minutes[index], minutes[index + 1]]);
  }
  return intervals.length > 0 ? intervals : null;
}

function extractScheduleEntries(schedule: unknown): Array<[unknown, unknown]> {
  let decoded = schedule;
  if (typeof decoded === 'string') {
    try {
      decoded = JSON.parse(decoded);
    } catch {
      return [];
    }
  }
  if (Array.isArray(decoded)) {
    const entries: Array<[unknown, unknown]> = [];
    for (const item of decoded) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const days = row.days ?? row.dias;
      const hours = row.hours ?? row.horas ?? row.horario;
      entries.push([days, hours]);
    }
    return entries;
  }
  if (decoded && typeof decoded === 'object') {
    return Object.entries(decoded as Record<string, unknown>);
  }
  return [];
}

/**
 * Avalia se o estabelecimento está dentro do horário configurado.
 * Retorna `true` se aberto, `false` se fora do horário e `null` se não houver agenda interpretável.
 */
export function isScheduleOpenNow(schedule: unknown, nowInput?: Date | number): boolean | null {
  const entries = extractScheduleEntries(schedule);
  if (entries.length === 0) return null;

  const date = nowInput instanceof Date ? nowInput : new Date(nowInput ?? Date.now());
  // Converte getDay() (0 = domingo) para índice segunda=0..domingo=6 igual ao backend.
  const weekday = (date.getDay() + 6) % 7;
  const previousWeekday = (weekday + 6) % 7;
  const currentMinute = date.getHours() * 60 + date.getMinutes();

  let parsedAny = false;
  for (const [daysRaw, hoursRaw] of entries) {
    const days = parseDays(daysRaw);
    const intervals = parseHours(hoursRaw);
    if (days.size === 0 || intervals === null) continue;
    parsedAny = true;

    for (const [start, end] of intervals) {
      if (start <= end) {
        if (days.has(weekday) && currentMinute >= start && currentMinute <= end) {
          return true;
        }
        continue;
      }
      // Intervalo que atravessa meia-noite (ex.: 18:00 - 01:00)
      if (days.has(weekday) && currentMinute >= start) {
        return true;
      }
      if (days.has(previousWeekday) && currentMinute <= end) {
        return true;
      }
    }
  }

  return parsedAny ? false : null;
}

export function isPauseActive(
  paused: boolean | null | undefined,
  pauseUntil: string | null | undefined,
  nowInput?: Date | number,
): boolean {
  if (!paused) return false;
  if (!pauseUntil) return true;
  const deadline = Date.parse(pauseUntil);
  if (!Number.isFinite(deadline)) return true;
  const nowMs = nowInput instanceof Date ? nowInput.getTime() : (nowInput ?? Date.now());
  return deadline > nowMs;
}

function isForcedClosedOverride(statusOverride: string | null | undefined): boolean {
  const normalized = normalizeText(statusOverride);
  return normalized.includes('forcado fechado') || normalized === 'fechado';
}

/**
 * Estado único e puro de disponibilidade do cardápio online.
 * Prioridade explícita:
 * 1. bloqueada por assinatura
 * 2. pausada
 * 3. fechada por horário
 * 4. aberta
 */
export function deriveOnlineAvailability(input: OnlineAvailabilityInput): OnlineAvailabilityState {
  const origem = String(input.origemDisponibilidade ?? '').trim().toLowerCase();
  const pauseReason = input.pauseReason ? String(input.pauseReason).trim() || null : null;
  const pauseUntil = input.pauseUntil ? String(input.pauseUntil).trim() || null : null;

  if (
    input.subscriptionBlocked === true
    || origem === 'subscription_blocked'
    || origem === 'provisional_preparation'
  ) {
    return {
      status: 'bloqueada_assinatura',
      label: AVAILABILITY_LABELS.bloqueada_assinatura,
      detail: 'Regularize a assinatura para receber novos pedidos online.',
      tone: 'danger',
      tokens: AVAILABILITY_TOKENS_BY_STATUS.bloqueada_assinatura,
      acceptingOrders: false,
      pauseReason: null,
      pauseUntil: null,
    };
  }

  const pausedNow =
    isPauseActive(input.paused, pauseUntil, input.now)
    || origem === 'operational_pause';

  if (pausedNow) {
    return {
      status: 'pausada',
      label: AVAILABILITY_LABELS.pausada,
      detail: pauseReason
        ? `Novos pedidos suspensos (${pauseReason}).`
        : 'Novos pedidos suspensos manualmente.',
      tone: 'warning',
      tokens: AVAILABILITY_TOKENS_BY_STATUS.pausada,
      acceptingOrders: false,
      pauseReason,
      pauseUntil,
    };
  }

  const evaluatedSchedule =
    typeof input.scheduleOpen === 'boolean'
      ? input.scheduleOpen
      : isScheduleOpenNow(input.horariosFuncionamento, input.now);

  const hasAuthoritativeAcceptance = typeof input.aceitandoPedidos === 'boolean';
  const closedByPolicy =
    origem === 'schedule'
    || origem === 'forced_closed'
    || origem === 'cash_closed'
    || isForcedClosedOverride(input.statusOverride)
    || (hasAuthoritativeAcceptance && input.aceitandoPedidos === false)
    || (!hasAuthoritativeAcceptance && evaluatedSchedule === false);

  if (closedByPolicy) {
    return {
      status: 'fechada_horario',
      label: AVAILABILITY_LABELS.fechada_horario,
      detail:
        origem === 'cash_closed'
          ? 'Fechada até a abertura do caixa.'
          : 'Fora do horário de funcionamento configurado.',
      tone: 'neutral',
      tokens: AVAILABILITY_TOKENS_BY_STATUS.fechada_horario,
      acceptingOrders: false,
      pauseReason: null,
      pauseUntil: null,
    };
  }

  return {
    status: 'aberta',
    label: AVAILABILITY_LABELS.aberta,
    detail: 'Recebendo pedidos online normalmente.',
    tone: 'success',
    tokens: AVAILABILITY_TOKENS_BY_STATUS.aberta,
    acceptingOrders: true,
    pauseReason: null,
    pauseUntil: null,
  };
}


/** Use the store-local cutoff, never the browser clock or an assumed opening hour. */
export function nextOpeningToday(schedule: unknown, cutoff?: string): string | null {
  if (!cutoff || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(cutoff)) return null;
  const day = (new Date(cutoff.slice(0,10) + 'T12:00Z').getUTCDay() + 6) % 7;
  const now = Number(cutoff.slice(11,13)) * 60 + Number(cutoff.slice(14,16));
  let next = 1440;
  for (const [days, hours] of extractScheduleEntries(schedule)) {
    if (!parseDays(days).has(day)) continue;
    for (const [start] of parseHours(hours) ?? []) {
      if (start > now) next = Math.min(start, next);
    }
  }
  if (next === 1440) return null;
  return String(Math.floor(next/60)).padStart(2,'0') + ':' + String(next%60).padStart(2,'0');
}
