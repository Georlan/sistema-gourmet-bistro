import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CalendarDays, Check, RotateCcw, Search } from 'lucide-react';
import clsx from 'clsx';
import type { GrupoModificador } from './ComplementosTab';

type Props = {
  grupos: GrupoModificador[];
  menuContext?: {selected?: string; published: string[]};
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onSaved: () => Promise<void>;
  onReload: () => Promise<void>;
  onEditGroup: (group: GrupoModificador) => void;
  onDirtyChange: (dirty: boolean) => void;
};
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');

/** Availability draft; never recreates options or edits composition/prices. */
export function CardapioDiarioEditor({ menuContext, grupos, apiBaseUrl, authHeaders, onSaved, onReload, onEditGroup, onDirtyChange }: Props) {
  const original = useMemo(() => new Map(grupos.flatMap(g => g.opcoes.filter(o => o.id).map(o => [o.id!, o.ativo !== false] as const))), [grupos]);
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState('');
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
  const visible = groups.map(group => ({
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
    <section aria-label="Cardápio do dia" className="space-y-5">
      <div className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2" style={{ color: 'var(--koma-accent-text)' }}>
              <CalendarDays size={20} aria-hidden="true" />
              <h2 className="text-lg font-bold text-koma-foreground" style={{ fontFamily: 'var(--koma-font-display)' }}>
                O que vamos servir?
              </h2>
            </div>
            <p className="mt-2 text-sm text-koma-muted">
              Você edita a disponibilidade dos complementos. Salvar altera agora todos os produtos vinculados.
            </p>
            <p className="mt-1 text-xs text-koma-muted">
              {menuContext && <span className="block font-semibold text-koma-foreground">Em Produtos · {menuContext.selected || 'Sem seleção'} | No ar · {menuContext.published.join(', ') || 'Nenhum'}</span>}
              Para outro dia, prepare um cardápio fora do ar em Produtos. Publicação manual. Complementos compartilhados valem em todos.
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
            <div className="rounded-xl border border-koma-border bg-koma-card px-3 py-2">
              <span className="block text-[11px] text-koma-muted">Na seleção</span>
              <strong className="text-sm font-bold text-koma-foreground">
                {summaryStats.editableActive}/{summaryStats.editableTotal}
              </strong>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-card px-3 py-2">
              <span className="block text-[11px] text-koma-muted">Salvas</span>
              <strong className="text-sm font-bold text-koma-foreground">
                {summaryStats.savedActive}/{summaryStats.editableTotal}
              </strong>
            </div>
            <div className="rounded-xl border border-koma-border bg-koma-card px-3 py-2">
              <span className="block text-[11px] text-koma-muted">Pendentes</span>
              <strong
                className="text-sm font-bold"
                style={{ color: changes.length > 0 ? 'var(--koma-warning-text)' : 'var(--koma-text-primary)' }}
              >
                {changes.length}
              </strong>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <label className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border border-koma-border bg-koma-panel px-3">
          <Search size={16} className="shrink-0 text-koma-muted" aria-hidden="true" />
          <input
            aria-label="Buscar opção do cardápio diário"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Buscar arroz, frango, salada…"
            className="w-full bg-transparent py-2.5 text-sm text-koma-foreground outline-none"
          />
        </label>
        <select
          aria-label="Filtrar opções do dia"
          value={filter}
          onChange={e => setFilter(e.target.value)}
          className="min-h-11 rounded-xl border border-koma-border bg-koma-panel px-3 text-sm text-koma-foreground"
        >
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

      <div className="space-y-3">
        {visible.map(group => {
          const automatic = Boolean(group.grupo_origem_id) && group.opcoes.every(option => Boolean(option.opcao_origem_id));
          const editableOptions = group.opcoes.filter(o => o.id && !o.opcao_origem_id);
          const availableCount = group.opcoes.filter(o => o.id && active(o.opcao_origem_id || o.id)).length;
          const pendingInGroup = editableOptions.filter(o => o.id && draft[o.id] != null && draft[o.id] !== original.get(o.id)).length;
          const allActive = editableOptions.length > 0 && editableOptions.every(o => o.id && active(o.id));
          const allPaused = editableOptions.length > 0 && editableOptions.every(o => o.id && !active(o.id));

          return (
            <section key={group.id} aria-label={`Opções de ${group.nome}`} className="rounded-2xl border border-koma-border bg-koma-panel p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-bold text-koma-foreground" style={{ fontFamily: 'var(--koma-font-display)' }}>
                    {group.nome}
                  </h3>
                  <span className="text-xs text-koma-muted tabular-nums">
                    {automatic
                      ? `${availableCount} de ${group.opcoes.length} disponíveis`
                      : `${availableCount} de ${group.opcoes.length} disponíveis`}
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
                        Marcar todas
                      </button>
                      <button
                        type="button"
                        disabled={saving || review || allPaused}
                        onClick={() => setGroupAvailability(group, false)}
                        aria-label={`Pausar todas de ${group.nome}`}
                        className="min-h-10 rounded-lg border border-koma-border bg-koma-card px-2.5 text-xs font-semibold text-koma-secondary transition hover:bg-koma-raised hover:text-koma-foreground disabled:opacity-40"
                      >
                        Pausar todas
                      </button>
                    </>
                  )}
                  {!automatic && (
                    <button
                      type="button"
                      disabled={saving || changes.length > 0}
                      onClick={() => onEditGroup(group)}
                      className="min-h-10 rounded-lg border border-koma-border bg-koma-card px-3 text-xs font-semibold text-koma-foreground transition hover:bg-koma-raised disabled:opacity-40"
                    >
                      Cadastrar / editar
                    </button>
                  )}
                  {automatic && (
                    <span className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-1 text-xs font-semibold text-koma-muted">
                      Automático
                    </span>
                  )}
                </div>
              </div>

              {group.grupo_origem_id && (
                <p className="mb-3 text-xs text-koma-muted">
                  Disponibilidade automática: acompanha {grupos.find(g => g.id === group.grupo_origem_id)?.nome || 'a origem'}. Altere as opções no grupo de origem.
                </p>
              )}

              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                {group.opcoes.map(option => {
                  const id = option.id || '';
                  const checked = active(option.opcao_origem_id || id);
                  const changed = !option.opcao_origem_id && draft[id] != null && draft[id] !== original.get(id);
                  if (option.opcao_origem_id) {
                    return (
                      <article
                        key={id || option.nome}
                        aria-label={`${option.nome} — ${group.nome}`}
                        className="flex min-h-11 items-center gap-3 rounded-xl border border-koma-border bg-koma-raised/30 px-3 py-2.5"
                      >
                        <span
                          aria-hidden="true"
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ background: checked ? 'var(--koma-action-bg)' : 'var(--koma-text-subtle)' }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-koma-foreground">{option.nome}</span>
                          <span className="mt-0.5 block text-xs text-koma-muted tabular-nums">
                            {checked ? 'Disponível' : 'Pausado'}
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
                        'flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 transition-colors',
                        checked ? 'border-emerald-500/40 bg-emerald-500/10' : 'border-koma-border bg-koma-raised/30',
                      )}
                    >
                      <input
                        type="checkbox"
                        aria-label={`${option.nome} — ${group.nome}`}
                        checked={checked}
                        disabled={saving || review || !id}
                        onChange={e => { setDraft(d => ({ ...d, [id]: e.target.checked })); setSaved(false); }}
                        className="h-4 w-4 shrink-0 accent-emerald-600"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold text-koma-foreground">{option.nome}</span>
                        <span className="mt-0.5 block text-xs text-koma-muted tabular-nums">
                          {checked ? 'Disponível' : 'Pausado'}
                          {changed ? ' · pendente' : ''}
                          {option.preco_adicional > 0 ? ` · + ${Number(option.preco_adicional).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` : ''}
                        </span>
                      </span>
                      <Check size={16} aria-hidden="true" className={clsx('shrink-0', !checked && 'invisible')} style={{ color: 'var(--koma-accent-text)' }} />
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

      <div className={clsx('flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-koma-border bg-koma-panel p-4', changes.length > 0 && 'sticky bottom-20 z-10 shadow-lg md:bottom-4')}>
        <span className="text-sm font-medium text-koma-foreground tabular-nums">
          {changes.length ? `${changes.length} ${changes.length === 1 ? 'alteração' : 'alterações'} para revisar` : 'Nenhuma alteração pendente'}
        </span>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={saving || !changes.length}
            onClick={discard}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-card px-3.5 text-xs font-bold text-koma-secondary transition hover:bg-koma-raised disabled:opacity-40"
          >
            <RotateCcw size={14} aria-hidden="true" />
            Desfazer seleção
          </button>
          <button
            type="button"
            disabled={saving || !changes.length}
            onClick={() => review ? void save() : setReview(true)}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl px-4 text-sm font-bold transition disabled:opacity-40"
            style={{ background: 'var(--koma-action-bg)', color: 'var(--koma-action-text)' }}
          >
            {saving ? 'Salvando…' : review ? 'Salvar cardápio do dia' : 'Revisar alterações'}
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
