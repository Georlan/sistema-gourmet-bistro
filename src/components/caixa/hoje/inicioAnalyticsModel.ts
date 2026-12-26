export type PeriodPresetId =
  | 'este_mes'
  | 'hoje'
  | 'ontem'
  | 'esta_semana'
  | 'semana_passada'
  | 'mes_passado'
  | 'ultimos_7'
  | 'ultimos_30'
  | 'todo_periodo'
  | 'personalizado';

export type GranularityMode = 'auto' | 'hora' | 'diario' | 'semanal' | 'mensal';
export type ResolvedGranularity = Exclude<GranularityMode, 'auto'>;
export type MetricKey = 'valor_total' | 'ticket_medio';
export type MetricKind = 'income' | 'cost';

export interface PanoramaPeriodQuery {
  preset: PeriodPresetId;
  inicio: string;
  fim: string;
  horaInicio: string;
  horaFim: string;
}

export interface PanoramaKpi {
  atual: number | null;
  anterior: number | null;
  variacao_pct: number | null;
  pedidos_atual: number;
  pedidos_anterior: number;
}

export interface DailySeriesRow {
  data: string;
  bruto: number;
  estornos: number;
  liquido: number;
  pedidos: number;
  parcial?: boolean;
}

export interface PrevDailyRow {
  data: string;
  liquido: number;
  pedidos: number;
}

export interface HourlySeriesRow {
  hora: string;
  bruto: number;
  estornos: number;
  liquido: number;
  pedidos: number;
}

export interface CompositionRow {
  id: string;
  label: string;
  kind: MetricKind;
  atual: number;
  anterior: number;
  variacao_pct: number | null;
}

export interface OriginRow {
  id: string;
  label: string;
  atual: number;
  anterior: number;
  pedidos: number;
  variacao_pct: number | null;
  sparkline: number[];
}

export interface InicioPanoramaPayload {
  periodo: {
    inicio_historico?: string;
    inicio: string;
    fim: string;
    hora_inicio: string;
    hora_fim: string;
    inclui_hoje: boolean;
    parcial_ate: string | null;
    corte_local: string;
    fuso: string;
  };
  comparacao: {
    inicio: string;
    fim: string;
    rotulo: string;
    tem_base: boolean;
  };
  kpis: {
    valor_total: PanoramaKpi;
    ticket_medio: PanoramaKpi;
  };
  series: {
    diario: DailySeriesRow[];
    diario_anterior: PrevDailyRow[];
    horario: HourlySeriesRow[];
  };
  meta: {
    valor: number;
    realizada: number;
    percentual: number;
  } | null;
  composicao: CompositionRow[];
  origens: OriginRow[];
}

export interface ChartBucket {
  key: string;
  label: string;
  tooltipTitle: string;
  valor: number;
  pedidos: number;
  ticket: number | null;
  parcial: boolean;
}

export interface SignedAxisScale {
  max: number;
  min: number;
  range: number;
  hasNegative: boolean;
  ticks: [number, number, number];
}

export function cleanAxisMax(rawMax: number, fallback = 100): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return fallback;
  const exp = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const frac = rawMax / exp;
  const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
  return nice * exp;
}

export function computeSignedAxis(values: readonly (number | null)[], fallbackMax = 100): SignedAxisScale {
  let rawMax = 0;
  let rawMin = 0;
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue;
    if (v > rawMax) rawMax = v;
    if (v < rawMin) rawMin = v;
  }
  const hasNegative = rawMin < 0;
  const max = rawMax > 0 ? cleanAxisMax(rawMax, fallbackMax) : hasNegative ? 0 : fallbackMax;
  const min = hasNegative ? -cleanAxisMax(Math.abs(rawMin), fallbackMax) : 0;
  const range = max - min || fallbackMax;
  const ticks: [number, number, number] = !hasNegative
    ? [max, max / 2, 0]
    : max > 0
      ? [max, 0, min]
      : [0, min / 2, min];
  return { max, min, range, hasNegative, ticks };
}

export interface CumulativePoint {
  index: number;
  currDate: string;
  prevDate: string | null;
  currAcc: number;
  prevAcc: number;
  variationPct: number | null;
  isToday: boolean;
}

export const PERIOD_PRESETS: ReadonlyArray<{ id: Exclude<PeriodPresetId, 'personalizado'>; label: string }> = [
  { id: 'hoje', label: 'Hoje' },
  { id: 'ontem', label: 'Ontem' },
  { id: 'esta_semana', label: 'Esta semana' },
  { id: 'semana_passada', label: 'Semana passada' },
  { id: 'este_mes', label: 'Este mês' },
  { id: 'mes_passado', label: 'Mês passado' },
  { id: 'ultimos_7', label: 'Últimos 7 dias' },
  { id: 'ultimos_30', label: 'Últimos 30 dias' },
  { id: 'todo_periodo', label: 'Todo o período' },
];

const DAY_MS = 86_400_000;

function parseIsoUtc(iso: string): Date {
  return new Date(`${iso}T12:00:00Z`);
}

function toIsoUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(iso: string, delta: number): string {
  const d = parseIsoUtc(iso);
  d.setUTCDate(d.getUTCDate() + delta);
  return toIsoUtc(d);
}

export function formatShortDate(iso: string): string {
  const [, m, d] = iso.split('-');
  return d && m ? `${d}/${m}` : iso;
}

export function formatFullDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

export function resolvePresetPeriod(preset: Exclude<PeriodPresetId, 'personalizado'>, todayIso: string, historyStart?: string): PanoramaPeriodQuery {
  const today = parseIsoUtc(todayIso);
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth(); // 0-indexed
  const weekdayMon0 = (today.getUTCDay() + 6) % 7; // 0=Mon..6=Sun

  let inicio = todayIso;
  let fim = todayIso;

  switch (preset) {
    case 'todo_periodo':
      if (!historyStart || !/^\d{4}-\d{2}-\d{2}$/.test(historyStart) || historyStart > todayIso) {
        throw new Error('O início do histórico ainda não está disponível.');
      }
      inicio = historyStart;
      fim = todayIso;
      break;
    case 'hoje':
      inicio = todayIso;
      fim = todayIso;
      break;
    case 'ontem':
      inicio = addDays(todayIso, -1);
      fim = inicio;
      break;
    case 'esta_semana':
      inicio = addDays(todayIso, -weekdayMon0);
      fim = todayIso;
      break;
    case 'semana_passada': {
      const thisMon = addDays(todayIso, -weekdayMon0);
      fim = addDays(thisMon, -1);
      inicio = addDays(fim, -6);
      break;
    }
    case 'este_mes':
      inicio = toIsoUtc(new Date(Date.UTC(year, month, 1, 12)));
      fim = todayIso;
      break;
    case 'mes_passado': {
      const firstThis = new Date(Date.UTC(year, month, 1, 12));
      const lastPrev = new Date(firstThis.getTime() - DAY_MS);
      const firstPrev = new Date(Date.UTC(lastPrev.getUTCFullYear(), lastPrev.getUTCMonth(), 1, 12));
      inicio = toIsoUtc(firstPrev);
      fim = toIsoUtc(lastPrev);
      break;
    }
    case 'ultimos_7':
      inicio = addDays(todayIso, -6);
      fim = todayIso;
      break;
    case 'ultimos_30':
      inicio = addDays(todayIso, -29);
      fim = todayIso;
      break;
  }

  return { preset, inicio, fim, horaInicio: '00:00', horaFim: '23:59' };
}

export function computeClientComparisonRange(
  inicio: string,
  fim: string,
  todayIso: string,
): { inicio: string; fim: string; rotulo: string } {
  const s = parseIsoUtc(inicio);
  const e = parseIsoUtc(fim);
  const lastDayOfEndMonth = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() + 1, 0, 12)).getUTCDate();
  const isSameMonth = s.getUTCFullYear() === e.getUTCFullYear() && s.getUTCMonth() === e.getUTCMonth();
  const isMonthMode = isSameMonth && s.getUTCDate() === 1 && (fim === todayIso || e.getUTCDate() === lastDayOfEndMonth);

  let prevStart: string;
  let prevEnd: string;

  if (isMonthMode) {
    const py = s.getUTCMonth() === 0 ? s.getUTCFullYear() - 1 : s.getUTCFullYear();
    const pm = s.getUTCMonth() === 0 ? 11 : s.getUTCMonth() - 1;
    const prevLast = new Date(Date.UTC(py, pm + 1, 0, 12)).getUTCDate();
    prevStart = toIsoUtc(new Date(Date.UTC(py, pm, 1, 12)));
    const endDay = e.getUTCDate() === lastDayOfEndMonth && fim !== todayIso ? prevLast : Math.min(e.getUTCDate(), prevLast);
    prevEnd = toIsoUtc(new Date(Date.UTC(py, pm, endDay, 12)));
  } else {
    const span = Math.round((e.getTime() - s.getTime()) / DAY_MS) + 1;
    prevEnd = addDays(inicio, -1);
    prevStart = addDays(prevEnd, -(span - 1));
  }

  const rotulo = prevStart === prevEnd
    ? formatFullDate(prevStart)
    : `${formatShortDate(prevStart)} — ${formatShortDate(prevEnd)}`;
  return { inicio: prevStart, fim: prevEnd, rotulo };
}

export function variationTone(pct: number | null, kind: MetricKind = 'income'): 'positive' | 'negative' | 'neutral' {
  if (pct === null || !Number.isFinite(pct) || Math.abs(pct) < 0.05) return 'neutral';
  const good = kind === 'cost' ? pct < 0 : pct > 0;
  return good ? 'positive' : 'negative';
}

export function formatVariationPct(pct: number | null): string | null {
  if (pct === null || !Number.isFinite(pct)) return null;
  const formatted = new Intl.NumberFormat('pt-BR', {
    maximumFractionDigits: 1,
    signDisplay: 'exceptZero',
  }).format(pct);
  return `${formatted}%`;
}

export function sparklineDirection(values: readonly number[]): 'up' | 'down' | 'flat' {
  if (values.length < 2) return 'flat';
  const nonZero = values.filter((v) => v > 0);
  if (nonZero.length < 2) return 'flat';
  const half = Math.floor(values.length / 2);
  const firstHalf = values.slice(0, half).reduce((a, b) => a + b, 0);
  const secondHalf = values.slice(half).reduce((a, b) => a + b, 0);
  if (Math.abs(secondHalf - firstHalf) < 0.01) return 'flat';
  return secondHalf > firstHalf ? 'up' : 'down';
}

function roundCents(value: number): number {
  const rounded = (Math.sign(value) * Math.floor(Math.abs(value) * 100 + 0.5 + 1e-9)) / 100;
  return rounded === 0 ? 0 : rounded;
}

function groupWeekly(daily: readonly DailySeriesRow[]): ChartBucket[] {
  const buckets: ChartBucket[] = [];
  for (let i = 0; i < daily.length; i += 7) {
    const slice = daily.slice(i, i + 7);
    const first = slice[0];
    const last = slice[slice.length - 1];
    const valorCents = slice.reduce((acc, r) => acc + Math.round(r.liquido * 100), 0);
    const valor = valorCents / 100;
    const pedidos = slice.reduce((acc, r) => acc + r.pedidos, 0);
    const parcial = slice.some((r) => Boolean(r.parcial));
    const label = first.data === last.data ? formatShortDate(first.data) : `${formatShortDate(first.data)}–${formatShortDate(last.data)}`;
    buckets.push({
      key: `w-${first.data}`,
      label,
      tooltipTitle: `Semana ${label}`,
      valor,
      pedidos,
      ticket: pedidos > 0 ? roundCents(valor / pedidos) : null,
      parcial,
    });
  }
  return buckets;
}

const MONTH_SHORT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

function groupMonthly(daily: readonly DailySeriesRow[]): ChartBucket[] {
  const map = new Map<string, DailySeriesRow[]>();
  for (const row of daily) {
    const ym = row.data.slice(0, 7);
    const list = map.get(ym) ?? [];
    list.push(row);
    map.set(ym, list);
  }
  return [...map.entries()].map(([ym, rows]) => {
    const [y, m] = ym.split('-');
    const monthName = MONTH_SHORT[Number(m) - 1] ?? ym;
    const valorCents = rows.reduce((acc, r) => acc + Math.round(r.liquido * 100), 0);
    const valor = valorCents / 100;
    const pedidos = rows.reduce((acc, r) => acc + r.pedidos, 0);
    return {
      key: `m-${ym}`,
      label: `${monthName}/${y.slice(2)}`,
      tooltipTitle: `${monthName} ${y}`,
      valor,
      pedidos,
      ticket: pedidos > 0 ? roundCents(valor / pedidos) : null,
      parcial: rows.some((r) => Boolean(r.parcial)),
    };
  });
}

export function getGranularityAvailability(
  daily: readonly DailySeriesRow[],
  hourly: readonly HourlySeriesRow[],
): Record<ResolvedGranularity, boolean> {
  return {
    hora: hourly.length >= 2,
    diario: daily.length >= 2,
    semanal: groupWeekly(daily).length >= 2,
    mensal: groupMonthly(daily).length >= 2,
  };
}

export function resolveGranularityBuckets(
  mode: GranularityMode,
  daily: readonly DailySeriesRow[],
  hourly: readonly HourlySeriesRow[],
): {
  resolved: ResolvedGranularity;
  buckets: ChartBucket[];
  aggregatedHourly: boolean;
  available: Record<ResolvedGranularity, boolean>;
} {
  const available = getGranularityAvailability(daily, hourly);
  let resolved: ResolvedGranularity;
  if (mode === 'auto') {
    if (daily.length <= 1) resolved = 'hora';
    else if (daily.length <= 31) resolved = 'diario';
    else if (daily.length <= 120) resolved = 'semanal';
    else resolved = 'mensal';
  } else {
    resolved = mode;
  }
  if (!available[resolved]) {
    if (available.diario) resolved = 'diario';
    else resolved = 'hora';
  }

  let buckets: ChartBucket[];
  if (resolved === 'hora') {
    buckets = hourly.map((h) => ({
      key: `h-${h.hora}`,
      label: h.hora,
      tooltipTitle: daily.length > 1 ? `${h.hora} (agregado do período)` : `Faixa ${h.hora}`,
      valor: h.liquido,
      pedidos: h.pedidos,
      ticket: h.pedidos > 0 ? roundCents(h.liquido / h.pedidos) : null,
      parcial: false,
    }));
  } else if (resolved === 'diario') {
    buckets = daily.map((d) => ({
      key: `d-${d.data}`,
      label: formatShortDate(d.data),
      tooltipTitle: d.parcial ? `${formatFullDate(d.data)} (Parcial até agora)` : formatFullDate(d.data),
      valor: d.liquido,
      pedidos: d.pedidos,
      ticket: d.pedidos > 0 ? roundCents(d.liquido / d.pedidos) : null,
      parcial: Boolean(d.parcial),
    }));
  } else if (resolved === 'semanal') {
    buckets = groupWeekly(daily);
  } else {
    buckets = groupMonthly(daily);
  }

  return {
    resolved,
    buckets,
    aggregatedHourly: resolved === 'hora' && daily.length > 1,
    available,
  };
}

export function buildCumulativeSeries(
  daily: readonly DailySeriesRow[],
  prevDaily: readonly PrevDailyRow[],
): CumulativePoint[] {
  const len = Math.max(daily.length, prevDaily.length);
  if (len === 0) return [];
  let currCents = 0;
  let prevCents = 0;
  const lastCurr = daily[daily.length - 1];
  const points: CumulativePoint[] = [];
  for (let index = 0; index < len; index += 1) {
    const currRow = daily[index];
    const prevRow = prevDaily[index];
    if (currRow) currCents += Math.round(currRow.liquido * 100);
    if (prevRow) prevCents += Math.round(prevRow.liquido * 100);
    const currAcc = currCents / 100;
    const prevAcc = prevCents / 100;
    const variationPct = prevCents > 0 ? Math.round(((currCents - prevCents) / prevCents) * 1000) / 10 : null;
    points.push({
      index,
      currDate: currRow?.data ?? lastCurr?.data ?? prevRow?.data ?? '',
      prevDate: prevRow?.data ?? null,
      currAcc,
      prevAcc,
      variationPct,
      isToday: Boolean(currRow?.parcial),
    });
  }
  return points;
}

export function presetLabelFor(query: PanoramaPeriodQuery): string {
  const found = PERIOD_PRESETS.find((p) => p.id === query.preset);
  return found ? found.label : 'Personalizado';
}
