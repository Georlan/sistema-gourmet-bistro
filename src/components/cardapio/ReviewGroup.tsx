import React, { useEffect, useRef } from 'react';
import type { reviewGroups } from '../../domain/complementReview';
import type { GrupoModificador } from './ComplementosTab';

export function ReviewGroup({matches, editing, close, reuse, proceed}: {
  matches: ReturnType<typeof reviewGroups>;
  editing: boolean;
  close: () => void;
  reuse: (group: GrupoModificador) => void;
  proceed: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} aria-label="Revisar grupos" onCancel={close}
    className="m-auto w-[min(94vw,30rem)] rounded-2xl bg-koma-panel text-koma-foreground backdrop:bg-black/60">
    <div className="flex max-h-[88dvh] flex-col gap-3 p-4 text-sm">
      <h3 className="text-base font-bold">Já existe um grupo parecido</h3>
      <div className="space-y-2 overflow-auto">
        {matches.map(({group,equal,reason})=><article key={group.id} className="rounded-xl border border-koma-border bg-koma-card p-3">
          <strong>{equal?'Igual para revisar':'Parecido'} · {group.nome}</strong>
          <p className="text-koma-secondary">{reason}</p>
          <details><summary className="cursor-pointer py-3 font-bold">Ver</summary>
            <p>{group.tipo==='meio_a_meio'?'Meio a meio':group.min_selecoes?'Obrigatório':'Opcional'} · {group.min_selecoes} a {group.max_selecoes}</p>
            {group.opcoes.map(o=><p key={o.id}>{o.nome} · {o.preco_adicional?Number(o.preco_adicional).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}):'Incluído'}{o.ativo===false?' · Pausado':''}</p>)}
          </details>
          <button type="button" className="min-h-11 rounded-xl border border-koma-border px-3 font-bold" onClick={()=>reuse(group)}>Reutilizar</button>
        </article>)}
      </div>
      <p className="text-xs">Reutilizar abre a escolha de produtos. Seu rascunho continua aberto.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="min-h-11 px-3 font-bold" onClick={close}>Voltar</button>
        <button type="button" className="min-h-11 rounded-xl border border-koma-border px-3" onClick={proceed}>{editing?'Salvar mesmo assim':'Criar mesmo assim'}</button>
      </div>
    </div>
  </dialog>;
}
