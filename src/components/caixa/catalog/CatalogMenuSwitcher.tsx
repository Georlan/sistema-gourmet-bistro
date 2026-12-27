import { Check, ChevronDown, CircleCheck, Layers, RefreshCw, X, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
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
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draft, setDraft] = useState<PublicationDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const open = draft !== null;
  const panelId = useId();
  const pickerId = useId();
  const titleId = useId();
  const hintId = useId();
  const management = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const openingControl = useRef<HTMLButtonElement | null>(null);
  const picker = useRef<HTMLDivElement>(null);
  const savingRef = useRef(false);
  const selectedMenu = menus.find((menu) => menu.id === selectedId);
  const activeMenuNames = activeIds
    .map((id) => menus.find((menu) => menu.id === id)?.nome)
    .filter((nome): nome is string => Boolean(nome));
  const publicationLabel = activeIds.length
    ? `${activeIds.length} ${activeIds.length === 1 ? 'cardápio no ar' : 'cardápios no ar'}`
    : 'Fora do ar';
  const publicationTitle = activeMenuNames.length
    ? `No ar: ${activeMenuNames.join(', ')} — gerenciar publicação`
    : 'Gerenciar publicação';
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

  const closePanels = () => {
    setPickerOpen(false);
    setDraft(null);
  };

  const closeAndFocus = () => {
    panel.current?.close();
    closePanels();
    openingControl.current?.focus({ preventScroll: true });
  };

  const toggleManager = (control: HTMLButtonElement) => {
    if (savingRef.current || publishing) return;
    if (open) {
      closeAndFocus();
      return;
    }
    openingControl.current = control;
    setPickerOpen(false);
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
    if (!pickerOpen) return;
    const selected = picker.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
      ?? picker.current?.querySelector<HTMLButtonElement>('button');
    selected?.focus({ preventScroll: true });
    if (selected && picker.current && selected.offsetTop + selected.offsetHeight > picker.current.clientHeight) {
      picker.current.scrollTop = selected.offsetTop - 32;
    }
  }, [pickerOpen]);

  useLayoutEffect(() => {
    const dialog = panel.current;
    if (!dialog || !open) return;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus({ preventScroll: true });
    return () => { if (dialog.open) dialog.close(); };
  }, [open]);

  useEffect(() => {
    if (!pickerOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!savingRef.current && event.target instanceof Node && !management.current?.contains(event.target)) {
        setDraft(null);
        setPickerOpen(false);
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [pickerOpen]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if ((!open && !pickerOpen) || event.key !== 'Escape' || savingRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    closeAndFocus();
  };

  return (
    <section
      aria-label="Turnos e publicação do cardápio"
      ref={management}
      className="koma-catalog-menu-header"
      onKeyDown={handleKeyDown}
      onBlur={(event) => {
        if (pickerOpen && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setPickerOpen(false);
      }}
    >
      <button
        type="button"
        aria-label={`Cardápio em edição: ${selectedMenu?.nome ?? 'Escolher'}`}
        aria-controls={pickerId}
        aria-expanded={pickerOpen}
        aria-disabled={saving || publishing}
        title={selectedMenu ? `Ver outros cardápios — editando ${selectedMenu.nome}` : 'Escolher cardápio para editar'}
        className="koma-catalog-menu-header__trigger koma-catalog-menu-header__edit"
        onClick={(event) => {
          if (savingRef.current || publishing) return;
          if (pickerOpen) return closeAndFocus();
          openingControl.current = event.currentTarget;
          setDraft(null);
          setPickerOpen(true);
        }}
      >
        <span className="grid min-w-0 text-left">
          <span className="text-[0.625rem] font-medium leading-none text-koma-secondary" aria-hidden="true">{menus.length > 1 ? 'Trocar cardápio' : 'Editando'}</span>
          <span className="truncate leading-tight">{selectedMenu?.nome ?? 'Escolher'}</span>
        </span>
        <ChevronDown size={14} aria-hidden="true" className="shrink-0" />
      </button>
      <button
        type="button"
        aria-label={`Gerenciar cardápio: ${publicationLabel}`}
        title={publicationTitle}
        aria-controls={panelId}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-disabled={saving || publishing}
        className="koma-catalog-menu-header__trigger koma-catalog-menu-header__live"
        data-published={activeIds.length > 0}
        onClick={(event) => toggleManager(event.currentTarget)}
      >
        <span>{publicationLabel}</span>
        <ChevronDown size={13} aria-hidden="true" className="shrink-0" />
      </button>
      <div
        ref={picker}
        id={pickerId}
        role="group"
        aria-label="Cardápio em edição"
        hidden={!pickerOpen}
        className="koma-catalog-menu-header__picker"
      >
        {pickerOpen && (<>
          <p className="px-2 pb-1 text-xs font-semibold text-koma-secondary">Escolher cardápio para editar</p>
          {menus.map((menu) => {
            const count = productCounts.get(menu.id) ?? 0;
            const selected = menu.id === selectedId;
            const published = activeIds.includes(menu.id);
            return (
              <button
                key={menu.id}
                type="button"
                aria-pressed={selected}
                aria-label={`${menu.nome}, ${count} ${count === 1 ? 'produto' : 'produtos'}, ${published ? 'Publicado' : 'Não publicado'}`}
                className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-koma-raised ${focusRing} ${selected ? 'bg-koma-raised' : ''}`}
                onClick={() => {
                  if (!selected) onSelect(menu.id);
                  closeAndFocus();
                }}
              >
                <span className="grid min-w-0 flex-1">
                  <span className="text-sm font-semibold text-koma-foreground [overflow-wrap:anywhere]">{menu.nome}</span>
                  <span className="text-[11px] text-koma-secondary">{count} {count === 1 ? 'produto' : 'produtos'}</span>
                </span>
                {published && <span className="whitespace-nowrap text-[11px] font-semibold" style={{ color: 'var(--koma-success-text)' }}>No ar</span>}
                <Check size={15} aria-hidden="true" className={`shrink-0 text-koma-foreground ${selected ? '' : 'invisible'}`} />
              </button>
            );
          })}
        </>)}
      </div>
      <dialog
        ref={panel}
        id={panelId}
        aria-labelledby={titleId}
        aria-describedby={hintId}
        className="koma-catalog-menu-header__dialog"
        onCancel={(event) => {
          event.preventDefault();
          if (!savingRef.current) closeAndFocus();
        }}
        onClick={(event) => {
          if (event.target === event.currentTarget && !savingRef.current) closeAndFocus();
        }}
      >
        {open && (
          <div role="group" aria-label="Ações do cardápio" className="koma-catalog-menu-header__dialog-body" aria-busy={saving}>
            <div className="mb-1 flex items-center justify-between gap-2">
              <h3 id={titleId} className="text-lg font-bold text-koma-foreground">Cardápios no ar</h3>
              <button type="button" disabled={saving} aria-label="Fechar publicação" onClick={closeAndFocus}
                className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-koma-secondary hover:bg-koma-raised ${focusRing}`}>
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <p id={hintId} className="mb-3 text-sm leading-5 text-koma-secondary">Marque os cardápios que aparecem no Caixa e no cardápio digital. Só muda ao aplicar.</p>
            <fieldset className="koma-catalog-menu-header__publish-list m-0 grid min-w-0 gap-1.5 border-0 p-0" aria-describedby={hintId}>
              <legend className="sr-only">Selecionar cardápios no ar</legend>
              {menus.map((menu) => (
                <label
                  key={menu.id}
                  className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-koma-border bg-koma-panel px-3 py-1 text-sm font-semibold text-koma-foreground transition-colors hover:bg-koma-raised has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-[-2px] has-[:focus-visible]:outline-[var(--koma-focus-ring)]"
                >
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{menu.nome}</span>
                  {currentIds[0] === menu.id && <span className="shrink-0 text-xs font-medium text-koma-secondary">Principal</span>}
                  <input
                    type="checkbox"
                    className="koma-catalog-menu-header__switch"
                    checked={currentIds.includes(menu.id)}
                    disabled={saving || publishing}
                    onChange={() => toggleMenu(menu.id)}
                  />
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
          </div>
        )}
      </dialog>
    </section>
  );
}
