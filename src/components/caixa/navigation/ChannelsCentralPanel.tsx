import {
  ChevronRight,
  Copy,
  Check,
  ExternalLink,
  Loader2,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Store,
  X,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { trapOverlayTab } from '../../shared/trapOverlayTab';
import { useAvailabilityContext } from '../online-menu/OnlineOrderEmergencyControl';
import { invalidateOnlineOrdersControlCache } from '../online-menu/onlineOrdersControlClient';

const PAUSE_REASONS = [
  'Cozinha lotada',
  'Falta de equipe',
  'Estoque / manutenção',
  'Encerramento antecipado',
  'Outro motivo operacional',
] as const;

const PAUSE_PRESETS: ReadonlyArray<{ label: string; value: 15 | 30 | 60 | null }> = [
  { label: '15 min', value: 15 },
  { label: '30 min', value: 30 },
  { label: '60 min', value: 60 },
  { label: 'Indefinida', value: null },
];

function buildShareText(publicUrl: string, restaurantName?: string | null): string {
  const cleanName = restaurantName?.trim();
  const intro = cleanName
    ? `Confira o cardápio digital de ${cleanName} e faça seu pedido sem fila:`
    : 'Confira nosso cardápio digital e faça seu pedido sem fila:';
  return `${intro} ${publicUrl}`;
}

export interface ChannelsCentralPanelProps {
  panelRef: React.RefObject<HTMLDivElement | null>;
  panelId: string;
  titleId: string;
  isDesktop: boolean;
  popoverCoords: { top: number; left: number };
  displayName: string;
  restaurantId: number | null;
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  hasOnlineMenu: boolean;
  setupMode: boolean;
  subscriptionBlocked: boolean;
  isMultiUnit: boolean;
  hasStoreSwitchToken: boolean;
  onClose: (returnFocus?: boolean) => void;
  onNavigate: (tabId: string) => void;
  onOpenStoreSwitch: () => void;
}

export function ChannelsCentralPanel({
  panelRef,
  panelId,
  titleId,
  isDesktop,
  popoverCoords,
  displayName,
  restaurantId,
  apiBaseUrl,
  authHeaders,
  hasOnlineMenu,
  setupMode,
  subscriptionBlocked,
  isMultiUnit,
  hasStoreSwitchToken,
  onClose,
  onNavigate,
  onOpenStoreSwitch,
}: ChannelsCentralPanelProps) {
  const model = useAvailabilityContext();
  const [pauseFormOpen, setPauseFormOpen] = useState(false);
  const [pauseReason, setPauseReason] = useState<string>(PAUSE_REASONS[0]);
  const [customReason, setCustomReason] = useState('');
  const [pauseDuration, setPauseDuration] = useState<15 | 30 | 60 | null>(30);
  const [isMutating, setIsMutating] = useState(false);
  const [isSavingAutoAccept, setIsSavingAutoAccept] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const statusData = model?.authorized ? model.statusData : null;
  const availability = model?.availability ?? null;
  const statusLoading = Boolean(model?.statusLoading && !statusData);

  const publicMenuUrl = useMemo(() => {
    const slug = model?.menuConfig?.slug;
    const cfgId = model?.menuConfig?.id;
    if (!slug || typeof slug !== 'string') return null;
    if (restaurantId && cfgId && Number(cfgId) !== restaurantId) return null;
    const clean = slug.trim();
    if (!clean) return null;
    return `${window.location.origin}/c/${encodeURIComponent(clean)}`;
  }, [model?.menuConfig?.slug, model?.menuConfig?.id, restaurantId]);

  const resolvedPauseReason = useMemo(() => (
    pauseReason === 'Outro motivo operacional' ? customReason.trim() : pauseReason
  ), [pauseReason, customReason]);

  const canSubmitPause = resolvedPauseReason.length >= 3 && resolvedPauseReason.length <= 160;

  const badgeStyle = statusData && availability
    ? {
      background: availability.tokens.background,
      borderColor: availability.tokens.border,
      color: availability.tokens.text,
    }
    : undefined;

  const dotStyle = statusData && availability
    ? { backgroundColor: availability.tokens.dot }
    : undefined;

  const activeCount = statusData?.counts?.active ?? 0;
  const maxActive = statusData?.max_active_orders ?? null;
  const capacityText = maxActive ? `${activeCount}/${maxActive} ativos` : `${activeCount} ativos`;

  const mutatePause = async (action: 'pause' | 'resume') => {
    if (!model || isMutating || !statusData) return;
    if (action === 'pause' && !canSubmitPause) {
      setFeedback({ kind: 'error', text: 'Informe um motivo entre 3 e 160 caracteres.' });
      return;
    }
    setIsMutating(true);
    setFeedback(null);
    invalidateOnlineOrdersControlCache();
    try {
      const response = await fetch(`${apiBaseUrl}/api/online-orders/${action}`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(
          action === 'pause'
            ? { reason: resolvedPauseReason, duration_minutes: pauseDuration }
            : { reason: 'Reabertura manual pela Central de Canais' },
        ),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof data?.detail === 'string' ? data.detail : 'Não foi possível atualizar o recebimento.');
      }
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        model.applyStatusUpdate(data as Record<string, unknown>);
      }
      setPauseFormOpen(false);
      setCustomReason('');
      setFeedback({
        kind: 'success',
        text: action === 'pause' ? 'Cardápio próprio pausado.' : 'Cardápio próprio retomado.',
      });
      window.dispatchEvent(new Event('koma_online_order_control_updated'));
      window.dispatchEvent(new Event('koma_orders_updated'));
      void model.loadStatus(true);
    } catch (error) {
      setFeedback({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Falha ao atualizar pedidos online.',
      });
    } finally {
      setIsMutating(false);
    }
  };

  const toggleAutoAccept = async () => {
    if (!model || !statusData || typeof statusData.auto_accept !== 'boolean' || isSavingAutoAccept) return;
    const next = !statusData.auto_accept;
    setIsSavingAutoAccept(true);
    setFeedback(null);
    invalidateOnlineOrdersControlCache();
    try {
      const response = await fetch(`${apiBaseUrl}/api/online-orders/auto-accept`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || typeof data?.auto_accept !== 'boolean') {
        throw new Error(typeof data?.detail === 'string' ? data.detail : 'Não foi possível atualizar aceite automático.');
      }
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        model.applyStatusUpdate(data as Record<string, unknown>);
      }
      setFeedback({
        kind: 'success',
        text: data.auto_accept ? 'Aceite automático ativado.' : 'Aceite automático desativado.',
      });
      window.dispatchEvent(new Event('koma_online_order_control_updated'));
      void model.loadStatus(true);
    } catch (error) {
      setFeedback({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Erro ao atualizar aceite automático.',
      });
    } finally {
      setIsSavingAutoAccept(false);
    }
  };

  const copyPublicLink = async () => {
    if (!publicMenuUrl) return;
    try {
      const message = buildShareText(publicMenuUrl, displayName);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(publicMenuUrl);
        setCopiedLink(true);
        setFeedback({ kind: 'success', text: 'Link do cardápio copiado.' });
        window.setTimeout(() => setCopiedLink(false), 1800);
        return;
      }
      setFeedback({ kind: 'success', text: message });
    } catch {
      setFeedback({ kind: 'error', text: 'Não foi possível copiar o link agora.' });
    }
  };

  const navigateAndClose = (tabId: string) => {
    onClose(false);
    onNavigate(tabId);
  };

  return (
    <div
      ref={panelRef}
      id={panelId}
      role="dialog"
      aria-modal={!isDesktop || undefined}
      aria-labelledby={titleId}
      className={isDesktop ? 'cashier-channels-panel cashier-channels-panel--popover' : 'cashier-channels-panel'}
      style={isDesktop ? { top: `${popoverCoords.top}px`, left: `${popoverCoords.left}px` } : undefined}
      onKeyDown={(event) => {
        if (!isDesktop) trapOverlayTab(event);
      }}
      onClick={(event) => event.stopPropagation()}
      data-testid="channels-central-panel"
    >
      <div className="cashier-channels-panel__header">
        <div className="min-w-0">
          <h3 id={titleId} className="cashier-channels-panel__title truncate">{displayName}</h3>
          <p className="cashier-channels-panel__subtitle">Central operacional de canais</p>
        </div>
        <button
          type="button"
          className="cashier-channels-panel__close"
          onClick={() => onClose(true)}
          aria-label="Fechar central de canais"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      {feedback && (
        <p
          role={feedback.kind === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className="mt-3 rounded-lg border px-3 py-2 text-xs font-medium"
          style={feedback.kind === 'error'
            ? {
              background: 'var(--koma-danger-bg)',
              borderColor: 'var(--koma-danger-border)',
              color: 'var(--koma-danger-text)',
            }
            : {
              background: 'var(--koma-accent-soft)',
              borderColor: 'var(--koma-accent-border)',
              color: 'var(--koma-accent-text)',
            }}
        >
          {feedback.text}
        </p>
      )}

      {!setupMode && hasOnlineMenu && (
        <section className="cashier-channels-section" aria-label="Cardápio próprio">
          <span className="cashier-channels-section__label">Cardápio próprio</span>

          {!model?.authorized ? (
            <p className="cashier-channels-detail">
              Seu perfil não tem permissão para consultar ou alterar pedidos online.
            </p>
          ) : !statusData ? (
            <div className="mt-2 flex items-center justify-between gap-2">
              <span className="text-xs text-[var(--koma-text-muted)]">
                {statusLoading ? 'Sincronizando disponibilidade…' : 'Estado temporariamente indisponível.'}
              </span>
              <button
                type="button"
                className="cashier-channels-btn"
                disabled={statusLoading}
                onClick={() => {
                  model.setStatusLoading(true);
                  void model.loadStatus(true);
                }}
              >
                {statusLoading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
                <span>Atualizar</span>
              </button>
            </div>
          ) : (
            <>
              <div className="cashier-channels-status-row">
                <span
                  className="cashier-channels-status-pill"
                  data-testid="channels-central-status-badge"
                  data-availability-status={availability?.status}
                  style={badgeStyle}
                >
                  <span className="cashier-channels-trigger__dot" style={dotStyle} aria-hidden="true" />
                  <span>{availability?.label}</span>
                </span>
                <span className="cashier-channels-meta" style={{ marginTop: 0 }}>{capacityText}</span>
              </div>

              {availability?.detail && (
                <p className="cashier-channels-detail">{availability.detail}</p>
              )}

              {!subscriptionBlocked && availability?.status !== 'bloqueada_assinatura' && (
                <div className="cashier-channels-actions">
                  {statusData.paused ? (
                    <button
                      type="button"
                      className="cashier-channels-btn cashier-channels-btn--primary flex-1"
                      disabled={isMutating}
                      onClick={() => void mutatePause('resume')}
                      data-testid="channels-central-resume-btn"
                    >
                      {isMutating ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <PlayCircle size={15} aria-hidden="true" />}
                      <span>Retomar pedidos</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="cashier-channels-btn cashier-channels-btn--warning flex-1"
                      disabled={isMutating}
                      onClick={() => {
                        setPauseFormOpen((prev) => !prev);
                        setFeedback(null);
                      }}
                      aria-expanded={pauseFormOpen}
                      data-testid="channels-central-pause-toggle"
                    >
                      <PauseCircle size={15} aria-hidden="true" />
                      <span>Pausar pedidos</span>
                    </button>
                  )}
                </div>
              )}

              {pauseFormOpen && !statusData.paused && (
                <div className="cashier-channels-pause-form" data-testid="channels-central-pause-form">
                  <label className="text-xs font-semibold text-[var(--koma-text-secondary)]">
                    Motivo da pausa
                    <select
                      className="cashier-channels-input mt-1"
                      value={pauseReason}
                      onChange={(event) => setPauseReason(event.target.value)}
                    >
                      {PAUSE_REASONS.map((option) => (
                        <option key={option} value={option}>{option}</option>
                      ))}
                    </select>
                  </label>

                  {pauseReason === 'Outro motivo operacional' && (
                    <label className="text-xs font-semibold text-[var(--koma-text-secondary)]">
                      Descreva o motivo (3 a 160 caracteres)
                      <input
                        type="text"
                        className="cashier-channels-input mt-1"
                        maxLength={160}
                        value={customReason}
                        onChange={(event) => setCustomReason(event.target.value)}
                        placeholder="Ex.: Falta temporária de entregadores"
                      />
                    </label>
                  )}

                  <div>
                    <span className="block text-xs font-semibold text-[var(--koma-text-secondary)]">Duração</span>
                    <div className="cashier-channels-presets mt-1" role="group" aria-label="Duração da pausa">
                      {PAUSE_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          className="cashier-channels-preset"
                          aria-pressed={pauseDuration === preset.value}
                          onClick={() => setPauseDuration(preset.value)}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="cashier-channels-btn flex-1"
                      disabled={isMutating}
                      onClick={() => setPauseFormOpen(false)}
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      className="cashier-channels-btn cashier-channels-btn--warning flex-1"
                      disabled={isMutating || !canSubmitPause}
                      onClick={() => void mutatePause('pause')}
                      data-testid="channels-central-confirm-pause"
                    >
                      {isMutating && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                      <span>Confirmar pausa</span>
                    </button>
                  </div>
                </div>
              )}

              {typeof statusData.auto_accept === 'boolean' && (
                <div className="cashier-channels-switch-row">
                  <div className="min-w-0">
                    <span className="block text-xs font-semibold text-[var(--koma-text-primary)]">Aceite automático</span>
                    <span className="block text-[11px] text-[var(--koma-text-muted)]">
                      {statusData.auto_accept ? 'Ativo para novos pedidos online' : 'Manual — aguarda confirmação'}
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={statusData.auto_accept}
                    aria-label="Aceitar pedidos online automaticamente"
                    disabled={isSavingAutoAccept}
                    className="cashier-channels-switch"
                    onClick={() => void toggleAutoAccept()}
                    data-testid="channels-central-auto-accept"
                  >
                    <span className="cashier-channels-switch__thumb" aria-hidden="true" />
                  </button>
                </div>
              )}

              <div className="mt-3 space-y-1 border-t border-[var(--koma-border-subtle)] pt-2">
                <button
                  type="button"
                  className="cashier-channels-link-row"
                  onClick={() => navigateAndClose('online_pedidos')}
                >
                  <span>Horários e pedidos</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="cashier-channels-link-row"
                  onClick={() => navigateAndClose('online_entrega')}
                >
                  <span>Entrega e áreas</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
                {publicMenuUrl && (
                  <div className="flex items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      className="cashier-channels-btn flex-1"
                      onClick={() => void copyPublicLink()}
                    >
                      {copiedLink ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                      <span>{copiedLink ? 'Copiado' : 'Copiar link'}</span>
                    </button>
                    <a
                      href={publicMenuUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="cashier-channels-btn"
                      aria-label="Abrir cardápio público em nova aba"
                    >
                      <ExternalLink size={14} aria-hidden="true" />
                      <span>Abrir</span>
                    </a>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      )}

      <section className="cashier-channels-section" aria-label="Integrações">
        <span className="cashier-channels-section__label">Integrações</span>
        <p className="cashier-channels-detail">
          Consulte conexões de iFood e avisos de WhatsApp na área de integrações.
        </p>
        <div className="mt-1">
          <button
            type="button"
            className="cashier-channels-link-row"
            onClick={() => navigateAndClose('config_integracoes')}
          >
            <span>Abrir integrações</span>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </div>
      </section>

      {isMultiUnit && hasStoreSwitchToken && (
        <section className="cashier-channels-section" aria-label="Unidades">
          <button
            type="button"
            className="cashier-channels-link-row"
            onClick={onOpenStoreSwitch}
          >
            <span className="inline-flex items-center gap-2">
              <Store size={15} aria-hidden="true" />
              <span>Minhas lojas</span>
            </span>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </section>
      )}
    </div>
  );
}
export default ChannelsCentralPanel;
