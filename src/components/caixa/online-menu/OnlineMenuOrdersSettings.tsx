import { snapshotFetch as fetch } from '../../../utils/snapshotFetch';
import { ONBOARDING_SETUP_MODE_KEY, useUnsavedSetupChanges } from '../../onboarding/setupNavigation';
import { fetchCardapioDigitalConfig, updateCardapioDigitalConfigCache } from './cardapioDigitalConfigClient';
import {
  fetchOnlineOrdersControl,
  invalidateOnlineOrdersControlCache,
} from './onlineOrdersControlClient';
import {
  deriveOnlineAvailability,
  type OnlineAvailabilityStatus,
} from '../../../domain/onlineAvailability';
import '../../shared/komaOperationalOverlays.css';
import { trapOverlayTab } from '../../shared/trapOverlayTab';
import clsx from 'clsx';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Clock3,
  Loader2,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  Save,
  Settings2,
  ShieldAlert,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

type HourRow = {
  id: string;
  days: string;
  hours: string;
};

type OrdersConfig = {
  status_override: string;
  horarios_funcionamento: HourRow[];
  origem_disponibilidade: string | null;
  aceitando_pedidos: boolean | null;
};

type OperationalControlState = {
  paused: boolean;
  updated_at?: string | null;
  pause_reason: string | null;
  pause_until: string | null;
  max_active_orders: number | null;
  auto_pause: boolean;
  auto_accept: boolean;
  counts: {
    analise: number;
    pendente: number;
    producao: number;
    pronto: number;
    active: number;
  };
  capacity_ratio: number | null;
  level: 'normal' | 'high' | 'full' | 'paused';
};

const PAUSE_REASONS = [
  'Cozinha lotada',
  'Falta de equipe',
  'Estoque / manutenção',
  'Encerramento antecipado',
  'Outro motivo operacional',
] as const;

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  publicMenuUrl: string | null;
  subscriptionBlocked?: boolean;
  quickStoreControl?: 'pause' | 'resume' | null;
  onQuickStoreControlConsumed?: (action: 'pause' | 'resume') => boolean;
  onSetupComplete?: () => Promise<void>;
  onSetupDirtyChange?: (dirty: boolean) => void;
  onSetupSavingChange?: (saving: boolean) => void;
}

function AvailabilityStatusIcon({ status }: { status: OnlineAvailabilityStatus }) {
  switch (status) {
    case 'bloqueada_assinatura':
      return <ShieldAlert size={18} aria-hidden="true" />;
    case 'pausada':
      return <PauseCircle size={18} aria-hidden="true" />;
    case 'fechada_horario':
      return <Clock3 size={18} aria-hidden="true" />;
    case 'aberta':
    default:
      return <CheckCircle2 size={18} aria-hidden="true" />;
  }
}

const keyToDays: Record<string, string> = {
  segunda_a_sexta: 'Segunda a Sexta',
  segunda_a_quinta: 'Segunda a Quinta',
  sexta_e_sabado: 'Sexta e Sábado',
  segunda: 'Segunda-feira',
  terca: 'Terça-feira',
  quarta: 'Quarta-feira',
  quinta: 'Quinta-feira',
  sexta: 'Sexta-feira',
  sabado: 'Sábado',
  domingo: 'Domingo',
  domingo_e_feriados: 'Domingos e Feriados',
};

function readSetupMode(): boolean {
  try {
    return sessionStorage.getItem(ONBOARDING_SETUP_MODE_KEY) === '1';
  } catch {
    return false;
  }
}

function parseStructuredValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function normalizeHours(value: unknown): HourRow[] {
  const parsed = parseStructuredValue(value);
  if (Array.isArray(parsed)) {
    return parsed
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry, index) => {
        const item = entry as Record<string, unknown>;
        return {
          id: `existing-${index}`,
          days: String(item.days || '').trim(),
          hours: String(item.hours || '').trim(),
        };
      })
      .filter((row) => row.days || row.hours);
  }
  if (parsed && typeof parsed === 'object') {
    return Object.entries(parsed as Record<string, unknown>)
      .map(([key, value], index) => ({
        id: `existing-${index}`,
        days: keyToDays[key] || key,
        hours: String(value || '').trim(),
      }))
      .filter((row) => row.days || row.hours);
  }
  return [];
}

function normalizeConfig(data: Record<string, unknown>): OrdersConfig {
  return {
    status_override: String(data.status_override || 'Automático'),
    horarios_funcionamento: normalizeHours(data.horarios_funcionamento),
    origem_disponibilidade: typeof data.origem_disponibilidade === 'string' ? data.origem_disponibilidade : null,
    aceitando_pedidos: typeof data.aceitando_pedidos === 'boolean' ? data.aceitando_pedidos : null,
  };
}

function persistedPayload(config: OrdersConfig) {
  return {
    status_override: config.status_override,
    horarios_funcionamento: config.horarios_funcionamento
      .map(({ days, hours }) => ({ days: days.trim(), hours: hours.trim() }))
      .filter((row) => row.days && row.hours),
  };
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="mb-1.5 block text-xs font-semibold text-koma-secondary">
      {children}
    </span>
  );
}

function openInitialSetup() {
  try {
    sessionStorage.removeItem(ONBOARDING_SETUP_MODE_KEY);
  } catch {
    // A navegação continua funcionando sem storage.
  }
  window.location.href = '/ativar?resume=1';
}

export function OnlineMenuOrdersSettings({
  apiBaseUrl,
  authHeaders,
  subscriptionBlocked = false,
  quickStoreControl,
  onQuickStoreControlConsumed,
  onSetupComplete,
  onSetupDirtyChange,
  onSetupSavingChange,
}: Props) {
  const [config, setConfig] = useState<OrdersConfig>({
    status_override: 'Automático',
    horarios_funcionamento: [],
    origem_disponibilidade: null,
    aceitando_pedidos: null,
  });
  const [controlData, setControlData] = useState<OperationalControlState | null>(null);
  const [controlLoadState, setControlLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [pauseDialogOpen, setPauseDialogOpen] = useState(false);
  const [pauseReason, setPauseReason] = useState<string>(PAUSE_REASONS[0]);
  const [customPauseReason, setCustomPauseReason] = useState('');
  const [pauseDuration, setPauseDuration] = useState<15 | 30 | 60 | null>(null);
  const [isMutatingPause, setIsMutatingPause] = useState(false);
  const [pauseError, setPauseError] = useState('');
  const [isSavingAutoAccept, setIsSavingAutoAccept] = useState(false);
  const pauseDialogRef = useRef<HTMLElement>(null);
  const selfDispatchingControlRef = useRef(false);
  const [scheduledOrdersEnabled, setScheduledOrdersEnabled] = useState(false);
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [hasLoadedConfig, setHasLoadedConfig] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  useEffect(() => { onSetupSavingChange?.(isSaving); }, [isSaving, onSetupSavingChange]);
  const [isSavingScheduledOrders, setIsSavingScheduledOrders] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const guidedMode = Boolean(onSetupComplete);
  const setupMode = guidedMode || readSetupMode();
  const authorization = authHeaders.Authorization || authHeaders.authorization || '';

  const loadControl = useCallback(async (force = false) => {
    if (setupMode) return;
    setControlLoadState((current) => (current === 'ready' && !force ? current : 'loading'));
    try {
      const result = await fetchOnlineOrdersControl(apiBaseUrl, authorization, { force });
      if (!result.ok || !result.payload || typeof result.payload !== 'object' || Array.isArray(result.payload)) {
        setControlLoadState('error');
        return;
      }
      const raw = result.payload as Partial<OperationalControlState>;
      setControlData({
        paused: Boolean(raw.paused),
        updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : null,
        pause_reason: typeof raw.pause_reason === 'string' ? raw.pause_reason : null,
        pause_until: typeof raw.pause_until === 'string' ? raw.pause_until : null,
        max_active_orders: typeof raw.max_active_orders === 'number' ? raw.max_active_orders : null,
        auto_pause: Boolean(raw.auto_pause),
        auto_accept: Boolean(raw.auto_accept),
        counts: {
          analise: Number(raw.counts?.analise ?? 0),
          pendente: Number(raw.counts?.pendente ?? 0),
          producao: Number(raw.counts?.producao ?? 0),
          pronto: Number(raw.counts?.pronto ?? 0),
          active: Number(raw.counts?.active ?? 0),
        },
        capacity_ratio: typeof raw.capacity_ratio === 'number' ? raw.capacity_ratio : null,
        level: raw.level === 'high' || raw.level === 'full' || raw.level === 'paused' ? raw.level : 'normal',
      });
      setControlLoadState('ready');
    } catch {
      setControlLoadState('error');
    }
  }, [apiBaseUrl, authorization, setupMode]);

  const loadConfig = useCallback(async () => {
    setIsLoading(true);
    try {
      const [data, scheduledOrdersResponse] = await Promise.all([
        fetchCardapioDigitalConfig<Record<string, unknown>>(apiBaseUrl, authorization),
        guidedMode ? Promise.resolve(null) : fetch(`${apiBaseUrl}/api/restaurant-features/scheduled-orders`, { headers: authHeaders, cache: 'no-store' }),
      ]);
      const scheduledOrdersData = await scheduledOrdersResponse?.json().catch(() => ({})) || {};
      if (scheduledOrdersResponse && !scheduledOrdersResponse.ok) throw new Error(scheduledOrdersData.detail || 'Não foi possível carregar a configuração de agendamento.');
      const next = normalizeConfig(data);
      setConfig(next);
      setHasLoadedConfig(true);
      setScheduledOrdersEnabled(Boolean(scheduledOrdersData.enabled));
      setSavedSnapshot(JSON.stringify(persistedPayload(next)));
    } catch (error) {
      setFeedback({ type: 'error', text: error instanceof Error ? error.message : 'Falha ao carregar o funcionamento.' });
    } finally {
      setIsLoading(false);
    }
  }, [apiBaseUrl, authHeaders, authorization, guidedMode]);

  useEffect(() => {
    void loadConfig();
    if (!setupMode) void loadControl();
  }, [loadConfig, loadControl, setupMode]);

  useEffect(() => {
    if (setupMode) return;
    const onControlUpdated = () => {
      if (selfDispatchingControlRef.current) return;
      invalidateOnlineOrdersControlCache();
      void loadControl(true);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void loadControl(true);
    };
    window.addEventListener('koma_online_order_control_updated', onControlUpdated);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('koma_online_order_control_updated', onControlUpdated);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [loadControl, setupMode]);

  useEffect(() => {
    if (setupMode || !controlData?.paused || !controlData.pause_until) return;
    const deadline = Date.parse(controlData.pause_until);
    if (!Number.isFinite(deadline)) return;
    const delay = Math.max(0, Math.min(2_147_483_647, deadline - Date.now()));
    const timer = window.setTimeout(() => {
      invalidateOnlineOrdersControlCache();
      void loadControl(true);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [setupMode, controlData?.paused, controlData?.pause_until, loadControl]);

  useEffect(() => {
    if (!pauseDialogOpen) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    pauseDialogRef.current?.querySelector<HTMLButtonElement>('[aria-label="Fechar"]')?.focus();
    return () => {
      document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus();
    };
  }, [pauseDialogOpen]);

  const resolvedPauseReason = useMemo(
    () => (pauseReason === 'Outro motivo operacional' ? customPauseReason.trim() : pauseReason),
    [pauseReason, customPauseReason],
  );

  const availability = useMemo(
    () =>
      deriveOnlineAvailability({
        subscriptionBlocked,
        paused: controlData?.paused,
        pauseReason: controlData?.pause_reason,
        pauseUntil: controlData?.pause_until,
        statusOverride: config.status_override,
        horariosFuncionamento: config.horarios_funcionamento,
        origemDisponibilidade: config.origem_disponibilidade,
        aceitandoPedidos: config.aceitando_pedidos,
      }),
    [
      subscriptionBlocked,
      controlData?.paused,
      controlData?.pause_reason,
      controlData?.pause_until,
      config.status_override,
      config.horarios_funcionamento,
      config.origem_disponibilidade,
      config.aceitando_pedidos,
    ],
  );

  useEffect(() => {
    if (!quickStoreControl || !onQuickStoreControlConsumed || isLoading || controlLoadState === 'loading') return;
    if (!onQuickStoreControlConsumed(quickStoreControl)) return;
    if (setupMode || subscriptionBlocked || controlLoadState !== 'ready' || !controlData || !hasLoadedConfig) return;
    // A concurrent pause/reopening must not turn the user's intended action into its opposite.
    if ((quickStoreControl === 'pause') === controlData.paused) return;
    setPauseError('');
    setPauseDialogOpen(true);
  }, [quickStoreControl, onQuickStoreControlConsumed, isLoading, controlLoadState, setupMode, subscriptionBlocked, controlData, hasLoadedConfig]);

  const mutatePause = async (action: 'pause' | 'resume') => {
    if (!controlData || isMutatingPause) return;
    setIsMutatingPause(true);
    setPauseError('');
    invalidateOnlineOrdersControlCache();
    try {
      const response = await fetch(`${apiBaseUrl}/api/online-orders/${action}`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(
          action === 'pause'
            ? {
                reason: resolvedPauseReason,
                duration_minutes: pauseDuration,
                expected_paused: controlData.paused,
                ...(controlData.updated_at ? { expected_updated_at: controlData.updated_at } : {}),
              }
            : {
                reason: 'Reabertura manual em Horários e pedidos',
                expected_paused: controlData.paused,
                ...(controlData.updated_at ? { expected_updated_at: controlData.updated_at } : {}),
              },
        ),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 409) {
        await loadControl(true);
        throw new Error(data.detail || 'O estado do cardápio online mudou. Atualize e tente novamente.');
      }
      if (!response.ok) throw new Error(data.detail || 'Não foi possível atualizar o recebimento de pedidos.');
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        const raw = data as Partial<OperationalControlState>;
        setControlData((current) => ({
          paused: Boolean(raw.paused),
          updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : (current?.updated_at ?? null),
          pause_reason: typeof raw.pause_reason === 'string' ? raw.pause_reason : null,
          pause_until: typeof raw.pause_until === 'string' ? raw.pause_until : null,
          max_active_orders: typeof raw.max_active_orders === 'number' ? raw.max_active_orders : (current?.max_active_orders ?? null),
          auto_pause: typeof raw.auto_pause === 'boolean' ? raw.auto_pause : (current?.auto_pause ?? false),
          auto_accept: typeof raw.auto_accept === 'boolean' ? raw.auto_accept : (current?.auto_accept ?? false),
          counts: raw.counts ?? current?.counts ?? { analise: 0, pendente: 0, producao: 0, pronto: 0, active: 0 },
          capacity_ratio: typeof raw.capacity_ratio === 'number' ? raw.capacity_ratio : (current?.capacity_ratio ?? null),
          level: raw.level === 'high' || raw.level === 'full' || raw.level === 'paused' ? raw.level : 'normal',
        }));
      }
      setPauseDialogOpen(false);
      setFeedback({
        type: 'success',
        text: action === 'pause' ? 'Cardápio online pausado.' : 'Cardápio online reaberto.',
      });
      selfDispatchingControlRef.current = true;
      try {
        window.dispatchEvent(new Event('koma_online_order_control_updated'));
      } finally {
        selfDispatchingControlRef.current = false;
      }
      window.dispatchEvent(new Event('koma_orders_updated'));
    } catch (err) {
      setPauseError(err instanceof Error ? err.message : 'Falha ao atualizar pedidos online.');
    } finally {
      setIsMutatingPause(false);
    }
  };

  const updateAutoAccept = async (enabled: boolean) => {
    if (!controlData || isSavingAutoAccept) return;
    const previous = controlData.auto_accept;
    setControlData((current) => (current ? { ...current, auto_accept: enabled } : current));
    setIsSavingAutoAccept(true);
    invalidateOnlineOrdersControlCache();
    try {
      const response = await fetch(`${apiBaseUrl}/api/online-orders/auto-accept`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || typeof data?.auto_accept !== 'boolean') {
        throw new Error(
          typeof data?.detail === 'string' ? data.detail : 'Não foi possível atualizar o aceite automático.',
        );
      }
      const persisted = Boolean(data.auto_accept);
      const nextUpdatedAt = typeof data.updated_at === 'string' ? data.updated_at : null;
      setControlData((current) => (
        current
          ? {
              ...current,
              auto_accept: persisted,
              ...(nextUpdatedAt ? { updated_at: nextUpdatedAt } : {}),
            }
          : current
      ));
      if (!nextUpdatedAt) {
        await loadControl(true);
      }
      setFeedback({
        type: 'success',
        text: persisted ? 'Aceite automático ativado.' : 'Aceite automático desativado.',
      });
      selfDispatchingControlRef.current = true;
      try {
        window.dispatchEvent(new Event('koma_online_order_control_updated'));
      } finally {
        selfDispatchingControlRef.current = false;
      }
    } catch (error) {
      setControlData((current) => (current ? { ...current, auto_accept: previous } : current));
      setFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : 'Erro ao atualizar o aceite automático.',
      });
    } finally {
      setIsSavingAutoAccept(false);
      invalidateOnlineOrdersControlCache();
    }
  };

  useEffect(() => {
    if (!feedback || feedback.type === 'error') return;
    const timer = window.setTimeout(() => setFeedback(null), 4500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const payload = useMemo(() => persistedPayload(config), [config]);
  const hasUnsavedChanges = JSON.stringify(payload) !== savedSnapshot;
  const automaticWithoutHours = config.status_override === 'Automático' && config.horarios_funcionamento.length === 0;
  const incompleteHours = config.horarios_funcionamento.some(row => !row.days.trim() || !row.hours.trim());
  const markSaved = useUnsavedSetupChanges(setupMode && (hasUnsavedChanges || incompleteHours));
  useEffect(() => { onSetupDirtyChange?.(!isLoading && (hasUnsavedChanges || incompleteHours)); }, [isLoading, hasUnsavedChanges, incompleteHours, onSetupDirtyChange]);
  const legacyOverrideActive = config.status_override !== 'Automático';

  const save = async () => {
    if (guidedMode && !hasLoadedConfig) return;
    if (onSetupComplete && config.horarios_funcionamento.length === 0) {
      setFeedback({ type: 'error', text: 'Adicione ao menos um horário para continuar.' });
      return;
    }
    if (incompleteHours) {
      setFeedback({ type: 'error', text: 'Preencha os dias e o horário de cada linha ou remova a linha incompleta.' });
      return;
    }
    setIsSaving(true);
    try {
      const response = await fetch(`${apiBaseUrl}/api/cardapio-digital/config`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Não foi possível salvar o funcionamento.');
      const authorization = authHeaders.Authorization || authHeaders.authorization || '';
      updateCardapioDigitalConfigCache(apiBaseUrl, authorization, data);
      const next = normalizeConfig(data as Record<string, unknown>);
      setConfig(next);
      setSavedSnapshot(JSON.stringify(persistedPayload(next)));
      setFeedback({ type: 'success', text: 'Funcionamento atualizado.' });
      if (setupMode && next.horarios_funcionamento.length > 0) {
        if (onSetupComplete) await onSetupComplete();
        else openInitialSetup();
        markSaved();
      }
    } catch (error) {
      setFeedback({ type: 'error', text: error instanceof Error ? error.message : 'Erro ao salvar o funcionamento.' });
    } finally {
      setIsSaving(false);
    }
  };

  const updateScheduledOrders = async (enabled: boolean) => {
    const previous = scheduledOrdersEnabled;
    setScheduledOrdersEnabled(enabled);
    setIsSavingScheduledOrders(true);
    try {
      const response = await fetch(`${apiBaseUrl}/api/restaurant-features/scheduled-orders`, {
        method: 'PUT',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || 'Não foi possível atualizar os pedidos agendados.');
      const persistedEnabled = Boolean(data.enabled);
      setScheduledOrdersEnabled(persistedEnabled);
      window.dispatchEvent(new CustomEvent('koma_scheduled_orders_feature_updated', {
        detail: { enabled: persistedEnabled },
      }));
      setFeedback({
        type: 'success',
        text: persistedEnabled ? 'Pedidos agendados ativados.' : 'Pedidos agendados desativados.',
      });
    } catch (error) {
      setScheduledOrdersEnabled(previous);
      setFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : 'Erro ao atualizar os pedidos agendados.',
      });
    } finally {
      setIsSavingScheduledOrders(false);
    }
  };

  if (isLoading) {
    return (
      <div className="grid min-h-[300px] place-items-center rounded-2xl border border-koma-border bg-koma-panel">
        <div className="flex items-center gap-2 text-xs font-semibold text-koma-muted">
          <Loader2 size={16} className="animate-spin" /> Carregando pedidos online…
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 animate-fade-in">
      {!setupMode && (
        <section
          id="online-menu-availability-control"
          data-availability-status={availability.status}
          className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-4"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <div
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border"
                style={{
                  background: availability.tokens.background,
                  borderColor: availability.tokens.border,
                  color: availability.tokens.text,
                }}
              >
                <AvailabilityStatusIcon status={availability.status} />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3
                    className="text-sm font-bold text-koma-foreground"
                    style={{ fontFamily: 'var(--koma-font-display)' }}
                  >
                    Disponibilidade do cardápio online
                  </h3>
                  <span
                    data-testid="online-availability-badge"
                    data-availability-status={availability.status}
                    className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold"
                    style={{
                      background: availability.tokens.background,
                      borderColor: availability.tokens.border,
                      color: availability.tokens.text,
                    }}
                  >
                    {availability.label}
                  </span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-koma-muted">
                  {availability.detail}
                  {controlData ? ` · ${controlData.max_active_orders ? `${controlData.counts.active}/${controlData.max_active_orders}` : controlData.counts.active} pedidos ativos.` : ''}
                </p>
              </div>
            </div>

            {controlLoadState === 'error' ? (
              <button
                type="button"
                onClick={() => void loadControl(true)}
                className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card"
              >
                <RefreshCw size={14} aria-hidden="true" />
                <span>Tentar novamente</span>
              </button>
            ) : (
              <button
                type="button"
                id="online-menu-pause-toggle"
                disabled={controlLoadState === 'loading' || !controlData || availability.status === 'bloqueada_assinatura'}
                onClick={() => {
                  setPauseError('');
                  setPauseDialogOpen(true);
                }}
                className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border px-4 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
                style={
                  controlData?.paused
                    ? {
                        background: 'var(--koma-action-bg)',
                        borderColor: 'var(--koma-action-bg)',
                        color: 'var(--koma-action-text)',
                      }
                    : {
                        background: 'var(--koma-warning-bg)',
                        borderColor: 'var(--koma-warning-border)',
                        color: 'var(--koma-warning-text)',
                      }
                }
              >
                {controlLoadState === 'loading' ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : controlData?.paused ? (
                  <PlayCircle size={15} aria-hidden="true" />
                ) : (
                  <PauseCircle size={15} aria-hidden="true" />
                )}
                <span>{controlData?.paused ? 'Reabrir cardápio online' : 'Pausar cardápio online'}</span>
              </button>
            )}
          </div>

          <div className="border-t border-koma-border pt-4 flex items-center justify-between gap-4" id="online-menu-auto-accept-control">
            <div className="flex min-w-0 items-start gap-3">
              <div
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border"
                style={
                  controlData?.auto_accept
                    ? {
                        background: 'var(--koma-success-bg)',
                        borderColor: 'var(--koma-success-border)',
                        color: 'var(--koma-success-text)',
                      }
                    : {
                        background: 'var(--koma-surface-raised)',
                        borderColor: 'var(--koma-border-default)',
                        color: 'var(--koma-text-secondary)',
                      }
                }
              >
                <Zap size={18} aria-hidden="true" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3
                    className="text-sm font-bold text-koma-foreground"
                    style={{ fontFamily: 'var(--koma-font-display)' }}
                  >
                    Aceite automático
                  </h3>
                  <span
                    data-testid="online-auto-accept-state"
                    className="inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                    style={
                      controlData?.auto_accept
                        ? {
                            background: 'var(--koma-success-bg)',
                            borderColor: 'var(--koma-success-border)',
                            color: 'var(--koma-success-text)',
                          }
                        : {
                            background: 'var(--koma-surface-raised)',
                            borderColor: 'var(--koma-border-default)',
                            color: 'var(--koma-text-secondary)',
                          }
                    }
                  >
                    {controlLoadState === 'loading'
                      ? 'Lendo…'
                      : isSavingAutoAccept
                        ? 'Salvando…'
                        : controlData?.auto_accept
                          ? 'Ativo'
                          : 'Manual'}
                  </span>
                </div>
                <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
                  Quando ativo, pedidos online elegíveis entram direto no Kanban de Vendas sem aprovação manual.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(controlData?.auto_accept)}
              aria-label="Aceitar pedidos online automaticamente"
              disabled={controlLoadState !== 'ready' || !controlData || isSavingAutoAccept}
              onClick={() => void updateAutoAccept(!controlData?.auto_accept)}
              className="relative h-7 w-12 shrink-0 rounded-full border transition disabled:cursor-wait disabled:opacity-60"
              style={
                controlData?.auto_accept
                  ? {
                      background: 'var(--koma-success-bg)',
                      borderColor: 'var(--koma-success-border)',
                    }
                  : {
                      background: 'var(--koma-surface-raised)',
                      borderColor: 'var(--koma-border-default)',
                    }
              }
            >
              <span
                className={clsx(
                  'absolute top-1 h-[18px] w-[18px] rounded-full transition-all',
                  controlData?.auto_accept ? 'left-[25px]' : 'left-1',
                )}
                style={{
                  background: controlData?.auto_accept ? 'var(--koma-action-bg)' : 'var(--koma-text-muted)',
                }}
              />
            </button>
          </div>
        </section>
      )}

      {legacyOverrideActive && (
        <div
          className="flex flex-col gap-3 rounded-2xl border p-3.5 sm:flex-row sm:items-center sm:justify-between"
          style={{
            background: 'var(--koma-warning-bg)',
            borderColor: 'var(--koma-warning-border)',
            color: 'var(--koma-warning-text)',
          }}
        >
          <div className="flex items-start gap-2 text-xs">
            <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              Há uma exceção antiga ativa: <strong>{config.status_override}</strong>. O fluxo atual acompanha o caixa e a pausa operacional dedicada.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setConfig((current) => ({ ...current, status_override: 'Automático' }))}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl border px-3.5 text-xs font-semibold"
            style={{ borderColor: 'var(--koma-warning-border)' }}
          >
            Voltar ao automático
          </button>
        </div>
      )}

      {automaticWithoutHours && (
        <div
          className="flex items-start gap-2 rounded-2xl border p-3.5 text-xs"
          style={{
            background: 'var(--koma-warning-bg)',
            borderColor: 'var(--koma-warning-border)',
            color: 'var(--koma-warning-text)',
          }}
        >
          <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span><strong>Horários ainda não configurados.</strong> Adicione os dias e horários abaixo.</span>
        </div>
      )}

      <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5" id="online-menu-operating-hours">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <div
              className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border"
              style={{
                background: 'var(--koma-success-bg)',
                borderColor: 'var(--koma-success-border)',
                color: 'var(--koma-success-text)',
              }}
            >
              <Clock3 size={18} aria-hidden="true" />
            </div>
            <div>
              <h3
                className="text-sm font-bold text-koma-foreground"
                style={{ fontFamily: 'var(--koma-font-display)' }}
              >
                Horários do cardápio online
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-koma-muted">
                Agenda exibida no cardápio online. Agrupe dias com o mesmo horário, como “Terça a domingo”. Para passar da meia-noite, use “18:00 - 01:00”. Dias fechados podem ficar fora da lista.
              </p>
            </div>
          </div>
          {!setupMode && (
            <button
              type="button"
              onClick={openInitialSetup}
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card"
            >
              <Settings2 size={14} aria-hidden="true" />
              <span>Revisar configuração</span>
            </button>
          )}
        </div>

        {setupMode ? (
          <div className="mt-4 space-y-2.5">
            {config.horarios_funcionamento.map((row) => (
              <div key={row.id} className="grid gap-2.5 rounded-xl border border-koma-border bg-koma-card p-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
                <label>
                  <FieldLabel>Dias</FieldLabel>
                  <input
                    disabled={guidedMode && isSaving}
                    value={row.days}
                    onChange={(event) => setConfig((current) => ({
                      ...current,
                      horarios_funcionamento: current.horarios_funcionamento.map((item) => item.id === row.id ? { ...item, days: event.target.value } : item),
                    }))}
                    className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground outline-none focus:border-koma-border-strong"
                    placeholder="Segunda a Sexta"
                  />
                </label>
                <label>
                  <FieldLabel>Horário</FieldLabel>
                  <input
                    disabled={guidedMode && isSaving}
                    value={row.hours}
                    onChange={(event) => setConfig((current) => ({
                      ...current,
                      horarios_funcionamento: current.horarios_funcionamento.map((item) => item.id === row.id ? { ...item, hours: event.target.value } : item),
                    }))}
                    className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm tabular-nums text-koma-foreground outline-none focus:border-koma-border-strong"
                    placeholder="18:00 - 23:00"
                  />
                </label>
                <button
                  type="button"
                  disabled={guidedMode && isSaving}
                  onClick={() => setConfig((current) => ({
                    ...current,
                    horarios_funcionamento: current.horarios_funcionamento.filter((item) => item.id !== row.id),
                  }))}
                  className="grid h-11 w-11 place-items-center rounded-xl border transition"
                  style={{
                    background: 'var(--koma-danger-bg)',
                    borderColor: 'var(--koma-danger-border)',
                    color: 'var(--koma-danger-text)',
                  }}
                  aria-label={`Remover horário ${row.days}`}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}

            {config.horarios_funcionamento.length === 0 && (
              <div className="rounded-xl border border-dashed border-koma-border p-5 text-center text-xs text-koma-muted">
                Nenhum horário cadastrado ainda.
              </div>
            )}

            <button
              type="button"
              disabled={guidedMode && isSaving}
              onClick={() => setConfig((current) => ({
                ...current,
                status_override: 'Automático',
                horarios_funcionamento: [...current.horarios_funcionamento, { id: `new-${Date.now()}`, days: '', hours: '' }],
              }))}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-koma-border bg-koma-raised px-3.5 text-xs font-semibold text-koma-foreground transition hover:bg-koma-card"
            >
              <Plus size={14} aria-hidden="true" />
              <span>Adicionar horário</span>
            </button>
          </div>
        ) : (
          <div className="mt-4 overflow-hidden rounded-xl border border-koma-border bg-koma-card">
            {config.horarios_funcionamento.length > 0 ? config.horarios_funcionamento.map((row, index) => (
              <div
                key={row.id}
                className={clsx(
                  'flex items-center justify-between gap-4 px-3.5 py-3 text-xs',
                  index > 0 && 'border-t border-koma-border',
                )}
              >
                <span className="font-semibold text-koma-secondary">{row.days}</span>
                <span className="font-semibold tabular-nums text-koma-foreground">{row.hours}</span>
              </div>
            )) : (
              <div className="px-3.5 py-4 text-center text-xs text-koma-muted">Nenhum horário cadastrado.</div>
            )}
          </div>
        )}
      </section>

      {!onSetupComplete && (
        <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <div
                className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border"
                style={{
                  background: 'var(--koma-success-bg)',
                  borderColor: 'var(--koma-success-border)',
                  color: 'var(--koma-success-text)',
                }}
              >
                <CalendarClock size={18} aria-hidden="true" />
              </div>
              <div>
                <h3
                  className="text-sm font-bold text-koma-foreground"
                  style={{ fontFamily: 'var(--koma-font-display)' }}
                >
                  Pedidos agendados
                </h3>
                <p className="mt-1 max-w-2xl text-xs leading-relaxed text-koma-muted">
                  Ative somente se quiser aceitar pedidos para um horário futuro.
                </p>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={scheduledOrdersEnabled}
              aria-label="Permitir pedidos agendados"
              disabled={isSavingScheduledOrders}
              onClick={() => void updateScheduledOrders(!scheduledOrdersEnabled)}
              className="relative h-7 w-12 shrink-0 rounded-full border transition disabled:cursor-wait disabled:opacity-60"
              style={
                scheduledOrdersEnabled
                  ? {
                      background: 'var(--koma-success-bg)',
                      borderColor: 'var(--koma-success-border)',
                    }
                  : {
                      background: 'var(--koma-surface-raised)',
                      borderColor: 'var(--koma-border-default)',
                    }
              }
            >
              <span
                className={clsx(
                  'absolute top-1 h-[18px] w-[18px] rounded-full transition-all',
                  scheduledOrdersEnabled ? 'left-[25px]' : 'left-1',
                )}
                style={{
                  background: scheduledOrdersEnabled ? 'var(--koma-action-bg)' : 'var(--koma-text-muted)',
                }}
              />
            </button>
          </div>
        </section>
      )}

      {(feedback || hasUnsavedChanges || incompleteHours || onSetupComplete) && (
        <div className="flex flex-col gap-2 rounded-2xl border border-koma-border bg-koma-panel p-3 sm:flex-row sm:items-center sm:justify-end">
          {feedback ? (
            <span
              role={feedback.type === 'error' ? 'alert' : 'status'}
              className="mr-auto inline-flex items-center gap-1.5 text-xs font-semibold"
              style={{ color: feedback.type === 'success' ? 'var(--koma-success-text)' : 'var(--koma-danger-text)' }}
            >
              {feedback.type === 'success' ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
              {feedback.text}
            </span>
          ) : (
            <span className="mr-auto text-xs font-semibold" style={{ color: 'var(--koma-warning-text)' }}>
              {hasUnsavedChanges ? 'Alterações ainda não publicadas.' : 'Confira os horários e continue.'}
            </span>
          )}
          {(hasUnsavedChanges || incompleteHours || Boolean(onSetupComplete)) && (
            <button
              type="button"
              disabled={isSaving || (guidedMode && !hasLoadedConfig)}
              onClick={() => void save()}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-xs font-semibold transition disabled:cursor-wait disabled:opacity-70"
              style={{
                background: 'var(--koma-action-bg)',
                color: 'var(--koma-action-text)',
              }}
            >
              {isSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              <span>
                {isSaving
                  ? 'Salvando…'
                  : onSetupComplete
                    ? 'Salvar e continuar'
                    : setupMode
                      ? 'Salvar e voltar para implantação'
                      : 'Salvar automático'}
              </span>
            </button>
          )}
        </div>
      )}
      {pauseDialogOpen && controlData && typeof document !== 'undefined' && createPortal(
        <div
          onClick={(event) => {
            if (event.target === event.currentTarget && !isMutatingPause) setPauseDialogOpen(false);
          }}
          className="cashier-portal ko-overlay fixed inset-0 z-[9999] grid place-items-center p-4"
          style={{ background: 'var(--koma-surface-overlay)' }}
          role="presentation"
        >
          <section
            ref={pauseDialogRef}
            onKeyDown={(event) => {
              trapOverlayTab(event);
              if (event.key === 'Escape' && !isMutatingPause) {
                event.stopPropagation();
                setPauseDialogOpen(false);
              }
            }}
            role="dialog"
            aria-modal="true"
            aria-label={controlData.paused ? 'Reabrir cardápio online' : 'Pausar cardápio online'}
            className="ko-pause w-full max-w-md rounded-3xl border border-koma-border bg-koma-panel p-5 shadow-2xl text-koma-foreground"
          >
            <div className="ko-overlay__header flex items-start justify-between gap-4">
              <img className="ko-overlay__art" src="/brand/cashier/pause-menu-v1.svg" width="56" height="56" alt="" aria-hidden="true" />
              <div>
                <h2 className="mt-1 text-lg font-black" style={{ fontFamily: 'var(--koma-font-display)' }}>
                  {controlData.paused ? 'Reabrir cardápio online' : 'Pausar cardápio online'}
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-koma-muted">
                  {controlData.paused
                    ? 'Novos pedidos voltam a entrar quando o caixa estiver aberto e sincronizado.'
                    : 'Só novas compras no cardápio ficam suspensas. Pedidos recebidos e conversas continuam ativos.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPauseDialogOpen(false)}
                className="rounded-xl border border-koma-border p-2 text-koma-muted hover:text-koma-foreground"
                aria-label="Fechar"
                disabled={isMutatingPause}
              >
                <X size={17} />
              </button>
            </div>

            <div className="ko-pause__counts mt-4 grid grid-cols-4 gap-2 text-center">
              <div><small className="block text-[9px] text-koma-muted">Aguardando</small><strong className="text-sm tabular-nums">{controlData.counts.analise + controlData.counts.pendente}</strong></div>
              <div><small className="block text-[9px] text-koma-muted">Produção</small><strong className="text-sm tabular-nums">{controlData.counts.producao}</strong></div>
              <div><small className="block text-[9px] text-koma-muted">Prontos</small><strong className="text-sm tabular-nums">{controlData.counts.pronto}</strong></div>
              <div><small className="block text-[9px] text-koma-muted">Ativos</small><strong className="text-sm tabular-nums" style={{ color: 'var(--koma-success-text)' }}>{controlData.counts.active}{controlData.max_active_orders ? `/${controlData.max_active_orders}` : ''}</strong></div>
            </div>

            {!controlData.paused && (
              <div className="mt-4 space-y-4">
                <label className="block">
                  <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-koma-muted">Motivo</span>
                  <select
                    value={pauseReason}
                    onChange={(event) => setPauseReason(event.target.value)}
                    className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground outline-none focus:border-koma-border-strong"
                  >
                    {PAUSE_REASONS.map((option) => <option key={option} value={option}>{option}</option>)}
                  </select>
                </label>
                {pauseReason === 'Outro motivo operacional' && (
                  <input
                    value={customPauseReason}
                    onChange={(event) => setCustomPauseReason(event.target.value)}
                    maxLength={160}
                    placeholder="Informe o motivo"
                    className="h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground outline-none focus:border-koma-border-strong"
                  />
                )}
                <div>
                  <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-koma-muted">Duração</span>
                  <div className="grid grid-cols-4 gap-2">
                    {([15, 30, 60, null] as const).map((value) => (
                      <button
                        key={value ?? 'manual'}
                        type="button"
                        aria-pressed={pauseDuration === value}
                        onClick={() => setPauseDuration(value)}
                        className="h-10 rounded-xl border text-xs font-bold transition"
                        style={
                          pauseDuration === value
                            ? {
                                background: 'var(--koma-accent-soft)',
                                borderColor: 'var(--koma-accent-border)',
                                color: 'var(--koma-accent-text)',
                              }
                            : {
                                background: 'var(--koma-surface-raised)',
                                borderColor: 'var(--koma-border-default)',
                                color: 'var(--koma-text-secondary)',
                              }
                        }
                      >
                        {value ? `${value} min` : 'Até abrir'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {pauseError && (
              <div
                className="mt-4 rounded-xl border p-3 text-xs"
                style={{
                  background: 'var(--koma-danger-bg)',
                  borderColor: 'var(--koma-danger-border)',
                  color: 'var(--koma-danger-text)',
                }}
                role="alert"
              >
                {pauseError}
              </div>
            )}

            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setPauseDialogOpen(false)}
                disabled={isMutatingPause}
                className="h-11 flex-1 rounded-xl border border-koma-border bg-koma-raised text-xs font-bold text-koma-foreground hover:bg-koma-card disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void mutatePause(controlData.paused ? 'resume' : 'pause')}
                disabled={isMutatingPause || (!controlData.paused && resolvedPauseReason.length < 3)}
                className="ko-action ko-action--primary flex h-11 flex-[1.4] items-center justify-center gap-2 rounded-xl disabled:opacity-50"
                style={{
                  background: 'var(--koma-action-bg)',
                  color: 'var(--koma-action-text)',
                }}
              >
                {isMutatingPause && <Loader2 size={15} className="animate-spin" />}
                {controlData.paused ? 'Reabrir cardápio online' : 'Pausar cardápio online'}
              </button>
            </div>
          </section>
        </div>,
        document.body,
      )}
    </div>
  );
}
