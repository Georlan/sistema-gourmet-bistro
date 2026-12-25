import { useId } from 'react';
import { chooseOperationalModel, type OperationalOrderType } from '../../domain/operationalOrderTypes';

/** Both onboarding entrances write the same existing global order_types field. */
export function OperationalModelSelector({ value, onChange, disabled = false }: {
  value: readonly OperationalOrderType[]; onChange: (next: OperationalOrderType[]) => void; disabled?:boolean;
}) {
  const id=useId();
  const hasMode=value.length>0;
  const presencial=value.includes('consumo_local');
  return <fieldset disabled={disabled} className="space-y-3">
    <legend className="text-sm font-bold text-koma-foreground">Modelo de atendimento</legend>
    <div className="grid gap-2 sm:grid-cols-2">
      {[
        {enabled:false,label:'Dark kitchen',description:'Entrega e retirada, sem salão nem mesas.'},
        {enabled:true,label:'Atendimento presencial',description:'Atendimento no local; mesas opcionais.'},
      ].map(option=><label key={option.label} className={'flex items-start gap-2 rounded-lg border p-3 cursor-pointer '+(hasMode&&presencial===option.enabled?'border-koma-accent-border bg-koma-accent-soft':'border-koma-border bg-koma-raised')}>
        <input className="mt-1 shrink-0" type="radio" name={id} checked={hasMode&&presencial===option.enabled} onChange={()=>onChange(chooseOperationalModel(value,option.enabled))}/>
        <span><strong className="block text-sm">{option.label}</strong><span className="block text-xs leading-relaxed text-koma-secondary">{option.description}</span></span>
      </label>)}
    </div>
    {hasMode&&<div className="grid gap-2 sm:grid-cols-2">
      {([{type:'delivery',label:'Delivery (entrega)'},{type:'retirada',label:'Retirada'}] as const).map(option=><label key={option.type} className="flex min-h-11 items-center gap-2 rounded-lg border border-koma-border px-3 py-2 text-sm">
        <input type="checkbox" checked={value.includes(option.type)} disabled={value.includes(option.type)&&value.length===1} onChange={()=>onChange(value.includes(option.type)?value.filter(type=>type!==option.type):[...value,option.type])}/>{option.label}
      </label>)}
    </div>}
    <p className="text-xs text-koma-muted">Você pode mudar o modelo depois. Não altera o plano. Ativar o salão não liga o consumo no cardápio online.</p>
  </fieldset>;
}
