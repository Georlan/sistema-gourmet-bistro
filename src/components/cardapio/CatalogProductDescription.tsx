import { Info } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

type Reveal = 'hover' | 'focus' | 'pinned';

export function CatalogProductDescription({ name, description }: { name: string; description: string }) {
  const descriptionId = useId();
  const [reveal, setReveal] = useState<Reveal | null>(null);

  useEffect(() => {
    if (reveal !== 'hover') return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setReveal(null);
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [reveal]);

  if (!description.trim()) return null;

  return (
    <div
      className="koma-catalog-description"
      data-open={reveal !== null}
      onPointerLeave={() => setReveal((current) => current === 'hover' ? null : current)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setReveal(null);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || reveal === null) return;
        event.stopPropagation();
        setReveal(null);
        event.currentTarget.querySelector('button')?.focus();
      }}
    >
      <button
        type="button"
        className="koma-catalog-description__trigger"
        aria-label={`Descrição de ${name}`}
        aria-expanded={reveal !== null}
        aria-controls={descriptionId}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse') setReveal((current) => current ?? 'hover');
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) setReveal((current) => current ?? 'focus');
        }}
        onClick={() => setReveal((current) => current === 'pinned' ? null : 'pinned')}
      >
        <Info size={13} aria-hidden="true" /> Descrição
      </button>
      <div className="koma-catalog-description__text" id={descriptionId} hidden={reveal === null}>
        <p>{description}</p>
      </div>
    </div>
  );
}
