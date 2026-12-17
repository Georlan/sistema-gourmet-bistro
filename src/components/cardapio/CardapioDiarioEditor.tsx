import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, RotateCcw, Search, Plus } from 'lucide-react';
import clsx from 'clsx';
import type { GrupoModificador } from './ComplementosTab';

type Props = {
  grupos: GrupoModificador[];
  menuContext?: {selected?: string; published: string[]};
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onSaved: () => Promise<void>;
  onReload: () => Promise<void>;
  onNewGroup: () => void;
  onEditGroup: (group: GrupoModificador) => void;
  onAssignGroup: (group: GrupoModificador) => void;
  onDirtyChange: (dirty: boolean) => void;
};
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');

/** Availability draft; never recreates options or edits composition/prices. */
export function CardapioDiarioEditor({ menuContext, grupos, apiBaseUrl, authHeaders, onSaved, onReload, onEditGroup, onAssignGroup, onNewGroup, onDirtyChange }: Props) {
  const original = useMemo(() => new Map(grupos.flatMap(g => g.opcoes.filter(o => o.id).map(o => [o.id!, o.ativo !== false] as const))), [grupos]);
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState('');
  const [selectedGroup, setSelectedGroup] = useState('');
  const [filter, setFilter] = useState('todos');
  const [review, setReview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const active = (id: string) => draft[id] ?? original.get(id) ?? false;
  const changes = grupos.flatMap(group =>
    group.opcoes
      .filter(option => option.id && !option.opcao_origem_id && draft[option.id] != null && draft[option.id] !== original.get(option.id))
      .map(option => ({ id: option.id!, nome: option.nome, grupo: group.nome, ativo: draft[option.id!], ativo_anterior: original.get(option.id!)! })),
  );
  useEffect(() => { onDirtyChange(changes.length > 0); }, [changes.length, onDirtyChange]);

  const groups = [...grupos].sort((a, b) => Number(Boolean(a.grupo_origem_id)) - Number(Boolean(b.grupo_origem_id)) || a.nome.localeCompare(b.nome, 'pt-BR'));
  const visible = groups.filter(group => !selectedGroup || selectedGroup === group.id).map(group => ({
    ...group,
    opcoes: group.opcoes.filter(o =>
      (normalize(o.nome).includes(normalize(search)) || normalize(group.nome).includes(normalize(search)))
      // Preserve list membership while the operator toggles options: filtering by the
      // live draft would remove a row under the pointer and make rapid taps toggle
      // the next unrelated option in its place.
      && (filter === 'todos' || (o.id && original.get(o.opcao_origem_id || o.id) === (filter === 'disponiveis'))),
    ).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { sensitivity: 'base' })),
  })).filter(g => g.opcoes.length > 0);

  const summaryStats = useMemo(() => {
    let editableTotal = 0;
    let editableActive = 0;
    let savedActive = 0;
    for (const group of grupos) {
      const automatic = Boolean(group.grupo_origem_id) && group.opcoes.every(option => Boolean(option.opcao_origem_id));
      if (automatic) {
        continue;
      }

      for (const option of group.opcoes) {
        if (!option.id || option.opcao_origem_id) continue;
        editableTotal += 1;
        if (original.get(option.id)) savedActive += 1;
        if ((draft[option.id] ?? original.get(option.id) ?? false)) editableActive += 1;
      }
    }
    return { editableTotal, editableActive, savedActive };
  }, [draft, grupos, original]);

  const setGroupAvailability = (group: GrupoModificador, targetActive: boolean) => {
    if (saving || review) return;
    setSaved(false);
    setDraft(current => {
      const next = { ...current };
      for (const option of group.opcoes) {
        if (!option.id || option.opcao_origem_id) continue;
        next[option.id] = targetActive;
      }
      return next;
    });
  };

  const save = async () => {
    if (saving || !changes.length) return;
    setSaving(true); setError(''); setSaved(false);
    try {
      const response = await fetch(`${apiBaseUrl}/cardapio/modificadores/cardapio-diario`, {
        method: 'PATCH',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ opcoes: changes.map(({ id, ativo, ativo_anterior }) => ({ id, ativo, ativo_anterior })) }),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) throw new Error(typeof json?.detail === 'string' ? json.detail : 'Não foi possível salvar o cardápio do dia.');
      setDraft({}); setReview(false); setSaved(true);
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível confirmar o salvamento. Atualize para conferir o estado atual.');
    } finally {
      setSaving(false);
    }
  };
  const discard = () => { setDraft({}); setReview(false); setError(''); setSaved(false); };
  const activatingCount = changes.filter(c => c.ativo).length;
  const pausingCount = changes.length - activatingCount;

  return (
    <section aria-label="Cardápio do dia" className="space-y-2 min-w-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-koma-secondary">
        <h2 className="font-bold text-sm text-koma-foreground">O que vamos servir?</h2>
        {menuContext && <span>No ar: <strong>{menuContext.published.join(', ') || 'Nenhum'}</strong></span>}
        <span><strong>{summaryStats.savedActive}/{summaryStats.editableTotal}</strong> disponíveis</span>
        <span role="status" className="tabular-nums">{changes.length} pendentes · {summaryStats.editableActive} na seleção</span>
        <details className="relative">
          <summary className="cursor-pointer font-semibold">Como funciona</summary>
          <p className="absolute right-0 sm:right-auto sm:left-0 z-20 mt-2 w-56 rounded-xl border border-koma-border bg-koma-panel p-3 shadow-xl">Salvar altera agora todos os produtos vinculados. {menuContext?.selected && `Editando em Produtos: ${menuContext.selected}. `}Para outro dia, prepare um cardápio em Produtos. Publicação manual.</p>
        </details>
      </div>
      <div className="flex flex-wrap items-center gap-2 min-w-0">
        <nav aria-label="Filtrar por grupo" className="flex min-w-0 flex-1 gap-1 overflow-x-auto pb-1">
          {[{id:'',nome:'Todos',opcoes:grupos.flatMap(g=>g.opcoes)},...groups].map(g=>
            <button key={g.id} type="button" aria-pressed={selectedGroup===g.id}
              onClick={()=>setSelectedGroup(g.id)}
              className={clsx('min-h-11 shrink-0 rounded-xl border px-3 text-sm font-bold',selectedGroup===g.id?'border-transparent':'border-koma-border bg-koma-card text-koma-foreground')}
              style={selectedGroup===g.id?{background:'var(--kc-chrome-selected, var(--koma-action-bg))',color:'var(--kc-chrome-on-selected, var(--koma-action-text))'}:undefined}>
              {g.nome} <span className="text-xs opacity-80">{g.opcoes.length}</span>
            </button>)}
        </nav>
        <button type="button" disabled={saving || changes.length>0} onClick={onNewGroup} className="koma-btn-primary min-h-11 rounded-xl px-3 text-sm font-bold inline-flex items-center gap-2 disabled:opacity-40"><Plus size={16}/> Novo Grupo</button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-h-11 min-w-32 flex-1 items-center gap-2 rounded-xl border border-koma-border bg-koma-input px-3">
          <Search size={16} className="shrink-0 text-koma-muted" aria-hidden="true" />
          <input aria-label="Buscar opção do cardápio diário" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Buscar complemento" className="w-full bg-transparent text-sm text-koma-foreground outline-none" />
        </label>
        <select aria-label="Filtrar opções do dia" value={filter} onChange={e=>setFilter(e.target.value)} className="min-h-11 rounded-xl border border-koma-border bg-koma-panel px-2 text-sm text-koma-foreground">
          <option value="todos">Todas as opções</option>
          <option value="disponiveis">Disponíveis</option>
          <option value="pausadas">Pausadas</option>
        </select>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border p-4 text-sm"
          style={{ background: 'var(--koma-danger-bg)', borderColor: 'var(--koma-danger-border)', color: 'var(--koma-danger-text)' }}
        >
          {error}
          <button type="button" disabled={saving} onClick={async () => { discard(); await onReload(); }} className="ml-3 font-semibold underline">
            Descartar seleção e atualizar
          </button>
        </div>
      )}

      {saved && (
        <p
          role="status"
          className="rounded-xl border p-4 text-sm font-semibold"
          style={{ background: 'var(--koma-success-bg)', borderColor: 'var(--koma-success-border)', color: 'var(--koma-success-text)' }}
        >
          Cardápio do dia salvo. Adicionais vinculados acompanham a origem.
        </p>
      )}

      {review && (
        <section
          aria-label="Revisão do cardápio diário"
          className="rounded-2xl border bg-koma-panel p-5"
          style={{ borderColor: 'var(--koma-accent-border)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-bold text-koma-foreground" style={{ fontFamily: 'var(--koma-font-display)' }}>
              Conferir antes de salvar
            </h3>
            <span className="text-xs font-semibold text-koma-muted tabular-nums">
              {activatingCount > 0 ? `Disponibilizando ${activatingCount}` : ''}
              {activatingCount > 0 && pausingCount > 0 ? ' · ' : ''}
              {pausingCount > 0 ? `Pausando ${pausingCount}` : ''}
            </span>
          </div>
          <p className="mt-1 text-xs text-koma-muted">
            Somente as opções abaixo mudam. Adicionais vinculados acompanham a origem.
          </p>
          <ul className="my-4 divide-y divide-koma-border">
            {changes.map(c => (
              <li key={c.id} className="flex flex-wrap justify-between gap-2 py-3 text-sm">
                <span className="text-koma-foreground">
                  {c.nome}
                  <small className="ml-2 text-koma-muted">{c.grupo}</small>
                </span>
                <strong style={{ color: c.ativo ? 'var(--koma-success-text)' : 'var(--koma-warning-text)' }}>
                  {c.ativo ? 'Disponibilizar' : 'Pausar'}
                </strong>
              </li>
            ))}
          </ul>
          <button type="button" disabled={saving} onClick={() => setReview(false)} className="min-h-10 text-sm font-bold text-koma-muted underline">
            Voltar à seleção
          </button>
        </section>
      )}

      <div className={clsx('flex items-center justify-end gap-2 bg-koma-panel', changes.length > 0 && 'sticky top-0 z-10')}>
        <div className="flex w-full justify-end gap-2 sm:w-auto">
          <button
            type="button"
            disabled={saving || !changes.length}
            onClick={discard}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-card px-2 sm:px-3.5 text-xs font-bold text-koma-secondary transition hover:bg-koma-raised disabled:opacity-40"
          >
            <RotateCcw size={14} aria-hidden="true" />
            Desfazer seleção
          </button>
          <button
            type="button"
            disabled={saving || !changes.length}
            onClick={() => review ? void save() : setReview(true)}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl px-2 sm:px-4 text-xs sm:text-sm font-bold transition disabled:opacity-40"
            style={{ background: 'var(--koma-action-bg)', color: 'var(--koma-action-text)' }}
          >
            {saving ? 'Salvando…' : review ? 'Salvar cardápio do dia' : 'Revisar alterações'}
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] gap-2">
        {visible.map(group => {
          const fullGroup = groups.find(g => g.id === group.id)!;
          const automatic = Boolean(fullGroup.grupo_origem_id) && fullGroup.opcoes.every(option => Boolean(option.opcao_origem_id));
          const editableOptions = group.opcoes.filter(o => o.id && !o.opcao_origem_id);
          const availableCount = group.opcoes.filter(o => o.id && active(o.opcao_origem_id || o.id)).length;
          const pendingInGroup = editableOptions.filter(o => o.id && draft[o.id] != null && draft[o.id] !== original.get(o.id)).length;
          const allActive = editableOptions.length > 0 && editableOptions.every(o => o.id && active(o.id));
          const allPaused = editableOptions.length > 0 && editableOptions.every(o => o.id && !active(o.id));

          return (
            <section key={group.id} aria-label={`Opções de ${group.nome}`} className="contents">
              <div className={clsx("col-span-full flex flex-wrap items-center justify-between gap-2 py-1", !selectedGroup && "hidden")}>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-bold text-koma-foreground" style={{ fontFamily: 'var(--koma-font-display)' }}>
                    {group.nome}
                  </h3>
                  <span className="text-xs text-koma-muted tabular-nums">
                    {availableCount} de {group.opcoes.length} disponíveis
                  </span>
                  {pendingInGroup > 0 && (
                    <span
                      className="rounded-full border px-2 py-0.5 text-[11px] font-semibold tabular-nums"
                      style={{
                        background: 'var(--koma-warning-bg)',
                        borderColor: 'var(--koma-warning-border)',
                        color: 'var(--koma-warning-text)',
                      }}
                    >
                      {pendingInGroup} {pendingInGroup === 1 ? 'alteração' : 'alterações'}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!automatic && editableOptions.length > 1 && (
                    <>
                      <button
                        type="button"
                        disabled={saving || review || allActive}
                        onClick={() => setGroupAvailability(group, true)}
                        aria-label={`Disponibilizar todas de ${group.nome}`}
                        className="min-h-10 rounded-lg border border-koma-border bg-koma-card px-2.5 text-xs font-semibold text-koma-secondary transition hover:bg-koma-raised hover:text-koma-foreground disabled:opacity-40"
                      >
                        Marcar visíveis
                      </button>
                      <button
                        type="button"
                        disabled={saving || review || allPaused}
                        onClick={() => setGroupAvailability(group, false)}
                        aria-label={`Pausar todas de ${group.nome}`}
                        className="min-h-10 rounded-lg border border-koma-border bg-koma-card px-2.5 text-xs font-semibold text-koma-secondary transition hover:bg-koma-raised hover:text-koma-foreground disabled:opacity-40"
                      >
                        Pausar visíveis
                      </button>
                    </>
                  )}
                  {(
                    <button
                      type="button"
                      disabled={saving || changes.length > 0}
                      onClick={() => onEditGroup(fullGroup)}
                      className="min-h-10 rounded-lg border border-koma-border bg-koma-card px-3 text-xs font-semibold text-koma-foreground transition hover:bg-koma-raised disabled:opacity-40"
                    >
                      {automatic ? 'Editar preços e regras' : 'Cadastrar / editar'}
                    </button>
                  )}
                  <button type="button" disabled={saving || changes.length > 0}
                    onClick={() => onAssignGroup(fullGroup)}
                    className="min-h-10 rounded-lg border border-koma-border bg-koma-card px-3 text-xs font-semibold text-koma-foreground disabled:opacity-40">
                    Atribuir a produtos
                  </button>
                  {automatic && (
                    <span className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-1 text-xs font-semibold text-koma-muted">
                      Sincronizado
                    </span>
                  )}
                </div>
              </div>

              {group.grupo_origem_id && (
                <p className={clsx("col-span-full text-xs text-koma-muted",!selectedGroup && "hidden")}>
                  Disponibilidade automática: acompanha {grupos.find(g => g.id === group.grupo_origem_id)?.nome || 'a origem'}. Altere as opções no grupo de origem.
                </p>
              )}

              <div className="contents">
                {group.opcoes.map(option => {
                  const id = option.id || '';
                  const checked = active(option.opcao_origem_id || id);
                  const changed = !option.opcao_origem_id && draft[id] != null && draft[id] !== original.get(id);
                  if (option.opcao_origem_id) {
                    return (
                      <article
                        key={id || option.nome}
                        aria-label={`${option.nome} — ${group.nome}`}
                        className="flex min-h-[76px] items-center gap-2 rounded-xl border border-koma-border bg-koma-card p-2.5"
                      >
                        <span
                          aria-hidden="true"
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ background: checked ? 'var(--koma-action-bg)' : 'var(--koma-text-subtle)' }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-koma-foreground">{option.nome}</span>
                          <span className="block text-xs text-koma-secondary">{group.nome}</span>
                          <span className="mt-0.5 block text-xs text-koma-muted tabular-nums">
                            {checked ? 'Disponível' : 'Pausado'} · <span>Automático</span>
                            {option.preco_adicional > 0 ? ` · + ${Number(option.preco_adicional).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` : ''}
                          </span>
                        </span>
                      </article>
                    );
                  }
                  return (
                    <label
                      key={id || option.nome}
                      title={changed ? 'Alteração pendente' : undefined}
                      className={clsx(
                        'flex min-h-[76px] cursor-pointer items-center gap-2 rounded-xl border p-2.5 transition-colors focus-within:ring-2 focus-within:ring-[var(--koma-focus-ring)]',
                        checked ? 'border-emerald-500/40 bg-emerald-500/10' : 'border-koma-border bg-koma-card',
                      )}
                    >
                      <input
                        type="checkbox"
                        aria-label={`${option.nome} — ${group.nome}`}
                        checked={checked}
                        disabled={saving || review || !id}
                        onChange={e => { const checked=e.currentTarget.checked; setDraft(d => ({ ...d, [id]: checked })); setSaved(false); }}
                        className="h-4 w-4 shrink-0 accent-emerald-600"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold text-koma-foreground">{option.nome}</span>
                        <span className="block text-xs text-koma-secondary">{group.nome}</span>
                          <span className="mt-0.5 block text-xs text-koma-muted tabular-nums">
                          {checked ? 'Disponível' : 'Pausado'}
                          {changed ? ' · pendente' : ''}
                          {option.preco_adicional > 0 ? ` · + ${Number(option.preco_adicional).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` : ''}
                        </span>
                      </span>
                      <Check size={16} aria-hidden="true" className={clsx('hidden shrink-0 sm:block', !checked && 'invisible')} style={{ color: 'var(--koma-accent-text)' }} />
                    </label>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      {!visible.length && (
        <p className="rounded-xl border border-koma-border bg-koma-panel p-6 text-center text-sm text-koma-muted">
          Nenhuma opção nesta busca. Cadastre grupos e opções na aba Cadastros.
        </p>
      )}

    </section>
  );
}
