import {useEffect,useRef,useState} from 'react';
import {superAdminErrorMessage,superAdminFetch} from './superAdminApi';
import {formatCurrency} from '../config/subscriptionPlans';

type Invoice={id:string;period:string;commercialPeriod?:string|null;status:string;provider?:string|null;subscriptionAmount:string;dueAt:{fortalezaDate:string|null};paidAt:{fortalezaDate:string|null}};
type Approval={id:string;revision:string;historical_invoice_id:string;first_due:string;first_competence:string;amount:string};
type GraceCorrection={approval_id:string;revision:string;message:string;first_due:string;original_grace_until:string;corrected_grace_until:string;publication_id:string|null;published_at:string|null;displayed_at:string|null;applied_at:string|null};
type Status={correction?:GraceCorrection|null;approval:Approval|null;publication?:{id:string;published_at:string}|null;display?:{at:string;evidence_type:string}|null;activation?:{at:string;grace_until:string}|null;release?:{at:string;manual_only:boolean}|null};
type Preview={tenant_id:number;historical_invoice_id:string;historical_period:string;historical_start:string;historical_end:string;historical_commercial_period:string;first_commercial_period:string;historical_paid_at:string;first_due:string;first_competence:string;amount:string;contract_protocol:string;grace_days:number;revision:string;applied:false};
type Notice={approval_id:string;message:string;revision:string;sent:false};
type Activation={approval_id:string;notice_at:string;first_due:string;grace_deadline:string;first_competence:string;commercial_period:string;amount:string;revision:string};
type ReleasePreview={approval_id:string;first_due:string;competence:string;commercial_period:string;amount:string;grace_deadline:string;revision:string;automatic_allowed:boolean};
type Stage='approve'|'publish'|'activate'|'release';
const field='min-h-10 w-full min-w-0 rounded-lg border border-koma-border bg-koma-card px-3 text-sm';
const button='sa-btn-secondary min-h-10 px-3 text-xs disabled:opacity-50';
const rev=(x:unknown)=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const str=(x:unknown):x is string=>typeof x==='string'&&x.length>0;
const date=(x:unknown):x is string=>str(x)&&Number.isFinite(Date.parse(x));
const day=(x:string)=>new Date(x).toLocaleDateString('pt-BR',{timeZone:'America/Fortaleza'});
const isoLocalDay=(x:string)=>{const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/Fortaleza',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(x));return ['year','month','day'].map(t=>p.find(i=>i.type===t)?.value).join('-');};
const time=(x:string)=>new Date(x).toLocaleString('pt-BR',{timeZone:'America/Fortaleza',dateStyle:'short',timeStyle:'short'});
const money=(x:string)=>formatCurrency(Number(x));
const validMoney=(x:unknown)=>str(x)&&/^\d+(\.\d{1,2})?$/.test(x)&&Number(x)>0;
const validMonth=(x:unknown)=>str(x)&&/^\d{4}-(0[1-9]|1[0-2])$/.test(x);
const formatLocal=(x:string|null)=>x?x.split('-').reverse().join('/'): '—';
function parseStatus(data:unknown):Status {
  const s=data as Status;
  if(!s||!Object.prototype.hasOwnProperty.call(s,'approval'))throw Error('Estado do realinhamento não confirmado.');
  if(s.approval===null){
    if(s.publication||s.display||s.activation||s.release)throw Error('Estado do realinhamento inconsistente.');
    return {approval:null};
  }
  const a=s.approval;
  if(!a||!str(a.id)||!rev(a.revision)||!str(a.historical_invoice_id)||!date(a.first_due)||!validMonth(a.first_competence)||!validMoney(a.amount)||
    (s.publication&&(!str(s.publication.id)||!date(s.publication.published_at)))||
    (s.display&&(!date(s.display.at)||!['displayed','ack'].includes(s.display.evidence_type)))||
    (s.activation&&(!date(s.activation.at)||!date(s.activation.grace_until)))||
    (s.release&&(!date(s.release.at)||typeof s.release.manual_only!=='boolean'))||
    (s.correction&&(!str(s.correction.approval_id)||s.correction.approval_id!==a.id||!rev(s.correction.revision)||
      !date(s.correction.first_due)||!date(s.correction.original_grace_until)||!date(s.correction.corrected_grace_until)||
      !str(s.correction.message)||(s.correction.applied_at&&!s.correction.displayed_at)))||
    (s.display&&!s.publication)||(s.activation&&!s.display)||(s.release&&!s.activation))
    throw Error('Estado do realinhamento inconsistente.');
  return s;
}

export function SuperAdminCycleRealignment({restaurantId,invoices,onChanged,disabled=false}:{
  restaurantId:number;invoices:Invoice[];onChanged?:()=>void;disabled?:boolean
}) {
  const [open,setOpen]=useState(false);
  const [permissions,setPermissions]=useState<string[]|null>(null);
  const [status,setStatus]=useState<Status|null>(null);
  const [invoiceId,setInvoiceId]=useState('');
  const [due,setDue]=useState('');
  const [preview,setPreview]=useState<Preview|null>(null);
  const [notice,setNotice]=useState<Notice|null>(null);
  const [activation,setActivation]=useState<Activation|null>(null);
  const [release,setRelease]=useState<ReleasePreview|null>(null);
  const [releaseMode,setReleaseMode]=useState<'automatic'|'manual'>('automatic');
  const [correction,setCorrection]=useState<GraceCorrection|null>(null);
  const [reason,setReason]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [feedback,setFeedback]=useState('');
  const lock=useRef(false);
  const abort=useRef<AbortController|null>(null);
  const base='/api/super-admin/billing/restaurants/'+encodeURIComponent(String(restaurantId))+'/cycle-realignment';
  const canRead=!!permissions?.includes('billing:read');
  const canManage=canRead&&!!permissions?.includes('billing:manage');
  const paid=invoices.filter(i=>i.status==='paid'&&i.provider==='asaas');
  const invalidate=()=>{setPreview(null);setNotice(null);setActivation(null);setRelease(null);setCorrection(null);setReason('');setConfirmed(false);setFeedback('');};
  useEffect(()=>()=>{abort.current?.abort();},[]);
  async function request(path:string,signal:AbortSignal,payload?:object){
    const response=await superAdminFetch(path,{signal,...(payload?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:{})});
    return response.json();
  }
  async function run(action:(signal:AbortSignal)=>Promise<void>,mutation=false){
    if(lock.current||disabled)return;
    lock.current=true;setBusy(true);setError('');setFeedback('');
    const ctrl=new AbortController();abort.current=ctrl;
    try{await action(ctrl.signal);}
    catch(e){if(!ctrl.signal.aborted){
      invalidate();
      if(mutation)setStatus(null);
      setError(superAdminErrorMessage(e)+(mutation?' Confira o estado antes de tentar novamente.':''));
    }}
    finally{if(!ctrl.signal.aborted){lock.current=false;setBusy(false);}}
  }
  async function readStatus(signal:AbortSignal){
    const next=parseStatus(await request(base+'/status',signal));
    if(!signal.aborted)setStatus(next);
    return next;
  }
  function refresh(){
    invalidate();setStatus(null);setPermissions(null);
    return run(async signal=>{
      const r=await request('/api/super-admin/operators/me',signal);
      if(!Array.isArray(r?.permissions)||r.permissions.some((p:unknown)=>typeof p!=='string'))throw Error('Não foi possível confirmar suas permissões.');
      setPermissions(r.permissions);
      if(r.permissions.includes('billing:read'))await readStatus(signal);
    });
  }
  function makePreview(){
    invalidate();
    if(!canRead||!status||status.approval||!paid.some(i=>i.id===invoiceId)||!/^\d{4}-\d{2}-\d{2}$/.test(due))return;
    return run(async signal=>{
      const p=await request(base+'/preview',signal,{invoice_id:invoiceId,first_due_date:due}) as Preview;
      if(!p||p.tenant_id!==restaurantId||p.historical_invoice_id!==invoiceId||!rev(p.revision)||p.applied!==false||
         !date(p.historical_start)||!date(p.historical_end)||!date(p.historical_paid_at)||!date(p.first_due)||
         !validMonth(p.first_competence)||!validMonth(p.historical_period)||!validMonth(p.historical_commercial_period)||!validMonth(p.first_commercial_period)||
         !validMoney(p.amount)||!str(p.contract_protocol)||p.grace_days!==5||
         isoLocalDay(p.first_due)!==due)
        throw Error('Prévia inconsistente com o restaurante, fatura ou vencimento selecionado.');
      setPreview(p);
    });
  }
  function makeNotice(){
    invalidate();const a=status?.approval;
    if(!canRead||!a||status?.publication)return;
    return run(async signal=>{
      const p=await request(base+'/'+encodeURIComponent(a.id)+'/notice-preview',signal) as Notice;
      if(!p||p.approval_id!==a.id||!rev(p.revision)||!str(p.message)||p.sent!==false)throw Error('Prévia do aviso não confirmada.');
      setNotice(p);
    });
  }
  function makeActivation(){
    invalidate();const a=status?.approval;
    if(!canRead||!a||!status?.publication||status.display?.evidence_type!=='displayed'||status.activation)return;
    return run(async signal=>{
      const p=await request(base+'/'+encodeURIComponent(a.id)+'/activation-preview',signal) as Activation;
      if(!p||p.approval_id!==a.id||!rev(p.revision)||!date(p.notice_at)||!date(p.grace_deadline)||!date(p.first_due)||
        !validMonth(p.first_competence)||!validMonth(p.commercial_period)||!validMoney(p.amount)||
        Date.parse(p.notice_at)!==Date.parse(status.display!.at)||Date.parse(p.first_due)!==Date.parse(a.first_due)||
        p.first_competence!==a.first_competence||Number(p.amount)!==Number(a.amount)||
        Date.parse(p.grace_deadline)<Date.parse(p.notice_at)+5*86400000)throw Error('Prévia de ativação inconsistente com a evidência registrada.');
      setActivation(p);
    });
  }
  function makeRelease(){
    invalidate();const a=status?.approval;
    if(!canRead||!a||!status?.activation||status.release)return;
    return run(async signal=>{
      const automatic=releaseMode==='automatic';
      const p=await request(base+'/release-preview?automatic_allowed='+String(automatic),signal) as ReleasePreview;
      if(!p||p.approval_id!==a.id||!rev(p.revision)||!date(p.first_due)||!date(p.grace_deadline)
        || !validMonth(p.competence)||!validMonth(p.commercial_period)||!validMoney(p.amount)
        || Date.parse(p.first_due)!==Date.parse(a.first_due)||Date.parse(p.grace_deadline)!==Date.parse(status.correction?.applied_at?status.correction.corrected_grace_until:status.activation!.grace_until)
        || p.competence!==a.first_competence||Number(p.amount)!==Number(a.amount)||p.automatic_allowed!==automatic)
        throw Error('Prévia de emissão inconsistente com a autorização e carência.');
      setRelease(p);
    });
  }
  function makeCorrection(){
    invalidate();
    if(!canRead||!status?.activation)return;
    return run(async signal=>{
      const p=await request(base+'/grace-correction-preview',signal) as GraceCorrection;
      if(!p||p.approval_id!==status.approval?.id||!rev(p.revision)||!str(p.message)||
        !date(p.first_due)||!date(p.original_grace_until)||!date(p.corrected_grace_until)||
        Date.parse(p.first_due)!==Date.parse(status.approval!.first_due)||
        Date.parse(p.original_grace_until)!==Date.parse(status.activation!.grace_until)||
        Date.parse(p.corrected_grace_until)!==Date.parse(p.first_due)+5*86400000||
        Date.parse(p.original_grace_until)<=Date.parse(p.corrected_grace_until))
        throw Error('Prévia da retificação não confirmada.');
      setCorrection(p);
    });
  }
  function confirmCorrection(){
    if(!canManage||!confirmed||!correction||reason.trim().length<5||correction.applied_at)return;
    const p=correction, applying=!!p.publication_id;
    if(applying&&!p.displayed_at)return;
    return run(async signal=>{
      const body={revision:p.revision,confirm_explicit:true,reason:reason.trim()};
      await request(base+'/grace-correction-'+(applying?'apply':'publish'),signal,body);
      invalidate();const next=await readStatus(signal);
      if(!next.correction||next.correction.revision!==p.revision||!next.correction.publication_id||
        (applying&&!next.correction.applied_at))throw Error('Retificação não confirmada na releitura.');
      setFeedback(applying?'Prazo corrigido. Faturas e autorização de emissão preservadas.':'Aviso corretivo publicado; prazo anterior preservado até registrar exibição e aplicar.');
      onChanged?.();
    },true);
  }
  function confirm(stage:Stage){
    if(!canManage||!confirmed||reason.trim().length<5||reason.trim().length>500||!status)return;
    const a=status.approval;
    const p=stage==='approve'?preview:stage==='publish'?notice:stage==='activate'?activation:release;
    if(!p||(!a&&stage!=='approve')||(a&&stage==='approve')||(stage==='publish'&&status.publication)||
      (stage==='activate'&&(status.display?.evidence_type!=='displayed'||status.activation))||
      (stage==='release'&&(!status.activation||status.release)))return;
    return run(async signal=>{
      const url=stage==='approve'?base+'/approve':stage==='release'?base+'/release':base+'/'+encodeURIComponent(a!.id)+'/'+stage;
      const body={revision:p.revision,confirm_explicit:true,reason:reason.trim(),...(stage==='approve'?{invoice_id:invoiceId,first_due_date:due}:stage==='release'?{automatic_allowed:release!.automatic_allowed}:{})};
      invalidate();setStatus(null);
      await request(url,signal,body);
      const next=await readStatus(signal);
      if(stage==='approve'&&(!next.approval||next.approval.revision!==p.revision||next.approval.historical_invoice_id!==invoiceId))throw Error('Aprovação não confirmada na releitura.');
      if(stage==='publish'&&(!next.publication||next.approval?.id!==a?.id))throw Error('Publicação não confirmada na releitura.');
      if(stage==='activate'&&(!next.activation||next.approval?.id!==a?.id))throw Error('Ativação não confirmada na releitura.');
      if(stage==='release'&&(!next.release||next.approval?.id!==a?.id||next.release.manual_only===release!.automatic_allowed))throw Error('Liberação de emissão não confirmada na releitura.');
      setFeedback(stage==='approve'?'Aprovação registrada. Nenhum aviso ou cobrança enviado.':stage==='publish'?'Aviso publicado no sistema. Exibição ainda depende do administrador da loja.':stage==='activate'?'Ativação registrada. Nenhuma cobrança emitida por esta ação.':'Autorização de emissão registrada. A cobrança poderá ser disponibilizada conforme as regras do servidor.');
      onChanged?.();
    },true);
  }
  const stage:Stage|null=preview?'approve':notice?'publish':activation?'activate':release?'release':null;
  const confirmationLabel=stage==='approve'?'Confirmo aprovar este calendário, sem publicar nem alterar o ciclo.':stage==='publish'?'Confirmo publicar este aviso no aplicativo, sem ativar ou cobrar.':stage==='activate'?'Confirmo ativar o calendário e a carência apresentada, sem emitir cobrança.':release?.automatic_allowed?'Confirmo autorizar o worker a emitir esta cobrança automaticamente, dentro da carência, sem nova confirmação.':'Confirmo autorizar somente a emissão manual desta cobrança.';
  return <details data-testid="superadmin-cycle-realignment" className="rounded-xl border border-koma-border bg-koma-page p-3 text-sm min-w-0" open={open} onToggle={e=>{
    const next=e.currentTarget.open;
    if(next!==open){setOpen(next);if(next&&!lock.current)void refresh();}
  }}>
    <summary className="cursor-pointer font-semibold">Realinhar calendário da mensalidade</summary>
    {open&&<div className="mt-3 space-y-3 min-w-0">
      <p className="text-xs text-koma-muted">Restaurante #{restaurantId}. Fluxo separado de aprovação, aviso, ativação e autorização de emissão. A autorização não cria uma cobrança diretamente.</p>
      <button type="button" className={button} disabled={busy||disabled} onClick={()=>void refresh()}>Conferir estado do realinhamento</button>
      {error&&<p role="alert" className="text-xs text-rose-500 break-words">{error}</p>}
      {feedback&&<p role="status" className="text-xs text-koma-muted">{feedback}</p>}
      {busy&&<p role="status" className="text-xs text-koma-muted">Conferindo no servidor…</p>}
      {permissions&&!canRead&&<p role="status">Sem permissão de leitura da cobrança.</p>}
      {canRead&&!canManage&&<p role="status" className="text-xs text-koma-muted">Somente leitura. Aprovação, publicação, ativação e autorização de emissão exigem gestão de cobrança.</p>}
      {canRead&&status&&<>
        {!status.approval?<div className="space-y-2">
          <p className="font-semibold">1. Prévia sem alterações</p>
          {paid.length===0?<p className="text-xs text-koma-muted">Nenhuma fatura Asaas paga disponível. Confira o histórico da assinatura.</p>:<div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1">Fatura paga de referência<select value={invoiceId} disabled={busy} className={field} onChange={e=>{invalidate();setInvoiceId(e.target.value);}}><option value="">Selecionar fatura paga</option>
              {paid.map(i=><option key={i.id} value={i.id}>{i.commercialPeriod||i.period} · {money(i.subscriptionAmount)} · paga {formatLocal(i.paidAt.fortalezaDate)}</option>)}</select></label>
            <label className="grid gap-1">Novo vencimento<input type="date" value={due} disabled={busy} className={field} onChange={e=>{invalidate();setDue(e.target.value);}}/></label>
            <button type="button" className={button} disabled={busy||disabled||!invoiceId||!due} onClick={()=>void makePreview()}>Conferir prévia do calendário</button>
          </div>}
          {preview&&<dl data-testid="cycle-realignment-preview" className="grid gap-2 grid-cols-1 sm:grid-cols-2 rounded-lg border border-koma-border p-3 break-words text-xs">
            <div><dt className="text-koma-muted">Pagamento preservado · referência comercial {preview.historical_commercial_period} (registro original {preview.historical_period})</dt><dd>{money(preview.amount)} · {day(preview.historical_paid_at)}</dd></div>
            <div><dt className="text-koma-muted">Cobertura registrada</dt><dd>{day(preview.historical_start)} a {day(preview.historical_end)}</dd></div>
            <div><dt className="text-koma-muted">Novo vencimento</dt><dd>{day(preview.first_due)}</dd></div>
            <div><dt className="text-koma-muted">Referência comercial / competência interna</dt><dd>{preview.first_commercial_period} / {preview.first_competence}</dd></div>
            <div><dt className="text-koma-muted">Contrato</dt><dd className="break-all">{preview.contract_protocol}</dd></div>
            <div><dt className="text-koma-muted">Carência padrão</dt><dd>{preview.grace_days} dias; transição será calculada após exibição.</dd></div>
          </dl>}
        </div>:<div className="space-y-3">
          <div className="rounded-lg border border-koma-border p-3 space-y-1 text-xs">
            <strong>1. Aprovação registrada</strong>
            <p>Vencimento {day(status.approval.first_due)} · competência interna {status.approval.first_competence} · {money(status.approval.amount)}</p>
            <p className="break-all text-koma-muted">Fatura preservada: {status.approval.historical_invoice_id}</p>
          </div>
          <div className="space-y-2">
            <strong>2. Aviso ao administrador da loja</strong>
            {status.publication?<p className="text-xs">Publicado em {time(status.publication.published_at)}. Publicação não comprova exibição.</p>:<button type="button" className={button} disabled={busy||disabled} onClick={()=>void makeNotice()}>Conferir texto do aviso</button>}
            {notice&&<p data-testid="cycle-notice-preview" className="rounded-lg border border-koma-border p-3 text-sm whitespace-pre-wrap break-words">{notice.message}</p>}
            {status.display?<p role="status" className="text-xs">{status.display.evidence_type==='displayed'?'Exibição registrada em '+time(status.display.at)+'. Não comprova leitura.':'Confirmação anterior registrada; solicite revisão da evidência antes de ativar.'}</p>:status.publication&&<p role="status" className="text-xs">Aguardando exibição registrada. Não é possível ativar ainda.</p>}
          </div>
          <div className="space-y-2">
            <strong>3. Ativação do novo ciclo</strong>
            {status.activation?<p role="status" className="text-xs">Ativado em {time(status.activation.at)}. Carência original até {time(status.activation.grace_until)}.{status.correction?.applied_at?' Prazo retificado até '+time(status.correction.corrected_grace_until)+'.':''}</p>:status.display?.evidence_type==='displayed'&&<button type="button" disabled={busy||disabled} className={button} onClick={()=>void makeActivation()}>Conferir prévia da ativação</button>}
            {activation&&<dl data-testid="cycle-activation-preview" className="rounded-lg border border-koma-border p-3 grid gap-2 sm:grid-cols-2 text-xs">
              <div><dt className="text-koma-muted">Exibido em</dt><dd>{time(activation.notice_at)}</dd></div>
              <div><dt className="text-koma-muted">Carência efetiva até</dt><dd>{time(activation.grace_deadline)}</dd></div>
              <div><dt className="text-koma-muted">Vencimento</dt><dd>{day(activation.first_due)}</dd></div>
              <div><dt className="text-koma-muted">Referência / competência</dt><dd>{activation.commercial_period} / {activation.first_competence}</dd></div>
              <div><dt className="text-koma-muted">Valor mensal</dt><dd>{money(activation.amount)}</dd></div>
            </dl>}
          </div>
          {status.correction&&<div className="space-y-2 rounded-lg border border-koma-border p-3">
            <strong>Retificar carência excepcional</strong>
            <p className="text-xs">Prazo anterior: {time(status.correction.original_grace_until)}. Padrão: cinco dias após vencimento, {time(status.correction.corrected_grace_until)}.</p>
            {status.correction.applied_at?<p role="status" className="text-xs">Retificação aplicada em {time(status.correction.applied_at)}.</p>:<>
              {Date.now()>=Date.parse(status.correction.corrected_grace_until)?<p role="status" className="text-xs">Prazo novo expirado. Prazo anterior preservado, sem redução retroativa.</p>:<>
                {status.correction.publication_id&&<p className="text-xs">{status.correction.displayed_at?'Exibição registrada em '+time(status.correction.displayed_at):'Aguardando exibição do aviso corretivo. A emissão não depende desta etapa.'}</p>}
                <button type="button" className={button} disabled={busy||disabled} onClick={()=>void makeCorrection()}>Conferir prévia da retificação</button>
              </>}
            </>}
            {correction&&<div className="space-y-2 rounded-lg border border-koma-border p-3 text-xs">
              <p className="whitespace-pre-wrap">{correction.message}</p>
              {canManage&&(!correction.publication_id||correction.displayed_at)&&<>
                <label className="grid gap-1">Motivo auditável<textarea value={reason} disabled={busy} maxLength={500} rows={2} onChange={e=>setReason(e.target.value)} className={field}/></label>
                <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>{correction.publication_id?'Confirmo reduzir a carência para o prazo exibido.':'Confirmo publicar aviso corretivo, sem reduzir a carência.'}</label>
                <button type="button" className={button} disabled={busy||disabled||!confirmed||reason.trim().length<5} onClick={()=>void confirmCorrection()}>{correction.publication_id?'Aplicar retificação':'Publicar aviso corretivo'}</button>
              </>}
            </div>}
          </div>}
          {status.activation&&<div className="space-y-2 rounded-lg border border-koma-border p-3">
            <strong>4. Autorizar emissão desta mensalidade</strong>
            {status.release?<p role="status" className="text-xs">{status.release.manual_only?'Emissão manual autorizada.':'Emissão automática autorizada.'} Em {time(status.release.at)}.</p>:<>
              <p className="text-xs text-koma-muted">Nenhuma emissão autorizada. O worker exige autorização excepcional e os controles habituais de cobrança.</p>
              <label className="grid gap-1 text-xs">Modalidade de emissão<select value={releaseMode} disabled={busy} className={field} onChange={e=>{invalidate();setReleaseMode(e.target.value as 'automatic'|'manual');}}>
                <option value="automatic">Automática pelo worker</option><option value="manual">Somente manual</option>
              </select></label>
              <button type="button" className={button} disabled={busy||disabled} onClick={()=>void makeRelease()}>Conferir prévia da emissão</button>
              <p className="text-xs text-koma-muted">Após a quitação da primeira mensalidade corrigida, os ciclos seguintes retornam às regras recorrentes habituais.</p>
            </>}
            {release&&<dl data-testid="cycle-release-preview" className="grid gap-2 sm:grid-cols-2 text-xs">
              <div><dt className="text-koma-muted">Mensalidade comercial</dt><dd>{release.commercial_period} · {money(release.amount)}</dd></div>
              <div><dt className="text-koma-muted">Vencimento</dt><dd>{day(release.first_due)}</dd></div>
              <div><dt className="text-koma-muted">Carência</dt><dd>{time(release.grace_deadline)}</dd></div>
              <div><dt className="text-koma-muted">Modalidade</dt><dd>{release.automatic_allowed?'Automática (worker)':'Somente manual'}</dd></div>
            </dl>}
          </div>}
        </div>}
        {stage&&canManage&&<div className="space-y-2 rounded-lg border border-koma-border p-3">
          <label className="grid gap-1 text-xs">Motivo auditável do realinhamento<textarea value={reason} disabled={busy} maxLength={500} rows={2} onChange={e=>setReason(e.target.value)} className={field}/></label>
          <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/>{confirmationLabel}</label>
          <button type="button" className={button} disabled={disabled||busy||!confirmed||reason.trim().length<5} onClick={()=>void confirm(stage)}>{stage==='approve'?'Aprovar calendário':stage==='publish'?'Publicar aviso no aplicativo':stage==='activate'?'Ativar novo calendário':'Autorizar emissão'}</button>
        </div>}
      </>}
    </div>}
  </details>;
}
