import React, { useEffect, useState } from 'react';
import type { PublicMenuPayload } from '../../cardapio/publicMenuClient';
import { MenuV2Experience, mapPublicMenuBrand } from '../../cardapio/CardapioPage';
import { CARDAPIO_DIGITAL_CONFIG_UPDATED_EVENT } from '../caixa/online-menu/cardapioDigitalConfigClient';
import styles from './CardapioAppearance.module.css';

const ignore = () => {};

export type AppearancePreviewDraft = {
  nome: string;
  subtitulo: string;
  sobre_nos: string;
  endereco: string;
  google_maps_url: string;
  status_override: string;
  logo_url: string;
  banner_url: string;
  cor_primaria: string;
  socials: Record<string, unknown>;
};

export default function AppearanceMobilePreview({
  apiBaseUrl,
  restaurantId,
  draft,
  fallback,
}: {
  apiBaseUrl: string;
  restaurantId: number;
  draft: AppearancePreviewDraft;
  fallback?: React.ReactNode;
}) {
  const [payload, setPayload] = useState<PublicMenuPayload | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let disposed = false;
    let request: AbortController | undefined;
    let refresh: ReturnType<typeof setTimeout> | undefined;

    async function load() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const response = await fetch(
          `${apiBaseUrl}/api/cardapio-digital/public?restaurante_id=${restaurantId}`,
          {
            cache: 'no-store',
            credentials: 'omit',
            signal: controller.signal,
          },
        );
        if (!response.ok) throw new Error('preview_unavailable');
        const next = (await response.json()) as PublicMenuPayload;
        if (
          String(next?.restaurante?.id) !== String(restaurantId)
          || !Array.isArray(next.categorias)
          || !Array.isArray(next.produtos)
        ) {
          throw new Error('preview_invalid');
        }
        if (!disposed && !controller.signal.aborted) {
          setPayload(next);
          setError('');
        }
      } catch {
        if (!disposed && !controller.signal.aborted) {
          setError('Não foi possível carregar o cardápio completo na prévia.');
        }
      }
    }

    // Reaproveita o canal realtime existente do Caixa (sem abrir segundo WebSocket).
    const schedule = () => {
      if (document.hidden || disposed) return;
      clearTimeout(refresh);
      refresh = setTimeout(() => void load(), 250);
    };

    const start = setTimeout(() => {
      void load();
    }, 0);

    window.addEventListener('koma_catalog_updated', schedule);
    window.addEventListener(CARDAPIO_DIGITAL_CONFIG_UPDATED_EVENT, schedule);
    document.addEventListener('visibilitychange', schedule);

    return () => {
      disposed = true;
      request?.abort();
      clearTimeout(start);
      clearTimeout(refresh);
      window.removeEventListener('koma_catalog_updated', schedule);
      window.removeEventListener(CARDAPIO_DIGITAL_CONFIG_UPDATED_EVENT, schedule);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [apiBaseUrl, restaurantId, attempt]);

  const current = payload && String(payload.restaurante.id) === String(restaurantId) ? payload : null;
  const brand = current
    ? mapPublicMenuBrand({
        ...current,
        restaurante: {
          ...current.restaurante,
          ...draft,
          nome: draft.nome.trim() || current.restaurante.nome,
        },
      })
    : null;

  return (
    <div className={styles.livePreviewWrap}>
      {error && (
        <div className={styles.livePreviewError} role="status">
          <span>{error}</span>
          <button
            type="button"
            className={styles.livePreviewRetry}
            onClick={() => setAttempt((n) => n + 1)}
          >
            Tentar novamente
          </button>
        </div>
      )}
      {!brand && !error && (
        <p className={styles.livePreviewStatus} role="status">
          Carregando cardápio…
        </p>
      )}
      {!brand && error && fallback}
      {brand && (
        <>
          {draft.banner_url && (
            <p className={styles.livePreviewBannerNote}>
              O recorte da capa varia conforme a tela.
            </p>
          )}
          <div className={styles.livePreviewScreen}>
            <div
              tabIndex={0}
              aria-label="Amostra visual do cardápio do cliente"
              className={styles.livePreviewScroll}
            >
              <div inert>
                <MenuV2Experience
                  appearancePreview
                  activeBrand={brand}
                  searchQuery=""
                  setSearchQuery={ignore}
                  selectedCategory=""
                  onSelectCategory={ignore}
                  onSelectProduct={ignore}
                  onFastAdd={ignore}
                  onFastRemove={ignore}
                  getProductCartQuantity={() => 0}
                  onCartToggle={ignore}
                  cartCount={0}
                  onStoreInfoClick={ignore}
                />
              </div>
            </div>
          </div>
          <p className={styles.livePreviewCaption}>
            Prévia ao vivo · salve para publicar alterações
          </p>
        </>
      )}
    </div>
  );
}
