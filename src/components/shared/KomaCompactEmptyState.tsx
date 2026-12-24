import type { ReactNode } from 'react';

/** Dense empty state for operational panels; absence of data is not loading. */
export function KomaCompactEmptyState({ icon, title, titleAs: Title = 'p', description, action, className = '' }: {
  icon?: ReactNode; title: string; titleAs?: 'h2' | 'h4' | 'p'; description?: string; action?: ReactNode; className?: string;
}) {
  return <div className={`koma-workspace-empty flex w-full flex-col items-center justify-center gap-1.5 text-center ${className}`}>
    {icon && <div aria-hidden="true" className="flex size-10 items-center justify-center text-koma-muted">{icon}</div>}
    <Title className="text-sm font-semibold leading-snug text-koma-foreground">{title}</Title>
    {description && <p className="max-w-sm text-xs leading-relaxed text-koma-muted">{description}</p>}
    {action}
  </div>;
}
