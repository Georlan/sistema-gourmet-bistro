import { useCallback, useEffect, useState } from 'react';
import { authFetch } from '../../../utils/authRequest';
export type Billing = {status:string; open_total:string; due_at:string|null; grace_until?:string|null; due_today?:boolean; last_trial_day?:boolean; new_sales_allowed:boolean; invoice_id:string|null};
const dateLabel = (value?:string|null) => value ? new Date(value).toLocaleDateString('pt-BR',{timeZone:'America/Sao_Paulo'}) : '';
export function billingNoticeTitle(billing: Billing): string {
  if (billing.status === 'restricted') return 'Regularize a fatura para liberar novas vendas';
  if (billing.status === 'overdue') return billing.due_today ? 'Sua fatura KÔMA vence hoje' : 'Sua fatura KÔMA venceu';
  if (billing.last_trial_day) return 'Hoje é o último dia do seu período grátis';
  if (billing.due_today) return 'Sua fatura KÔMA vence hoje';
  return 'Sua fatura KÔMA está próxima do vencimento';
}
export function KomaBillingNotice({apiBaseUrl,authHeaders,onOpenBilling}:{apiBaseUrl:string;authHeaders:Record<string,string>;onOpenBilling:(consolidated:boolean)=>void}) {
  const [billing,setBilling] = useState<Billing|null>(null);
  const load = useCallback(async()=>{
    try {
      const response=await authFetch(`${apiBaseUrl}/payments/direct-pix/billing-status`,{headers:authHeaders});
      if(response.ok) setBilling(await response.json());
    } catch { /* Do not replace financial state with a presumed successful payment. */ }
  },[apiBaseUrl,authHeaders]);
  useEffect(()=>{
    void load();
    const refresh=()=>{if(!document.hidden) void load();};
    const timer=window.setInterval(refresh,15*60*1000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{window.clearInterval(timer);document.removeEventListener('visibilitychange',refresh);};
  },[load]);
  if(!billing || !(['due_soon','overdue','restricted'].includes(billing.status) || billing.last_trial_day || billing.due_today)) return null;
  return <section role="status" aria-label="Cobrança KÔMA" className="mx-3 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/40 bg-koma-panel p-4 text-sm text-koma-foreground">
    <div><strong>{billingNoticeTitle(billing)}</strong><p className="mt-1 text-xs text-koma-muted">{billing.invoice_id ? `${Number(billing.open_total).toLocaleString('pt-BR',{style:'currency',currency:'BRL'})} em faturas · ` : ''}{billing.due_at ? `Vencimento ${dateLabel(billing.due_at)}. ` : ''}{billing.status === 'overdue' && billing.grace_until ? `Tolerância até ${dateLabel(billing.grace_until)}. ` : ''}Faturas e histórico continuam disponíveis.</p></div>
    <button type="button" onClick={()=>onOpenBilling(Boolean(billing.invoice_id))} className="min-h-11 rounded-lg border border-koma-border px-4 text-xs font-bold">Ver fatura e pagar</button>
  </section>;
}
