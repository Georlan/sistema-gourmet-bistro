import { useState } from 'react';
import { clsx } from 'clsx';
import { getProductInitials } from './catalogProductHelpers';

interface CatalogProductThumbnailProps {
  src?: string | null;
  name: string;
  size: 'list' | 'grid';
  paused?: boolean;
}

export function CatalogProductThumbnail({ src, name, size, paused = false }: CatalogProductThumbnailProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const hasPhoto = Boolean(src && src !== failedSrc);
  const pixelSize = size === 'grid' ? 64 : 56;

  return (
    <div
      data-testid="catalog-product-thumbnail"
      data-photo-fallback={hasPhoto ? undefined : ''}
      className={clsx(
        'koma-catalog-item-thumb',
        size === 'grid' ? 'koma-catalog-item-thumb--grid' : 'koma-catalog-item-thumb--list',
        !hasPhoto && 'koma-catalog-item-thumb--initial',
        paused && 'koma-catalog-item-thumb--paused',
      )}
      aria-hidden="true"
    >
      {hasPhoto ? (
        <img
          src={src ?? undefined}
          alt=""
          width={pixelSize}
          height={pixelSize}
          loading="lazy"
          decoding="async"
          onError={() => setFailedSrc(src ?? null)}
        />
      ) : (
        <span className="koma-catalog-item-thumb__initials">
          {getProductInitials(name)}
        </span>
      )}
    </div>
  );
}
