import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Image as ImageIcon, Loader2, RefreshCw, Trash2, Upload } from 'lucide-react';
import clsx from 'clsx';
import { MAX_IMAGE_UPLOAD_SOURCE_BYTES, prepareImageUpload } from '../utils/imageUpload';
import { buildMultipartUploadHeaders } from '../utils/multipartUpload';
import appearanceStyles from './cardapio/CardapioAppearance.module.css';

type AssetType = 'logo' | 'banner';
const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
const MAX_SIZE = MAX_IMAGE_UPLOAD_SOURCE_BYTES;

/** Uploads one asset; page composition and restaurant configuration belong to its caller. */
export function CardapioAssetUploader({
  type,
  label,
  currentUrl,
  compactOnMobile = false,
  apiBaseUrl,
  authHeaders,
  onChange,
  draft,
}: {
  type: AssetType;
  label: string;
  currentUrl: string;
  compactOnMobile?: boolean;
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onChange: (url: string) => void;
  draft?: {
    disabled: boolean;
    changed: boolean;
    onPrepare: (busy: boolean) => void;
    onSelect: (file: File | null) => void;
  };
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [status, setStatus] = useState<'idle' | 'busy' | 'success' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const [dragging, setDragging] = useState(false);

  const prevDraftChanged = useRef(Boolean(draft?.changed));

  useEffect(() => {
    const isChanged = Boolean(draft?.changed);
    if (draft && prevDraftChanged.current && !isChanged && status !== 'busy') {
      setStatus('idle');
      setMessage('');
    }
    prevDraftChanged.current = isChanged;
  }, [draft, draft?.changed, status]);

  const upload = async (file: File) => {
    if (status === "busy" || draft?.disabled) return;
    if (!ACCEPTED_TYPES.includes(file.type.toLowerCase())) {
      setStatus('error');
      setMessage('Use PNG, JPG ou WEBP.');
      return;
    }
    if (file.size > MAX_SIZE) {
      setStatus('error');
      setMessage('A imagem deve ter no máximo 20 MB.');
      return;
    }

    setStatus('busy');
    setMessage('Preparando imagem…');
    draft?.onPrepare(true);
    try {
      const formData = new FormData();
      const prepared = await prepareImageUpload(file, type);
      if (draft) {
        draft.onSelect(prepared);
        setStatus('idle');
        setMessage('');
        return;
      }
      formData.append('file', prepared);
      setMessage('Enviando imagem…');
      const response = await fetch(`${apiBaseUrl}/api/cardapio-digital/assets/${type}`, {
        method: 'POST',
        headers: buildMultipartUploadHeaders(authHeaders),
        body: formData,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Não foi possível enviar a imagem.');
      onChange(String(type === 'logo' ? data.logo_url || '' : data.banner_url || ''));
      setStatus('success');
      setMessage('Imagem atualizada e publicada.');
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? error.message : 'Erro de conexão ao enviar a imagem.');
    } finally {
      draft?.onPrepare(false);
      setDragging(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const remove = async () => {
    if (draft) {
      draft.onSelect(null);
      setStatus('idle');
      setMessage('');
      return;
    }
    setStatus('busy');
    setMessage('Removendo imagem…');
    try {
      const response = await fetch(`${apiBaseUrl}/api/cardapio-digital/assets/${type}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Não foi possível remover a imagem.');
      onChange('');
      setStatus('success');
      setMessage('Imagem removida.');
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? error.message : 'Erro de conexão ao remover a imagem.');
    }
  };

  const isBusy = status === 'busy';
  const assetName = type === 'logo' ? 'logotipo' : 'banner';

  return (
    <div className={clsx('rounded-2xl border border-koma-border bg-koma-card sm:p-4', compactOnMobile ? 'p-3' : 'p-3.5')}>
      <div className={clsx('flex sm:flex-row sm:items-center sm:gap-4', compactOnMobile ? 'items-center gap-3' : 'flex-col gap-4')}>
        <button
          type="button"
          disabled={isBusy || draft?.disabled}
          onClick={() => inputRef.current?.click()}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            const file = event.dataTransfer.files?.[0];
            if (file) void upload(file);
          }}
          className={clsx(
            'relative flex shrink-0 items-center justify-center overflow-hidden rounded-2xl border bg-koma-raised transition',
            compactOnMobile
              ? clsx(
                  appearanceStyles.assetThumbCompact,
                  type === 'logo' ? appearanceStyles.assetThumbCompactLogo : appearanceStyles.assetThumbCompactBanner,
                )
              : type === 'logo' ? 'h-28 w-28' : 'h-28 w-full sm:w-48',
            dragging ? 'border-emerald-500 ring-2 ring-emerald-500/20' : 'border-koma-border hover:border-emerald-500/45',
            isBusy && 'cursor-wait opacity-70',
          )}
        >
          {isBusy ? (
            <Loader2 size={22} className="animate-spin text-emerald-600 dark:text-emerald-300" />
          ) : currentUrl ? (
            <img
              src={currentUrl}
              alt={label}
              className={clsx('h-full w-full', type === 'logo' ? 'object-contain p-2' : 'object-cover')}
            />
          ) : (
            <div className="flex flex-col items-center gap-1.5 text-koma-muted">
              <ImageIcon size={22} />
              <span className="text-[9px] font-bold">Adicionar</span>
            </div>
          )}
          {dragging && (
            <div className="absolute inset-0 grid place-items-center bg-koma-page/90 text-[10px] font-black text-emerald-600">
              Solte aqui
            </div>
          )}
        </button>

        <div className="min-w-0 flex-1">
          <h4 className="text-xs font-black text-koma-foreground">{label}</h4>
          <p className={clsx('mt-1 text-xs leading-relaxed text-koma-muted', compactOnMobile && 'hidden sm:block')}>
            {type === 'logo'
              ? 'Use uma versão legível em fundo escuro. Formato quadrado funciona melhor.'
              : 'Use uma foto horizontal e deixe o assunto no centro. As bordas podem ficar cortadas.'}
          </p>
          <p className={clsx('mt-1 text-xs text-koma-subtle', compactOnMobile && 'hidden sm:block')}>PNG, JPG ou WEBP · até 20 MB · otimização automática</p>
          <div className={clsx('flex flex-wrap items-center gap-2 sm:mt-3', compactOnMobile ? 'mt-2' : 'mt-3')}>
            <button
              type="button"
              aria-label={currentUrl ? `Trocar imagem do ${assetName}` : undefined}
              disabled={isBusy || draft?.disabled}
              onClick={() => inputRef.current?.click()}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-koma-border bg-koma-panel px-3 py-2 text-xs font-semibold text-koma-secondary transition hover:bg-koma-raised disabled:opacity-50"
            >
              {currentUrl ? <RefreshCw size={13} /> : <Upload size={13} />}
              {currentUrl ? 'Trocar imagem' : 'Escolher imagem'}
            </button>
            {currentUrl && (
              <button
                type="button"
                aria-label={`Remover ${assetName}`}
                disabled={isBusy || draft?.disabled}
                onClick={() => void remove()}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/10 dark:text-rose-300 disabled:opacity-50"
              >
                <Trash2 size={13} /> Remover
              </button>
            )}
          </div>
          {draft?.changed && <p role="status" className="mt-2 text-xs text-koma-secondary">
            {currentUrl ? 'Imagem no rascunho' : 'Remoção no rascunho'} · publique para aplicar.
          </p>}
          {message && (
            <div
              className={clsx(
                'mt-2 inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[9px] font-semibold',
                status === 'success' && 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
                status === 'error' && 'border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-300',
                status === 'busy' && 'border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-300',
              )}
            >
              {status === 'busy' && <Loader2 size={10} className="animate-spin" />}
              {status === 'success' && <CheckCircle2 size={10} />}
              {status === 'error' && <AlertCircle size={10} />}
              {message}
            </div>
          )}
        </div>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/jpg,image/webp"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void upload(file);
        }}
      />
    </div>
  );
}
