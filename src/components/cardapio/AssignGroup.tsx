import { normalizeChoice } from '../../domain/complementReview';
import React, { useEffect, useRef, useState } from 'react';
import type { GrupoModificador } from './ComplementosTab';
import { userMessage } from '../shared/useActionDialog';

export type AssignmentProduct = {
  id: string; nome: string; preco: number; categoria_id?: string;
  marmitaria_tamanho?: string | null; variacao_rotulo?: string | null; ativo?: boolean;
};

export function AssignGroup({ group, products, categories, save, close }: {
  group: GrupoModificador;
  products: AssignmentProduct[];
  categories: readonly { id: string; nome: string }[];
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
  const categoriesById = new Map(categories.map(category => [category.id, category.nome]));
  const categoryOf = (p: AssignmentProduct) => categoriesById.get(p.categoria_id || '');
  const priceOf = (p: AssignmentProduct) => p.preco.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const tokens = normalizeChoice(query).split(/\s+/).filter(Boolean);
  const matches = products.filter(p => {
    const searchable = normalizeChoice([label(p), categoryOf(p), p.id].filter(Boolean).join(' '));
    return tokens.every(token => searchable.includes(token));
  });
  const hiddenDirectCount = tokens.length
    ? ids.size - matches.filter(product => ids.has(product.id)).length
    : 0;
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
      <input type="search" value={query} aria-label="Buscar produto ou variação" placeholder="Nome, variação ou categoria"
        className="min-h-11 rounded-xl border border-koma-border bg-koma-input px-3" onChange={e=>setQuery(e.target.value)} />
      <div className="min-h-24 overflow-y-auto">
        {!matches.length && <p role="status" className="px-2 py-3 text-koma-secondary">
          {products.length ? 'Nenhum produto encontrado.' : 'Cadastre um produto antes de vincular.'}
        </p>}
        {matches.map(p => {
          const direct = ids.has(p.id);
          const shared = inherited.has(p.id);
          const wasDirect = previous.has(p.id);
          const fixed = !!p.marmitaria_tamanho || (shared && !wasDirect);
          const status = p.marmitaria_tamanho ? 'Configure o tamanho em Produtos'
            : shared && direct ? 'Marcado aqui e também pela categoria ou família'
            : shared ? (wasDirect ? 'Continua pela categoria ou família' : 'Já recebe pela categoria ou família')
            : direct ? 'Marcado aqui' : null;
          const rowLabel = [label(p), categoryOf(p), priceOf(p), p.ativo === false ? 'Pausado' : null, status]
            .filter(Boolean).join(' · ');
          return <label key={p.id} className={`flex min-h-12 items-center gap-3 border-b border-koma-border p-2 ring-inset focus-within:ring-2 ${fixed ? '' : 'cursor-pointer transition-colors hover:bg-koma-raised'}`}>
            <input type="checkbox" className="size-5 shrink-0 accent-[var(--koma-action-bg)]" checked={direct} disabled={busy || fixed}
              aria-label={`Atribuir diretamente a ${rowLabel}`}
              onChange={event => {
                const checked = event.currentTarget.checked;
                setIds(current => {
                  const next = new Set(current);
                  if (checked) next.add(p.id);
                  else next.delete(p.id);
                  return next;
                });
              }} />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                <strong className="min-w-0 break-words text-sm font-semibold">{label(p)}</strong>
                <span aria-hidden="true" className="text-xs font-medium tabular-nums text-koma-secondary">{priceOf(p)}</span>
              </span>
              {(categoryOf(p) || status || p.ativo === false) && (
                <small className="block break-words text-koma-secondary">
                  {[categoryOf(p), p.ativo === false ? 'Pausado' : null, status].filter(Boolean).join(' · ')}
                </small>
              )}
            </span>
          </label>;
        })}
      </div>
      <div aria-live="polite" className="max-h-28 overflow-auto">
        <strong className="text-koma-foreground">Vínculos diretos marcados: {ids.size}</strong>
        {hiddenDirectCount > 0 && (
          <p className="text-xs text-koma-secondary">
            {hiddenDirectCount} {hiddenDirectCount === 1 ? 'vínculo marcado' : 'vínculos marcados'} fora da busca.
          </p>
        )}
        {changes.length === 0 && <p className="text-xs text-koma-secondary">Marque ou desmarque um produto para revisar a mudança.</p>}
        {changes.map(p => <p key={p.id}>{ids.has(p.id) ? 'Adicionar' : 'Remover vínculo direto'} · {label(p)}{!ids.has(p.id) && inherited.has(p.id) ? ' (continua recebendo pela categoria ou família)' : ''}</p>)}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="flex gap-2">
        <button style={{minHeight:44}} disabled={busy} onClick={close} className="min-h-11 rounded-xl border border-koma-border px-3">Cancelar</button>
        <button disabled={busy || !changes.length} onClick={submit} className="min-h-11 flex-1 rounded-xl font-bold disabled:opacity-50"
          style={{minHeight:44,background:'var(--koma-action-bg)',color:'var(--koma-action-text)'}}>{busy?'Salvando…':'Confirmar ('+changes.length+')'}</button>
      </div>
    </div>
  </dialog>;
}
