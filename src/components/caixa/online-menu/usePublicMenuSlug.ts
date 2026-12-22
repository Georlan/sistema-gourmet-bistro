import { useEffect, useState } from 'react';
import { AUTH_REQUEST_TIMEOUT_MS } from '../../../utils/authRequest';
import { fetchCardapioDigitalConfig } from './cardapioDigitalConfigClient';

export function usePublicMenuIdentity(apiBaseUrl: string, authorization: string | undefined, restaurantId: number | null, enabled: boolean): { slug: string | null; pending: boolean } {
  const [menuIdentity, setMenuIdentity] = useState<{ apiBaseUrl: string; authorization: string; restaurantId: number; slug: string | null } | null>(null);

  useEffect(() => {
    if (!enabled || !restaurantId || !authorization) return;
    let cancelled = false;
    const setResolvedSlug = (slug: string | null) => {
      if (!cancelled) setMenuIdentity({ apiBaseUrl, authorization, restaurantId, slug });
    };
    // Limita a espera desta tela sem cancelar a leitura compartilhada com outros consumidores.
    const timeout = window.setTimeout(() => setResolvedSlug(null), AUTH_REQUEST_TIMEOUT_MS);
    fetchCardapioDigitalConfig<{ id?: number; slug?: string }>(apiBaseUrl, authorization, { restaurantId })
      .then((config) => {
        const slug = Number(config.id) === restaurantId && typeof config.slug === 'string'
          ? config.slug.trim() || null
          : null;
        setResolvedSlug(slug);
      })
      .catch(() => {
        // Sem confirmação da identidade autenticada, não gerar um link por inferência.
        setResolvedSlug(null);
      })
      .finally(() => window.clearTimeout(timeout));
    return () => { cancelled = true; window.clearTimeout(timeout); };
  }, [apiBaseUrl, authorization, restaurantId, enabled]);

  const resolvedIdentity = enabled && menuIdentity
    && menuIdentity.apiBaseUrl === apiBaseUrl
    && menuIdentity.authorization === authorization
    && menuIdentity.restaurantId === restaurantId
    ? menuIdentity
    : null;
  return {
    slug: resolvedIdentity?.slug ?? null,
    pending: Boolean(enabled && authorization && restaurantId && !resolvedIdentity),
  };
}

export function usePublicMenuSlug(apiBaseUrl: string, authorization: string | undefined, restaurantId: number | null, enabled: boolean): string | null {
  return usePublicMenuIdentity(apiBaseUrl, authorization, restaurantId, enabled).slug;
}
