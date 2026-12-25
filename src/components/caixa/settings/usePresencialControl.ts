import { useEffect,useRef,useState } from 'react';
import { invalidateOnlineOrdersControlCache } from '../online-menu/onlineOrdersControlClient';
import { isPresencialEnabled, sanitizeOperationalOrderTypes } from '../../../domain/operationalOrderTypes';

export function usePresencialControl({ apiBaseUrl,authorization,scopeKey=authorization,rawTypes,ready,allowed,onRefresh,onConfirm }: {
  apiBaseUrl:string; authorization:string; scopeKey?:string; rawTypes:unknown; ready:boolean; allowed:boolean;
  onRefresh?:(authorization:string)=>Promise<boolean>; onConfirm?:(types:string[]|null,authorization:string)=>boolean;
}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  const [uncertain,setUncertain]=useState(false),[refreshFailed,setRefreshFailed]=useState(false);
  const request=useRef<AbortController|null>(null);
  const identity=scopeKey+authorization;
  const scope=useRef(identity);scope.current=identity;
  useEffect(()=>{setBusy(false);setError(null);setUncertain(false);setRefreshFailed(false);return ()=>{request.current?.abort();request.current=null;};},[identity]);
  const enabled=isPresencialEnabled(rawTypes);
  const current=(controller:AbortController)=>!controller.signal.aborted&&scope.current===identity&&request.current===controller;
  const refresh=async(controller:AbortController)=>{
    try {
      const confirmed=await onRefresh?.(authorization);
      if(current(controller)){
        setRefreshFailed(!confirmed);
        if(confirmed)setUncertain(false);
      }
    }catch{
      if(current(controller))setRefreshFailed(true);
    }
  };
  const finish=(controller:AbortController)=>{if(current(controller)){request.current=null;setBusy(false);}};
  const retry=async()=>{
    if(request.current||!allowed)return;
    const controller=new AbortController();request.current=controller;
    setBusy(true);setError(null);
    try{await refresh(controller);}finally{finish(controller);}
  };
  const change=async(next:boolean)=>{
    if(!ready||uncertain||!allowed||request.current||next===enabled)return;
    const expected=Array.isArray(rawTypes)?rawTypes:null;
    if(!next&&expected&&sanitizeOperationalOrderTypes(expected).length===1){setError('Ative Retirada ou Entrega antes de desativar o atendimento presencial.');return;}
    const controller=new AbortController();request.current=controller;
    setBusy(true);setError(null);setRefreshFailed(false);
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
      const types=payload.tipos_pedido_ativos;
      if(types!==null&&(!Array.isArray(types)||types.length===0||sanitizeOperationalOrderTypes(types).length!==types.length))throw new Error('A resposta não confirmou as modalidades.');
      if(current(controller)&&!onConfirm?.(types,authorization))throw new Error('Não foi possível confirmar a configuração nesta sessão.');
    }catch(err){
      if(current(controller)){
        setUncertain(true);
        setError(err instanceof Error?err.message:'Não foi possível alterar o atendimento.');
      }
    }finally{
      if(current(controller)){
        invalidateOnlineOrdersControlCache();
        window.dispatchEvent(new Event('koma_online_order_control_updated'));
        await refresh(controller);
        finish(controller);
      }
    }
  };
  return {enabled,ready:ready&&!uncertain,allowed,busy,error,refreshFailed,retry,change};
}
export type PresencialControl=ReturnType<typeof usePresencialControl>;
