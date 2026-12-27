import { useRef, type ReactNode } from 'react';
import { Edit3 } from 'lucide-react';
import { clsx } from 'clsx';
import type { Product } from '../../../types';
import { CatalogProductThumbnail } from './CatalogProductThumbnail';
import { CatalogProductDescription } from '../CatalogProductDescription';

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
  quickActions?: ReactNode;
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
  quickActions,
  overflowActions,
}: CatalogProductCardProps) {
  const isPaused = product.ativo === false;
  const editRef = useRef<HTMLButtonElement>(null);

  return (
    <article
      data-product-id={product.id}
      onClick={(event) => {
        if (selectionMode || event.defaultPrevented || !(event.target instanceof Element)) return;
        if (event.target.closest('button, input, select, textarea, a, label, [role="button"], [role="switch"], .koma-catalog-description')) return;
        editRef.current?.focus({ preventScroll: true });
        onEdit(product);
      }}
      data-paused={isPaused ? 'true' : undefined}
      className={clsx(
        'koma-catalog-product-card koma-catalog-item koma-catalog-compact-card relative flex min-w-0 flex-col gap-1.5 border border-koma-border',
        !selectionMode && 'koma-catalog-interactive-card',
        isSelected && 'ring-2 ring-[color:var(--koma-focus-ring)]',
      )}
    >
      <div className="koma-catalog-item-head koma-catalog-card-summary">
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
        <div className="koma-catalog-card-identity min-w-0">
          <h3
            className="koma-catalog-item-title"
            style={{ fontFamily: 'var(--koma-font-display)' }}
          >
            {product.nome}
          </h3>
          <div className="koma-catalog-card-caption">
            {categoryLabel && <p className="koma-catalog-item-meta truncate">{categoryLabel}</p>}
            {!selectionMode && <CatalogProductDescription name={product.nome} description={product.descricao || ''} />}
          </div>
          {metaLine && <div className="koma-catalog-row__meta">{metaLine}</div>}
        </div>
        <div className="koma-catalog-card-price">{priceControl}</div>
      </div>

      <div className="koma-catalog-card-footer mt-auto border-t border-koma-border-subtle">
        {!selectionMode && (
          <div className="koma-catalog-card-footer__actions">
            {availabilitySwitch}
            <button
              type="button"
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                onEdit(product);
              }}
              ref={editRef}
              aria-label={`Editar ${product.nome}`}
              title="Editar produto"
              className="koma-catalog-button koma-product-quick-action relative z-[2] inline-flex items-center justify-center border border-koma-border bg-koma-panel text-koma-foreground hover:border-koma-border-strong hover:bg-koma-raised"
            >
              <Edit3 size={14} aria-hidden="true" />
              <span className="sr-only">Editar</span>
            </button>
            {quickActions}
            {overflowActions}
          </div>
        )}
      </div>
    </article>
  );
}
