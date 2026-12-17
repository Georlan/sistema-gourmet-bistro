import React, { useEffect, useRef, useState } from 'react';
import type { GrupoModificador } from './ComplementosTab';
import { userMessage } from '../shared/useActionDialog';

export type AssignmentProduct = {
  id: string; nome: string; preco: number; categoria_id?: string;
  marmitaria_tamanho?: string | null; variacao_rotulo?: string | null;
};

export const normalizeChoice = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').trim().replace(/\s+/g,' ').toLowerCase();

export function AssignGroup({ group, products, save, close }: {
  group: GrupoModificador;
  products: AssignmentProduct[];
  save: (ids: string[]) => Promise<void>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const lock = useRef(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [query,setQuery] = useState('');
  const [ids,setIds] = useState(() => new Set(group.produto_ids));
  const inherited = new Set(group.produto_ids_herdados);
  const previous = new Set(group.produto_ids);
  const changes = products.filter(p => ids.has(p.id) !== previous.has(p.id));
  const label = (p: AssignmentProduct) => [p.nome,p.variacao_rotulo].filter(Boolean).join(' · ');
  const matches = products.filter(p => normalizeChoice(label(p)).includes(normalizeChoice(query)));
  useEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement as HTMLElement;
    el.showModal();
    return () => { el.close(); opener?.focus(); };
  }, []);
  async function submit() {
    if (lock.current || !changes.length) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await save([...ids]);
      close();
    } catch (e) {
      setError(userMessage(e instanceof Error ? e.message : '', 'Não foi possível atribuir. Tente novamente.'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return <dialog ref={dialog} aria-label="Atribuir a produtos" onCancel={e=>{e.preventDefault(); if(!lock.current) close();}}
    className="m-auto w-[min(32rem,94vw)] rounded-2xl bg-koma-panel text-koma-foreground backdrop:bg-black/60">
    <div className="flex max-h-[90dvh] flex-col gap-3 p-4 text-sm">
      <h3 className="font-bold text-base">Atribuir a produtos · {group.nome}</h3>
      <input type="search" value={query} aria-label="Buscar produto ou variação" placeholder="Buscar produto ou variação"
        className="min-h-11 rounded-xl border border-koma-border bg-koma-input px-3" onChange={e=>setQuery(e.target.value)} />
      <div className="min-h-24 overflow-y-auto">
        {!matches.length && <p>Nenhum produto encontrado.</p>}
        {matches.map(p=>{
          const direct = ids.has(p.id);
          const shared = inherited.has(p.id);
          const fixed = !!p.marmitaria_tamanho || (shared && !previous.has(p.id));
          return <label key={p.id} className="flex min-h-12 items-center gap-3 border-b border-koma-border p-2 focus-within:ring-2 ring-inset">
            <input type="checkbox" className="size-5 shrink-0" checked={direct || (shared && fixed)} disabled={busy || fixed}
              onChange={()=>{const next=new Set(ids); if(direct) next.delete(p.id); else next.add(p.id); setIds(next);}} />
            <span>{label(p)} · {p.preco.toLocaleString('pt-BR',{style:'currency',currency:'BRL'})}
            <small className="block text-koma-secondary">{p.marmitaria_tamanho ? 'Configure o tamanho em Produtos' : shared ? 'Também recebe pela família ou categoria' : previous.has(p.id) ? 'Vínculo atual' : ''}</small></span>
          </label>;
        })}
      </div>
      <div aria-live="polite" className="max-h-28 overflow-auto">
        <strong>{ids.size} vínculos diretos</strong>
        {changes.map(p=><p key={p.id}>{ids.has(p.id)?'Adicionar':'Remover vínculo direto'} · {label(p)}</p>)}
        <p className="text-xs text-koma-secondary">Desmarcar mantém o grupo cadastrado e os vínculos herdados.</p>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-2">
        <button disabled={busy} onClick={close} className="min-h-11 rounded-xl border border-koma-border px-3">Cancelar</button>
        <button disabled={busy || !changes.length} onClick={submit} className="min-h-11 flex-1 rounded-xl font-bold disabled:opacity-50"
          style={{background:'var(--koma-action-bg)',color:'var(--koma-action-text)'}}>{busy?'Salvando…':'Confirmar ('+changes.length+')'}</button>
      </div>
    </div>
  </dialog>;
}
