import {useCallback,useEffect,useRef,useState} from 'react';
import {authFetchJson} from '../../../utils/authRequest';

type Notice = {
  correction?:boolean;
  correction_expired?:boolean;
  publication_id:string;
  approval_id:string;
  message:string;
  revision:string;
  published_at:string;
  displayed_at:string|null;
  evidence_type:string|null;
  activated_at:string|null;
  grace_until:string|null;
  acknowledged_at?:string|null;
};

type ReadNotice = {publication_id:string;message:string;published_at:string;acknowledged_at:string};

const isoDate = (value:unknown):value is string => typeof value==='string' && Number.isFinite(Date.parse(value));
const nullableDate = (value:unknown):boolean => value===null || isoDate(value);
const dateLabel = (date:string) => new Date(date).toLocaleString('pt-BR',{timeZone:'America/Fortaleza',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
const endpoint = '/api/subscription/cycle-realignment/notice';

function validNotice(value:unknown):value is Notice {
  if (!value || typeof value!=='object') return false;
  const n=value as Partial<Notice>;
  return typeof n.publication_id==='string' && /^[a-zA-Z0-9-]{1,80}$/.test(n.publication_id) &&
    typeof n.approval_id==='string' && n.approval_id.length>0 &&
    typeof n.message==='string' && n.message.length>0 && n.message.length<=4000 &&
    typeof n.revision==='string' && /^[a-f0-9]{64}$/.test(n.revision) &&
    isoDate(n.published_at) && nullableDate(n.displayed_at) && nullableDate(n.activated_at) && nullableDate(n.grace_until) && (n.acknowledged_at===undefined || nullableDate(n.acknowledged_at));
}

// Intersection + document visibility + a painted, unobstructed message.
// Never treat mount, fetch, or background tab visibility as delivery.
function actuallyVisible(element:HTMLElement, text:HTMLElement):boolean {
  if(document.visibilityState!=='visible'||!element.isConnected||!text.isConnected) return false;
  const rect=element.getBoundingClientRect(), message=text.getBoundingClientRect();
  const viewportWidth=document.documentElement.clientWidth, viewportHeight=window.innerHeight;
  const w=Math.max(0,Math.min(rect.right,viewportWidth)-Math.max(rect.left,0));
  const h=Math.max(0,Math.min(rect.bottom,viewportHeight)-Math.max(rect.top,0));
  if(rect.width<=0||rect.height<=0||w*h<rect.width*rect.height*.75||message.width<=0||message.height<=0)return false;
  for(let node:HTMLElement|null=element;node;node=node.parentElement){
    const style=getComputedStyle(node);
    if(style.display==='none'||style.visibility!=='visible'||Number(style.opacity)<=0)return false;
  }
  // Unlike IntersectionObserver alone, this also rejects a covering drawer/modal.
  const x=Math.min(message.right-2,Math.max(2,message.left+message.width/2));
  return [message.top+2,message.top+message.height/2,message.bottom-2].every(y=>{
    if(x<0||x>=viewportWidth||y<0||y>=viewportHeight)return false;
    const top=document.elementFromPoint(x,y);
    return !!top&&element.contains(top);
  });
}

export function CycleRealignmentNotice({apiBaseUrl,authorization}: {apiBaseUrl:string;authorization:string}) {
  const [notice,setNotice]=useState<Notice|null>(null);
  const [recordError,setRecordError]=useState(false);
  const [loading,setLoading]=useState(false);
  const [loadError,setLoadError]=useState(false);
  const [marking,setMarking]=useState(false);
  const [markError,setMarkError]=useState('');
  const [history,setHistory]=useState<ReadNotice[]|null>(null);
  const [historyError,setHistoryError]=useState(false);
  const [historyLoading,setHistoryLoading]=useState(false);
  const historyRef=useRef<HTMLDetailsElement>(null);
  const historyAbortRef=useRef<AbortController|null>(null);
  const bannerRef=useRef<HTMLDivElement>(null);
  const textRef=useRef<HTMLParagraphElement>(null);
  const readRef=useRef<AbortController|null>(null);
  const attemptRef=useRef<{key:string;controller:AbortController}|null>(null);
  const recordedRef=useRef(new Set<string>());
  const retryAfterRef=useRef(new Map<string,number>());
  const load=useCallback(async()=>{
    readRef.current?.abort();
    const ctrl=new AbortController();
    readRef.current=ctrl;
    setLoading(true);
    try{
      const {response,data}=await authFetchJson(apiBaseUrl+endpoint,{headers:{Authorization:authorization},cache:'no-store',signal:ctrl.signal});
      if(ctrl.signal.aborted)return;
      if (!response.ok) {setLoadError(true);return;}
      const body=data as {notice?:unknown}|null;
      if (body?.notice != null && !validNotice(body.notice)) {setLoadError(true);return;}
      const incoming=validNotice(body?.notice)?body.notice:null;
      setLoadError(false);
      // A stale GET issued before the POST response must not erase the first
      // display timestamp already confirmed in this instance.
      setNotice(current=>incoming&&current&&incoming.publication_id===current.publication_id&&incoming.revision===current.revision?
        {...incoming,displayed_at:incoming.displayed_at||current.displayed_at,
          acknowledged_at:incoming.acknowledged_at||current.acknowledged_at}:incoming);
    }catch{if(!ctrl.signal.aborted)setLoadError(true);}
    finally{if(!ctrl.signal.aborted)setLoading(false);}
  },[apiBaseUrl,authorization]);

  const loadHistory=useCallback(async()=>{
    historyAbortRef.current?.abort();
    const ctrl=new AbortController();historyAbortRef.current=ctrl;setHistoryLoading(true);
    try {
      const {response,data}=await authFetchJson(apiBaseUrl+'/api/subscription/cycle-realignment/notices/read',{
        headers:{Authorization:authorization},cache:'no-store',signal:ctrl.signal,
      });
      if(ctrl.signal.aborted)return;
      const rows=(data as {notices?:unknown}|null)?.notices;
      if(!response.ok||!Array.isArray(rows)||!rows.every((n:unknown)=>{
        if(!n||typeof n!=='object')return false;
        const value=n as Partial<ReadNotice>;
        return typeof value.publication_id==='string'&&typeof value.message==='string'&&
          isoDate(value.published_at)&&isoDate(value.acknowledged_at);
      }))throw new Error();
      setHistory(rows as ReadNotice[]);setHistoryError(false);
    } catch {if(!ctrl.signal.aborted)setHistoryError(true);}
    finally {if(!ctrl.signal.aborted)setHistoryLoading(false);}
  },[apiBaseUrl,authorization]);

  useEffect(()=>{
    void load();
    const refresh=()=>{if(document.visibilityState==='visible')void load();};
    document.addEventListener('visibilitychange',refresh);
    window.addEventListener('koma:billing-updated',refresh);
    return()=>{readRef.current?.abort();attemptRef.current?.controller.abort();historyAbortRef.current?.abort();
      document.removeEventListener('visibilitychange',refresh);
      window.removeEventListener('koma:billing-updated',refresh);};
  },[load]);

  const publicationId=notice?.publication_id;
  const revision=notice?.revision;
  const displayedAt=notice?.displayed_at;
  useEffect(()=>{
    const node=bannerRef.current,text=textRef.current;
    if(!publicationId||!revision||displayedAt||loading||!node||!text||!('IntersectionObserver'in window))return;
    const key=publicationId+':'+revision;
    let frame=0,secondFrame=0,cancelled=false,ratio=0;
    const cancelFrames=()=>{cancelAnimationFrame(frame);cancelAnimationFrame(secondFrame);};
    const attempt=async()=>{
      if(cancelled||ratio<.75||!actuallyVisible(node,text)||recordedRef.current.has(key)||attemptRef.current||Date.now()<(retryAfterRef.current.get(key)??0))return;
      const ctrl=new AbortController();
      attemptRef.current={key,controller:ctrl};setRecordError(false);
      try{
        const {response,data}=await authFetchJson(apiBaseUrl+endpoint+'/'+encodeURIComponent(publicationId)+'/displayed',{
          method:'POST',headers:{Authorization:authorization,'Content-Type':'application/json'},
          body:JSON.stringify({revision,displayed:true}),signal:ctrl.signal});
        if(ctrl.signal.aborted)return;
        const receipt=data as {seen_at?:unknown;evidence_type?:unknown}|null;
        if(!response.ok||receipt?.evidence_type!=='displayed'||!isoDate(receipt?.seen_at)){
          retryAfterRef.current.set(key,Date.now()+15000);setRecordError(true);return;
        }
        const timestamp=receipt.seen_at;
        recordedRef.current.add(key);
        setNotice(current=>current?.publication_id===publicationId&&current.revision===revision?
          {...current,displayed_at:timestamp,evidence_type:'displayed'}:current);
      }catch{if(!ctrl.signal.aborted){retryAfterRef.current.set(key,Date.now()+15000);setRecordError(true);}}
      finally{if(attemptRef.current?.controller===ctrl)attemptRef.current=null;}
    };
    const schedule=()=>{
      cancelFrames();
      if(document.visibilityState!=='visible'||ratio<.75)return;
      // Two frames ensure the text was committed and given a paint opportunity.
      frame=requestAnimationFrame(()=>{secondFrame=requestAnimationFrame(()=>{void attempt();});});
    };
    const observer=new IntersectionObserver(entries=>{
      ratio=entries[0]?.intersectionRatio??0;schedule();
    },{threshold:[0,.75,1]});
    observer.observe(node);
    // A covering modal can disappear without changing the intersection ratio.
    // Recheck only while the document/banner are visible and no receipt exists.
    const recheck=window.setInterval(schedule,1000);
    document.addEventListener('visibilitychange',schedule);
    return()=>{cancelled=true;cancelFrames();observer.disconnect();window.clearInterval(recheck);
      document.removeEventListener('visibilitychange',schedule);};
  },[publicationId,revision,displayedAt,loading,apiBaseUrl,authorization]);

  const markRead=async()=>{
    if(!notice || !notice.displayed_at || marking)return;
    setMarking(true);setMarkError('');
    try {
      const {response,data}=await authFetchJson(apiBaseUrl+endpoint+'/'+encodeURIComponent(notice.publication_id)+'/acknowledged',{
        method:'POST',headers:{Authorization:authorization,'Content-Type':'application/json'},
        body:JSON.stringify({revision:notice.revision,acknowledged:true}),
      });
      const receipt=data as {acknowledged?:unknown;acknowledged_at?:unknown}|null;
      if(!response.ok||receipt?.acknowledged!==true||!isoDate(receipt.acknowledged_at))throw new Error();
      setNotice(current=>current?.publication_id===notice.publication_id&&current.revision===notice.revision?
        {...current,acknowledged_at:receipt.acknowledged_at as string}:current);
      if(historyRef.current?.open)void loadHistory();else setHistory(null);
    } catch {setMarkError('Não foi possível registrar a leitura. Tente novamente.');}
    finally {setMarking(false);}
  };

  if(!notice&&!loadError)return null;
  if(!notice)return <section aria-label="Novidades e avisos" className="mb-4 border-b border-koma-border pb-3">
    <h2 className="mb-2 text-base font-bold text-koma-foreground">Novidades e avisos</h2>
    <p role="alert" className="text-sm text-koma-foreground">Não foi possível consultar os avisos.</p>
    <button type="button" onClick={()=>void load()} disabled={loading} className="mt-2 min-h-11 rounded-lg border border-koma-border bg-koma-raised px-3 text-sm font-semibold text-koma-foreground disabled:opacity-50">Tentar novamente</button>
  </section>;
  const content=<>
    <div ref={bannerRef}>
      <h3 className="text-sm font-bold text-koma-foreground">{notice.correction?'Retificação da tolerância da mensalidade':'Atualização do vencimento da assinatura'}</h3>
      <p ref={textRef} className="mt-1 text-sm leading-snug text-koma-foreground whitespace-pre-line break-words">{notice.message}</p>
    </div>
    <p className="mt-2 text-xs text-koma-secondary" role="status">
      Publicado em {dateLabel(notice.published_at)}.
      {notice.displayed_at ? ` Exibição registrada em ${dateLabel(notice.displayed_at)}.` : ' Aguardando registro da exibição.'}
      {notice.acknowledged_at ? ` Lido em ${dateLabel(notice.acknowledged_at)}.` : ''}
      {notice.correction ? (notice.activated_at?' Carência corrigida.':notice.correction_expired?' Retificação não aplicada a tempo. O prazo original foi mantido.':' A carência original continua vigente.'):notice.activated_at ? ' Calendário atualizado.' : ' Atualização do calendário ainda não ativada.'}
      {notice.grace_until ? ` Tolerância até ${dateLabel(notice.grace_until)}.` : ''}
    </p>
    {recordError&&!notice.displayed_at&&<p className="mt-1 text-xs text-koma-secondary" role="status">Ainda não foi possível confirmar a exibição. O prazo depende do registro do servidor.</p>}
    {loadError&&<div role="alert" className="mt-2 text-xs text-koma-secondary">Não foi possível atualizar os avisos. Exibindo o último estado consultado. <button type="button" onClick={()=>void load()} disabled={loading} className="min-h-11 px-2 font-semibold underline disabled:opacity-50">Tentar novamente</button></div>}
    {markError&&<p className="mt-1 text-xs text-koma-secondary" role="alert">{markError}</p>}
    {!notice.acknowledged_at&&<button type="button" onClick={()=>void markRead()} disabled={!notice.displayed_at||marking}
      className="mt-2 min-h-11 rounded-lg border border-koma-border bg-koma-raised px-3 text-sm font-semibold text-koma-foreground hover:bg-koma-card disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]">
      {marking?'Registrando…':'Marcar como lido'}
    </button>}
  </>;
  return <section aria-label="Novidades e avisos" className="mb-4 min-w-0 border-b border-koma-border pb-3">
    <h2 className="mb-2 text-base font-bold text-koma-foreground">Novidades e avisos</h2>
    {!notice.acknowledged_at && <article data-testid="koma-cycle-realignment-notice" className="rounded-lg border border-koma-border bg-koma-panel p-3">{content}</article>}
    <details ref={historyRef} data-testid="koma-cycle-realignment-history" className="mt-2 rounded-lg border border-koma-border bg-koma-panel p-3"
      onToggle={event=>{if(event.currentTarget.open)void loadHistory();}}>
      <summary className="min-h-11 cursor-pointer text-sm font-semibold text-koma-foreground">Histórico de avisos</summary>
      {historyLoading&&<p role="status" className="text-sm text-koma-secondary">Carregando histórico…</p>}
      {historyError&&<div role="alert" className="text-sm text-koma-foreground">Não foi possível consultar o histórico. <button type="button" onClick={()=>void loadHistory()} className="min-h-11 px-2 font-semibold underline">Tentar novamente</button></div>}
      {!historyLoading&&history?.length===0&&!historyError&&<p className="text-sm text-koma-secondary">Nenhum aviso lido.</p>}
      {history?.map(item=><article key={item.publication_id} className="border-t border-koma-border py-3" data-testid="koma-read-notice">
        <h3 className="text-sm font-semibold text-koma-foreground">Atualização do vencimento da assinatura</h3>
        <p className="mt-1 whitespace-pre-line break-words text-sm text-koma-foreground">{item.message}</p>
        <p className="mt-2 text-xs text-koma-secondary">Publicado em {dateLabel(item.published_at)}. Lido em {dateLabel(item.acknowledged_at)}.</p>
      </article>)}
    </details>
  </section>;
}
