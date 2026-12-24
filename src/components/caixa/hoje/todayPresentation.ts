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

export type ObservedDay = {data:string; total:number; quantidade_pedidos:number};
export function comparableDayGroup(date: string): 'weekday' | 'weekend' {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return day===0||day===6?'weekend':'weekday';
}
/** Phase-I descriptive XmR, for observed completed days only. No control alert on provisional limits. */
export function naturalVariation(rows: readonly ObservedDay[], cutoffDate:string, referenceDate:string, metric:'recebido'|'pedidos') {
  const group = comparableDayGroup(referenceDate);
  // A receipt confirms activity; no ledger record does not identify whether a
  // store was closed. Omit unknown/closed days and today's partial observation.
  const sample = rows.filter(row=>row.data<cutoffDate && row.quantidade_pedidos>0 && comparableDayGroup(row.data)===group)
    .slice().sort((a,b)=>a.data.localeCompare(b.data));
  const values=sample.map(row=>metric==='recebido'?row.total:row.quantidade_pedidos);
  const count=values.length;
  if(count<15)return {group,count,limits:null};
  const mean=values.reduce((sum,v)=>sum+v,0)/count;
  const mr=values.slice(1).reduce((sum,v,i)=>sum+Math.abs(v-values[i]),0)/(count-1);
  // Flat samples cannot establish a useful estimate of variation.
  if(!Number.isFinite(mr)||mr===0)return {group,count,limits:null};
  return {group,count,limits:{mean,lower:mean-2.66*mr,upper:mean+2.66*mr,provisional:count<24}};
}
