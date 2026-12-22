import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  QrCode,
  RefreshCw,
  Save,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import { useActionDialog } from '../shared/useActionDialog';
import { buildMultipartUploadHeaders } from '../../utils/multipartUpload';
import { isInitialSetup, returnToInitialSetup, useUnsavedSetupChanges } from '../onboarding/setupNavigation';
import { fetchCardapioDigitalConfig, updateCardapioDigitalConfigCache } from '../caixa/online-menu/cardapioDigitalConfigClient';
import { CardapioAssetUploader } from '../CardapioAssetUploader';
import { MenuBrandColor } from './MenuBrandColor';
import {
  appearanceOriginal,
  buildSectionPersistedPayload,
  emptyConfig,
  normalizeConfig,
  type CardapioDigitalSettingsSection,
  type StoreAppearanceConfig,
} from './storeAppearanceConfig';
import {
  applyWhatsAppBackspaceAt,
  applyWhatsAppInputChange,
  formatInstagramForDisplay,
  formatWhatsAppForDisplay,
  getValidInstagramProfileUrl,
  normalizeWhatsAppForSave,
  parseInstagramInput,
} from './storeContactUtils';
import styles from './CardapioAppearance.module.css';

interface CardapioDigitalSettingsPanelProps {
  headerHost?: HTMLElement | null;
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  publicMenuUrl: string | null;
  publicMenuUrlPending?: boolean;
  activeSection: CardapioDigitalSettingsSection;
  visible?: boolean;
  onSectionChange: (section: CardapioDigitalSettingsSection) => void;
  onSetupComplete?: () => Promise<void>;
  onSetupDirtyChange?: (dirty: boolean) => void;
  onSetupSavingChange?: (saving: boolean) => void;
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="mb-1.5 block text-xs font-semibold text-koma-secondary">
      {children}
    </span>
  );
}

function absolutePublicUrl(publicMenuUrl: string | null): string | null {
  if (!publicMenuUrl) return null;
  try {
    return new URL(publicMenuUrl, window.location.origin).toString();
  } catch {
    return null;
  }
}

export function CardapioDigitalSettingsPanel({
  apiBaseUrl,
  authHeaders,
  publicMenuUrl,
  publicMenuUrlPending = false,
  activeSection,
  visible = true,
  headerHost,
  onSectionChange,
  onSetupComplete,
  onSetupDirtyChange,
  onSetupSavingChange,
}: CardapioDigitalSettingsPanelProps) {
  const actionDialog = useActionDialog(authHeaders.Authorization);
  const activeTab = activeSection;
  const payloadSection: CardapioDigitalSettingsSection = 'perfil';
  const brandSectionRef = useRef<HTMLElement | null>(null);
  const setupMode = Boolean(onSetupComplete) || isInitialSetup();

  const [config, setConfig] = useState<StoreAppearanceConfig>(emptyConfig);
  const [savedConfig, setSavedConfig] = useState<StoreAppearanceConfig | null>(null);
  const [originalConfig, setOriginalConfig] = useState<Record<string, unknown> | null>(null);
  const [assetDrafts, setAssetDrafts] = useState<Partial<Record<'logo' | 'banner', File | null>>>({});
  const [preparingAssets, setPreparingAssets] = useState<Record<string, boolean>>({});
  const draftUrls = useRef<Partial<Record<'logo' | 'banner', string>>>({});
  const mounted = useRef(true);

  // Contact input state (display formatting & untouched-legacy preservation)
  const [whatsappDisplay, setWhatsappDisplay] = useState('');
  const [whatsappTouched, setWhatsappTouched] = useState(false);
  const [whatsappError, setWhatsappError] = useState<string | null>(null);
  const whatsappInputRef = useRef<HTMLInputElement | null>(null);
  const pendingWhatsappCaretRef = useRef<number | null>(null);

  const [instagramDisplay, setInstagramDisplay] = useState('');
  const [instagramTouched, setInstagramTouched] = useState(false);
  const [instagramError, setInstagramError] = useState<string | null>(null);

  // Published link copy & QR modal state
  const [linkCopied, setLinkCopied] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const linkCopiedTimerRef = useRef<number | null>(null);
  const qrDialogRef = useRef<HTMLDialogElement | null>(null);
  const qrTriggerRef = useRef<HTMLButtonElement | null>(null);
  const qrSvgContainerRef = useRef<HTMLDivElement | null>(null);
  const [qrOpen, setQrOpen] = useState(false);

  const [isLoading, setIsLoading] = useState(true);
  const [hasLoadedConfig, setHasLoadedConfig] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const publicUrl = useMemo(() => absolutePublicUrl(publicMenuUrl), [publicMenuUrl]);

  const clearAssetDrafts = () => {
    Object.values(draftUrls.current).forEach((url) => {
      if (url) URL.revokeObjectURL(url);
    });
    draftUrls.current = {};
    setAssetDrafts({});
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      Object.values(draftUrls.current).forEach((url) => {
        if (url) URL.revokeObjectURL(url);
      });
      if (linkCopiedTimerRef.current !== null) {
        window.clearTimeout(linkCopiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!visible && qrDialogRef.current?.open) {
      qrDialogRef.current.close();
      setQrOpen(false);
    }
  }, [visible]);

  useEffect(() => {
    onSetupSavingChange?.(isSaving);
  }, [isSaving, onSetupSavingChange]);

  useEffect(() => {
    if (activeTab !== 'marca' || isLoading) return;
    brandSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [activeTab, isLoading]);

  useLayoutEffect(() => {
    if (pendingWhatsappCaretRef.current === null || !whatsappInputRef.current) return;
    const pos = pendingWhatsappCaretRef.current;
    pendingWhatsappCaretRef.current = null;
    try {
      whatsappInputRef.current.setSelectionRange(pos, pos);
    } catch {
      // Ignore selection errors on unsupported input types
    }
  }, [whatsappDisplay]);

  const syncContactDisplaysFromConfig = useCallback((next: StoreAppearanceConfig) => {
    setWhatsappDisplay(formatWhatsAppForDisplay(next.socials.whatsapp));
    setWhatsappTouched(false);
    setWhatsappError(null);
    setInstagramDisplay(formatInstagramForDisplay(next.socials.instagram));
    setInstagramTouched(false);
    setInstagramError(null);
  }, []);

  const loadConfig = useCallback(async (force = false) => {
    setIsLoading(true);
    setLoadError('');
    try {
      const authorization = authHeaders.Authorization || authHeaders.authorization || '';
      const data = await fetchCardapioDigitalConfig<Record<string, any>>(apiBaseUrl, authorization, { force });
      const next = normalizeConfig(data);
      setConfig(next);
      setSavedConfig(next);
      setOriginalConfig(appearanceOriginal(data));
      syncContactDisplaysFromConfig(next);
      clearAssetDrafts();
      setHasLoadedConfig(true);
    } catch (error) {
      console.error('Falha ao carregar configurações do cardápio online:', error);
      setLoadError('Não foi possível carregar as configurações do cardápio. Confira sua conexão e tente novamente.');
    } finally {
      setIsLoading(false);
    }
  }, [apiBaseUrl, authHeaders, syncContactDisplaysFromConfig]);

  useEffect(() => {
    void loadConfig(false);
  }, [loadConfig]);

  useEffect(() => {
    if (!feedback || feedback.type === 'error') return;
    const timer = window.setTimeout(() => setFeedback(null), 4500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const assetsChanged = Object.keys(assetDrafts).length > 0;
  const preparing = Object.values(preparingAssets).some(Boolean);

  const updateConfig = <K extends keyof StoreAppearanceConfig>(key: K, value: StoreAppearanceConfig[K]) => {
    setConfig((current) => ({ ...current, [key]: value }));
  };

  const handleWhatsAppChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const next = applyWhatsAppInputChange(event.target.value, event.target.selectionStart);
    pendingWhatsappCaretRef.current = next.caret;
    setWhatsappDisplay(next.formatted);
    setWhatsappTouched(true);
    setWhatsappError(null);
    setConfig((current) => ({
      ...current,
      socials: { ...current.socials, whatsapp: next.digits },
    }));
  };

  const handleWhatsAppKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Backspace') return;
    const input = event.currentTarget;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (start === null || end === null) return;
    const next = applyWhatsAppBackspaceAt(whatsappDisplay, start, end);
    if (!next) return;
    event.preventDefault();
    pendingWhatsappCaretRef.current = next.caret;
    setWhatsappDisplay(next.formatted);
    setWhatsappTouched(true);
    setWhatsappError(null);
    setConfig((current) => ({
      ...current,
      socials: { ...current.socials, whatsapp: next.digits },
    }));
  };

  const handleWhatsAppBlur = () => {
    if (!whatsappTouched) return;
    const check = normalizeWhatsAppForSave(whatsappDisplay, {
      originalSaved: String(savedConfig?.socials.whatsapp || ''),
      touched: true,
    });
    setWhatsappError(check.error);
  };

  const handleInstagramChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    setInstagramDisplay(raw);
    setInstagramTouched(true);
    setInstagramError(null);
    const parsed = parseInstagramInput(raw);
    setConfig((current) => ({
      ...current,
      socials: {
        ...current.socials,
        instagram: raw.trim() ? (parsed.url ?? raw.trim()) : '',
      },
    }));
  };

  const handleInstagramBlur = () => {
    if (!instagramTouched) return;
    const trimmed = instagramDisplay.trim();
    if (!trimmed) {
      setInstagramError(null);
      setInstagramDisplay('');
      return;
    }
    const parsed = parseInstagramInput(trimmed);
    if (parsed.error) {
      setInstagramError(parsed.error);
      return;
    }
    setInstagramError(null);
    setInstagramDisplay(parsed.display);
    setConfig((current) => ({
      ...current,
      socials: { ...current.socials, instagram: parsed.url ?? '' },
    }));
  };

  const selectAssetDraft = async (kind: 'logo' | 'banner', file: File | null) => {
    if (!mounted.current) return;
    if (
      file === null &&
      !(await actionDialog.ask(
        `Remover ${kind === 'logo' ? 'o logotipo' : 'a capa'} ao publicar? A imagem atual continua no ar até você salvar.`,
        'Remover imagem do cardápio?',
        'Remover do rascunho',
      ))
    ) {
      return;
    }
    if (!mounted.current) return;
    const previous = draftUrls.current[kind];
    if (previous) URL.revokeObjectURL(previous);
    const url = file ? URL.createObjectURL(file) : '';
    draftUrls.current[kind] = url;
    setAssetDrafts((current) => ({ ...current, [kind]: file }));
    setConfig((current) => ({ ...current, [kind === 'logo' ? 'logo_url' : 'banner_url']: url }));
  };

  const currentPayload = useMemo(
    () => buildSectionPersistedPayload(config, payloadSection),
    [config, payloadSection],
  );
  const savedPayload = useMemo(
    () => (savedConfig ? buildSectionPersistedPayload(savedConfig, payloadSection) : {}),
    [savedConfig, payloadSection],
  );
  const changedProfile = Object.fromEntries(
    Object.entries(currentPayload).filter(
      ([field, value]) => JSON.stringify(savedPayload[field]) !== JSON.stringify(value),
    ),
  );
  const hasUnsavedChanges = hasLoadedConfig && (assetsChanged || Object.keys(changedProfile).length > 0);

  const markSaved = useUnsavedSetupChanges(setupMode && hasUnsavedChanges);
  useEffect(() => {
    onSetupDirtyChange?.(hasLoadedConfig && hasUnsavedChanges);
  }, [hasLoadedConfig, hasUnsavedChanges, onSetupDirtyChange]);

  const readiness = useMemo(() => {
    const checks = [
      { label: 'nome público', ok: Boolean(config.nome.trim()) },
      { label: 'WhatsApp', ok: Boolean(String(config.socials.whatsapp || '').trim()) },
      { label: 'endereço', ok: Boolean(config.endereco.trim()) },
    ];
    const completed = checks.filter((check) => check.ok).length;
    return {
      completed,
      total: checks.length,
      missing: checks.filter((check) => !check.ok).map((check) => check.label),
      ready: completed === checks.length,
    };
  }, [config]);

  const isNewStore = !savedConfig?.nome?.trim();
  const savedInstagramUrl = useMemo(
    () => getValidInstagramProfileUrl(savedConfig?.socials.instagram),
    [savedConfig],
  );

  const copyPublishedLink = async () => {
    if (!publicUrl) return;
    setShareFeedback(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(publicUrl);
      } else {
        const helper = document.createElement('textarea');
        helper.value = publicUrl;
        helper.setAttribute('readonly', 'true');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        const ok = document.execCommand('copy');
        helper.remove();
        if (!ok) throw new Error('copy_failed');
      }
      setLinkCopied(true);
      setShareFeedback({ kind: 'success', text: 'Link copiado para a área de transferência.' });
      if (linkCopiedTimerRef.current !== null) window.clearTimeout(linkCopiedTimerRef.current);
      linkCopiedTimerRef.current = window.setTimeout(() => {
        linkCopiedTimerRef.current = null;
        setLinkCopied(false);
      }, 2000);
    } catch {
      setShareFeedback({
        kind: 'error',
        text: 'Não foi possível copiar automaticamente. Abra o cardápio e copie o endereço do navegador.',
      });
    }
  };

  const openQrDialog = () => {
    const dialog = qrDialogRef.current;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    setQrOpen(true);
  };

  const closeQrDialog = () => {
    const dialog = qrDialogRef.current;
    if (!dialog?.open) return;
    dialog.close();
  };

  const downloadQrSvg = () => {
    const svg = qrSvgContainerRef.current?.querySelector('svg');
    if (!svg || !publicUrl) return;
    const serialized = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = 'koma-cardapio-qr.svg';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(href);
  };

  const downloadQrPng = () => {
    const svg = qrSvgContainerRef.current?.querySelector('svg');
    if (!svg || !publicUrl) return;
    const serialized = new XMLSerializer().serializeToString(svg);
    const svgBlob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
    const svgUrl = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const size = 768;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(svgUrl);
        downloadQrSvg();
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(img, 0, 0, size, size);
      URL.revokeObjectURL(svgUrl);
      canvas.toBlob((pngBlob) => {
        if (!pngBlob) return;
        const pngUrl = URL.createObjectURL(pngBlob);
        const anchor = document.createElement('a');
        anchor.href = pngUrl;
        anchor.download = 'koma-cardapio-qr.png';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(pngUrl);
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(svgUrl);
    };
    img.src = svgUrl;
  };

  const saveConfig = async () => {
    if (isSaving || preparing) return;
    if (!hasLoadedConfig || loadError) {
      setFeedback({ type: 'error', text: 'Recarregue as configurações antes de publicar alterações.' });
      return;
    }
    if (!config.nome.trim()) {
      setFeedback({ type: 'error', text: 'Informe o nome público do restaurante.' });
      onSectionChange('perfil');
      return;
    }

    // Validate edited contacts before sending any request
    const waCheck = normalizeWhatsAppForSave(whatsappDisplay, {
      originalSaved: String(savedConfig?.socials.whatsapp || ''),
      touched: whatsappTouched,
    });
    if (waCheck.error) {
      setWhatsappError(waCheck.error);
      setFeedback({ type: 'error', text: waCheck.error });
      return;
    }

    let nextSocials = config.socials;
    let socialsAdjusted = false;
    if (instagramTouched && instagramDisplay.trim()) {
      const igParsed = parseInstagramInput(instagramDisplay);
      if (igParsed.error) {
        setInstagramError(igParsed.error);
        setFeedback({ type: 'error', text: igParsed.error });
        return;
      }
      setInstagramDisplay(igParsed.display);
      nextSocials = { ...nextSocials, instagram: igParsed.url ?? '' };
      socialsAdjusted = true;
    }
    if (whatsappTouched && waCheck.value !== nextSocials.whatsapp) {
      nextSocials = { ...nextSocials, whatsapp: waCheck.value };
      socialsAdjusted = true;
    }

    const effectiveChangedProfile = socialsAdjusted
      ? Object.fromEntries(
          Object.entries(
            buildSectionPersistedPayload({ ...config, socials: nextSocials }, payloadSection),
          ).filter(([field, value]) => JSON.stringify(savedPayload[field]) !== JSON.stringify(value)),
        )
      : changedProfile;

    setIsSaving(true);
    setFeedback(null);
    try {
      // Do not normalize and overwrite unchanged legacy fields on an appearance edit.
      const payload = { ...effectiveChangedProfile, original: originalConfig };
      const form = new FormData();
      if (assetsChanged) {
        form.append('config', JSON.stringify(payload));
        for (const kind of ['logo', 'banner'] as const) {
          const file = assetDrafts[kind];
          if (file === null) form.append(`remove_${kind}`, 'true');
          else if (file) form.append(kind, file);
        }
      }
      const response = await fetch(`${apiBaseUrl}/api/cardapio-digital/${assetsChanged ? 'publish' : 'config'}`, {
        method: assetsChanged ? 'POST' : 'PUT',
        headers: assetsChanged
          ? buildMultipartUploadHeaders(authHeaders)
          : { ...authHeaders, 'Content-Type': 'application/json' },
        body: assetsChanged ? form : JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Não foi possível salvar as configurações.');
      const authorization = authHeaders.Authorization || authHeaders.authorization || '';
      updateCardapioDigitalConfigCache(apiBaseUrl, authorization, data);
      const next = normalizeConfig(data);
      setConfig(next);
      setSavedConfig(next);
      setOriginalConfig(appearanceOriginal(data));
      syncContactDisplaysFromConfig(next);
      clearAssetDrafts();
      setFeedback({ type: 'success', text: 'Cardápio atualizado e publicado.' });
      if (setupMode) {
        if (onSetupComplete) {
          await onSetupComplete();
          markSaved();
          return;
        }
        const statusResponse = await fetch(`${apiBaseUrl}/api/onboarding/status`, {
          headers: authHeaders,
          cache: 'no-store',
        });
        const status = await statusResponse.json().catch(() => null);
        if (!statusResponse.ok || typeof status?.steps?.profile !== 'boolean') {
          throw new Error('Dados salvos, mas não foi possível validar a etapa. Tente novamente na implantação.');
        }
        if (activeTab !== 'perfil' || status.steps.profile) {
          markSaved();
          returnToInitialSetup();
        } else {
          setFeedback({
            type: 'error',
            text: status?.onboarding?.provisionalPreparation
              ? 'Dados salvos. Para concluir esta etapa, informe nome público e WhatsApp (o endereço definitivo pode ser completado depois).'
              : 'Dados salvos. Para concluir esta etapa, informe nome público, WhatsApp e endereço.',
          });
        }
      }
    } catch (error) {
      setFeedback({ type: 'error', text: error instanceof Error ? error.message : 'Erro ao salvar configurações.' });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return (
      <div className="grid min-h-[360px] place-items-center rounded-2xl border border-koma-border bg-koma-panel">
        <div className="flex items-center gap-2 text-xs font-semibold text-koma-muted">
          <Loader2 size={16} className="animate-spin" /> Carregando configurações do cardápio…
        </div>
      </div>
    );
  }

  if (loadError && !hasLoadedConfig) {
    return (
      <div className="grid min-h-[360px] place-items-center rounded-2xl border border-koma-border bg-koma-panel p-6 text-center">
        <div className="max-w-md">
          <AlertCircle size={32} className="mx-auto" style={{ color: 'var(--koma-danger-text)' }} />
          <h2
            className="mt-4 text-base font-bold text-koma-foreground"
            style={{ fontFamily: 'var(--koma-font-display)' }}
          >
            Não conseguimos carregar o cardápio online
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-koma-muted">{loadError}</p>
          <button
            type="button"
            onClick={() => void loadConfig(true)}
            className="mt-5 inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-5 text-xs font-semibold transition"
            style={{
              background: 'var(--koma-action-bg)',
              color: 'var(--koma-action-text)',
            }}
          >
            <RefreshCw size={14} /> Tentar novamente
          </button>
        </div>
      </div>
    );
  }

  const header = (
    <header
      className={clsx(
        headerHost && !setupMode ? 'border-b' : 'rounded-2xl border',
        'online-menu-editor__header flex flex-col gap-3 border-koma-border bg-koma-panel px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5',
      )}
    >
      <div className="min-w-0">
        <h2
          className="text-base font-bold text-koma-foreground"
          style={{ fontFamily: 'var(--koma-font-display)' }}
        >
          {setupMode ? 'Dados do restaurante' : 'Loja e aparência'}
        </h2>
        <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
          {setupMode
            ? 'Informe nome público, WhatsApp e endereço. Essas informações aparecem no cardápio online.'
            : 'Configure dados da loja, contato, identidade visual e publicação do cardápio.'}
        </p>
      </div>
      {!setupMode && (
        <div className="flex shrink-0 items-center gap-2">
          <span
            className="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold"
            style={
              hasUnsavedChanges
                ? {
                    background: 'var(--koma-warning-bg)',
                    borderColor: 'var(--koma-warning-border)',
                    color: 'var(--koma-warning-text)',
                  }
                : {
                    background: 'var(--koma-success-bg)',
                    borderColor: 'var(--koma-success-border)',
                    color: 'var(--koma-success-text)',
                  }
            }
          >
            <span
              className="size-1.5 rounded-full"
              style={{
                background: hasUnsavedChanges ? 'var(--koma-warning-text)' : 'var(--koma-success-text)',
              }}
              aria-hidden="true"
            />
            <span>{hasUnsavedChanges ? 'Rascunho não publicado' : 'Publicado no ar'}</span>
          </span>
        </div>
      )}
    </header>
  );

  return (
    <div
      className="online-menu-editor space-y-4 text-left"
      style={onSetupComplete ? { paddingBottom: 0 } : undefined}
    >
      {!onSetupComplete && (headerHost && !setupMode ? createPortal(header, headerHost) : header)}

      {loadError && (
        <div
          className="flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 text-xs"
          style={{
            background: 'var(--koma-danger-bg)',
            borderColor: 'var(--koma-danger-border)',
            color: 'var(--koma-danger-text)',
          }}
          role="alert"
        >
          <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">{loadError} Os dados já carregados foram preservados.</span>
          <button
            type="button"
            onClick={() => void loadConfig(true)}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 text-xs font-semibold"
            style={{ borderColor: 'var(--koma-danger-border)' }}
          >
            <RefreshCw size={13} aria-hidden="true" /> Tentar novamente
          </button>
        </div>
      )}

      <fieldset disabled={isSaving} className="min-w-0 space-y-4">
        {(isNewStore || !readiness.ready) && !readiness.ready && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-xl border p-3.5 text-xs"
            style={{
              background: 'var(--koma-warning-bg)',
              borderColor: 'var(--koma-warning-border)',
              color: 'var(--koma-warning-text)',
            }}
          >
            <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <strong>Falta preencher para concluir:</strong> {readiness.missing.join(', ')}.
            </div>
          </div>
        )}

        {/* 1. Dados da loja */}
        <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5">
          <div className="mb-4">
            <h3
              className="text-sm font-bold text-koma-foreground"
              style={{ fontFamily: 'var(--koma-font-display)' }}
            >
              1. Dados da loja
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-koma-muted">
              Nome, endereço e descrição exibidos no cabeçalho e nas informações da loja.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <label className="sm:col-span-2">
              <FieldLabel>Nome público do restaurante</FieldLabel>
              <input
                disabled={Boolean(onSetupComplete) && isSaving}
                value={config.nome}
                onChange={(event) => updateConfig('nome', event.target.value)}
                maxLength={120}
                className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 text-sm font-semibold text-koma-foreground outline-none focus:border-koma-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                placeholder="Ex.: Pizzeria Bella Italia"
              />
            </label>

            {!onSetupComplete && (
              <label className="sm:col-span-2">
                <FieldLabel>Slogan / frase curta</FieldLabel>
                <input
                  value={config.subtitulo}
                  onChange={(event) => updateConfig('subtitulo', event.target.value)}
                  maxLength={180}
                  className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 text-sm text-koma-foreground outline-none focus:border-koma-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                  placeholder="Ex.: Pizza artesanal no forno a lenha"
                />
              </label>
            )}

            <label className={onSetupComplete ? 'sm:col-span-2' : undefined}>
              <FieldLabel>Endereço físico</FieldLabel>
              <input
                disabled={Boolean(onSetupComplete) && isSaving}
                autoComplete="street-address"
                value={config.endereco}
                onChange={(event) => updateConfig('endereco', event.target.value)}
                maxLength={240}
                className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 text-sm text-koma-foreground outline-none focus:border-koma-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                placeholder="Av. Principal, 100 - Centro"
              />
            </label>

            {!onSetupComplete && (
              <label>
                <FieldLabel>Localização no Google Maps</FieldLabel>
                <input
                  value={config.google_maps_url}
                  onChange={(event) => updateConfig('google_maps_url', event.target.value)}
                  className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 text-sm text-koma-foreground outline-none focus:border-koma-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                  placeholder="Link do Google Maps ou Plus Code"
                />
              </label>
            )}

            {!onSetupComplete && (
              <label className="sm:col-span-2">
                <FieldLabel>Descrição / sobre o restaurante</FieldLabel>
                <textarea
                  value={config.sobre_nos}
                  onChange={(event) => updateConfig('sobre_nos', event.target.value)}
                  maxLength={900}
                  rows={3}
                  className="w-full resize-y rounded-xl border border-koma-border bg-koma-input px-3.5 py-2.5 text-sm leading-relaxed text-koma-foreground outline-none focus:border-koma-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                  placeholder="Conte em poucas linhas o que torna o restaurante especial."
                />
                <span className="mt-1 block text-right text-xs tabular-nums text-koma-muted">
                  {config.sobre_nos.length}/900
                </span>
              </label>
            )}
          </div>
        </section>

        {/* 2. Contato */}
        <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5">
          <div className="mb-4">
            <h3
              className="text-sm font-bold text-koma-foreground"
              style={{ fontFamily: 'var(--koma-font-display)' }}
            >
              2. Contato
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-koma-muted">
              Canais visíveis no cardápio público para clientes tirarem dúvidas ou conhecerem o restaurante.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="store-contact-whatsapp">
                <FieldLabel>WhatsApp</FieldLabel>
              </label>
              <input
                id="store-contact-whatsapp"
                ref={whatsappInputRef}
                disabled={Boolean(onSetupComplete) && isSaving}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                aria-invalid={Boolean(whatsappError)}
                aria-describedby={whatsappError ? 'store-contact-whatsapp-error' : 'store-contact-whatsapp-hint'}
                value={whatsappDisplay}
                onChange={handleWhatsAppChange}
                onKeyDown={handleWhatsAppKeyDown}
                onBlur={handleWhatsAppBlur}
                className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 text-sm tabular-nums text-koma-foreground outline-none focus:border-koma-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)] aria-invalid:border-koma-danger-text"
                placeholder="(85) 99999-9999"
              />
              {whatsappError ? (
                <p id="store-contact-whatsapp-error" role="alert" className="mt-1.5 text-xs font-medium text-koma-danger-text">
                  {whatsappError}
                </p>
              ) : (
                <p id="store-contact-whatsapp-hint" className="mt-1.5 text-xs text-koma-muted">
                  Aceita celular ou fixo com DDD. Colar com +55 é ajustado automaticamente.
                </p>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label htmlFor="store-contact-instagram" className="text-xs font-semibold text-koma-secondary">
                  Instagram
                </label>
                {savedInstagramUrl && (
                  <a
                    href={savedInstagramUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-koma-foreground underline underline-offset-4 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                  >
                    <span>Abrir perfil</span>
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                )}
              </div>
              <input
                id="store-contact-instagram"
                type="text"
                spellCheck={false}
                autoComplete="off"
                aria-invalid={Boolean(instagramError)}
                aria-describedby={instagramError ? 'store-contact-instagram-error' : 'store-contact-instagram-hint'}
                value={instagramDisplay}
                onChange={handleInstagramChange}
                onBlur={handleInstagramBlur}
                className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 text-sm text-koma-foreground outline-none focus:border-koma-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)] aria-invalid:border-koma-danger-text"
                placeholder="@seurestaurante"
              />
              {instagramError ? (
                <p id="store-contact-instagram-error" role="alert" className="mt-1.5 text-xs font-medium text-koma-danger-text">
                  {instagramError}
                </p>
              ) : (
                <p id="store-contact-instagram-hint" className="mt-1.5 text-xs text-koma-muted">
                  Informe perfil, @perfil ou link do perfil no instagram.com.
                </p>
              )}
            </div>
          </div>
        </section>

        {/* 3. Identidade */}
        {!onSetupComplete && (
          <section
            id="online-menu-brand-section"
            title="Logo e capa"
            ref={brandSectionRef}
            className="scroll-mt-4 rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5"
          >
            <div className="mb-4">
              <h3
                className="text-sm font-bold text-koma-foreground"
                style={{ fontFamily: 'var(--koma-font-display)' }}
              >
                3. Identidade
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-koma-muted">
                Logotipo, capa e cor principal. Nada entra no ar até você publicar na seção abaixo.
              </p>
            </div>
            <div className="space-y-4">
              <div className="grid gap-4 lg:grid-cols-2">
                <CardapioAssetUploader
                  type="logo"
                  label="Logotipo do restaurante"
                  compactOnMobile
                  currentUrl={config.logo_url}
                  apiBaseUrl={apiBaseUrl}
                  authHeaders={authHeaders}
                  onChange={() => {}}
                  draft={{
                    disabled: isSaving || preparing,
                    changed: assetDrafts.logo !== undefined,
                    onPrepare: (busy) => setPreparingAssets((current) => ({ ...current, logo: busy })),
                    onSelect: (file) => {
                      void selectAssetDraft('logo', file);
                    },
                  }}
                />
                <CardapioAssetUploader
                  type="banner"
                  label="Banner / capa"
                  compactOnMobile
                  currentUrl={config.banner_url}
                  apiBaseUrl={apiBaseUrl}
                  authHeaders={authHeaders}
                  onChange={() => {}}
                  draft={{
                    disabled: isSaving || preparing,
                    changed: assetDrafts.banner !== undefined,
                    onPrepare: (busy) => setPreparingAssets((current) => ({ ...current, banner: busy })),
                    onSelect: (file) => {
                      void selectAssetDraft('banner', file);
                    },
                  }}
                />
              </div>

              <MenuBrandColor
                value={config.cor_primaria}
                onChange={(hex) => updateConfig('cor_primaria', hex)}
              />
            </div>
          </section>
        )}

        {/* 4. Publicação */}
        <section
          aria-labelledby="online-menu-publish-heading"
          className="online-menu-editor__publish !static !border-koma-border !p-4 !shadow-none sm:!p-5 rounded-2xl border bg-koma-panel"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h3
                id="online-menu-publish-heading"
                className="text-sm font-bold text-koma-foreground"
                style={{ fontFamily: 'var(--koma-font-display)' }}
              >
                {onSetupComplete ? 'Publicação' : '4. Publicação'}
              </h3>
              {feedback ? (
                <p
                  role={feedback.type === 'error' ? 'alert' : 'status'}
                  className="mt-1 inline-flex items-center gap-1.5 text-xs font-semibold"
                  style={{
                    color: feedback.type === 'success' ? 'var(--koma-success-text)' : 'var(--koma-danger-text)',
                  }}
                >
                  {feedback.type === 'success' ? (
                    <CheckCircle2 size={14} className="shrink-0" aria-hidden="true" />
                  ) : (
                    <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
                  )}
                  <span>{feedback.text}</span>
                </p>
              ) : hasUnsavedChanges ? (
                <p className="mt-1 text-xs font-semibold" style={{ color: 'var(--koma-warning-text)' }}>
                  Rascunho com alterações não publicadas. A versão anterior continua no ar até você publicar.
                </p>
              ) : (
                <p className="mt-1 text-xs text-koma-muted">
                  {onSetupComplete
                    ? 'Confira os dados acima para salvar e avançar.'
                    : 'Versão atual no ar · nenhuma alteração pendente no rascunho.'}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {hasUnsavedChanges && (
                <button
                  type="button"
                  disabled={isSaving || preparing}
                  className={styles.secondaryAction}
                  onClick={async () => {
                    if (
                      await actionDialog.ask(
                        'Descartar as alterações locais e carregar a versão publicada?',
                        'Descartar rascunho?',
                        'Descartar',
                      )
                    ) {
                      await loadConfig(true);
                    }
                  }}
                >
                  Descartar rascunho
                </button>
              )}
              <button
                type="button"
                disabled={
                  isSaving ||
                  preparing ||
                  !hasLoadedConfig ||
                  Boolean(loadError) ||
                  (!hasUnsavedChanges && !onSetupComplete)
                }
                onClick={() => void saveConfig()}
                className={styles.profilePublish}
                style={{
                  background: 'var(--koma-action-bg)',
                  color: 'var(--koma-action-text)',
                }}
              >
                {isSaving ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}
                <span>
                  {isSaving
                    ? 'Salvando…'
                    : onSetupComplete
                      ? 'Salvar e continuar'
                      : setupMode
                        ? 'Salvar e voltar para implantação'
                        : 'Salvar e publicar'}
                </span>
              </button>
            </div>
          </div>

          {!setupMode && (
            <div className="mt-4 border-t border-koma-border pt-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <span className="block text-xs font-semibold text-koma-foreground">
                    Cardápio no ar
                  </span>
                  {publicMenuUrlPending ? (
                    <span role="status" className="mt-0.5 block text-xs text-koma-muted">
                      Buscando link publicado…
                    </span>
                  ) : publicUrl ? (
                    <code
                      className="mt-0.5 block truncate text-xs text-koma-muted"
                      style={{ fontFamily: 'var(--font-mono)' }}
                      title={publicUrl}
                    >
                      {publicUrl.replace(/^https?:\/\//, '')}
                    </code>
                  ) : (
                    <span className="mt-0.5 block text-xs text-koma-muted">
                      Link público indisponível
                    </span>
                  )}
                </div>

                {publicUrl && (
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={publicUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={styles.secondaryAction}
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                      <span>Abrir cardápio publicado</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => void copyPublishedLink()}
                      className={styles.secondaryAction}
                    >
                      {linkCopied ? (
                        <CheckCircle2 size={14} aria-hidden="true" />
                      ) : (
                        <Copy size={14} aria-hidden="true" />
                      )}
                      <span>{linkCopied ? 'Link copiado' : 'Copiar link'}</span>
                    </button>
                    <button
                      ref={qrTriggerRef}
                      type="button"
                      aria-haspopup="dialog"
                      aria-expanded={qrOpen}
                      onClick={openQrDialog}
                      className={styles.secondaryAction}
                    >
                      <QrCode size={14} aria-hidden="true" />
                      <span>QR Code</span>
                    </button>
                  </div>
                )}
              </div>

              {shareFeedback && (
                <p
                  role={shareFeedback.kind === 'error' ? 'alert' : 'status'}
                  className="mt-2.5 text-xs font-semibold"
                  style={{
                    color:
                      shareFeedback.kind === 'error'
                        ? 'var(--koma-danger-text)'
                        : 'var(--koma-success-text)',
                  }}
                >
                  {shareFeedback.text}
                </p>
              )}
            </div>
          )}
        </section>
      </fieldset>

      {!setupMode && publicUrl && (
        <dialog
          ref={qrDialogRef}
          aria-labelledby="published-menu-qr-title"
          className={styles.qrDialog}
          onClose={() => {
            setQrOpen(false);
            qrTriggerRef.current?.focus({ preventScroll: true });
          }}
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3
                id="published-menu-qr-title"
                className="text-base font-bold text-koma-foreground"
                style={{ fontFamily: 'var(--koma-font-display)' }}
              >
                QR Code do cardápio publicado
              </h3>
              <p className="mt-1 text-xs text-koma-muted">
                Aponte a câmera ou baixe para balcão, mesa e embalagens.
              </p>
            </div>
            <button
              type="button"
              onClick={closeQrDialog}
              aria-label="Fechar QR Code"
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl border border-koma-border bg-koma-panel text-koma-foreground hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <div
            ref={qrSvgContainerRef}
            className="mx-auto my-4 grid w-fit place-items-center rounded-2xl border border-koma-border bg-koma-card p-3"
          >
            <QRCodeSVG
              value={publicUrl}
              size={196}
              level="M"
              marginSize={3}
              bgColor="#ffffff"
              fgColor="#090a0f"
              title="QR Code do cardápio publicado"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={downloadQrPng}
              className={styles.profilePublish}
              style={{
                background: 'var(--koma-action-bg)',
                color: 'var(--koma-action-text)',
              }}
            >
              <Download size={14} aria-hidden="true" />
              <span>Baixar PNG</span>
            </button>
            <button
              type="button"
              onClick={downloadQrSvg}
              className={styles.secondaryAction}
            >
              <Download size={14} aria-hidden="true" />
              <span>Baixar SVG</span>
            </button>
          </div>
        </dialog>
      )}

      {actionDialog.dialog}
    </div>
  );
}
