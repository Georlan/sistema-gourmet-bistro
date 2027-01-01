import React, { useEffect, useRef, useState } from 'react';

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  merchantId: string;
  onboardingId: string;
  bindingId: string;
  disabled: boolean;
}
type Entry = { external_path_key: string; local_id: string };
const BLOCKER_LABELS: Record<string,string> = {
  manifest_source_unverified:'A origem do manifesto ainda não foi verificada no iFood.',
  catalog_completeness_unverified:'A integridade do catálogo completo ainda não foi comprovada.',
  operational_release_blocked:'O recebimento comercial permanece bloqueado.',
  mapping_conflicts:'Há conflitos de vínculo para revisar.',
};
const CONFLICT_LABELS: Record<string,string> = {
  local_product_not_found:'Produto local não encontrado',
  local_modifier_not_found:'Complemento local não encontrado',
  local_id_required:'ID local obrigatório',
  duplicate_in_batch:'Caminho repetido no manifesto',
  already_linked_to_different_local_item:'Caminho já vinculado a outro item local',
  parent_product_link_required:'Produto pai precisa de vínculo',
  modifier_not_in_product_group:'Complemento não pertence ao grupo do produto',
  manifest_parent_required:'Caminho pai ausente no manifesto',
};
type Preview = {
  state: 'preparacao_estrutural_previa' | 'preparacao_com_conflitos';
  preview_id: string;
  source_verification: 'declarada_nao_verificada_no_ifood';
  scope: { merchant_id: string; onboarding_id: string; binding_id: string; binding_revision: string };
  promotion: 'blocked';
  commercial_ready: false;
  applied: false;
  blockers: string[];
  new: unknown[];
  existing: unknown[];
  conflicts: {external_path_key:string;reason:string}[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LIMIT_BYTES = 256_000;
const isUuid = (value: string) => UUID.test(value) && value !== '00000000-0000-0000-0000-000000000000';
const validEvidence = (value: string) => /^(?:ticket:[0-9]{5,18}|sha256:[0-9a-f]{64})$/.test(value);
const inputStyle = 'block min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground';
const parseEntries = (source: string): Entry[] | null => {
  if (new TextEncoder().encode(source).length > LIMIT_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(source);
    const entries: unknown = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      && Object.keys(parsed).length === 1 && 'entries' in parsed ? parsed.entries : parsed;
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > 500) return null;
    const paths = new Set<string>();
    const validated: Entry[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
          Object.keys(entry).length !== 2 || typeof entry.external_path_key !== 'string' ||
          typeof entry.local_id !== 'string') return null;
      const parts = entry.external_path_key.split('/');
      if (parts.length < 1 || parts.length > 3 || !parts.every(isUuid) ||
          !entry.local_id || entry.local_id.length > 64 || entry.local_id.trim() !== entry.local_id ||
          paths.has(entry.external_path_key)) return null;
      paths.add(entry.external_path_key);
      validated.push({external_path_key: entry.external_path_key, local_id: entry.local_id});
    }
    return validated;
  } catch { return null; }
};

const validPreview = (value: unknown, expected: Pick<Props,'merchantId'|'onboardingId'|'bindingId'>): value is Preview => {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<Preview>;
  return (v.state === 'preparacao_estrutural_previa' || v.state === 'preparacao_com_conflitos') &&
    v.scope?.merchant_id === expected.merchantId && v.scope?.onboarding_id === expected.onboardingId &&
    v.scope?.binding_id === expected.bindingId && typeof v.scope?.binding_revision === 'string' && v.scope.binding_revision.length > 0 &&
    typeof v.preview_id === 'string' && /^[a-f0-9]{64}$/.test(v.preview_id) &&
    v.source_verification === 'declarada_nao_verificada_no_ifood' &&
    v.promotion === 'blocked' && v.commercial_ready === false && v.applied === false &&
    Array.isArray(v.blockers) && v.blockers.every(item => typeof item === 'string' && Object.hasOwn(BLOCKER_LABELS,item)) &&
    ['manifest_source_unverified','catalog_completeness_unverified','operational_release_blocked'].every(code=>v.blockers!.includes(code)) &&
    Array.isArray(v.new) && Array.isArray(v.existing) && Array.isArray(v.conflicts) &&
    v.conflicts.every(item=>item&&typeof item.external_path_key==='string'&&item.external_path_key.split('/').every(isUuid)&&typeof item.reason==='string'&&Object.hasOwn(CONFLICT_LABELS,item.reason));
};

const httpError = (status: number) => status === 403 ? 'Você está sem permissão para preparar este catálogo.'
  : status === 409 ? 'A situação da unidade mudou. Atualize a situação do iFood antes de tentar novamente.'
  : status === 422 ? 'Manifesto inválido. Confira os IDs e a referência da autorização.'
  : 'Não foi possível gerar a prévia. Tente novamente sem alterar a unidade.';

export default function IfoodPreparationPreview({apiBaseUrl,authHeaders,merchantId,onboardingId,bindingId,disabled}: Props) {
  const [reference,setReference] = useState('');
  const [manifest,setManifest] = useState('');
  const [result,setResult] = useState<Preview|null>(null);
  const [error,setError] = useState<string|null>(null);
  const [busy,setBusy] = useState(false);
  const requestRef = useRef<AbortController|null>(null);
  const generation = useRef(0);
  const clear = () => { generation.current++; requestRef.current?.abort(); requestRef.current=null; setBusy(false);setResult(null);setError(null); };
  useEffect(()=>()=>{
    generation.current++;
    requestRef.current?.abort();
  },[]);
  useEffect(()=>{ if(disabled){ clear(); } },[disabled]);

  const loadManifest = async (file: File | undefined) => {
    clear();
    setManifest('');
    if(!file) return;
    if(file.size > LIMIT_BYTES || !file.name.toLowerCase().endsWith('.json')){
      setError('Manifesto inválido. Escolha um arquivo JSON de até 256 KB.');
      return;
    }
    const current = generation.current;
    try {
      const value = await file.text();
      if (current !== generation.current) return;
      if (!parseEntries(value)) { setError('Manifesto inválido. O arquivo deve conter somente caminhos e IDs locais.'); return; }
      setManifest(value);
    } catch {
      if(current === generation.current) setError('Não foi possível ler o manifesto. Escolha novamente o arquivo.');
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if(disabled||busy) return;
    const entries = parseEntries(manifest);
    if(!entries){setResult(null);setError('Manifesto inválido. Use uma lista JSON de caminhos e IDs locais, sem dados extras.');return;}
    if(!validEvidence(reference)){setResult(null);setError('Referência inválida. Informe ticket:123456 ou sha256 seguido de 64 caracteres hexadecimais.');return;}
    clear();
    const current = generation.current;
    const ctrl = new AbortController();
    requestRef.current = ctrl;setBusy(true);
    try {
      const response = await fetch(apiBaseUrl+'/api/integracoes/canais/ifood/onboarding/preparacao/previa',{
        method:'POST',headers:{...authHeaders,'Content-Type':'application/json'},signal:ctrl.signal,
        body:JSON.stringify({merchant_id:merchantId,onboarding_id:onboardingId,binding_id:bindingId,
          source:'owner_authorized_manifest',evidence_reference:reference,entries})
      });
      if(ctrl.signal.aborted||current!==generation.current) return;
      if(!response.ok){setError(httpError(response.status));return;}
      const data: unknown = await response.json();
      if(ctrl.signal.aborted||current!==generation.current) return;
      if(!validPreview(data,{merchantId,onboardingId,bindingId})){
        setError('A prévia não confere com esta unidade ou não é somente leitura. Atualize a situação.');
        return;
      }
      setResult(data);
    } catch {
      if(!ctrl.signal.aborted&&current===generation.current) setError('Não foi possível gerar a prévia. Nenhuma aplicação foi confirmada.');
    } finally {
      if(current===generation.current){setBusy(false);requestRef.current=null;}
    }
  };
  return (
    <section aria-label="Prévia de preparação do catálogo" className="min-w-0 rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4">
      <div>
        <h3 className="font-display text-base font-bold text-koma-foreground">Preparar catálogo por ID</h3>
        <p className="mt-1 text-sm text-koma-secondary">Vínculo verificado e inativo. Não ativa pedidos, não publica produtos e não confirma a liberação comercial.</p>
      </div>
      <form onSubmit={submit} className="grid max-w-3xl gap-3">
        <fieldset disabled={disabled||busy} className="min-w-0 space-y-3">
          <label className="block space-y-1 text-sm font-semibold text-koma-foreground">
            ID da unidade iFood
            <input className={inputStyle+' font-mono'} value={merchantId} readOnly />
          </label>
          <label className="block space-y-1 text-sm font-semibold text-koma-foreground">
            Referência da autorização
            <input className={inputStyle} value={reference} onChange={e=>{clear();setReference(e.target.value);}}
              placeholder="ticket:123456 ou sha256:…" maxLength={71} autoComplete="off" required />
          </label>
          <label className="block space-y-1 text-sm font-semibold text-koma-foreground">
            Manifesto autorizado (JSON)
            <textarea className={inputStyle+' min-h-32 resize-y font-mono'} value={manifest} maxLength={LIMIT_BYTES}
              onChange={e=>{clear();setManifest(e.target.value);}} rows={4}
              placeholder={'[{"external_path_key":"UUID","local_id":"ID local"}]'} required />
          </label>
          <label className="block space-y-1 text-sm font-semibold text-koma-foreground">
            Ou carregar arquivo JSON
            <input className={inputStyle+' file:mr-2 file:rounded file:border-0 file:bg-koma-raised file:px-3 file:py-1 file:text-koma-foreground'}
              type="file" accept=".json,application/json" onChange={e=>{const file=e.target.files?.[0];e.target.value='';void loadManifest(file);}}/>
          </label>
          <p className="text-xs text-koma-secondary">A lista deve conter somente caminhos dos itens do iFood e IDs locais. Não inclua senhas, tokens ou dados de clientes. A autorização será declarada, não verificada no iFood.</p>
          <button type="submit" disabled={disabled||busy||!reference||!manifest} className="min-h-11 rounded-xl bg-[var(--koma-action-bg)] px-4 py-2 text-sm font-bold text-[var(--koma-action-text)] disabled:bg-koma-raised disabled:text-koma-muted">
            {busy?'Gerando prévia…':'Gerar prévia'}
          </button>
        </fieldset>
      </form>
      {error&&<p role="alert" className="rounded-xl border border-koma-border bg-koma-card p-3 text-sm text-koma-foreground">{error}</p>}
      {result&&<div role="status" aria-live="polite" className="rounded-xl border border-koma-border bg-koma-card p-3 space-y-2">
        <h4 className="font-semibold text-koma-foreground">Prévia gerada {result.conflicts.length?'com conflitos':''}</h4>
        <ul className="grid gap-2 text-sm text-koma-secondary sm:grid-cols-3">
          <li>{result.new.length} {result.new.length===1?'novo vínculo proposto':'novos vínculos propostos'}</li>
          <li>{result.existing.length} {result.existing.length===1?'vínculo existente':'vínculos existentes'}</li>
          <li>{result.conflicts.length} {result.conflicts.length===1?'conflito':'conflitos'}</li>
        </ul>
        <p className="text-sm text-koma-secondary">Autorização declarada. Não verificada no iFood.</p>
        <p className="text-sm font-semibold text-koma-foreground">Liberação comercial bloqueada. Nenhuma alteração foi aplicada.</p>
        <ul className="text-sm text-koma-secondary space-y-1">
          {result.blockers.filter(code=>code!=='manifest_source_unverified'&&code!=='operational_release_blocked').map(code=><li key={code}>{BLOCKER_LABELS[code]}</li>)}
        </ul>
        {result.conflicts.length>0&&<div className="space-y-1">
          <p className="text-sm font-semibold text-koma-foreground">Conflitos para revisar</p>
          <ul className="text-xs text-koma-secondary space-y-2">
            {result.conflicts.map((conflict,index)=><li key={index} className="break-all">
              <span className="font-semibold">{CONFLICT_LABELS[conflict.reason]}</span><br/>{conflict.external_path_key}
            </li>)}
          </ul>
        </div>}
      </div>}
    </section>
  );
}
