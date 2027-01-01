import React, { useEffect, useRef, useState } from 'react';
import { UploadCloud, AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';

interface LinkedProduct {
  id: string;
  external_path_key: string;
  item_kind: string;
  local_id: string;
  external_name?: string | null;
}

interface LocalProduct {
  id: string;
  nome: string;
  preco?: number;
  grouped_options?: Array<{ nome: string; options: Array<{ id: string; nome: string; preco: number; ativo: boolean }> }>;
}

interface PublishPreviewResponse {
  action: string;
  catalog_id: string;
  environment: string;
  preview_id: string;
  noop: boolean;
  summary: Record<string, unknown>;
  conflicts: Array<{ reason: string; name?: string }>;
  requires_explicit_confirmation: boolean;
  execution_blocked?: boolean;
  execution_block_reason?: string;
}

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  merchantId: string;
  links: LinkedProduct[];
  localProducts: LocalProduct[];
  onPublished: () => Promise<void>;
}

type PublishMode = 'update_price' | 'update_status' | 'upsert_item' | 'create_simple_item' | 'create_grouped_item' | 'update_option_price' | 'update_option_status';

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export default function IfoodCatalogPublish({
  apiBaseUrl,
  authHeaders,
  merchantId,
  links,
  localProducts,
  onPublished,
}: Props) {
  const productLinks = links.filter(l => l.item_kind === 'product');
  const optionLinks = links.filter(l => l.item_kind === 'option' && l.external_path_key.split('/').length === 2);
  const [mode, setMode] = useState<PublishMode>('update_price');
  const [selectedOptionPath, setSelectedOptionPath] = useState(optionLinks[0]?.external_path_key || '');
  const isOptionMode = mode === 'update_option_price' || mode === 'update_option_status';
  const [selectedExternalItem, setSelectedExternalItem] = useState(productLinks[0]?.external_path_key || '');
  const [selectedLocalProduct, setSelectedLocalProduct] = useState(localProducts[0]?.id || '');
  const [externalCategoryId, setExternalCategoryId] = useState('');
  const [categoryName, setCategoryName] = useState('');
  const [photoData, setPhotoData] = useState('');
  const photoRevision = useRef(0);
  const isGroupedCreate = mode === 'create_grouped_item';
  const isPhotoCreate = mode === 'create_simple_item' || isGroupedCreate;
  const isProductMode = mode === 'upsert_item' || isPhotoCreate;
  const isDraftMode = isPhotoCreate || isOptionMode;
  const [optionPhotos, setOptionPhotos] = useState<Record<string,string>>({});
  const optionPhotoRevision = useRef(0);
  const optionReadVersions = useRef<Record<string,number>>({});
  const groups = localProducts.find(p => p.id === selectedLocalProduct)?.grouped_options || [];
  const group = groups.length === 1 && groups[0].options.length === 2 ? groups[0] : null;
  const groupedReady = !!group && group.options.every(o => !!optionPhotos[o.id])
    && photoData.length + Object.values(optionPhotos).reduce((sum, value) => sum + value.length,0) <= 10000000;

  const [context, setContext] = useState<'DEFAULT' | 'WHITELABEL' | 'INDOOR'>('DEFAULT');
  const [priceInput, setPriceInput] = useState('');
  const [statusInput, setStatusInput] = useState<'AVAILABLE' | 'UNAVAILABLE'>('AVAILABLE');

  const [preview, setPreview] = useState<PublishPreviewResponse | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [conflictNotice, setConflictNotice] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [resultMsg, setResultMsg] = useState('');

  const warningRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!uncertain) return;
    warningRef.current?.focus({ preventScroll: true });
    warningRef.current?.scrollIntoView({ block: 'center' });
  }, [uncertain]);

  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (!selectedExternalItem && productLinks[0]) {
      setSelectedExternalItem(productLinks[0].external_path_key);
    }
  }, [productLinks, selectedExternalItem]);

  useEffect(() => {
    if (!selectedLocalProduct && localProducts[0]) {
      setSelectedLocalProduct(localProducts[0].id);
    }
  }, [localProducts, selectedLocalProduct]);

  function buildPayload(): Record<string, unknown> {
    if (isOptionMode) {
      const [external_item_id, external_option_id] = selectedOptionPath.split('/');
      return { external_item_id, external_option_id, context: 'DEFAULT',
        ...(mode === 'update_option_price' ? { price: priceInput.replace(',', '.').trim() } : { status: statusInput }) };
    }
    if (mode === 'update_price') {
      return {
        external_item_id: selectedExternalItem,
        context,
        price: priceInput.replace(',', '.').trim(),
      };
    }
    if (mode === 'update_status') {
      return {
        external_item_id: selectedExternalItem,
        context,
        status: statusInput,
      };
    }
    if (isPhotoCreate) {
      return {
        local_product_id: selectedLocalProduct,
        category_name: categoryName.trim(),
        image_data: photoData,
        ...(isGroupedCreate ? { option_photos: Object.fromEntries((group?.options || []).map(o => [o.id, optionPhotos[o.id]])) } : {}),
        ...(priceInput.trim() ? { price: priceInput.replace(',', '.').trim() } : {}),
      };
    }
    return {
      local_product_id: selectedLocalProduct,
      external_category_id: externalCategoryId.trim(),
      context,
      ...(priceInput.trim() ? { price: priceInput.replace(',', '.').trim() } : {}),
      status: statusInput,
      include_option_groups: true,
    };
  }

  async function requestPreview() {
    if (busy || uncertain || abortRef.current) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    setError('');
    setConflictNotice('');
    setResultMsg('');
    setConfirmed(false);
    try {
      const response = await fetch(
        apiBaseUrl + '/api/integracoes/canais/ifood/catalogo/publicacao/previa',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          cache: 'no-store',
          body: JSON.stringify({
            merchant_id: merchantId,
            action: mode,
            payload: buildPayload(),
          }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        setError(
          response.status === 403
            ? 'Publicação bloqueada: apenas unidades de teste autorizadas podem publicar.'
            : response.status === 404 || response.status === 409
              ? (typeof body.detail === 'string' ? body.detail : 'Confira o item ou a categoria no catálogo iFood.')
              : response.status === 400 || response.status === 422
                ? (typeof body.detail === 'string' ? body.detail : 'Confira os campos informados antes de gerar a prévia.')
                : 'Não foi possível gerar a prévia de publicação.',
        );
        setPreview(null);
        return;
      }
      const data: PublishPreviewResponse = await response.json();
      if (ctrl.signal.aborted) return;
      setPreview(data);
    } catch {
      if (!ctrl.signal.aborted) {
        setPreview(null);
        setError('Não foi possível consultar a prévia de publicação.');
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  async function applyPublish() {
    if (busy || uncertain || abortRef.current || !preview || !confirmed || isDraftMode || preview.execution_blocked) return;
    setPreview(null);
    setConfirmed(false);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    setError('');
    setConflictNotice('');
    setResultMsg('');
    try {
      const response = await fetch(
        apiBaseUrl + '/api/integracoes/canais/ifood/catalogo/publicacao/aplicar',
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          cache: 'no-store',
          body: JSON.stringify({
            merchant_id: merchantId,
            action: mode,
            payload: buildPayload(),
            preview_id: preview.preview_id,
            confirm_explicit: true,
          }),
        },
      );
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        if (ctrl.signal.aborted) return;
        if (response.status >= 500 || response.status === 408) {
          setUncertain(true);
          return;
        }
        if (response.status === 409) {
          setConflictNotice(
            typeof body.detail === 'string' ? body.detail : 'O catálogo mudou. Revise a nova prévia.',
          );
          return;
        }
        setError(
          response.status === 403
            ? 'Publicação bloqueada: apenas ambiente de teste autorizado.'
            : response.status === 429
              ? 'Limite de requisições atingido. Aguarde antes de tentar novamente.'
              : (typeof body.detail === 'string' ? body.detail : 'Verifique os dados e gere uma nova prévia.'),
        );
        return;
      }
      const data = await response.json();
      if (ctrl.signal.aborted) return;
      if (data.noop === true) {
        setResultMsg('Nenhuma alteração necessária: o valor já está igual no iFood.');
      } else if (data.applied === true && data.readback_status === 'matched') {
        setResultMsg('Publicado no iFood de teste com releitura confirmada.');
      } else {
        setUncertain(true);
        return;
      }
      try {
        await onPublished();
      } catch {
        if (!ctrl.signal.aborted) setError('Confira os vínculos ao reabrir a tela.');
      }
    } catch {
      if (!ctrl.signal.aborted) setUncertain(true);
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  if (uncertain) {
    return (
      <section aria-label="Publicar no iFood" className="border-b border-koma-border pb-4">
        <p role="alert" ref={warningRef} tabIndex={-1} className="text-sm text-koma-foreground">
          Publicação sem confirmação. Não repita o envio. Confira o catálogo de teste no iFood antes de reabrir esta tela.
        </p>
      </section>
    );
  }

  const groupSummary = preview?.summary.group as {name:string;min:number;max:number;options:Array<{name:string;price:number;status:string}>} | undefined;
  const beforeSummary = preview?.summary?.before as { price?: number; status?: string } | undefined;
  const afterSummary = preview?.summary?.after as { price?: number; status?: string } | undefined;

  return (
    <section
      aria-label="Publicar no iFood"
      aria-busy={busy}
      className="space-y-3 border-b border-koma-border pb-4"
    >
      <div className="flex items-center gap-2">
        <UploadCloud size={18} className="text-koma-foreground" aria-hidden="true" />
        <h3 className="font-bold text-koma-foreground" style={{ fontFamily: 'var(--koma-font-display)' }}>
          Sincronizar para o iFood · Teste
        </h3>
      </div>
      <p className="text-sm text-koma-muted">
        Confira a prévia antes de publicar. Os preços do cardápio próprio continuam iguais.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-medium text-koma-foreground">
          <span>Operação</span>
          <select
            aria-label="Operação de publicação iFood"
            value={mode}
            disabled={busy}
            onChange={e => {
              setMode(e.target.value as PublishMode);
              photoRevision.current += 1;
              setPhotoData('');
              optionPhotoRevision.current += 1; setOptionPhotos({});
              setPreview(null);
              setConfirmed(false);
              setError('');
              setConflictNotice('');
            }}
            className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground"
          >
            <option value="update_price">Atualizar preço no canal iFood</option>
            <option value="update_status">Pausar ou ativar item no iFood</option>
            <option value="upsert_item">Enviar produto do KÔMA para o iFood</option>
            <option value="create_simple_item">Criar produto simples com foto no iFood</option>
            <option value="create_grouped_item">Criar produto com dois complementos e fotos</option>
            <option value="update_option_price">Atualizar preço de complemento no iFood</option>
            <option value="update_option_status">Pausar ou ativar complemento no iFood</option>
          </select>
        </label>

        {!isPhotoCreate && !isOptionMode && <label className="space-y-1 text-xs font-medium text-koma-foreground">
          <span>Canal / Contexto</span>
          <select
            aria-label="Contexto do catálogo iFood"
            value={context}
            disabled={busy}
            onChange={e => {
              setContext(e.target.value as 'DEFAULT' | 'WHITELABEL' | 'INDOOR');
              setPreview(null);
            }}
            className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground"
          >
            <option value="DEFAULT">DEFAULT (Delivery iFood)</option>
            <option value="WHITELABEL">WHITELABEL (Cardápio Digital iFood)</option>
            <option value="INDOOR">INDOOR (Consumo local iFood)</option>
          </select>
        </label>}

        {isOptionMode ? (
          <label className="space-y-1 text-xs font-medium text-koma-foreground sm:col-span-2">
            <span>Complemento vinculado no iFood (catálogo padrão)</span>
            <select aria-label="Complemento vinculado no iFood" value={selectedOptionPath}
              disabled={busy || optionLinks.length === 0} onChange={e => {
                setSelectedOptionPath(e.target.value); setPreview(null); setConfirmed(false);
              }} className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground">
              <option value="">Selecione um complemento</option>
              {optionLinks.map(link => <option key={link.external_path_key} value={link.external_path_key}>
                {link.external_name || link.external_path_key}
              </option>)}
            </select>
          </label>
        ) : !isProductMode ? (
          <label className="space-y-1 text-xs font-medium text-koma-foreground sm:col-span-2">
            <span>Item vinculado no iFood</span>
            <select
              aria-label="Item vinculado no iFood"
              value={selectedExternalItem}
              disabled={busy || productLinks.length === 0}
              onChange={e => {
                setSelectedExternalItem(e.target.value);
                setPreview(null);
              }}
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground"
            >
              {productLinks.length === 0 ? (
                <option value="">Nenhum item vinculado disponível</option>
              ) : (
                productLinks.map(link => (
                  <option key={link.external_path_key} value={link.external_path_key}>
                    {link.external_name || link.external_path_key}
                  </option>
                ))
              )}
            </select>
          </label>
        ) : (
          <>
            <label className="space-y-1 text-xs font-medium text-koma-foreground">
              <span>Produto local KÔMA</span>
              <select
                aria-label="Produto local KÔMA"
                value={selectedLocalProduct}
                disabled={busy || localProducts.length === 0}
                onChange={e => {
                  setSelectedLocalProduct(e.target.value);
                  setPreview(null);
                }}
                className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground"
              >
                {localProducts.length === 0 ? (
                  <option value="">Nenhum produto local ativo</option>
                ) : (
                  localProducts.map(prod => (
                    <option key={prod.id} value={prod.id}>
                      {prod.nome}{prod.preco != null ? ` (${currency.format(prod.preco)})` : ''}
                    </option>
                  ))
                )}
              </select>
            </label>
            {isPhotoCreate ? <>
              <label className="space-y-1 text-xs font-medium text-koma-foreground">
                <span>Nome da categoria (vai criar se ainda não existir)</span>
                <input aria-label="Nome da categoria no iFood" value={categoryName} maxLength={120}
                  disabled={busy} onChange={e => { setCategoryName(e.target.value); setPreview(null); setConfirmed(false); }}
                  className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground" />
              </label>
              <label className="space-y-1 text-xs font-medium text-koma-foreground sm:col-span-2">
                <span>Foto própria do produto (PNG ou JPEG, até 5 MB)</span>
                <input aria-label="Foto do produto no iFood" type="file" accept="image/png,image/jpeg" disabled={busy}
                  onChange={e => {
                    const file = e.target.files?.[0];
                    const revision = ++photoRevision.current;
                    setPhotoData(''); setPreview(null); setConfirmed(false); setError('');
                    if (!file) return;
                    if (!['image/png', 'image/jpeg'].includes(file.type) || file.size > 5000000) {
                      setError('Selecione uma foto PNG ou JPEG de até 5 MB.'); return;
                    }
                    const reader = new FileReader();
                    reader.onload = () => { if (revision === photoRevision.current && typeof reader.result === 'string') setPhotoData(reader.result); };
                    reader.onerror = () => { if (revision === photoRevision.current) setError('Não foi possível ler a foto.'); };
                    reader.readAsDataURL(file);
                  }}
                  className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground" />
                {photoData && <img src={photoData} alt="Foto selecionada para envio" className="max-h-32 rounded-lg object-contain" />}
              </label>
              {isGroupedCreate ? (
                <div className="sm:col-span-2 space-y-2">
                  {!group ? <p role="alert" className="text-xs text-koma-foreground">Escolha produto local com um grupo e dois complementos.</p> : <>
                    <p className="font-semibold text-sm text-koma-foreground">{group.nome}</p>
                    {group.options.map(option => (
                      <label key={option.id} className="block space-y-1 text-xs text-koma-foreground">
                        <span>{option.nome} · {currency.format(option.preco)} · {option.ativo ? 'Ativo' : 'Pausado'}</span>
                        <input aria-label={'Foto do complemento '+option.nome} type="file" accept="image/png,image/jpeg" disabled={busy}
                          onChange={e => {
                            const file=e.target.files?.[0], revision=optionPhotoRevision.current;
                            const readVersion=(optionReadVersions.current[option.id] || 0)+1;
                            optionReadVersions.current[option.id]=readVersion;
                            setOptionPhotos(old => { const next={...old}; delete next[option.id]; return next; });
                            setPreview(null); setConfirmed(false); setError('');
                            if (!file) return;
                            if (!['image/png','image/jpeg'].includes(file.type) || file.size>5000000) {
                              setError('Selecione PNG ou JPEG de até 5 MB.'); return;
                            }
                            const reader=new FileReader();
                            reader.onload=() => {if (revision===optionPhotoRevision.current && optionReadVersions.current[option.id]===readVersion && typeof reader.result==='string') {
                              const value=reader.result;setOptionPhotos(old=>({...old,[option.id]:value}));
                            }};
                            reader.onerror=() => {if (revision===optionPhotoRevision.current && optionReadVersions.current[option.id]===readVersion) setError('Não foi possível ler a foto do complemento.');};
                            reader.readAsDataURL(file);
                          }}
                          className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground"/>
                        {optionPhotos[option.id] && <img src={optionPhotos[option.id]} alt={'Foto de '+option.nome} className="max-h-24 rounded-lg object-contain"/>}
                      </label>
                    ))}
                    <p className="text-xs text-koma-muted">Três fotos, até 5 MB cada e limite conjunto de 7,5 MB. Grupo e complementos não compartilhados.</p>
                  </>}
                </div>
              ) : <p className="text-xs text-koma-muted sm:col-span-2">Somente produto local ativo, sem complementos, para catálogo de teste padrão.</p>}
            </> : <label className="space-y-1 text-xs font-medium text-koma-foreground">
              <span>UUID da categoria no iFood</span>
              <input
                type="text"
                aria-label="UUID da categoria no iFood"
                value={externalCategoryId}
                disabled={busy}
                placeholder="Ex.: 11111111-1111-1111-1111-111111111111"
                onChange={e => {
                  setExternalCategoryId(e.target.value);
                  setPreview(null);
                }}
                className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground"
              />
            </label>}
          </>
        )}

        {(mode === 'update_price' || mode === 'update_option_price' || isProductMode) && (
          <label className="space-y-1 text-xs font-medium text-koma-foreground">
            <span>{isProductMode ? 'Preço iFood (opcional)' : 'Novo preço no iFood (R$)'}</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label="Novo preço no iFood"
              value={priceInput}
              disabled={busy}
              placeholder="Ex.: 29.90"
              onChange={e => {
                setPriceInput(e.target.value);
                setPreview(null);
              }}
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground"
            />
          </label>
        )}

        {(mode === 'update_status' || mode === 'update_option_status' || mode === 'upsert_item') && (
          <label className="space-y-1 text-xs font-medium text-koma-foreground">
            <span>Disponibilidade no iFood</span>
            <select
              aria-label="Disponibilidade no iFood"
              value={statusInput}
              disabled={busy}
              onChange={e => {
                setStatusInput(e.target.value as 'AVAILABLE' | 'UNAVAILABLE');
                setPreview(null);
              }}
              className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 py-2 text-sm text-koma-foreground"
            >
              <option value="AVAILABLE">Disponível (AVAILABLE)</option>
              <option value="UNAVAILABLE">Pausado (UNAVAILABLE)</option>
            </select>
          </label>
        )}
      </div>

      {!conflictNotice && <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || (!isProductMode && !isOptionMode && !selectedExternalItem) || (isOptionMode && !optionLinks.some(l => l.external_path_key === selectedOptionPath)) || (mode === 'upsert_item' && (!selectedLocalProduct || !externalCategoryId.trim())) || (isPhotoCreate && (!selectedLocalProduct || !categoryName.trim() || !photoData)) || (isGroupedCreate && !groupedReady)}
          onClick={() => void requestPreview()}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border px-4 text-sm font-semibold text-koma-foreground disabled:opacity-50"
        >
          <RefreshCw size={15} aria-hidden="true" />
          {preview ? 'Atualizar prévia de publicação' : 'Gerar prévia de publicação'}
        </button>
      </div>}

      {busy && <p role="status" className="text-sm text-koma-muted">Consultando catálogo de teste…</p>}

      {conflictNotice && (
        <div role="alert" className="rounded-xl border border-koma-border bg-koma-card p-3 text-sm text-koma-foreground space-y-2">
          <div className="flex items-start gap-2">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{conflictNotice}</span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void requestPreview()}
            className="min-h-11 rounded-xl border border-koma-border bg-koma-panel px-3 text-xs font-semibold text-koma-foreground"
          >
            Recarregar prévia atualizada
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-koma-foreground">
          {error}
        </p>
      )}

      {resultMsg && !busy && (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-koma-border bg-koma-card p-3 text-sm text-koma-foreground">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{resultMsg}</span>
        </p>
      )}

      {preview && !busy && (
        <div className="rounded-xl border border-koma-border bg-koma-card p-3.5 space-y-3 text-sm text-koma-foreground">
          <div className="font-semibold">Prévia pronta para revisão (Ambiente de teste)</div>
          {beforeSummary && afterSummary ? (
            <div className="space-y-1 text-xs text-koma-muted">
              <p>
                Item: <strong className="text-koma-foreground">{String(preview.summary.item_name || preview.summary.item_id)}</strong> ({String(preview.summary.context)})
              </p>
              <p>
                Antes no iFood: {beforeSummary.price != null ? currency.format(beforeSummary.price) : '—'} · {beforeSummary.status}
              </p>
              <p>
                Depois no iFood: {afterSummary.price != null ? currency.format(afterSummary.price) : '—'} · {afterSummary.status}
              </p>
            </div>
          ) : (
            <div className="space-y-1 text-xs text-koma-muted">
              <p>
                Produto: <strong className="text-koma-foreground">{String(preview.summary.name || '')}</strong>
              </p>
              {preview.summary.category_name != null && (
                <p>Categoria: {String(preview.summary.category_name)} · {preview.summary.create_category ? 'Criar categoria' : 'Usar categoria existente'}</p>
              )}
              {preview.summary.photo_sha256 != null && <p>Foto selecionada para revisão.</p>}
              {groupSummary && <div className="space-y-1">
                <p>{groupSummary.name} · {groupSummary.min} a {groupSummary.max} escolhas</p>
                {groupSummary.options.map(o => <p key={o.name}>{o.name} · {currency.format(o.price)} · {o.status} · foto selecionada</p>)}
              </div>}
              {preview.summary.ifood_price != null && (
                <p>Preço no canal iFood: {currency.format(Number(preview.summary.ifood_price))}</p>
              )}
              {preview.summary.local_price != null && (
                <p>Preço no cardápio próprio KÔMA (inalterado): {currency.format(Number(preview.summary.local_price))}</p>
              )}
            </div>
          )}

          {preview.conflicts.length > 0 && (
            <p role="alert" className="text-xs text-koma-foreground">
              Conflito detectado: resolva antes de publicar.
            </p>
          )}

          {isDraftMode || preview.execution_blocked ? (
            <p role="status" className="text-xs font-medium text-koma-foreground">
              {preview.execution_block_reason || 'Rascunho de homologação. Escrita bloqueada até comprovar o contrato oficial e a reconciliação durável. Nada foi enviado ao iFood.'}
            </p>
          ) : preview.noop ? (
            <p className="text-xs text-koma-muted">O valor informado já está igual no iFood. Nenhuma escrita necessária.</p>
          ) : (
            <>
              <label className="flex min-h-11 items-center gap-2 text-xs text-koma-foreground">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={e => setConfirmed(e.target.checked)}
                />
                <span>Confirmo que revisei esta alteração para o catálogo de teste do iFood.</span>
              </label>
              <button
                type="button"
                disabled={!confirmed || preview.conflicts.length > 0 || busy}
                onClick={() => void applyPublish()}
                className="min-h-11 rounded-xl bg-[var(--koma-action-bg)] px-4 text-sm font-bold text-[var(--koma-action-text)] disabled:opacity-50"
              >
                Confirmar e publicar no iFood
              </button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
