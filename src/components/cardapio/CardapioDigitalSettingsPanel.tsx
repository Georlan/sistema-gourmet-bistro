import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  Save,
} from 'lucide-react';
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
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  publicMenuUrl?: string | null;
  publicMenuUrlPending?: boolean;
  activeSection: CardapioDigitalSettingsSection;
  visible?: boolean;
  onSectionChange: (section: CardapioDigitalSettingsSection) => void;
  onOpenSharing?: () => void;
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

const StoreMenuPreview = React.lazy(() => import('./StoreMenuPreview'));

export function CardapioDigitalSettingsPanel({
  apiBaseUrl,
  authHeaders,
  activeSection,
  onSectionChange,
  onOpenSharing,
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

  const [isLoading, setIsLoading] = useState(true);
  const [hasLoadedConfig, setHasLoadedConfig] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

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
    };
  }, []);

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

  return (
    <div
      className="online-menu-editor space-y-4 text-left"
      style={onSetupComplete ? { paddingBottom: 0 } : undefined}
    >
      {setupMode && !onSetupComplete && (
        <header className="online-menu-editor__header rounded-2xl border border-koma-border bg-koma-panel px-4 py-4 sm:px-5">
          <div className="min-w-0">
            <h2
              className="text-base font-bold text-koma-foreground"
              style={{ fontFamily: 'var(--koma-font-display)' }}
            >
              Dados do restaurante
            </h2>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
              Informe nome público, WhatsApp e endereço. Essas informações aparecem no cardápio online.
            </p>
          </div>
        </header>
      )}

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
              Cadastro único da loja (atualiza o cardápio público, Minhas lojas e o painel).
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
              <div className="sm:col-span-2">
                <label htmlFor="store-profile-slogan">
                  <FieldLabel>Slogan</FieldLabel>
                </label>
                <input
                  id="store-profile-slogan"
                  aria-describedby="store-profile-slogan-hint"
                  value={config.subtitulo}
                  onChange={(event) => updateConfig('subtitulo', event.target.value)}
                  maxLength={180}
                  className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3.5 text-sm text-koma-foreground outline-none focus:border-koma-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                  placeholder="Ex.: Pizza artesanal no forno a lenha"
                />
                <p id="store-profile-slogan-hint" className="mt-1.5 text-xs text-koma-muted">
                  Frase curta exibida logo abaixo do nome no topo do cardápio.
                </p>
              </div>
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
              <div className="sm:col-span-2">
                <label htmlFor="store-profile-description">
                  <FieldLabel>Descrição</FieldLabel>
                </label>
                <textarea
                  id="store-profile-description"
                  aria-describedby="store-profile-description-hint"
                  value={config.sobre_nos}
                  onChange={(event) => updateConfig('sobre_nos', event.target.value)}
                  maxLength={900}
                  rows={3}
                  className="w-full resize-y rounded-xl border border-koma-border bg-koma-input px-3.5 py-2.5 text-sm leading-relaxed text-koma-foreground outline-none focus:border-koma-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
                  placeholder="Conte brevemente a história, especialidades ou diferenciais da casa."
                />
                <div className="mt-1.5 flex items-center justify-between gap-3">
                  <p id="store-profile-description-hint" className="text-xs text-koma-muted">
                    Texto institucional exibido na aba &ldquo;Sobre a loja&rdquo; do cardápio.
                  </p>
                  <span className="shrink-0 text-xs tabular-nums text-koma-muted">
                    {config.sobre_nos.length}/900
                  </span>
                </div>
              </div>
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

        {/* Identidade de rascunho na implantação, sem catálogo fictício ou publicação. */}
        {onSetupComplete && (
          <aside aria-label="Prévia da identidade do cardápio" className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5">
            <h3 className="text-sm font-bold text-koma-foreground" style={{ fontFamily: 'var(--koma-font-display)' }}>
              Prévia da identidade
            </h3>
            <div className="mt-3 flex min-w-0 items-center gap-3 rounded-xl border border-koma-border bg-koma-raised p-3">
              {config.logo_url && <img src={config.logo_url} alt="" className="h-11 w-11 shrink-0 rounded-lg object-cover" />}
              <div className="min-w-0">
                <p className="break-words text-base font-bold text-koma-foreground">{config.nome.trim() || 'Nome público do restaurante'}</p>
                {config.endereco.trim() && <p className="mt-1 break-words text-xs text-koma-secondary">{config.endereco}</p>}
              </div>
            </div>
            <p className="mt-2 text-xs text-koma-muted">Prévia de rascunho: não publica nem libera pedidos.</p>
          </aside>
        )}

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
              <fieldset disabled={isSaving} className="grid gap-4 text-sm sm:grid-cols-2">
                <legend className="mb-3 font-semibold">Identidade do cardápio</legend>
                <label>Cor de fundo
                  <input type="color" className="mt-1 block h-11 w-full" value={config.cor_fundo}
                    onChange={e => updateConfig('cor_fundo', e.target.value)} />
                  <span className="text-xs text-koma-muted">O fundo se ajusta para manter a leitura nos dois modos.</span>
                </label>
                <label>Fonte dos títulos
                  <select className="mt-1 block h-11 w-full rounded-xl bg-koma-input px-3" value={config.tema_cardapio.fonte}
                    onChange={e => updateConfig('tema_cardapio', { ...config.tema_cardapio, fonte: e.target.value as typeof config.tema_cardapio.fonte })}>
                    <option value="display">Space Grotesk</option><option value="serif">Serifada</option><option value="inter">Inter</option>
                  </select>
                </label>
                <label>Cantos dos cards
                  <select className="mt-1 block h-11 w-full rounded-xl bg-koma-input px-3" value={config.tema_cardapio.raio}
                    onChange={e => updateConfig('tema_cardapio', { ...config.tema_cardapio, raio: Number(e.target.value) as 8 | 16 | 24 })}>
                    <option value="8">Discretos</option><option value="16">Médios</option><option value="24">Arredondados</option>
                  </select>
                </label>
                <label>Estilo da capa
                  <select className="mt-1 block h-11 w-full rounded-xl bg-koma-input px-3" value={config.tema_cardapio.capa}
                    onChange={e => updateConfig('tema_cardapio', { ...config.tema_cardapio, capa: e.target.value === 'cor' ? 'cor' : 'foto' })}>
                    <option value="foto">Foto da capa</option><option value="cor">Cor da marca</option>
                  </select>
                </label>
                <label>Entrega estimada em minutos (opcional)
                  <input className="mt-1 block h-11 w-full rounded-xl bg-koma-input px-3" type="number" inputMode="numeric" min={1} max={720}
                    value={config.tema_cardapio.entrega_minutos ?? ''}
                    onChange={e => updateConfig('tema_cardapio', { ...config.tema_cardapio, entrega_minutos: e.target.value ? Math.min(720, Math.max(1, Math.round(Number(e.target.value)))) : null })} />
                </label>
              </fieldset>
              <React.Suspense
                fallback={
                  <div className="mx-auto flex h-[764px] w-full max-w-[390px] items-center justify-center rounded-2xl ring-1 ring-koma-border text-sm text-koma-muted">
                    <p role="status">Carregando prévia…</p>
                  </div>
                }
              >
                <StoreMenuPreview config={config} apiBaseUrl={apiBaseUrl} />
              </React.Suspense>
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
                  Rascunho não publicado · a versão anterior continua no ar até você salvar.
                </p>
              ) : (
                <p className="mt-1 text-xs text-koma-muted">
                  {onSetupComplete
                    ? 'Confira os dados acima para salvar e avançar.'
                    : 'Versão atual no ar · nenhuma alteração pendente no rascunho.'}
                </p>
              )}
              {!onSetupComplete && (
                <p className="mt-1.5 max-w-2xl text-xs leading-relaxed text-koma-muted">
                  Dados, logo, capa e cor são publicados juntos ao salvar. Enquanto estiver em rascunho ou se ocorrer falha, a versão atual no ar e o rascunho permanecem intactos.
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

          {!setupMode && onOpenSharing && (
            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-koma-border pt-3">
              <span className="text-xs text-koma-muted">
                Link público, QR Code e convite pronto ficam na aba Divulgação.
              </span>
              <button
                type="button"
                onClick={onOpenSharing}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-xs font-semibold text-koma-foreground underline underline-offset-4 transition hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]"
              >
                <span>Ir para Divulgação (link e QR)</span>
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </div>
          )}
        </section>
      </fieldset>

      {actionDialog.dialog}
    </div>
  );
}
