import { Store } from 'lucide-react';
import type { PresencialControl } from './usePresencialControl';

export function PresencialControlRow({control,hasPending,onOpenPending,context='inicio'}:{control:PresencialControl;hasPending:boolean;onOpenPending?:()=>void;context?:'inicio'|'settings'}){
  const content=<>
    <div className="koma-hoje__row koma-hoje__row--compact" data-channel="presencial">
      <Store size={16} className="koma-hoje__row-icon" aria-hidden="true"/>
      <div className="koma-hoje__row-body">
        <div className="koma-hoje__row-head">
          <span className="koma-hoje__row-label">Atendimento presencial</span>
          <span className={control.ready&&control.enabled?'koma-hoje__status-text koma-hoje__status-text--open':'koma-hoje__status-text koma-hoje__status-text--neutral'}>{!control.ready?'A confirmar':control.enabled?'Ativo':'Desativado'}</span>
        </div>
        <span className="koma-hoje__row-meta">{control.enabled?'Desativar impede novos atendimentos no salão e o consumo local online.':'Ativa salão e mesas, sem ligar pedidos no cardápio online.'} App Garçom depende do plano contratado.</span>
        {control.ready&&!control.enabled&&hasPending&&<span className="koma-hoje__row-meta">Pendências no salão continuam disponíveis.{onOpenPending&&<> <button type="button" className="koma-hoje__pending-link" onClick={onOpenPending}>Concluir pendências</button></>}</span>}
      </div>
      {control.allowed&&<button type="button" className="koma-hoje__channel-btn" aria-label={control.enabled?'Desativar atendimento presencial':'Ativar atendimento presencial'} aria-pressed={control.enabled} disabled={!control.ready||control.busy} onClick={()=>void control.change(!control.enabled)}>{control.busy?'Salvando…':control.enabled?'Desativar':'Ativar'}</button>}
    </div>
    {(control.error||control.refreshFailed)&&<div role="alert" className="koma-hoje__undo">
      {control.error||(control.ready?'Modalidades confirmadas, mas não foi possível sincronizar as demais configurações.':'Não foi possível confirmar as modalidades. Tente novamente.')}
      {control.refreshFailed&&<> <button type="button" disabled={control.busy} className="koma-hoje__pending-link" onClick={()=>void control.retry()}>Tentar novamente</button></>}
    </div>}
  </>;
  return context==='settings'?<section aria-label="Modelo de atendimento" className="rounded-lg border border-koma-border bg-koma-panel p-3">{content}</section>:content;
}
