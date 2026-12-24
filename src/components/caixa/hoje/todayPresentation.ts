const wholeMoney = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL',minimumFractionDigits:0,maximumFractionDigits:0});
const centsMoney = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
export const todayMoney = (value: number) => (Number.isInteger(value)?wholeMoney:centsMoney).format(value);

/** Planning reference, not a forecast of demand or statistical alarm. Uses civil clock, including partial today. */
export function calendarGoalPace(cutoff: string, actual: number, target: number) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(cutoff);
  if (!m || !Number.isFinite(actual) || !Number.isFinite(target) || target <= 0) return null;
  const [,y,month,day,h,mn] = m.map(Number);
  const days = new Date(Date.UTC(y, month, 0)).getUTCDate();
  if (month < 1 || month > 12 || day < 1 || day > days || h > 23 || mn > 59) return null;
  const elapsed = day - 1 + (h * 60 + mn) / 1440;
  const remainingDays = days - elapsed;
  const expected = target * elapsed / days;
  return {
    days, elapsed, expected, expectedPct: elapsed / days * 100,
    remaining: Math.max(0, target - actual), deviation: actual - expected,
    neededDaily: remainingDays > 0 ? Math.max(0, target - actual) / remainingDays : null,
    // Linear extrapolation of accumulated net, withheld on a very short sample.
    projection: elapsed >= 3 ? actual / elapsed * days : null,
    oneDayTarget: target / days,
  };
}
