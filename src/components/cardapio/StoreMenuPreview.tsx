import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import MenuV2Experience from '../../cardapio/v2/MenuV2Experience';
import { mapPublicMenuBrand } from '../../cardapio/mapPublicMenuBrand';
import { fetchPublicMenu, type PublicMenuPayload } from '../../cardapio/publicMenuClient';
import type { StoreAppearanceConfig } from './storeAppearanceConfig';

const noop = () => {};
export default function StoreMenuPreview({ config, apiBaseUrl }: {
  config: StoreAppearanceConfig;
  apiBaseUrl: string;
}) {
  const [mode, setMode] = useState<'light' | 'dark'>('light');
  const [frame, setFrame] = useState<HTMLBodyElement | null>(null);
  const [payload, setPayload] = useState<PublicMenuPayload | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setPayload(undefined);
    if (config.id) {
      fetchPublicMenu({ apiBaseUrl, identifier: String(config.id), force: attempt > 0 })
        .then(data => { if (live) setPayload(data); })
        .catch(() => { if (live) setPayload(null); });
    } else setPayload(null);
    return () => { live = false; };
  }, [config.id, apiBaseUrl, attempt]);
  const brand = useMemo(() => {
    if (!payload || Number(payload.restaurante.id) !== config.id) return null;
    const { nome, logo_url, banner_url, cor_primaria, cor_fundo, tema_cardapio } = config;
    return mapPublicMenuBrand({ ...payload, restaurante: {
      ...payload.restaurante, nome, logo_url, banner_url, cor_primaria, cor_fundo, tema_cardapio,
    } });
  }, [config, payload]);
  return (
    <section className="mx-auto w-full max-w-[390px]" aria-label="Prévia do cardápio no celular">
      <div className="flex items-center justify-between gap-2">
        <strong className="text-sm">Prévia no celular</strong>
        <button type="button" className="min-h-11 text-sm underline" onClick={() => setMode(mode === 'dark' ? 'light' : 'dark')}>
          Ver modo {mode === 'dark' ? 'claro' : 'escuro'}
        </button>
      </div>
      <div className="relative h-[720px] w-full overflow-hidden rounded-2xl ring-1 ring-koma-border">
        {!brand && (
          <div className="flex h-full items-center justify-center p-4 text-center text-sm text-koma-muted">
            {payload === undefined ? (
              <p role="status">Carregando prévia…</p>
            ) : (
              <button type="button" className="min-h-11 underline" onClick={() => setAttempt(n => n + 1)}>
                Prévia indisponível. Tentar novamente
              </button>
            )}
          </div>
        )}
        <iframe
          title="Prévia visual da loja"
          className={`h-full w-full border-0 ${brand ? 'block' : 'hidden'}`}
          height={720}
          srcDoc={'<!doctype html><html lang="pt-BR"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>'}
          onLoad={event => {
            const doc = event.currentTarget.contentDocument;
            if (!doc) return;
            // A real browsing context keeps media queries and fixed controls local.
            document.querySelectorAll('style,link[rel="stylesheet"]').forEach(node => doc.head.append(node.cloneNode(true)));
            doc.body.style.margin = '0';
            doc.body.inert = true;
            setFrame(doc.body as HTMLBodyElement);
          }}
        />
      </div>
      {frame && brand && createPortal(<MenuV2Experience
        activeBrand={brand} previewMode={mode} searchQuery="" selectedCategory=""
        setSearchQuery={noop} onSelectCategory={noop} onSelectProduct={noop}
        onFastAdd={noop} onFastRemove={noop} getProductCartQuantity={() => 0}
        onCartToggle={noop} cartCount={0} onStoreInfoClick={noop}
      />, frame)}
    </section>
  );
}
