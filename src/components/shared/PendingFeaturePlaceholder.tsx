import type { ReactNode } from 'react';
import { Clock, Lock } from 'lucide-react';
import type { PanelFeatureEntry, PanelPendingBlock } from '../../config/panelFeatureStatus';

export interface PendingFeaturePlaceholderProps {
  feature: PanelFeatureEntry;
  locked?: boolean;
  lockedReason?: string;
  blocks?: readonly PanelPendingBlock[];
  children?: ReactNode;
}

/**
 * Reusable honest placeholder for pending panel tabs/subtabs.
 * Never renders invented metrics, balances, charts, dates, or active action buttons.
 */
export function PendingFeaturePlaceholder({
  feature,
  locked = false,
  lockedReason = 'Fora do plano atual.',
  blocks,
  children,
}: PendingFeaturePlaceholderProps) {
  const visibleBlocks = blocks ?? feature.plannedBlocks ?? [];

  return (
    <section
      className="min-w-0 max-w-full space-y-4 overflow-x-hidden rounded-xl border border-koma-border bg-koma-panel p-4 text-koma-foreground sm:p-6"
      aria-labelledby={`pending-heading-${feature.id}`}
      data-testid={`pending-feature-${feature.id}`}
      data-feature-status={feature.status}
    >
      <header className="space-y-2 border-b border-koma-border pb-4">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center gap-1.5 rounded-full border border-koma-border-strong bg-koma-raised px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-koma-secondary"
            data-testid={`pending-badge-${feature.id}`}
          >
            <Clock size={12} aria-hidden="true" />
            <span>Pendente</span>
          </span>
          <span className="inline-flex items-center rounded-full border border-koma-border bg-koma-card px-2 py-0.5 text-[11px] font-medium text-koma-muted">
            {feature.tier}
          </span>
          <span className="text-[11px] font-medium text-koma-muted">
            {feature.parent}
          </span>
          {locked && (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-koma-border-strong bg-koma-raised px-2.5 py-0.5 text-[11px] font-semibold text-koma-muted"
              data-testid={`pending-lock-${feature.id}`}
            >
              <Lock size={12} aria-hidden="true" />
              <span>{lockedReason}</span>
            </span>
          )}
        </div>

        <h3
          id={`pending-heading-${feature.id}`}
          className="text-lg font-bold tracking-tight text-koma-foreground sm:text-xl"
        >
          {feature.label}
        </h3>

        <p className="max-w-3xl text-sm leading-relaxed text-koma-secondary">
          {feature.summary}
        </p>

        <p className="max-w-3xl text-xs leading-relaxed text-koma-muted">
          <strong className="font-semibold text-koma-secondary">O que falta:</strong>{' '}
          {feature.missingRequirement}
        </p>
      </header>

      {visibleBlocks.length > 0 && (
        <div
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
          aria-label={`Blocos previstos para ${feature.label}`}
        >
          {visibleBlocks.map((block) => (
            <article
              key={block.id}
              className="flex min-w-0 flex-col justify-between gap-2 rounded-lg border border-dashed border-koma-border-strong bg-koma-card p-3.5"
              data-testid={`pending-block-${feature.id}-${block.id}`}
            >
              <div className="space-y-1">
                <h4 className="break-words text-sm font-semibold text-koma-foreground">
                  {block.label}
                </h4>
                <p className="break-words text-xs leading-relaxed text-koma-muted">
                  {block.description}
                </p>
              </div>
              <span className="inline-flex w-fit items-center rounded border border-koma-border bg-koma-raised px-2 py-0.5 text-[11px] font-medium text-koma-muted">
                Em construção
              </span>
            </article>
          ))}
        </div>
      )}

      {children}
    </section>
  );
}
