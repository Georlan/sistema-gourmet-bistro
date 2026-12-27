import { RotateCcw, X } from 'lucide-react';
import type { Product } from '../../../types';

export interface CatalogUndoEntry {
  product: Product;
  previousActive: boolean;
  newActive: boolean;
  key: number;
}

interface CatalogInlineUndoBarProps {
  entry: CatalogUndoEntry | null;
  pending?: boolean;
  onUndo: () => void;
  onDismiss: () => void;
}

export function CatalogInlineUndoBar({ entry, pending = false, onUndo, onDismiss }: CatalogInlineUndoBarProps) {
  if (!entry) return null;

  const statusText = entry.newActive
    ? `${entry.product.nome} ativado`
    : `${entry.product.nome} pausado`;

  return (
    <div
      key={entry.key}
      role="status"
      aria-live="polite"
      data-testid="catalog-inline-undo"
      className="koma-catalog-undo-bar"
    >
      <div className="koma-catalog-undo-bar__content">
        <span
          className="koma-catalog-undo-bar__dot"
          data-active={entry.newActive ? 'true' : 'false'}
          aria-hidden="true"
        />
        <span className="koma-catalog-undo-bar__message">{statusText}</span>
        <button
          type="button"
          disabled={pending}
          onClick={onUndo}
          className="koma-catalog-button koma-catalog-undo-bar__action"
        >
          <RotateCcw size={14} aria-hidden="true" />
          <span>{pending ? 'Desfazendo…' : 'Desfazer'}</span>
        </button>
        <button
          type="button"
          onClick={onDismiss}
          disabled={pending}
          aria-label="Fechar aviso"
          className="koma-catalog-button koma-catalog-undo-bar__dismiss"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div className="koma-catalog-undo-bar__progress" aria-hidden="true" />
    </div>
  );
}
