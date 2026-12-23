import { Ellipsis } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

interface Props {
  compact: boolean;
  unread: number;
  children: ReactNode;
}

export function CashierHeaderTools({ compact, unread, children }: Props) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!compact || !open) return;
    const layout = window.matchMedia('(max-width: 767px)');
    const closeOnDesktop = () => { if (!layout.matches) setOpen(false); };
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    layout.addEventListener('change', closeOnDesktop);
    document.addEventListener('pointerdown', closeOutside);
    return () => {
      layout.removeEventListener('change', closeOnDesktop);
      document.removeEventListener('pointerdown', closeOutside);
    };
  }, [compact, open]);

  return (
    <div
      ref={root}
      className="cashier-topbar__tools"
      data-compact={compact}
      data-open={compact && open}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }}
    >
      {compact && (
        <button
          type="button"
          ref={trigger}
          aria-label={`Ferramentas do cabeçalho${unread > 0 ? `, ${unread} mensagens não lidas` : ''}`}
          aria-controls={id}
          aria-expanded={open}
          title="Ferramentas do cabeçalho"
          className="cashier-topbar__tools-trigger"
          onClick={() => setOpen((value) => !value)}
        >
          <Ellipsis size={19} aria-hidden="true" />
          {unread > 0 && <span className="cashier-topbar__tools-unread" aria-hidden="true" />}
        </button>
      )}
      <div id={id} className="cashier-topbar__toolset">
        {children}
      </div>
    </div>
  );
}
