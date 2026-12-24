export type GoalDay = {
  data: string;
  total: number;
  quantidade_pedidos: number;
  aberto?: boolean;
};

const DAY = 86_400_000;

// Descriptive scenarios, not a prediction interval. Never impute a missing day
// as zero or extrapolate a weekday from dates selected only for their receipts.
function weekdayScenarios(history: Map<number, number>, day: number, remainingDays: number) {
  const sums = [0, 0, 0];
  for (let i = 0; i < Math.ceil(remainingDays); i++) {
    const values: number[] = [];
    const weekday = day - ((7 - (i % 7)) * DAY);
    for (let week = 0; week < 8; week++) {
      const value = history.get(weekday - week * 7 * DAY);
      if (value === undefined) return null;
      values.push(value);
    }
    values.sort((a, b) => a - b);
    // Inclusive quartiles for eight ordered observations. Today contributes
    // only the remaining fraction of a calendar day, even on the final date.
    const weight = i === 0 ? remainingDays - Math.ceil(remainingDays) + 1 : 1;
    sums[0] += (values[1] * 0.25 + values[2] * 0.75) * weight;
    sums[1] += (values[3] + values[4]) / 2 * weight;
    sums[2] += (values[5] * 0.75 + values[6] * 0.25) * weight;
  }
  return { low: sums[0], typical: sums[1], high: sums[2] };
}

/** Same local cutoff, net receipts and fractional calendar in both views. */
export function calendarGoalPace(
  cutoff: string, actual: number, target: number, history: readonly GoalDay[] = [],
) {
  const parsed = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(cutoff);
  if (!parsed || !Number.isFinite(actual) || !Number.isFinite(target) || target <= 0) return null;
  const [, year, month, date, hours, minutes] = parsed.map(Number);
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || date < 1 || date > days || hours > 23 || minutes > 59) return null;
  const today = Date.UTC(year, month - 1, date);
  const start = Date.UTC(year, month - 1, 1);
  const observed = new Map<number, number>();
  for (const row of history) {
    const day = Date.parse(row.data + 'T00:00:00Z');
    if (day >= today - 56 * DAY && day < today && Number.isFinite(row.total)
      && (row.aberto === true || row.quantidade_pedidos > 0)) observed.set(day, row.total);
  }
  const activeDays = [...observed.keys()].filter(day => day >= start).length;
  const elapsed = date - 1 + (hours * 60 + minutes) / 1440;
  const remainingDays = days - elapsed;
  const remaining = Math.max(0, target - actual);
  const expected = target * elapsed / days;
  return {
    days, elapsed, expected, remaining, activeDays, deviation: actual - expected,
    neededDaily: remaining / remainingDays,
    projection: activeDays >= 7 ? actual / elapsed * days : null,
    scenarios: activeDays >= 7 ? weekdayScenarios(observed, today, remainingDays) : null,
  };
}

export function economicVariance(actual: number, base: number, kind: 'income' | 'cost' = 'income') {
  const difference = actual - base;
  return {
    difference,
    percent: base > 0 ? difference / base * 100 : null,
    impact: Math.abs(difference) < 0.005 ? 0 : Math.sign(difference) * (kind === 'cost' ? -1 : 1),
  };
}
