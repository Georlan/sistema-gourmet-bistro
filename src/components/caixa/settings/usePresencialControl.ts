import { useEffect,useRef,useState } from 'react';
import { invalidateCaixaConfiguracoesCache } from '../../../utils/caixaConfigClient';
import { invalidateOnlineOrdersControlCache } from '../online-menu/onlineOrdersControlClient';
import { isPresencialEnabled, sanitizeOperationalOrderTypes } from '../../../domain/operationalOrderTypes';

export function usePresencialControl({ apiBaseUrl,authorization,rawTypes,ready,allowed,onRefresh }: {
  apiBaseUrl:string; authorization:string; rawTypes:unknown; ready:boolean; allowed:boolean; onRefresh?:()=>Promise<void>;
}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  const request=useRef<AbortController|null>(null);
  const scope=useRef(authorization);scope.current=authorization;
  useEffect(()=>{setBusy(false);setError(null);return ()=>{request.current?.abort();request.current=null;};},[authorization]);
  const enabled=isPresencialEnabled(rawTypes);
  const change=async(next:boolean)=>{
    if(!ready||!allowed||request.current||next===enabled)return;
    const expected=Array.isArray(rawTypes)?rawTypes:null;
    if(!next&&expected&&sanitizeOperationalOrderTypes(expected).length===1){setError('Ative Retirada ou Entrega antes de desativar o atendimento presencial.');return;}
    const controller=new AbortController();request.current=controller;
    setBusy(true);setError(null);
    try {
      const result=await fetch(`${apiBaseUrl}/caixa/configuracoes/atendimento-presencial`,{
        method:'PUT',headers:{Authorization:authorization,'Content-Type':'application/json'},
        body:JSON.stringify({enabled:next,expected_order_types:expected}),signal:controller.signal
      });
      if(!result.ok) {
        let detail:unknown;
        try{detail=(await result.json()).detail;}catch{}
        throw new Error(result.status===409
          ? (typeof detail==='string'?detail:'As modalidades mudaram. Confira se Entrega ou Retirada está ativa e tente novamente.')
          : 'Não foi possível alterar o atendimento presencial.');
      }
      const payload=await result.json();
      if(payload.tipos_pedido_ativos!==null&&!Array.isArray(payload.tipos_pedido_ativos))throw new Error('A resposta não confirmou as modalidades.');
    }catch(err){
      if(!controller.signal.aborted&&scope.current===authorization)setError(err instanceof Error?err.message:'Não foi possível alterar o atendimento.');
    }finally{
      if(!controller.signal.aborted&&scope.current===authorization){
        invalidateCaixaConfiguracoesCache();invalidateOnlineOrdersControlCache();
        window.dispatchEvent(new Event('koma_online_order_control_updated'));
        try { await onRefresh?.(); } catch { setError(previous=>previous??"Não foi possível confirmar a configuração atualizada. Atualize antes de tentar de novo."); }
        finally { if(request.current===controller){request.current=null;setBusy(false);} }
      }
    }
  };
  return {enabled,ready,allowed,busy,error,change};
}
export type PresencialControl=ReturnType<typeof usePresencialControl>;
