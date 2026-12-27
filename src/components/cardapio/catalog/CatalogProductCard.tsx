import type { ReactNode } from 'react';
import { Edit3 } from 'lucide-react';
import { clsx } from 'clsx';
import type { Product } from '../../../types';
import { CatalogProductThumbnail } from './CatalogProductThumbnail';

interface CatalogProductCardProps {
  product: Product;
  categoryLabel?: string | null;
  selectionMode: boolean;
  isSelected: boolean;
  onToggleSelect: (productId: string) => void;
  onEdit: (product: Product) => void;
  metaLine?: ReactNode;
  priceControl: ReactNode;
  availabilitySwitch: ReactNode;
  overflowActions: ReactNode;
}

export function CatalogProductCard({
  product,
  categoryLabel,
  selectionMode,
  isSelected,
  onToggleSelect,
  onEdit,
  metaLine,
  priceControl,
  availabilitySwitch,
  overflowActions,
}: CatalogProductCardProps) {
  const isPaused = product.ativo === false;

  return (
    <article
      data-product-id={product.id}
      data-paused={isPaused ? 'true' : undefined}
      className={clsx(
        'koma-catalog-product-card koma-catalog-item koma-catalog-compact-card relative flex min-w-0 flex-col gap-2.5 border border-koma-border',
        !selectionMode && 'koma-catalog-interactive-card',
        isSelected && 'ring-2 ring-[color:var(--koma-focus-ring)]',
      )}
    >
      <div className="koma-catalog-item-head flex min-w-0 items-start gap-3">
        {selectionMode && (
          <input
            type="checkbox"
            checked={isSelected}
            onChange={() => onToggleSelect(product.id)}
            aria-label={`Selecionar ${product.nome}`}
            className="relative z-[2] mt-1 h-5 w-5 shrink-0 rounded border-koma-border accent-[var(--koma-action-bg)]"
          />
        )}
        <CatalogProductThumbnail
          src={product.imagem}
          name={product.nome}
          size="grid"
          paused={isPaused}
        />
        <div className="min-w-0 flex-1 space-y-1">
          <h3
            aria-label={product.nome}
            className="koma-catalog-item-title"
            style={{ fontFamily: 'var(--koma-font-display)' }}
          >
            {selectionMode ? (
              product.nome
            ) : (
              <button
                type="button"
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  onEdit(product);
                }}
                className="koma-catalog-open text-left"
              >
                {product.nome}
              </button>
            )}
          </h3>
          {categoryLabel && (
            <p className="koma-catalog-item-meta truncate">{categoryLabel}</p>
          )}
          {metaLine && <div className="koma-catalog-row__meta">{metaLine}</div>}
        </div>
      </div>

      <div className="koma-catalog-card-footer mt-auto border-t border-koma-border-subtle pt-2.5">
        <div className="koma-catalog-card-price">{priceControl}</div>
        {!selectionMode && (
          <div className="koma-catalog-card-footer__actions">
            {availabilitySwitch}
            <button
              type="button"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                onEdit(product);
              }}
              aria-label={`Editar ${product.nome}`}
              className="koma-catalog-button relative z-[2] inline-flex min-h-11 items-center justify-center gap-1.5 border border-koma-border bg-koma-panel px-2.5 text-xs font-semibold text-koma-foreground hover:border-koma-border-strong hover:bg-koma-raised"
            >
              <Edit3 size={14} aria-hidden="true" />
              <span>Editar</span>
            </button>
            {overflowActions}
          </div>
        )}
      </div>
    </article>
  );
}
