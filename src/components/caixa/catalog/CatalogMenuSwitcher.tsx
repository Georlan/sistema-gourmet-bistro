import { BookOpen, CircleCheck, Globe, Layers, RefreshCw, Settings2, type LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { CardapioMenu } from '../../../types';

interface MenuAction {
  label: string;
  onSelect: () => void;
  kind: 'reuse' | 'toggle' | 'publish';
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
}

const actionIcons: Record<MenuAction['kind'], LucideIcon> = {
  reuse: Layers,
  toggle: Globe,
  publish: CircleCheck,
};

const focusRing =
  'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--koma-focus-ring)]';

export function CatalogMenuSwitcher({ menus, selectedId, activeIds, productCounts, actions, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const management = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<HTMLDivElement>(null);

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
    panel.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !management.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  const closeAndFocus = () => {
    trigger.current?.focus();
    setOpen(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open || event.key !== 'Escape') return;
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
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto overscroll-x-contain"
      >
        {menus.map((menu) => {
          const selected = menu.id === selectedId;
          const published = activeIds.includes(menu.id);
          return (
            <button
              key={menu.id}
              type="button"
              onClick={() => { setOpen(false); onSelect(menu.id); }}
              aria-pressed={selected}
              title={`${menu.nome} · ${published ? 'No ar' : 'Não publicado'}`}
              className={`inline-flex min-h-11 max-w-[85%] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-xs transition-colors ${focusRing} ${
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
      {actions.length > 0 && (
        <div
          ref={management}
          className="relative shrink-0"
          onKeyDown={handleKeyDown}
          onBlur={(event) => {
            if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
          }}
        >
          <button
            ref={trigger}
            type="button"
            title="Gerenciar cardápio"
            aria-label="Gerenciar cardápio"
            aria-controls={panelId}
            aria-expanded={open}
            className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border border-koma-border bg-koma-panel px-2 text-xs font-semibold text-koma-foreground hover:bg-koma-raised ${focusRing}`}
            onClick={() => setOpen((visible) => !visible)}
          >
            <Settings2 size={16} aria-hidden="true" /><span className="hidden md:inline">Gerenciar</span>
          </button>
          <div
            ref={panel}
            id={panelId}
            role="group"
            aria-label="Ações do cardápio"
            hidden={!open}
            className="absolute right-0 top-full z-40 mt-1 w-64 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-koma-border bg-koma-card p-1.5 shadow-xl"
            style={{ maxHeight: 'min(60vh, 20rem)' }}
          >
            {actions.map(({ kind, label, disabled, pending, onSelect: run }) => {
              const Icon = pending ? RefreshCw : actionIcons[kind];
              return (
                <button
                  key={kind}
                  type="button"
                  disabled={disabled}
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
          </div>
        </div>
      )}
    </section>
  );
}
