import type { ReactNode } from 'react';
import { Edit3 } from 'lucide-react';
import { clsx } from 'clsx';
import type { Product } from '../../../types';
import { CatalogProductThumbnail } from './CatalogProductThumbnail';

interface CatalogProductRowProps {
  product: Product;
  selectionMode: boolean;
  isSelected: boolean;
  onToggleSelect: (productId: string) => void;
  onEdit: (product: Product) => void;
  metaLine?: ReactNode;
  priceControl: ReactNode;
  availabilitySwitch: ReactNode;
  overflowActions: ReactNode;
}

export function CatalogProductRow({
  product,
  selectionMode,
  isSelected,
  onToggleSelect,
  onEdit,
  metaLine,
  priceControl,
  availabilitySwitch,
  overflowActions,
}: CatalogProductRowProps) {
  const isPaused = product.ativo === false;

  return (
    <article
      data-product-id={product.id}
      data-paused={isPaused ? 'true' : undefined}
      className={clsx(
        'koma-catalog-row relative flex min-w-0 flex-col gap-2.5 md:flex-row md:items-center md:justify-between',
        !selectionMode && 'koma-catalog-interactive-row',
        isSelected && 'koma-catalog-row--selected',
      )}
    >
      <div className="koma-catalog-row__identity flex min-w-0 flex-1 items-center gap-3">
        {selectionMode && (
          <input
            type="checkbox"
            checked={isSelected}
            onChange={() => onToggleSelect(product.id)}
            aria-label={`Selecionar ${product.nome}`}
            className="relative z-[2] h-5 w-5 shrink-0 rounded border-koma-border accent-[var(--koma-action-bg)]"
          />
        )}
        <CatalogProductThumbnail
          src={product.imagem}
          name={product.nome}
          size="list"
          paused={isPaused}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <h3
            className="koma-catalog-row__title"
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
          {metaLine && <div className="koma-catalog-row__meta">{metaLine}</div>}
        </div>
      </div>

      <div className="koma-catalog-list-controls flex flex-wrap items-center justify-between gap-2 md:justify-end">
        <div className="koma-catalog-card-price shrink-0">{priceControl}</div>
        {!selectionMode && (
          <div className="koma-catalog-row__actions flex items-center gap-1.5">
            {availabilitySwitch}
            <button
              type="button"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                onEdit(product);
              }}
              aria-label={`Editar ${product.nome}`}
              className="koma-catalog-button koma-catalog-list-edit-control relative z-[2] inline-flex min-h-11 items-center justify-center gap-1.5 border border-koma-border bg-koma-panel px-3 text-xs font-semibold text-koma-foreground hover:border-koma-border-strong hover:bg-koma-raised"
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
