import { BookOpen, CircleCheck, Globe, Layers, RefreshCw, Settings2, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { CardapioMenu } from '../../../types';

interface MenuAction {
  label: string;
  onSelect: () => void;
  kind: 'reuse' | 'publish';
  disabled?: boolean;
  pending?: boolean;
}

interface Props {
  menus: CardapioMenu[];
  selectedId: string | null;
  activeIds: string[];
  productCounts: ReadonlyMap<string, number>;
  actions: MenuAction[];
  onSelect: (menuId: string) => void;
  onApplyActiveMenus: (ids: string[], expectedIds: string[]) => Promise<string | null>;
  publishing: boolean;
}

const actionIcons: Record<MenuAction['kind'], LucideIcon> = {
  reuse: Layers,
  publish: CircleCheck,
};

const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--koma-focus-ring)]';

type PublicationDraft = { original: string[]; ids: string[] };

const sameSelection = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);

export function CatalogMenuSwitcher({
  menus, selectedId, activeIds, productCounts, actions, onSelect, onApplyActiveMenus, publishing,
}: Props) {
  const [draft, setDraft] = useState<PublicationDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const open = draft !== null;
  const panelId = useId();
  const hintId = useId();
  const management = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const openingControl = useRef<HTMLButtonElement | null>(null);
  const items = useRef<HTMLDivElement>(null);
  const savingRef = useRef(false);
  const currentIds = draft?.ids ?? activeIds;
  const changed = draft !== null && !sameSelection(draft.original, draft.ids);
  const stale = draft !== null && (
    !sameSelection(draft.original, activeIds)
    || draft.ids.some((id) => !menus.some((menu) => menu.id === id))
  );

  const resetDraft = () => {
    setDraft({ original: [...activeIds], ids: [...activeIds] });
    setError(null);
  };

  const closeAndFocus = () => {
    setDraft(null);
    openingControl.current?.focus({ preventScroll: true });
  };

  const toggleManager = (control: HTMLButtonElement) => {
    if (savingRef.current || publishing) return;
    if (open) {
      closeAndFocus();
      return;
    }
    openingControl.current = control;
    resetDraft();
  };

  const toggleMenu = (menuId: string) => {
    setError(null);
    setDraft((current) => {
      if (!current) return current;
      const next = current.ids.includes(menuId) ? current.ids.filter((id) => id !== menuId) : [...current.ids, menuId];
      return {
        ...current,
        ids: [...current.original.filter((id) => next.includes(id)), ...next.filter((id) => !current.original.includes(id))],
      };
    });
  };

  const applyDraft = async () => {
    if (!draft || !changed || stale || draft.ids.length === 0 || draft.ids.length > 50 || savingRef.current || publishing) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const message = await onApplyActiveMenus(draft.ids, draft.original);
      if (message) setError(message);
      else closeAndFocus();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  useEffect(() => {
    const scroller = items.current;
    const selected = scroller?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    if (!scroller || !selected) return;
    const visible = scroller.getBoundingClientRect();
    const target = selected.getBoundingClientRect();
    if (target.left < visible.left) scroller.scrollLeft += target.left - visible.left;
    if (target.right > visible.right) scroller.scrollLeft += target.right - visible.right;
  }, [selectedId]);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus({ preventScroll: true });
    const closeOutside = (event: PointerEvent) => {
      if (!savingRef.current && event.target instanceof Node
        && !management.current?.contains(event.target) && !openingControl.current?.contains(event.target)) {
        setDraft(null);
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open || event.key !== 'Escape' || savingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    closeAndFocus();
  };

  return (
    <section
      aria-label="Turnos e publicação do cardápio"
      className="flex min-w-0 max-w-full items-center gap-1.5 rounded-xl border border-koma-border bg-koma-card px-1.5 py-1 sm:w-fit sm:gap-2 sm:px-2"
    >
      <span className="hidden shrink-0 items-center gap-1.5 px-1 text-xs font-semibold text-koma-secondary sm:inline-flex">
        <BookOpen size={15} aria-hidden="true" />
        Cardápio
      </span>
      <div
        ref={items}
        role="group"
        aria-label="Cardápio em edição"
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overscroll-x-contain sm:gap-1.5"
      >
        {menus.map((menu) => {
          const selected = menu.id === selectedId;
          const published = activeIds.includes(menu.id);
          return (
            <button
              key={menu.id}
              type="button"
              onClick={(event) => {
                if (savingRef.current) return;
                if (selected) toggleManager(event.currentTarget);
                else {
                  setDraft(null);
                  onSelect(menu.id);
                }
              }}
              aria-pressed={selected}
              aria-controls={selected ? panelId : undefined}
              aria-expanded={selected ? open : undefined}
              title={`${menu.nome} · ${published ? 'No ar' : 'Não publicado'}`}
              className={`inline-flex min-h-11 min-w-11 max-w-[85%] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-1.5 text-xs sm:gap-1.5 sm:px-2.5 transition-colors ${focusRing} ${
                selected
                  ? 'border-koma-border-strong bg-koma-raised font-bold text-koma-foreground shadow-[inset_0_-2px_0_var(--koma-action-bg)]'
                  : 'border-koma-border bg-koma-panel font-semibold text-koma-secondary hover:bg-koma-raised hover:text-koma-foreground'
              }`}
            >
              <span className="min-w-0 truncate">{menu.nome}</span>
              <span className="shrink-0 text-[11px] font-medium text-koma-secondary tabular-nums">{productCounts.get(menu.id) ?? 0}</span>
              {published ? (
                <span
                  className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold"
                  style={{ color: 'var(--koma-success-text)' }}
                >
                  <Globe size={12} aria-hidden="true" />
                  <span aria-hidden="true">No ar</span><span className="sr-only">Publicado</span>
                </span>
              ) : <span className="sr-only">Não publicado</span>}
            </button>
          );
        })}
        {activeIds.length === 0 && (
          <span className="shrink-0 pr-1 text-[11px] font-medium" style={{ color: 'var(--koma-warning-text)' }}>
            Fora do ar
          </span>
        )}
      </div>
      <div
        ref={management}
        className="relative shrink-0"
        onKeyDown={handleKeyDown}
        onBlur={(event) => {
          if (!savingRef.current && event.relatedTarget instanceof Node
            && !event.currentTarget.contains(event.relatedTarget) && !openingControl.current?.contains(event.relatedTarget)) {
            setDraft(null);
          }
        }}
      >
        <button
          type="button"
          title="Gerenciar cardápio"
          aria-label="Gerenciar cardápio"
          aria-controls={panelId}
          aria-expanded={open}
          className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-koma-border bg-koma-panel px-2 text-xs font-semibold text-koma-foreground hover:bg-koma-raised ${focusRing}`}
          onClick={(event) => toggleManager(event.currentTarget)}
          aria-disabled={publishing}
        >
          <Settings2 size={16} aria-hidden="true" className="hidden sm:block" /><span>Gerenciar</span>
        </button>
        <div
          ref={panel}
          id={panelId}
          role="group"
          aria-label="Ações do cardápio"
          hidden={!open}
          className="absolute right-0 top-full z-40 mt-1 w-72 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-xl border border-koma-border bg-koma-card p-2 shadow-xl"
          style={{ maxHeight: 'min(max(10rem, calc(100dvh - 16rem)), 25rem)' }}
          aria-busy={saving}
        >
          {open && (<>
            <fieldset className="m-0 grid min-w-0 gap-1.5 border-0 p-0" aria-describedby={hintId}>
              <legend className="px-1 pb-1 text-sm font-bold text-koma-foreground">Cardápios no ar</legend>
              <p id={hintId} className="px-1 text-xs leading-4 text-koma-secondary">Marque os que devem ficar no Caixa e no cardápio digital. Só muda ao aplicar.</p>
              {menus.map((menu) => (
                <label
                  key={menu.id}
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-koma-border bg-koma-panel px-2 text-xs font-semibold text-koma-foreground transition-colors hover:bg-koma-raised has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[-2px] has-[:focus-visible]:outline-[var(--koma-focus-ring)]"
                >
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-[var(--koma-action-bg)]"
                    checked={currentIds.includes(menu.id)}
                    disabled={saving || publishing}
                    onChange={() => toggleMenu(menu.id)}
                  />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{menu.nome}</span>
                  {currentIds[0] === menu.id && <span className="shrink-0 text-[11px] font-medium text-koma-secondary">Principal</span>}
                </label>
              ))}
            </fieldset>
            {open && currentIds.length === 0 && (
              <p role="status" className="px-1 pt-1 text-xs" style={{ color: 'var(--koma-warning-text)' }}>
                Mantenha pelo menos um cardápio no ar.
              </p>
            )}
            {open && currentIds.length > 50 && (
              <p role="status" className="px-1 pt-1 text-xs" style={{ color: 'var(--koma-warning-text)' }}>
                Selecione no máximo 50 cardápios.
              </p>
            )}
            {stale && !saving && (
              <div className="px-1 pt-1 text-xs text-koma-secondary">
                <p role={error ? 'alert' : 'status'}>{error || 'A publicação mudou. Atualize a seleção antes de aplicar.'}</p>
                <button type="button" onClick={() => {
                  resetDraft();
                  panel.current?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus({ preventScroll: true });
                }} className={`block min-h-11 underline ${focusRing}`}>Atualizar seleção</button>
              </div>
            )}
            {error && !stale && <p role="alert" className="px-1 pt-1 text-xs" style={{ color: 'var(--koma-danger-text)' }}>{error}</p>}
            <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-1.5 pt-2">
              <button
                type="button"
                disabled={saving}
                onClick={closeAndFocus}
                className={`min-h-11 rounded-lg border border-koma-border bg-koma-panel px-2 text-xs font-semibold text-koma-foreground ${focusRing}`}
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!changed || stale || currentIds.length === 0 || currentIds.length > 50 || saving || publishing}
                onClick={() => void applyDraft()}
                className={`min-h-11 rounded-lg px-2 text-xs font-bold disabled:opacity-50 ${focusRing}`}
                style={{ background: 'var(--koma-action-bg)', color: 'var(--koma-action-text)' }}
              >
                {saving ? 'Aplicando…' : 'Aplicar publicação'}
              </button>
            </div>
            {actions.length > 0 && <div className="mt-2 border-t border-koma-border pt-1">
            {actions.map(({ kind, label, disabled, pending, onSelect: run }) => {
              const Icon = pending ? RefreshCw : actionIcons[kind];
              return (
                <button
                  key={kind}
                  type="button"
                  disabled={disabled || saving || publishing}
                  onClick={() => { closeAndFocus(); run(); }}
                  className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold disabled:opacity-50 ${focusRing} ${
                    kind === 'publish' ? 'text-koma-foreground hover:bg-koma-raised' : 'text-koma-secondary hover:bg-koma-raised hover:text-koma-foreground'
                  }`}
                >
                  <Icon size={15} aria-hidden="true" className={pending ? 'shrink-0 animate-spin' : 'shrink-0'} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
                </button>
              );
            })}
            </div>}
          </>)}
        </div>
      </div>
    </section>
  );
}
