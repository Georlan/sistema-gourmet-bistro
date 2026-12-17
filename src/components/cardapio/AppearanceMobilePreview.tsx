import { useEffect, useState } from 'react';
import { mapPublicMenuBrand } from '../../cardapio/mapPublicMenuBrand';
import type { PublicMenuPayload } from '../../cardapio/publicMenuClient';
import MenuV2Experience from '../../cardapio/v2/MenuV2Experience';
import { WS_BASE_URL } from '../../config/api';

const ignore = () => {};
type AppearanceDraft = {
  nome: string; subtitulo: string; sobre_nos: string; endereco: string; google_maps_url: string;
  logo_url: string; banner_url: string; cor_primaria: string; socials: Record<string, unknown>;
};

export default function AppearanceMobilePreview({apiBaseUrl, restaurantId, draft}: {
  apiBaseUrl: string; restaurantId: number; draft: AppearanceDraft;
}) {
  const [payload, setPayload] = useState<PublicMenuPayload | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    let request: AbortController | undefined;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let socket: WebSocket | undefined;
    async function load() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const response = await fetch(`${apiBaseUrl}/api/cardapio-digital/public?restaurante_id=${restaurantId}`, {
          cache: 'no-store', credentials: 'omit', signal: controller.signal,
        });
        if (!response.ok) throw new Error('preview_unavailable');
        const next = await response.json() as PublicMenuPayload;
        if (String(next?.restaurante?.id) !== String(restaurantId) || !Array.isArray(next.categorias) || !Array.isArray(next.produtos)) {
          throw new Error('preview_invalid');
        }
        if (!disposed && !controller.signal.aborted) { setPayload(next); setError(''); }
      } catch {
        if (!disposed && !controller.signal.aborted) setError('Não foi possível atualizar a prévia.');
      }
    }
    const schedule = () => {
      if (document.hidden || disposed) return;
      clearTimeout(refresh);
      refresh = setTimeout(() => void load(), 250);
    };
    const handleMessage = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        if (['catalog_updated', 'config_updated', 'store_status_changed'].includes(data.event || data.type)) schedule();
      } catch { /* An invalid public event must not interrupt the preview. */ }
    };
    const start = setTimeout(() => {
      void load();
      try {
        socket = new WebSocket(`${WS_BASE_URL}/ws/cliente?restaurante_id=${restaurantId}`);
        socket.addEventListener('message', handleMessage);
      } catch { /* The public read and manual retry remain available. */ }
    }, 0);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      disposed = true;
      request?.abort();
      clearTimeout(start);
      clearTimeout(refresh);
      document.removeEventListener('visibilitychange', schedule);
      socket?.removeEventListener('message', handleMessage);
      socket?.close();
    };
  }, [apiBaseUrl, restaurantId, attempt]);
  const current = payload && String(payload.restaurante.id) === String(restaurantId) ? payload : null;
  const brand = current && mapPublicMenuBrand({...current, restaurante: {...current.restaurante, ...draft, nome: draft.nome.trim() || current.restaurante.nome}});
  return (
    <>
      {error && <p className="p-2 text-center text-xs" role="status">{error} <button type="button" className="min-h-11 px-2 underline" onClick={() => setAttempt(n => n + 1)}>Tentar novamente</button></p>}
      {!brand && !error && <p className="p-4 text-center text-sm" role="status">Carregando cardápio…</p>}
      {brand && (
        <div className="relative isolate min-h-0 flex-1 overflow-hidden rounded-[1.25rem] bg-koma-page [transform:translateZ(0)]">
          <div tabIndex={0} aria-label="Amostra visual do cardápio do cliente" className="h-full overflow-y-auto overscroll-contain">
            <div inert>
              <MenuV2Experience appearancePreview activeBrand={brand} searchQuery="" setSearchQuery={ignore}
                selectedCategory="" onSelectCategory={ignore} onSelectProduct={ignore} onFastAdd={ignore}
                onFastRemove={ignore} getProductCartQuantity={() => 0} onCartToggle={ignore} cartCount={0} onStoreInfoClick={ignore}/>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
