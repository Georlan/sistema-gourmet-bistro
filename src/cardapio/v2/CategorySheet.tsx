import React, { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { containModalFocus } from "../../utils/modalFocus";
import "./categorySheet.css";

export default function CategorySheet({ onClose, visibleCategory, groupedCategories, handleSelectCat }: {
  onClose: () => void;
  visibleCategory: string;
  groupedCategories: { category: string; items: readonly unknown[] }[];
  handleSelectCat: (category: string) => void;
}) {
  const categorySheetRef = useRef<HTMLDivElement>(null);
  const categoryCloseRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const dialog = categorySheetRef.current;
    if (dialog) return containModalFocus(dialog, onClose, categoryCloseRef.current ?? dialog);
  }, [onClose]);
  return (
    <div className="km-root contents">
      <div
        ref={categorySheetRef}
        tabIndex={-1}
        className="km-sheet-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Selecionar categoria"
        onClick={() => onClose()}
      >
        <div className="km-sheet" onClick={(e) => e.stopPropagation()}>
          <div className="km-sheet__head">
            <h2 className="km-sheet__title">Categorias do cardápio</h2>
            <button
              type="button"
              className="km-icon-btn"
              onClick={() => onClose()}
              ref={categoryCloseRef}
              aria-label="Fechar categorias"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="km-sheet__list">
            <button
              type="button"
              className={`km-sheet__item ${visibleCategory === "" ? "is-active" : ""}`}
              onClick={() => {
                onClose();
                handleSelectCat("");
              }}
            >
              <span>Destaques e Promoções</span>
              <span className="km-sheet__count">Topo</span>
            </button>
            {groupedCategories.map(({ category, items }) => (
              <button
                key={`sheet-${category}`}
                type="button"
                className={`km-sheet__item ${visibleCategory === category ? "is-active" : ""}`}
                onClick={() => {
                  onClose();
                  handleSelectCat(category);
                }}
              >
                <span>{category}</span>
                <span className="km-sheet__count">
                  {items.length} {items.length === 1 ? "opção" : "opções"}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
