const wholeMoney = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL',minimumFractionDigits:0,maximumFractionDigits:0});
const centsMoney = new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});
export const todayMoney = (value: number) => (Number.isInteger(value)?wholeMoney:centsMoney).format(value);

export type ObservedDay = {data:string; total:number; quantidade_pedidos:number; aberto?:boolean};
export function comparableDayGroup(date: string): 'weekday' | 'weekend' {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return day===0||day===6?'weekend':'weekday';
}
/** Phase-I descriptive XmR, for observed completed days only. No control alert on provisional limits. */
export function naturalVariation(rows: readonly ObservedDay[], cutoffDate:string, referenceDate:string, metric:'recebido'|'pedidos') {
  const group = comparableDayGroup(referenceDate);
  const start = new Date(Date.parse(cutoffDate) - 56 * 86400000).toISOString().slice(0,10);
  const days = new Map<string, ObservedDay>();
  for (const row of rows) {
    if (row.data < start || row.data >= cutoffDate || comparableDayGroup(row.data) !== group) continue;
    // A shift opening is evidence even without a payment. Absence proves neither closure nor opening.
    if (row.aberto === true || row.quantidade_pedidos > 0) days.set(row.data, row);
  }
  const sample = [...days.values()].sort((a,b)=>a.data.localeCompare(b.data));
  const values=sample.map(row=>metric==='recebido'?row.total:row.quantidade_pedidos);
  const count=values.length;
  if(count<15)return {group,count,limits:null};
  const mean=values.reduce((sum,v)=>sum+v,0)/count;
  const mr=values.slice(1).reduce((sum,v,i)=>sum+Math.abs(v-values[i]),0)/(count-1);
  // Flat samples cannot establish a useful estimate of variation.
  if(!Number.isFinite(mr)||mr===0)return {group,count,limits:null};
  // Keep the statistical limits exact. If the lower one is impossible for
  // counts, only the axis stops at zero. Net receipts may include refunds.
  const lower = mean - 2.66 * mr;
  const upper = mean + 2.66 * mr;
  const belowDomain = metric === 'pedidos' && lower < 0;
  return {group,count,limits:{mean,lower,upper,belowDomain,provisional:count<24}};
}
