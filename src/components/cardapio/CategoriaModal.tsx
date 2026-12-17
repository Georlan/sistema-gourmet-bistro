import React, { useEffect, useId, useRef, useState } from 'react';
import clsx from 'clsx';
import { X, Printer, Utensils, Wine, Ban, Check, Loader2 } from 'lucide-react';

export interface CategoryData {
  id: string;
  nome: string;
  destino_impressao: 'COZINHA' | 'BAR' | 'NENHUM' | string;
  ordem_exibicao?: number | null;
}

interface CategoriaModalProps {
  isOpen: boolean;
  onClose: () => void;
  categoryToEdit?: CategoryData | null;
  suggestedName?: string;
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onSuccess: (category: CategoryData) => Promise<void>;
  showToast?: (message: string, type?: 'success' | 'error') => void;
}

export function CategoriaModal({
  isOpen,
  onClose,
  categoryToEdit,
  suggestedName = '',
  apiBaseUrl,
  authHeaders,
  onSuccess,
  showToast
}: CategoriaModalProps) {
  const isEditing = Boolean(categoryToEdit);
  const [nome, setNome] = useState('');
  const [id, setId] = useState('');
  const [destino, setDestino] = useState<'COZINHA' | 'BAR' | 'NENHUM'>('COZINHA');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const modalId = useId();
  const nameInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    nameInputRef.current?.focus();
    return () => {
      if (previous?.isConnected) requestAnimationFrame(() => {
        if (previous.isConnected) previous.focus();
      });
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) {
      setErrorMsg('');
      if (categoryToEdit) {
        setNome(categoryToEdit.nome || '');
        setId(categoryToEdit.id || '');
        const dest = (categoryToEdit.destino_impressao || 'COZINHA').toUpperCase();
        setDestino(dest === 'BAR' ? 'BAR' : dest === 'NENHUM' ? 'NENHUM' : 'COZINHA');
      } else {
        setNome(suggestedName);
        setId(suggestedName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''));
        setDestino('COZINHA');
      }
    }
  }, [isOpen, categoryToEdit, suggestedName]);

  // Auto-generate ID slug from Name when creating
  const handleNomeChange = (val: string) => {
    setNome(val);
    if (!isEditing) {
      const generatedId = val
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
      setId(generatedId);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nome.trim()) {
      setErrorMsg('Digite um nome para a categoria.');
      return;
    }

    const generatedId = id.trim() || nome.trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || `cat_${Date.now()}`;

    const categoryId = isEditing ? categoryToEdit!.id : generatedId;
    if (!categoryId) {
      setErrorMsg('Informe o nome da categoria.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg('');

    try {
      if (isEditing) {
        // PUT update
        const res = await fetch(`${apiBaseUrl}/produtos/categorias/${categoryId}`, {
          method: 'PUT',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            nome: nome.trim(),
            destino_impressao: destino
          })
        });

        if (res.ok) {
          if (showToast) showToast('Categoria atualizada.', 'success');
          await onSuccess({ id: categoryId, nome: nome.trim(), destino_impressao: destino });
          onClose();
        } else {
          const errData = await res.json().catch(() => ({}));
          setErrorMsg(errData.detail || 'Falha ao atualizar categoria.');
        }
      } else {
        // POST create
        const res = await fetch(`${apiBaseUrl}/produtos/categorias`, {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            id: categoryId,
            nome: nome.trim(),
            destino_impressao: destino
          })
        });

        if (res.ok) {
          if (showToast) showToast('Categoria criada.', 'success');
          await onSuccess({ id: categoryId, nome: nome.trim(), destino_impressao: destino });
          onClose();
        } else {
          const errData = await res.json().catch(() => ({}));
          setErrorMsg(errData.detail || 'Falha ao criar categoria.');
        }
      }
    } catch (err) {
      console.error(err);
      setErrorMsg('Erro de conexão com o servidor.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-fade-in">
      <div role="dialog" aria-modal="true" aria-labelledby={`${modalId}-title`}
        className="relative flex max-h-[calc(100dvh-2rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-koma-border bg-koma-dialog text-left shadow-2xl"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !isSubmitting) {
            event.stopPropagation();
            onClose();
          }
          if (event.key !== 'Tab') return;
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'));
          const first = controls[0];
          const last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}>
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-koma-border bg-koma-raised px-4 py-2 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
              <Printer size={18} />
            </div>
            <div>
              <h3 id={`${modalId}-title`} className="text-base font-bold leading-tight text-koma-foreground">
                {isEditing ? 'Editar categoria' : 'Nova categoria'}
              </h3>
              <p className="text-[10px] text-koma-subtle">
                Agrupe produtos parecidos.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            disabled={isSubmitting}
            className="grid size-11 shrink-0 place-items-center p-1.5 text-koma-subtle hover:text-koma-foreground rounded-xl bg-koma-card hover:bg-koma-raised transition-colors cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-col">
          <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-3 sm:px-6">
          {errorMsg && (
            <div role="alert" id={`${modalId}-error`} className="rounded-xl border border-[var(--koma-danger-border)] bg-[var(--koma-danger-bg)] px-3 py-2 text-xs font-medium text-[var(--koma-danger-text)]">
              {errorMsg}
            </div>
          )}

          {/* Nome Input */}
          <div className="space-y-1.5">
            <label htmlFor={`${modalId}-name`} className="text-[11px] font-bold text-koma-secondary uppercase tracking-wider block">
              Nome da categoria
            </label>
            <input
              type="text"
              id={`${modalId}-name`}
              ref={nameInputRef}
              value={nome}
              onChange={(e) => handleNomeChange(e.target.value)}
              placeholder="Ex.: Bebidas ou sobremesas"
              className="w-full bg-koma-input border border-koma-border rounded-xl px-3.5 py-2.5 text-xs text-koma-foreground placeholder:text-gray-500 focus:outline-none focus:border-[#10b981] transition-colors font-medium"
              required
            />
          </div>



          <fieldset className="min-w-0 space-y-2">
            <legend className="text-xs font-bold text-koma-secondary">Onde imprimir os pedidos?</legend>
            <div className="grid gap-1.5 sm:grid-cols-3">
              {([
                ['COZINHA', 'Imprimir na cozinha', Utensils],
                ['BAR', 'Imprimir no bar', Wine],
                ['NENHUM', 'Não imprimir', Ban],
              ] as const).map(([value, label, Icon]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={destino === value}
                  onClick={() => setDestino(value)}
                  style={{ minHeight: 44 }}
                  className={clsx(
                    'flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]',
                    destino === value
                      ? 'border-[var(--koma-success-border)] bg-[var(--koma-success-bg)] text-[var(--koma-success-text)]'
                      : 'border-koma-border bg-koma-card text-koma-foreground hover:bg-koma-raised',
                  )}
                >
                  <Icon aria-hidden="true" size={15} className="shrink-0" />
                  <span className="flex-1">{label}</span>
                  {destino === value && <Check aria-hidden="true" size={14} className="shrink-0" />}
                </button>
              ))}
            </div>
            <p className="text-xs text-koma-secondary">Vale para todos os produtos dessa categoria.</p>
          </fieldset>
          </div>

          {/* Action Buttons */}
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-koma-border px-4 py-2 sm:px-6">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              style={{ minHeight: 44 }}
              className="px-4 py-2 bg-koma-raised hover:bg-koma-card text-koma-secondary rounded-xl text-xs font-bold transition-all cursor-pointer border border-koma-border"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              style={{ minHeight: 44, background: 'var(--koma-action-bg)', color: 'var(--koma-action-text)' }}
              className="flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-[filter] hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)] disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>Salvando...</span>
                </>
              ) : (
                <span>{isEditing ? 'Salvar alterações' : 'Criar categoria'}</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface DeleteCategoryModalProps {
  isOpen: boolean;
  categoryName: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}

export function DeleteCategoryModal({
  isOpen,
  categoryName,
  onClose,
  onConfirm
}: DeleteCategoryModalProps) {
  const [isDeleting, setIsDeleting] = useState(false);

  if (!isOpen) return null;

  const handleConfirm = async () => {
    setIsDeleting(true);
    try {
      await onConfirm();
    } finally {
      setIsDeleting(false);
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fade-in">
      <div className="relative w-full max-w-md bg-koma-dialog border border-red-900/40 rounded-3xl shadow-2xl p-6 text-left space-y-4 font-sans">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-2xl bg-red-950/60 border border-red-900/60 text-red-400">
            <Ban size={22} />
          </div>
          <div>
            <h3 className="font-serif text-base font-bold text-koma-foreground">Excluir Categoria</h3>
            <p className="text-[10px] text-koma-subtle">Confirmação de exclusão permanente</p>
          </div>
        </div>

        <p className="text-xs text-koma-secondary leading-relaxed">
          Tem certeza que deseja excluir a categoria <strong className="text-koma-foreground font-bold">"{categoryName}"</strong>?
        </p>

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isDeleting}
            className="px-4 py-2 bg-koma-raised hover:bg-koma-card text-koma-secondary rounded-xl text-xs font-bold transition-all cursor-pointer border border-koma-border"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={isDeleting}
            className="flex items-center gap-1.5 px-4 py-2 bg-red-600 hover:bg-red-500 text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-lg disabled:opacity-50"
          >
            {isDeleting ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                <span>Excluindo...</span>
              </>
            ) : (
              <span>Sim, Excluir</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
