import { useActionDialog, userMessage } from '../shared/useActionDialog';
import { canReplaceSource, readyReplacement, confirmComputerReplacement, confirmedReplacement, transferComputerPrimary } from './computerReplacement';
import { useIdleReconciliation } from '../caixa/realtime/useIdleReconciliation';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  Printer,
  RefreshCw,
  Usb
} from 'lucide-react';
import { parseBackendTimestamp } from '../../utils/dateTime';
import { createPrintActionRequests, PRINT_ACTION_UNCONFIRMED } from '../../utils/printActionRequest';
import { useLocalPrintAgent } from './useLocalPrintAgent';
import { WindowsPrintDownload } from './WindowsPrintDownload';
import { AndroidPrintSetup, confirmStoredMobileAgent, readPendingMobileAgent, readStoredMobileAgent } from './AndroidPrintSetup';
import { isAndroidPrintClient } from './androidPrintLinks';
import { PrintDestinationRouting } from './PrintDestinationRouting';

interface DetectedPrinter {
  name: string;
  connection: 'usb' | 'bluetooth' | 'network' | 'unknown';
  uri: string | null;
  address?: string | null;
  cups_queue?: string | null;
  is_default: boolean;
  available: boolean;
  present?: boolean;
  configured?: boolean;
  paired?: boolean;
  trusted?: boolean;
  connected?: boolean;
  spp?: boolean;
  dispatchable?: boolean;
  detected_paper_width_mm?: 58 | 80 | null;
  paper_detection_source?: 'model_hint' | 'unknown' | null;
}

interface PrinterEndpointReport {
  id: string;
  name: string;
  display_name?: string | null;
  transport: string;
  address?: string | null;
  protocol?: string;
  options?: Record<string, unknown>;
}

interface AgentCommand {
  id: string;
  action: 'connect_usb' | 'test_bluetooth';
  printer_name: string | null;
  printer_uri: string | null;
  requested_at: string;
}

interface AgentCommandResult {
  id: string;
  success: boolean;
  code: string;
  message: string;
  printer_name: string | null;
  completed_at: string;
}

interface PrintAgentHealth {
  agent_id: string;
  online: boolean;
  is_primary?: boolean;
  last_seen_at: string | null;
  seconds_since_heartbeat: number | null;
  diagnostics_fresh?: boolean;
  diagnostics_age_seconds?: number | null;
  physical_printer_present?: boolean;
  printer_ready?: boolean;
  has_multiple_print_queues?: boolean;
  ready_printer_count?: number;
  supports_usb_commands?: boolean;
  supports_bluetooth_test?: boolean;
  printer_diagnostics: {
    adapter: string;
    platform: string;
    agent_version?: string;
    printers: DetectedPrinter[];
    endpoints?: PrinterEndpointReport[];
    destinations?: Record<string, string>;
    default_printer: string | null;
    error: string | null;
  } | null;
  diagnostics_updated_at: string | null;
  pending_command: AgentCommand | null;
  command_requested_at: string | null;
  last_command_result: AgentCommandResult | null;
  command_completed_at: string | null;
}

interface PrintJobHistory {
  id: string;
  document_type: string;
  destination: string;
  source_type: string;
  source_id: string;
  origin_kind?: 'automatic' | 'manual' | 'manual_reprint' | 'test';
  origin_label?: string;
  reference: string;
  order_number: string | null;
  table_number: string | null;
  status: string;
  display_status: string;
  accepted_by_spooler: boolean;
  physical_confirmation: 'not_available' | null;
  attempts: number;
  agent_id: string | null;
  printer_name: string | null;
  last_error: string | null;
  created_at: string | null;
  printed_at: string | null;
  age_seconds: number | null;
  delayed: boolean;
  is_reprint: boolean;
  can_reprint: boolean;
  can_retry?: boolean;
}

interface PrintMonitorResponse {
  restaurante_id?: number;
  generated_at: string;
  history_date: string;
  history_limit: number;
  queue_limit: number;
  history_timezone: string;
  online_threshold_seconds: number;
  command_timeout_seconds?: number;
  delay_threshold_seconds: number;
  max_unresolved_age_seconds?: number;
  expired_jobs?: number;
  physical_completion_tracking: boolean;
  agents: PrintAgentHealth[];
  summary: {
    online_agents: number;
    active_agents: number;
    has_primary_agent?: boolean;
    primary_agent_id?: string | null;
    pending: number;
    claimed: number;
    printing: number;
    failed: number;
    failed_today?: number;
    delayed: number;
    ready_printers?: number;
    printer_ready?: boolean;
    queue_origins?: {
      automatic: number;
      manual: number;
      manual_reprint: number;
      test: number;
    };
    oldest_unresolved_seconds: number | null;
  };
  jobs: PrintJobHistory[];
  history_jobs: PrintJobHistory[];
  queue_jobs: PrintJobHistory[];
  latest_spooler_success: {
    job_id: string;
    reference: string;
    printer_name: string | null;
    printed_at: string | null;
    age_seconds: number | null;
  } | null;
}

interface PrintMonitorPanelProps {
  isWsConnected?: boolean;
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onTestPrint?: (agentId: string) => void | Promise<void>;
  testInProgress?: boolean;
  children?: React.ReactNode | ((context: { activePaperWidthMm?: number }) => React.ReactNode);
}

type DiagnosticTone = 'success' | 'warning' | 'danger' | 'neutral';

const STATUS_LABELS: Record<string, string> = {
  pending: 'Na fila',
  claimed: 'Reservado',
  printing: 'Enviando',
  spooler_accepted: 'Envio aceito',
  failed: 'Falhou',
  failed_archived: 'Falha arquivada',
  cancelled: 'Cancelado',
  expired: 'Expirado'
};

const STATUS_STYLES: Record<string, string> = {
  pending: 'koma-badge-info',
  claimed: 'koma-badge-warning',
  printing: 'koma-badge-warning',
  spooler_accepted: 'koma-badge-success',
  failed: 'koma-badge-danger',
  failed_archived: 'border border-koma-border bg-koma-raised text-koma-muted',
  cancelled: 'border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300',
  expired: 'koma-badge-warning'
};

const dateTimeFormatter = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});

function formatAge(seconds: number | null): string {
  if (seconds === null) return 'sem contato';
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}min`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

function formatDate(value: string | null): string {
  if (!value) return '—';
  const date = parseBackendTimestamp(value);
  return date ? dateTimeFormatter.format(date) : '—';
}

function jobActivityTimestamp(job: PrintJobHistory): number {
  const printedAt = parseBackendTimestamp(job.printed_at)?.getTime();
  if (Number.isFinite(printedAt)) return printedAt as number;
  const createdAt = parseBackendTimestamp(job.created_at)?.getTime();
  return Number.isFinite(createdAt) ? createdAt as number : 0;
}

function friendlyDocumentType(value: string): string {
  if (value === 'producao') return 'Produção';
  return value.replaceAll('_', ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}

function friendlyPrintFailure(error: string | null) {
  const detail = (error || '').toLowerCase();
  if (/offline|desconectad|não conectad|indisponível|not found|não encontrad/.test(detail)) {
    return 'Confira a conexão e se a impressora está ligada.';
  }
  if (/paper|papel/.test(detail)) return 'Confira o papel e a tampa da impressora.';
  return 'Confira a impressora e se esta via saiu no papel.';
}

function friendlyQueueOrigin(job: PrintJobHistory): string {
  if (job.origin_label) return job.origin_label;
  if (job.is_reprint || job.source_type === 'reimpressao') return 'Reimpressão manual';
  if (job.source_type?.startsWith('teste')) return 'Teste';
  return 'Origem não identificada';
}

function friendlyPrinterName(value: string | null): string {
  if (!value) return 'Não identificada';
  const normalized = value.trim().toLocaleLowerCase('pt-BR');
  if (['padrão', 'padrao', 'default', 'auto', 'automática', 'automatica'].includes(normalized)) {
    return 'Impressora principal';
  }
  return value;
}

function getFriendlyTransportBadge(transport?: string, connection?: string): { label: string; badgeClass: string } {
  const key = (transport || connection || '').toLowerCase();
  if (key === 'bluetooth_rfcomm' || key === 'bluetooth' || key === 'bt') {
    return {
      label: 'Bluetooth',
      badgeClass: 'koma-badge-info border border-sky-400/40 text-sky-700 dark:text-sky-300'
    };
  }
  if (key === 'tcp' || key === 'network') {
    return {
      label: 'Rede',
      badgeClass: 'koma-badge-info border border-teal-400/40 text-teal-700 dark:text-teal-300'
    };
  }
  if (key === 'usb_direct' || key === 'usb') {
    return {
      label: 'USB',
      badgeClass: 'koma-badge-success border border-emerald-400/40 text-emerald-700 dark:text-emerald-300'
    };
  }
  return {
    label: 'Impressora',
    badgeClass: 'koma-badge-neutral border border-zinc-400/30'
  };
}

function getTransportBadge(transport?: string, connection?: string): { label: string; badgeClass: string } {
  const key = (transport || connection || '').toLowerCase();
  if (key === 'bluetooth_rfcomm' || key === 'bluetooth') {
    return {
      label: 'Bluetooth SPP',
      badgeClass: 'koma-badge-info border border-sky-400/40 text-sky-700 dark:text-sky-300'
    };
  }
  if (key === 'cups') {
    return {
      label: 'CUPS',
      badgeClass: 'koma-badge-neutral border border-indigo-400/40 text-indigo-700 dark:text-indigo-300'
    };
  }
  if (key === 'windows_spooler') {
    return {
      label: 'Spooler',
      badgeClass: 'koma-badge-neutral border border-purple-400/40 text-purple-700 dark:text-purple-300'
    };
  }
  if (key === 'tcp' || key === 'network') {
    return {
      label: 'Rede TCP',
      badgeClass: 'koma-badge-info border border-teal-400/40 text-teal-700 dark:text-teal-300'
    };
  }
  if (key === 'usb_direct' || key === 'usb') {
    return {
      label: 'USB',
      badgeClass: 'koma-badge-success border border-emerald-400/40 text-emerald-700 dark:text-emerald-300'
    };
  }
  return {
    label: transport || connection || 'Impressora',
    badgeClass: 'koma-badge-neutral border border-zinc-400/30'
  };
}

function friendlyUsbConnectionError(status: number, detail?: string): string {
  if (detail) return detail;
  if (status === 409) {
    return (
      'Não foi possível preparar a conexão USB. Tente novamente; '
      + 'se continuar, contate o suporte.'
    );
  }
  return (
    'Não foi possível procurar a impressora USB. Verifique a conexão '
    + 'e tente novamente.'
  );
}

function isMobileClientDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/i.test(navigator.userAgent))
  );
}

function isOperationalPrintSession(): boolean {
  try {
    return !sessionStorage.getItem('koma_support_session');
  } catch {
    return false;
  }
}

export function PrintMonitorPanel(props: PrintMonitorPanelProps) {
  // Remount on tenant/auth changes: an A → B → A switch must invalidate even
  // the old A callbacks, not just responses from B.
  const scope = JSON.stringify([props.apiBaseUrl, Object.entries(props.authHeaders)
    .map(([name, value]) => [name.toLowerCase(), value] as const)
    .sort(([a], [b]) => a.localeCompare(b))]);
  return <ScopedPrintMonitorPanel key={scope} {...props} connectionScope={scope} />;
}

function ScopedPrintMonitorPanel({
  isWsConnected = false,
  apiBaseUrl,
  authHeaders,
  onTestPrint,
  testInProgress = false,
  children,
  connectionScope,
}: PrintMonitorPanelProps & { connectionScope: string }) {
  const actionDialog = useActionDialog(connectionScope);
  const clientNavigator = typeof navigator === 'undefined' ? undefined
    : navigator as Navigator & { userAgentData?: { platform?: string } };
  const isAndroidClient = isAndroidPrintClient(clientNavigator);
  const isMobileClient = isAndroidClient || isMobileClientDevice();
  const isWindowsClient = Boolean(!isMobileClient && clientNavigator
    && !/Windows Phone/i.test(clientNavigator.userAgent)
    && (clientNavigator.userAgentData?.platform === 'Windows' || /Windows NT/i.test(clientNavigator.userAgent)));
  const activeScopeRef = useRef(connectionScope);
  const monitorRequestRef = useRef<AbortController | null>(null);
  const latestValidMonitorRef = useRef<PrintMonitorResponse | null>(null);
  useEffect(() => {
    activeScopeRef.current = connectionScope;
    return () => {
      activeScopeRef.current = '';
      const request = monitorRequestRef.current;
      monitorRequestRef.current = null;
      request?.abort();
    };
  }, [connectionScope]);
  const [monitorSnapshot, setMonitorSnapshot] = useState<{ scope: string; data: PrintMonitorResponse } | null>(null);
  const monitorData = monitorSnapshot?.scope === connectionScope ? monitorSnapshot.data : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const firstMonitorReadPending = !monitorData && !error;
  const [actionMessage, setActionMessage] = useState('');
  const [actionSuccessful, setActionSuccessful] = useState<boolean | null>(null);
  const requestingCommandRef = useRef(false);
  const [pendingCommandId, setPendingCommandId] = useState<string | null>(null);
  const [expiredCommandId, setExpiredCommandId] = useState<string | null>(null);
  const [startingAgent, setStartingAgent] = useState(false);
  const startingAgentRef = useRef(false);
  const [printActionRequests] = useState(createPrintActionRequests);
  const [busyPrintJobIds, setBusyPrintJobIds] = useState<ReadonlySet<string>>(() => new Set());
  const recoveringJobIdsRef = useRef(new Set<string>());
  const markPrintJobsBusy = (jobIds: string[], busy: boolean) => {
    setBusyPrintJobIds(current => {
      const next = new Set(current);
      jobIds.forEach(jobId => { if (busy) next.add(jobId); else next.delete(jobId); });
      return next;
    });
  };
  const [showAllQueue, setShowAllQueue] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const viewId = useId();
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyStatus, setHistoryStatus] = useState('all');
  const [reprintFeedback, setReprintFeedback] = useState<string | null>(null);
  useEffect(() => {
    setHistoryQuery('');
    setHistoryStatus('all');
    setReprintFeedback(null);
  }, [connectionScope]);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [settingPrimaryAgentId, setSettingPrimaryAgentId] = useState<string | null>(null);
  useEffect(() => {
    setSettingPrimaryAgentId(null);
  }, [connectionScope]);

  const localConnection = useLocalPrintAgent(connectionScope, !isMobileClient);
  const detectedMobileAgentId = useMemo(() => {
    if (!isMobileClient || !monitorData?.restaurante_id || typeof window === 'undefined') return null;
    const restaurantId = monitorData.restaurante_id;
    const pending = readPendingMobileAgent(restaurantId);
    if (pending && monitorData.agents.some(agent => agent.agent_id === pending && agent.online && agent.last_seen_at)) {
      return pending;
    }
    // A remembered Android without a heartbeat is not proof of installation.
    // Another agent in the restaurant never identifies this browser's phone.
    const stored = readStoredMobileAgent(restaurantId);
    return stored && monitorData.agents.some(agent => agent.agent_id === stored && (agent.online || Boolean(agent.last_seen_at)))
      ? stored : null;
  }, [isMobileClient, monitorData]);
  useEffect(() => {
    if (detectedMobileAgentId && monitorData?.restaurante_id) {
      confirmStoredMobileAgent(monitorData.restaurante_id, detectedMobileAgentId);
    }
  }, [detectedMobileAgentId, monitorData?.restaurante_id]);
  const localAgentId = localConnection.identity?.agent_id || detectedMobileAgentId || null;
  const localAgentResolved = localConnection.status !== 'checking';
  const restaurantPrimary = monitorData?.agents.find(agent => agent.is_primary
    || agent.agent_id === monitorData?.summary?.primary_agent_id) || null;
  const connectionNeedsPermission = localConnection.status === 'permission_prompt' || localConnection.status === 'permission_denied';

  const loadMonitor = useCallback(async () => {
    const request = new AbortController();
    monitorRequestRef.current = request;
    const timeout = window.setTimeout(() => request.abort(), 10_000);
    const ownsRequest = () => monitorRequestRef.current === request
      && activeScopeRef.current === connectionScope;
    try {
      const response = await fetch(`${apiBaseUrl}/api/print-agents/monitor?limit=20`, {
        headers: authHeaders,
        signal: request.signal,
        cache: 'no-store',
      });
      const data = await response.json();
      if (!ownsRequest() || request.signal.aborted) return;
      if (!response.ok || !data?.summary || !Array.isArray(data.agents)) {
        throw new Error('Não foi possível consultar a impressão.');
      }
      latestValidMonitorRef.current = data as PrintMonitorResponse;
      setMonitorSnapshot({ scope: connectionScope, data: latestValidMonitorRef.current });
      setError('');
    } catch {
      if (ownsRequest()) setError('Não foi possível consultar a impressão.');
    } finally {
      window.clearTimeout(timeout);
      if (ownsRequest()) {
        monitorRequestRef.current = null;
        setLoading(false);
      }
    }
  // connectionScope includes the API origin and every header; a new object
  // with the same values must not restart the coordinator.
  }, [apiBaseUrl, connectionScope]);

  const { invalidateNow: refreshMonitor, pollIfIdle } = useIdleReconciliation({
    isWsConnected,
    eventName: 'koma_print_monitor_refresh',
    // WebSocket hints share one short coalescing window. A successful local
    // action can request immediate reconciliation through the same reader.
    eventCoalesceMs: 75,
    // An offline agent cannot emit an event: preserve freshness of its status.
    healthyIntervalMs: 30_000,
    refresh: loadMonitor,
  });

  const localAgents = useMemo(
    () => (
      localAgentId
        ? (monitorData?.agents || []).filter(agent => agent.agent_id === localAgentId)
        : []
    ),
    [localAgentId, monitorData]
  );

  const activePendingCommand = localAgents
    .map(agent => ({
      command: agent.pending_command,
      requestedAt: agent.command_requested_at
    }))
    .find(item => item.command) || null;
  const pendingCommandAgeMs = activePendingCommand?.requestedAt
    ? (
        (parseBackendTimestamp(monitorData?.generated_at || Date.now())?.getTime() ?? Date.now())
        - (parseBackendTimestamp(activePendingCommand.requestedAt)?.getTime() ?? Date.now())
      )
    : 0;
  const usbSearchUiTimeoutMs = (
    (monitorData?.command_timeout_seconds || 45) + 5
  ) * 1_000;
  const activeCommandId = activePendingCommand?.command?.id || null;
  const commandId = pendingCommandId || activeCommandId;
  const pendingCommandAction = activePendingCommand?.command?.action || null;
  const commandRunning = Boolean(commandId && commandId !== expiredCommandId);

  useEffect(() => {
    if (!commandRunning || !commandId) return;
    // Keep the fast USB/Bluetooth fallback, but use the SAME monitor GET
    // coordinator as focus, visibility, WebSocket and post-action refreshes.
    const intervalId = window.setInterval(() => {
      // Avoid a tick after the matching response but before React cleans up.
      const completed = latestValidMonitorRef.current?.agents.some(agent => (
        agent.agent_id === localAgentId && agent.last_command_result?.id === commandId
        && agent.pending_command?.id !== commandId
      ));
      if (!completed) pollIfIdle();
    }, 1_500);
    return () => window.clearInterval(intervalId);
  }, [commandRunning, commandId, localAgentId, pollIfIdle]);

  const requestedAgeMs = activeCommandId === commandId ? pendingCommandAgeMs : 0;
  // Keep the elapsed-time deadline for the same command while snapshots change.
  const commandDeadlineRef = useRef<{ id: string; at: number } | null>(null);
  useEffect(() => {
    if (!commandRunning || !commandId) {
      commandDeadlineRef.current = null;
      return;
    }
    const serverDeadline = performance.now() + Math.max(0, usbSearchUiTimeoutMs - requestedAgeMs);
    const at = commandDeadlineRef.current?.id === commandId
      ? Math.min(commandDeadlineRef.current.at, serverDeadline)
      : serverDeadline;
    commandDeadlineRef.current = { id: commandId, at };
    const timer = window.setTimeout(() => {
      setExpiredCommandId(commandId);
      setPendingCommandId(current => current === commandId ? null : current);
      setActionMessage('O comando de impressão não respondeu dentro do prazo.');
      setActionSuccessful(false);
    }, Math.max(0, at - performance.now()));
    return () => window.clearTimeout(timer);
  }, [commandRunning, commandId, requestedAgeMs, usbSearchUiTimeoutMs]);

  useEffect(() => {
    if (!monitorData) return;
    const completedResults = localAgents
      .map(agent => agent.last_command_result)
      .filter((result): result is AgentCommandResult => Boolean(result))
      .sort((left, right) => (
        (parseBackendTimestamp(right.completed_at)?.getTime() ?? 0)
        - (parseBackendTimestamp(left.completed_at)?.getTime() ?? 0)
      ));
    const latestResult = completedResults[0];
    const latestResultIsRecent = Boolean(
      latestResult
      && (
        (parseBackendTimestamp(monitorData.generated_at)?.getTime() ?? 0)
        - (parseBackendTimestamp(latestResult.completed_at)?.getTime() ?? 0)
      ) <= 120_000
    );
    const completed = commandId
      ? completedResults.find(result => result.id === commandId && result.id !== expiredCommandId)
      : latestResultIsRecent && latestResult?.id !== expiredCommandId
        ? latestResult
        : null;
    if (!completed) return;
    setActionMessage(completed.message);
    setActionSuccessful(completed.success);
    setPendingCommandId(null);
  }, [localAgents, monitorData, commandId, expiredCommandId]);



  const queueTotal = useMemo(() => {
    if (!monitorData?.summary) return 0;
    return (
      (monitorData.summary.pending || 0)
      + (monitorData.summary.claimed || 0)
      + (monitorData.summary.printing || 0)
    );
  }, [monitorData]);

  const agentHasFreshDiagnostics = useCallback((agent: PrintAgentHealth) => {
    if (!agent.online) return false;
    if (typeof agent.diagnostics_fresh === 'boolean') {
      return agent.diagnostics_fresh;
    }
    if (!agent.diagnostics_updated_at) return false;
    const updatedAt = parseBackendTimestamp(agent.diagnostics_updated_at)?.getTime() ?? Number.NaN;
    const generatedAt = monitorData?.generated_at
      ? (parseBackendTimestamp(monitorData.generated_at)?.getTime() ?? Number.NaN)
      : Date.now();
    return (
      Number.isFinite(updatedAt)
      && Number.isFinite(generatedAt)
      && generatedAt - updatedAt
        <= (monitorData?.online_threshold_seconds || 90) * 1000
    );
  }, [monitorData]);

  const isPrinterReady = (printer: DetectedPrinter): boolean => {
    if (
      printer.connection === 'bluetooth'
      && !(printer.paired && (printer.spp ?? true))
    ) {
      return false;
    }
    return Boolean(
      printer.available
      && printer.present === true
      && printer.configured === true
    );
  };

  const isPrinterDispatchable = (printer: DetectedPrinter): boolean => {
    if (printer.connection === 'bluetooth') {
      return Boolean(
        printer.configured
        && printer.paired
        && (printer.spp ?? true)
        && (printer.dispatchable ?? true)
      );
    }
    return isPrinterReady(printer);
  };

  const allDetectedPrinters = useMemo(() => (
    localAgents
      .filter(agent => agentHasFreshDiagnostics(agent))
      .flatMap((agent, agentIndex) => (
        (agent.printer_diagnostics?.printers || []).map(printer => ({
          ...printer,
          agentIndex,
          agentId: agent.agent_id,
          supportsBluetoothTest: agent.supports_bluetooth_test === true
        }))
      ))
  ), [agentHasFreshDiagnostics, localAgents]);

  const readyPrinters = useMemo(() => (
    allDetectedPrinters.filter(isPrinterReady)
  ), [allDetectedPrinters]);

  const dispatchablePrinters = useMemo(() => (
    allDetectedPrinters.filter(isPrinterDispatchable)
  ), [allDetectedPrinters]);

  const usbPrinters = useMemo(() => (
    localAgents
      .filter(agent => agentHasFreshDiagnostics(agent))
      .flatMap((agent, agentIndex) => (
        (agent.printer_diagnostics?.printers || [])
          .filter(printer => printer.connection === 'usb')
          .map(printer => ({
            ...printer,
            agentIndex,
            agentId: agent.agent_id
          }))
      ))
  ), [agentHasFreshDiagnostics, localAgents]);

  const bluetoothPrinters = useMemo(() => (
    localAgents
      .filter(agent => agentHasFreshDiagnostics(agent))
      .flatMap(agent => (
        (agent.printer_diagnostics?.printers || [])
          .filter(printer => printer.connection === 'bluetooth')
          .map(printer => ({
            ...printer,
            agentId: agent.agent_id,
            supportsBluetoothTest: agent.supports_bluetooth_test === true
          }))
      ))
  ), [agentHasFreshDiagnostics, localAgents]);

  const networkPrinters = useMemo(() => (
    localAgents
      .filter(agent => agentHasFreshDiagnostics(agent))
      .flatMap(agent => (
        (agent.printer_diagnostics?.printers || [])
          .filter(printer => printer.connection === 'network')
          .map(printer => ({
            ...printer,
            agentId: agent.agent_id
          }))
      ))
  ), [agentHasFreshDiagnostics, localAgents]);

  const configuredEndpoints = useMemo(() => (
    localAgents
      .filter(agent => agentHasFreshDiagnostics(agent))
      .flatMap(agent => agent.printer_diagnostics?.endpoints || [])
  ), [agentHasFreshDiagnostics, localAgents]);

  const configuredDestinations = useMemo(() => {
    const map: Record<string, string> = {};
    for (const agent of localAgents) {
      if (agentHasFreshDiagnostics(agent) && agent.printer_diagnostics?.destinations) {
        Object.assign(map, agent.printer_diagnostics.destinations);
      }
    }
    return map;
  }, [agentHasFreshDiagnostics, localAgents]);

  const readyUsbPrinters = usbPrinters.filter(
    printer => (
      printer.available
      && printer.present === true
      && printer.configured === true
    )
  );
  const presentUsbPrinters = usbPrinters.filter(
    printer => printer.present === true
  );
  const onlineAgents = localAgents.filter(agent => agent.online);
  const hasOnlineAgent = onlineAgents.length > 0;
  const hasUsbCommandAgent = onlineAgents.some(
    agent => agent.supports_usb_commands
  );
  const hasReadyPrinter = (
    readyPrinters.length > 0
    || readyUsbPrinters.length > 0
    || localAgents.some(agent => agent.printer_ready)
  );
  const hasDispatchablePrinter = dispatchablePrinters.length > 0;
  const hasFreshPrinterDiagnostics = Boolean(
    localAgents.some(agent => agentHasFreshDiagnostics(agent))
  );
  const androidPairedPrinters = isAndroidClient
    ? bluetoothPrinters.filter(printer => printer.paired === true && printer.spp !== false)
    : [];
  const androidDefaultPrinters = androidPairedPrinters.filter(printer => printer.is_default);
  const androidSelectedPrinter = androidDefaultPrinters.length === 1 ? androidDefaultPrinters[0] : null;
  const androidPrinterChoicePending = androidPairedPrinters.length > 1 && !androidSelectedPrinter;
  const androidTestAvailable = hasDispatchablePrinter && !androidPrinterChoicePending
    && (!androidSelectedPrinter || isPrinterDispatchable(androidSelectedPrinter));
  const localJobs = useMemo(() => {
    if (!localAgentId) return [];
    const byId = new Map<string, PrintJobHistory>();
    for (const job of [
      ...(monitorData?.jobs || []),
      ...(monitorData?.queue_jobs || [])
    ]) {
      if (job.agent_id === localAgentId) {
        byId.set(job.id, job);
      }
    }
    return [...byId.values()].sort(
      (left, right) => jobActivityTimestamp(right) - jobActivityTimestamp(left)
    );
  }, [localAgentId, monitorData]);
  const latestJob = localJobs[0] || null;

  const requestUsbConnection = async (
    agentId?: string,
    printer?: DetectedPrinter
  ) => {
    if (requestingCommandRef.current || pendingCommandId || commandRunning) return;
    requestingCommandRef.current = true;
    setActionMessage('');
    setActionSuccessful(null);
    try {
      const targetAgentId = agentId || localAgentId;
      if (!targetAgentId) {
        throw new Error('Este computador ainda não foi identificado pelo KÔMA Print.');
      }
      const response = await fetch(
        `${apiBaseUrl}/api/print-agents/actions/connect-usb`,
        {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            agent_id: targetAgentId,
            printer_name: printer?.name || null,
            printer_uri: printer?.uri || null
          })
        }
      );
      const data = await response.json().catch(() => null);
      if (activeScopeRef.current !== connectionScope) return;
      if (!response.ok) {
        throw new Error(
          friendlyUsbConnectionError(response.status, data?.detail)
        );
      }
      setPendingCommandId(data?.command?.id || null);
      setActionMessage('Procurando a impressora no USB…');
      refreshMonitor();
    } catch (requestError) {
      if (activeScopeRef.current !== connectionScope) return;
      setActionSuccessful(false);
      setActionMessage(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível procurar a impressora USB.'
      );
    } finally {
      requestingCommandRef.current = false;
    }
  };

  const requestBluetoothTest = async (
    agentId: string,
    printer: DetectedPrinter
  ) => {
    if (requestingCommandRef.current || pendingCommandId || commandRunning) return;
    requestingCommandRef.current = true;
    setActionMessage('');
    setActionSuccessful(null);
    try {
      const response = await fetch(
        `${apiBaseUrl}/api/print-agents/actions/test-bluetooth`,
        {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            agent_id: agentId,
            printer_name: printer.name,
            printer_uri: printer.uri
          })
        }
      );
      const data = await response.json().catch(() => null);
      if (activeScopeRef.current !== connectionScope) return;
      if (!response.ok) {
        throw new Error(
          data?.detail || 'Não foi possível iniciar o teste Bluetooth.'
        );
      }
      setPendingCommandId(data?.command?.id || null);
      setActionMessage('Enviando teste para a impressora Bluetooth…');
      refreshMonitor();
    } catch (requestError) {
      if (activeScopeRef.current !== connectionScope) return;
      setActionSuccessful(false);
      setActionMessage(
        requestError instanceof Error
          ? requestError.message
          : 'Não foi possível testar a impressora Bluetooth.'
      );
    } finally {
      requestingCommandRef.current = false;
    }
  };

  const startLocalAgent = async () => {
    // O ref fecha a janela entre o clique e o próximo render do React.
    // Assim double-click/rajadas no mesmo tab disparam o protocolo uma única vez.
    if (startingAgentRef.current) return;
    startingAgentRef.current = true;
    setStartingAgent(true);
    setActionMessage('Preparando a impressão…');
    setActionSuccessful(null);

    const result = await localConnection.connect();
    if (activeScopeRef.current !== connectionScope) return;
    if (result !== 'unavailable') {
      startingAgentRef.current = false;
      setStartingAgent(false);
      setActionMessage('');
      return;
    }
    const launcher = document.createElement('a');
    launcher.href = 'koma-print://start';
    launcher.click();
    setActionMessage('Se o KÔMA Print não abrir, confira se ele está instalado neste computador.');

    window.setTimeout(() => {
      if (activeScopeRef.current !== connectionScope) return;
      startingAgentRef.current = false;
      setStartingAgent(false);
      void localConnection.refresh();
      refreshMonitor();
    }, 3_000);
  };

  const requestReprint = async (job: PrintJobHistory) => {
    const label = job.reference || friendlyDocumentType(job.document_type);
    const confirmed = await actionDialog.ask(printActionRequests.isUnconfirmed(job.id)
      ? `A resposta anterior para ${label} não chegou. Conferir a mesma solicitação sem gerar uma nova via?`
      : `Reimprimir ${label} de ${formatDate(job.created_at)}?`);
    if (!confirmed) return;
    const attempt = printActionRequests.begin(job.id);
    if (!attempt) return;
    markPrintJobsBusy([job.id], true);
    setReprintFeedback(null);
    let definitive = false;
    try {
      const response = await fetch(
        `${apiBaseUrl}/api/print-agents/jobs/${job.id}/reprint`,
        {
          method: 'POST',
          headers: { ...authHeaders, 'Idempotency-Key': attempt.key },
        },
      );
      const data = await response.json().catch(() => null);
      if (!response.ok && response.status >= 400 && response.status < 500) {
        definitive = true;
        if (activeScopeRef.current === connectionScope) {
          setReprintFeedback(userMessage(data?.detail, 'Não foi possível solicitar a reimpressão.'));
        }
        return;
      }
      const reused = response.ok && (data?.status === 'already_queued' || data?.status === 'already_requested');
      const created = data?.status === 'created';
      definitive = response.ok && (reused || created);
      if (activeScopeRef.current !== connectionScope) return;
      setReprintFeedback(reused
        ? 'Essa impressão já foi solicitada. Nenhuma cópia extra foi enviada.'
        : created && definitive
          ? 'Segunda via solicitada. Veja o andamento na fila acima.'
          : PRINT_ACTION_UNCONFIRMED);
      refreshMonitor();
    } catch {
      if (activeScopeRef.current !== connectionScope) return;
      setReprintFeedback(PRINT_ACTION_UNCONFIRMED);
      refreshMonitor();
    } finally {
      attempt.finish(definitive);
      if (activeScopeRef.current === connectionScope) markPrintJobsBusy([job.id], false);
    }
  };

  const handleSetPrimaryAgent = async (agentId: string) => {
    if (!agentId || settingPrimaryAgentId || !monitorData || restaurantPrimary) return;
    setSettingPrimaryAgentId(agentId);
    setActionMessage('');
    setActionSuccessful(null);
    try {
      const response = await fetch(`${apiBaseUrl}/api/print-agents/set-primary`, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ agent_id: agentId }),
        signal: AbortSignal.timeout(10_000),
      });
      const data = await response.json().catch(() => null);
      if (activeScopeRef.current !== connectionScope) return;
      if (!response.ok && response.status < 500) {
        throw new Error(typeof data?.detail === 'string' ? data.detail
          : 'Não foi possível confirmar a troca. Reabra a tela de impressão e confira o aparelho principal.');
      }
      if (!response.ok || data?.primary_agent_id !== agentId
        || data.status !== 'updated') {
        throw new Error('Não confirmamos a troca. Confira qual aparelho está como principal antes de tentar novamente.');
      }
      setActionSuccessful(true);
      setActionMessage('Este aparelho é o principal para impressão.');
    } catch (requestError) {
      if (activeScopeRef.current !== connectionScope) return;
      setActionSuccessful(false);
      setActionMessage(requestError instanceof Error && requestError.name === 'Error'
        ? requestError.message
        : 'Não confirmamos a troca. Confira qual aparelho está como principal antes de tentar novamente.');
    } finally {
      if (activeScopeRef.current === connectionScope) {
        setSettingPrimaryAgentId(null);
        refreshMonitor();
      }
    }
  };
  // A new monitor snapshot is required after every attempt, including a lost response.
  const [attemptedSnapshot, setAttemptedSnapshot] = useState<PrintMonitorResponse | null>(null);
  const transferInFlight = useRef(false);
  const replacementCandidates = restaurantPrimary && monitorData?.restaurante_id
    && canReplaceSource(restaurantPrimary) && isOperationalPrintSession()
    ? monitorData.agents.filter(agent => agent.agent_id !== restaurantPrimary.agent_id && readyReplacement(agent))
    : [];

  const transferComputer = async (targetId: string) => {
    if (!monitorData || !restaurantPrimary || !replacementCandidates.some(agent => agent.agent_id === targetId)
      || error || transferInFlight.current || attemptedSnapshot === monitorData) return;
    const previousId = restaurantPrimary.agent_id;
    if (!await confirmComputerReplacement(previousId, targetId, monitorData.summary.pending, actionDialog.ask)) return;

    transferInFlight.current = true;
    setSettingPrimaryAgentId(targetId);
    setActionMessage('');
    setActionSuccessful(null);
    try {
      await transferComputerPrimary(apiBaseUrl, authHeaders, monitorData.restaurante_id, previousId, targetId);
      if (activeScopeRef.current !== connectionScope) return;
      setActionSuccessful(true);
      setActionMessage(`Vínculo transferido para ${targetId}. Acompanhe a fila e confirme a saída no papel com a cozinha.`);
    } catch (cause) {
      if (activeScopeRef.current !== connectionScope) return;
      setActionSuccessful(false);
      setActionMessage(cause instanceof Error && cause.name === 'Error' ? cause.message
        : 'Resposta inconclusiva. Confira o principal e a fila antes de tentar novamente.');
    } finally {
      if (activeScopeRef.current === connectionScope) {
        const priorSnapshot = latestValidMonitorRef.current;
        setAttemptedSnapshot(priorSnapshot);
        await loadMonitor();
        if (activeScopeRef.current !== connectionScope) return;
        const updated = latestValidMonitorRef.current;
        if (updated && updated !== priorSnapshot && updated.restaurante_id === monitorData.restaurante_id
          && confirmedReplacement(updated, previousId, targetId)) {
          setActionSuccessful(true);
          setActionMessage(`Principal confirmado: ${targetId}. O vínculo antigo está inativo. Confira a fila e a saída no papel.`);
        }
        transferInFlight.current = false;
        setSettingPrimaryAgentId(null);
      }
    }
  };
  const isRetryableFailedJob = (job: PrintJobHistory) =>
    job.status === 'failed' && job.display_status !== 'failed_archived' && (job.can_retry ?? job.can_reprint);

  const failedJobs = monitorData?.queue_jobs?.filter(isRetryableFailedJob) || [];

  const handleRetryFailedJobs = async (jobs: PrintJobHistory[] = failedJobs) => {
    const targets = jobs.filter(job => isRetryableFailedJob(job) && !recoveringJobIdsRef.current.has(job.id));
    const jobIds = [...new Set(targets.map(job => job.id))];
    if (jobIds.length === 0) return;
    // O agente pode ter enviado ao spooler antes de uma falha/queda de comunicação.
    const label = targets.length === 1
      ? targets[0].reference || friendlyDocumentType(targets[0].document_type)
      : `${targets.length} impressões com falha`;
    if (!await actionDialog.ask(
      `Tentar novamente: ${label}? Confira primeiro se a via saiu no papel. O KÔMA não tem como confirmar isso; tentar de novo pode gerar outra cópia.`,
    )) return;
    jobIds.forEach(jobId => recoveringJobIdsRef.current.add(jobId));
    markPrintJobsBusy(jobIds, true);
    try {
      const response = await fetch(
        `${apiBaseUrl}/api/print-agents/jobs/retry-batch`,
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ job_ids: jobIds }),
        },
      );
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data?.retried_job_ids)) {
        throw new Error(typeof data?.detail === 'string'
          ? data.detail
          : 'O servidor não confirmou a recuperação. Confira a fila e o papel antes de tentar novamente.');
      }
      if (activeScopeRef.current !== connectionScope) return;
      const recoveredCount = data.retried_job_ids.length;
      setActionSuccessful(recoveredCount > 0 ? true : null);
      setActionMessage(recoveredCount === 1
        ? '1 impressão voltou para a fila.'
        : recoveredCount > 1
          ? `${recoveredCount} impressões voltaram para a fila.`
          : 'Nenhuma impressão foi reenviada. Confira a situação atual na fila.');
      refreshMonitor();
    } catch (requestError) {
      if (activeScopeRef.current !== connectionScope) return;
      setActionSuccessful(false);
      setActionMessage(requestError instanceof Error && !(requestError instanceof TypeError)
        ? requestError.message
        : 'O servidor não confirmou a recuperação. Confira a fila e o papel antes de tentar novamente.');
      refreshMonitor();
    } finally {
      jobIds.forEach(jobId => recoveringJobIdsRef.current.delete(jobId));
      if (activeScopeRef.current === connectionScope) markPrintJobsBusy(jobIds, false);
    }
  };

  const diagnostic = useMemo<{
    tone: DiagnosticTone;
    title: string;
    detail: string;
  }>(() => {
    if (!monitorData || !localAgentResolved) {
      return {
        tone: 'neutral',
        title: !monitorData && !loading ? 'Conexão não verificada' : 'Verificando a conexão…',
        detail: !monitorData && !loading ? 'A fila e o histórico ainda não puderam ser consultados.' : 'Aguarde a identificação do KÔMA Print neste aparelho.'
      };
    }
    if (isAndroidClient && !localAgentId) {
      return {
        tone: 'neutral',
        title: 'Impressão neste Android',
        detail: restaurantPrimary?.online
          ? 'Outro aparelho está enviando sinal. Conectar este Android não substitui o principal.'
          : 'O KÔMA Print deste celular ainda não foi identificado na loja.'
      };
    }
    if (localConnection.status === 'permission_denied') {
      return {
        tone: 'danger',
        title: 'Sem acesso à impressora neste aparelho',
        detail: 'O navegador precisa de permissão para encontrar a impressora.'
      };
    }
    if (localConnection.status === 'permission_prompt') {
      return {
        tone: 'warning',
        title: 'Permita o acesso à impressora',
        detail: 'Escolha Conectar e aceite o pedido do navegador.'
      };
    }
    if (!localAgentId && restaurantPrimary?.online) {
      return {
        tone: 'success',
        title: 'Aparelho principal com sinal',
        detail: 'O KÔMA recebeu um sinal do aparelho principal. Este aparelho ainda não foi verificado.'
      };
    }
    if (!localAgentId && !hasOnlineAgent) {
      return {
        tone: 'warning',
        title: 'KÔMA Print não identificado neste aparelho',
        detail: isMobileClient
          ? 'Para imprimir, conecte um Android pela seção Impressoras.'
          : isWindowsClient
            ? 'Se já instalou, prepare a conexão. Para uma nova instalação, consulte o download abaixo.'
            : 'Abra o KÔMA Print neste computador e prepare a conexão.'
      };
    }
    if (!hasOnlineAgent) {
      return {
        tone: 'danger',
        title: isAndroidClient ? 'KÔMA Print sem sinal recente' : 'Agente local sem comunicação com o KÔMA',
        detail: isAndroidClient ? 'O último vínculo ficou salvo, mas o Caixa não confirma se o app está instalado.'
          : 'O aparelho foi identificado, mas ainda não há um sinal válido desta instalação para o restaurante. Abra o KÔMA Print e verifique o vínculo.'
      };
    }
    if (commandRunning || pendingCommandId) {
      if (pendingCommandAction === 'test_bluetooth') {
        return {
          tone: 'neutral',
          title: 'Testando a impressora Bluetooth',
          detail: 'O Kôma Print está enviando um cupom curto pela fila Bluetooth deste computador.'
        };
      }
      return {
        tone: 'neutral',
        title: 'Conectando a impressora USB',
        detail: 'O computador está procurando o equipamento e preparando a fila de impressão.'
      };
    }
    if (!hasFreshPrinterDiagnostics) {
      return {
        tone: 'warning',
        title: 'Verificando as impressoras',
        detail: 'Verificando os equipamentos conectados.'
      };
    }
    // Older Android releases report Bluetooth radio enabled as 'connected',
    // 'available' and 'present'. None confirms a printer connection or paper.
    if (isAndroidClient) {
      if (monitorData.summary.delayed > 0) return {
        tone: 'warning',
        title: 'Há impressões aguardando',
        detail: 'Confira os trabalhos em atraso na fila.',
      };
      if (latestJob?.status === 'failed' && latestJob.display_status !== 'failed_archived') return {
        tone: 'danger',
        title: 'O último envio falhou',
        detail: 'Confira a impressora e se a via saiu antes de tentar novamente.',
      };
      if (androidPrinterChoicePending) return {
        tone: 'warning',
        title: 'Selecione a impressora',
        detail: 'O app enviou sinal, mas não informou uma impressora selecionada.',
      };
      if (hasDispatchablePrinter) return {
        tone: 'neutral',
        title: androidSelectedPrinter ? `${friendlyPrinterName(androidSelectedPrinter.name)} selecionada` : 'Impressora pareada',
        detail: 'O KÔMA Print enviou sinal. O Bluetooth é acionado na hora do envio.',
      };
      return {
        tone: 'neutral',
        title: 'KÔMA Print com sinal',
        detail: 'Confira a impressora no app antes de imprimir.',
      };
    }
    if (!hasReadyPrinter && presentUsbPrinters.length > 0) {
      return {
        tone: 'warning',
        title: 'Impressora encontrada, mas ainda não está pronta',
        detail: 'Conecte a impressora para começar a usar.'
      };
    }
    if (!hasReadyPrinter && hasDispatchablePrinter) {
      const candidate = dispatchablePrinters[0];
      return {
        tone: 'neutral',
        title: `${friendlyPrinterName(candidate?.name || null)} configurada; desconectada agora`,
        detail: (
          'Ela conecta automaticamente na hora de imprimir.'
        )
      };
    }
    if (!hasReadyPrinter) {
      if (monitorData.summary.delayed > 0) {
        return {
          tone: 'warning',
          title: `${queueTotal} na fila; ${monitorData.summary.delayed} atrasada(s)`,
          detail: (
            `O agente local está conectado, mas não há impressora física pronta. `
            + `Atraso significa mais de ${Math.round(monitorData.delay_threshold_seconds / 60)} min na fila; `
            + `espera mais antiga: ${formatAge(monitorData.summary.oldest_unresolved_seconds)}.`
          )
        };
      }
      return {
        tone: 'warning',
        title: 'Nenhuma impressora disponível',
        detail: (
          'Ligue ou conecte uma impressora.'
        )
      };
    }
    if (monitorData.summary.delayed > 0) {
      return {
        tone: 'warning',
        title: 'Há impressões aguardando',
        detail: 'Confira os trabalhos em atraso na fila.'
      };
    }
    if (latestJob?.status === 'failed' && latestJob.display_status !== 'failed_archived') {
      return {
        tone: 'danger',
        title: 'O último envio falhou',
        detail: 'Confira a impressora e tente novamente.'
      };
    }
    if (queueTotal > 0) {
      return {
        tone: 'neutral',
        title: 'Impressão em andamento',
        detail: `${queueTotal} trabalho(s) sendo processado(s).`
      };
    }
    const firstReady = readyPrinters[0] || readyUsbPrinters[0] || null;
    const readyName = friendlyPrinterName(firstReady?.name || null);
    return {
      tone: 'success',
      title: 'Pronta para imprimir',
      detail: firstReady ? readyName : 'O KÔMA Print informou uma impressora pronta neste aparelho.'
    };
  }, [
    commandRunning,
    isAndroidClient,
    isMobileClient,
    isWindowsClient,
    localAgentId,
    localAgentResolved,
    localConnection.status,
    loading,
    restaurantPrimary,
    hasFreshPrinterDiagnostics,
    hasOnlineAgent,
    hasReadyPrinter,
    hasDispatchablePrinter,
    latestJob,
    androidPrinterChoicePending,
    androidSelectedPrinter,
    monitorData,
    pendingCommandAction,
    pendingCommandId,
    queueTotal,
    dispatchablePrinters,
    readyPrinters,
    readyUsbPrinters
  ]);

  const diagnosticBadge: Record<DiagnosticTone, string> = {
    success: 'koma-badge-success',
    warning: 'koma-badge-warning',
    danger: 'koma-badge-danger',
    neutral: 'bg-koma-raised text-koma-muted',
  };

  const firstReady = readyPrinters[0] || readyUsbPrinters[0] || null;
  const firstDispatchable = dispatchablePrinters[0] || null;
  const activePrinter = isAndroidClient
    ? androidSelectedPrinter ?? (androidPairedPrinters.length === 1 ? androidPairedPrinters[0] : null)
    : firstReady || firstDispatchable || allDetectedPrinters[0] || null;
  const activeEndpoint = activePrinter
    ? (configuredEndpoints.find(item => (
        item.name === activePrinter.name
        || (Boolean(activePrinter.address) && item.address === activePrinter.address)
      )) || null)
    : null;
  const activePaperWidthMm = Number(activeEndpoint?.options?.paper_width_mm || 0) || undefined;
  const delayedJobsCount = monitorData?.summary?.delayed || 0;
  const failedCount = monitorData?.summary.failed || 0;
  // Legacy monitor counted all failures for the day. The additive daily
  // separately reported count signals the current recoverable-only contract.
  const failureCounterText = monitorData?.summary.failed_today == null ? 'com falha hoje' : 'com falha na fila';
  const hasPrintingProblems = failedCount > 0 || failedJobs.length > 0 || delayedJobsCount > 0;

  const historyJobs = monitorData?.history_jobs ?? [];
  const historyLimit = monitorData?.history_limit || 20;
  const historyAtLimit = historyJobs.length >= historyLimit;
  const query = historyQuery.trim().toLocaleLowerCase('pt-BR');
  const filteredHistory = historyJobs.filter(job => {
    const displayStatus = job.display_status || job.status;
    return (historyStatus === 'all' || historyStatus === displayStatus)
      && (!query || [job.reference, job.order_number, job.table_number, job.printer_name, job.destination]
        .some(value => value != null && String(value).toLocaleLowerCase('pt-BR').includes(query)));
  });
  const diagnosticAgent = localAgents[0] ?? null;
  const diagnosticAge = diagnosticAgent?.diagnostics_age_seconds;
  const heartbeatAge = diagnosticAgent?.seconds_since_heartbeat;

  const queueJobs = monitorData?.queue_jobs ?? [];
  const queuePreview = showAllQueue ? queueJobs : queueJobs.slice(0, 3);
  const jobsWithErrors = showDiagnostics
    ? [...new Map([...historyJobs, ...queueJobs].filter(job => job.last_error).map(job => [job.id, job])).values()]
    : [];
  const historyPreview = showAllHistory || query || historyStatus !== 'all'
    ? filteredHistory : filteredHistory.slice(0, 5);
  const oldestQueuedAge = monitorData?.summary.oldest_unresolved_seconds;
  const delayMinutes = (monitorData?.delay_threshold_seconds || 120) / 60;
  const queueSummary = queueTotal > 0
    ? `${queueTotal} em aberto${oldestQueuedAge == null ? '' : ` · espera mais longa: ${formatAge(oldestQueuedAge)}`}`
    : null;

  return (
    <div className="min-w-0 space-y-3 sm:space-y-4" data-print-workspace>
      {actionDialog.dialog}
        <section aria-label="Monitor de impressão" className="rounded-2xl border border-koma-border bg-koma-panel">
          <div className="flex min-w-0 flex-col gap-3 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <div className="flex min-w-0 items-start gap-3">
              <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${diagnosticBadge[diagnostic.tone]}`}>
                <img src="/brand/cashier/detail-print-v2.svg" width={28} height={28} alt="" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-semibold leading-4 text-koma-muted">Conexão</p>
                <h4 className="font-display break-words text-lg leading-tight font-bold text-koma-foreground">{diagnostic.title}</h4>
                <p className="mt-0.5 text-sm leading-snug text-koma-muted">{diagnostic.detail}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2 sm:shrink-0">
              {!isMobileClient && !hasOnlineAgent ? (
                <button
                  type="button"
                  onClick={startLocalAgent}
                  style={{ minHeight: 44 }}
                  disabled={startingAgent}
                  className="w-full sm:w-auto inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-[var(--koma-action-bg)] text-[var(--koma-action-text)] hover:brightness-95 px-4 py-2 text-sm font-semibold transition disabled:cursor-wait disabled:opacity-60 cursor-pointer"
                >
                  {startingAgent
                    ? <RefreshCw size={16} className="animate-spin" />
                    : null}
                  {startingAgent
                    ? 'Conectando…'
                    : localConnection.status === 'permission_denied'
                      ? 'Como permitir acesso'
                      : connectionNeedsPermission
                        ? 'Conectar'
                        : 'Preparar impressão'}
                </button>
              ) : null}

              {hasUsbCommandAgent && presentUsbPrinters.length > 0 && !hasReadyPrinter && (
                <button type="button" onClick={() => void requestUsbConnection()}
                  style={{ minHeight: 44 }}
                  disabled={commandRunning || Boolean(pendingCommandId)}
                  className="min-h-11 w-full rounded-xl border border-koma-border px-4 py-2 text-sm font-semibold text-koma-foreground hover:bg-koma-raised disabled:opacity-50 sm:w-auto">
                  Conectar impressora
                </button>
              )}
              {!isAndroidClient && onTestPrint && localAgentId && hasDispatchablePrinter && (
                <button
                  type="button"
                  onClick={() => {
                    if (localAgentId) void onTestPrint(localAgentId);
                  }}
                  style={{ minHeight: 44 }}
                  disabled={testInProgress || !hasDispatchablePrinter || !localAgentId}
                  title={
                    !localAgentId
                      ? 'Este computador ainda não foi identificado pelo KÔMA Print'
                      : hasReadyPrinter
                        ? 'Enviar um teste curto para a impressora deste computador'
                        : hasDispatchablePrinter
                          ? 'A impressora Bluetooth será conectada somente durante o envio'
                          : 'Conecte ou configure uma impressora primeiro'
                  }
                  className="w-full sm:w-auto inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-panel px-4 py-2 text-sm font-bold text-koma-foreground transition hover:border-emerald-500 hover:bg-koma-raised disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer shadow-xs"
                >
                  {testInProgress
                    ? <RefreshCw size={16} className="animate-spin" />
                    : null}
                  {testInProgress ? 'Enviando teste…' : 'Imprimir teste'}
                </button>
              )}
            </div>
          </div>
          {isAndroidClient && <AndroidPrintSetup
            key={monitorData?.restaurante_id ?? 'unidentified'}
            apiBaseUrl={apiBaseUrl}
            authHeaders={authHeaders}
            restaurantId={monitorData?.restaurante_id}
            paired={Boolean(localAgentId)}
            online={hasOnlineAgent}
            printerConfigured={hasFreshPrinterDiagnostics && androidTestAvailable}
            choosePrinter={androidPrinterChoicePending}
            onTestPrint={localAgentId && onTestPrint ? () => { void onTestPrint(localAgentId); } : undefined}
            testInProgress={testInProgress}
            installedVersion={localAgents.find(agent => agent.agent_id === localAgentId)?.printer_diagnostics?.agent_version}
          />}
          {isWindowsClient && <WindowsPrintDownload
            localAgentIdentified={Boolean(localAgentId)}
            installedVersion={localAgents.find(agent => agent.agent_id === localAgentId)?.printer_diagnostics?.agent_version}
          />}
        </section>

        {error && <p role="alert" className="rounded-xl koma-badge-danger px-4 py-2 text-sm sm:px-5">{error}{monitorData ? ' Mostrando a última informação recebida.' : ''}</p>}
        {actionMessage && (
          <p role={actionSuccessful === false ? 'alert' : 'status'} className={`rounded-xl px-4 py-2 text-sm sm:px-5 ${
            actionSuccessful === false ? 'koma-badge-danger' : actionSuccessful ? 'koma-badge-success' : 'koma-badge-info'
          }`}>{actionMessage}</p>
        )}

        <section id={`${viewId}-queue`} className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel" aria-labelledby={`${viewId}-queue-heading`}>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-koma-card px-3.5 py-2.5 sm:px-5">
            <div>
              <h4 id={`${viewId}-queue-heading`} className="font-display text-xl leading-tight font-semibold tracking-tight text-koma-foreground">Fila de impressão</h4>
              {queueSummary && <p className="text-xs leading-5 text-koma-muted tabular-nums">{queueSummary} · mais antiga primeiro</p>}
            </div>
            {hasPrintingProblems && (
              <div className="flex flex-wrap items-center gap-2">
                {(failedCount > 0 || delayedJobsCount > 0) && <span className="rounded-full koma-badge-warning px-2.5 py-1 text-xs font-semibold">
                  {failedCount > 0 && `${failedCount} ${failureCounterText}`}
                  {failedCount > 0 && delayedJobsCount > 0 && ' · '}
                  {delayedJobsCount > 0 && `${delayedJobsCount} há mais de ${delayMinutes} min`}
                </span>}
                {failedJobs.length > 0 && (
                  <button type="button" id="btn-retry-failed-print-jobs" disabled={failedJobs.every(job => busyPrintJobIds.has(job.id))}
                    onClick={() => void handleRetryFailedJobs()}
                    style={{ minHeight: 44 }}
                    className="min-h-11 rounded-lg border border-koma-border px-3 text-sm font-semibold text-koma-foreground hover:bg-koma-raised disabled:opacity-50">
                    Tentar novamente as falhas
                  </button>
                )}
              </div>
            )}
          </div>
          {queuePreview.length ? (
            <>
            <ul className="m-0 list-none divide-y divide-koma-border border-t border-koma-border p-0">
              {queuePreview.map(job => {
                const displayStatus = job.display_status || job.status;
                return (
                  <li key={job.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.48fr)_7.5rem] sm:px-5">
                    <div className="min-w-0">
                      <strong className="block break-words text-base leading-tight font-semibold text-koma-foreground">
                        {job.reference || friendlyDocumentType(job.document_type)}
                      </strong>
                      <span className="block break-words text-xs leading-4 text-koma-muted">
                        {job.destination} · {friendlyDocumentType(job.document_type)} · {friendlyQueueOrigin(job)}{job.status !== 'failed' && job.age_seconds != null ? ` · há ${formatAge(job.age_seconds)}` : ''}
                      </span>
                      {displayStatus === 'failed' && (
                        <span className="mt-1 block text-xs font-medium text-rose-700 dark:text-rose-300">
                          {friendlyPrintFailure(job.last_error)}
                        </span>
                      )}
                    </div>
                    <span className={`inline-flex w-fit max-w-[6.5rem] rounded-md px-2 py-0.5 text-xs leading-5 font-semibold sm:max-w-none ${STATUS_STYLES[displayStatus] || STATUS_STYLES.cancelled}`}>
                      {STATUS_LABELS[displayStatus] || displayStatus}
                    </span>
                    {isRetryableFailedJob(job) && (
                      <button
                        type="button"
                        onClick={() => void handleRetryFailedJobs([job])}
                        aria-label={`Tentar novamente: ${job.reference || friendlyDocumentType(job.document_type)}`}
                        disabled={busyPrintJobIds.has(job.id)}
                        className="col-span-2 min-h-11 justify-self-end rounded-lg border border-koma-border px-3 text-sm font-semibold text-koma-foreground hover:bg-koma-raised disabled:opacity-50 sm:col-span-1"
                      >
                        {busyPrintJobIds.has(job.id) ? 'Reenviando…' : 'Tentar novamente'}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
            {queueJobs.length > 3 && (
              <button type="button" aria-expanded={showAllQueue} onClick={() => setShowAllQueue(current => !current)}
                className="min-h-11 w-full border-t border-koma-border px-4 text-left text-sm font-semibold text-koma-foreground hover:bg-koma-raised sm:px-5">
                {showAllQueue ? 'Ver menos na fila' : 'Ver mais na fila'}
              </button>
            )}
            </>
          ) : (
            <PrintWorkspaceEmpty
              asset="print-queue-v1"
              title={firstMonitorReadPending ? 'Consultando fila de impressão…' : !monitorData ? 'Fila não disponível' : queueTotal > 0 || hasPrintingProblems ? 'Sem detalhes dos trabalhos' : 'Nenhum trabalho aguardando'}
              detail={firstMonitorReadPending ? undefined : !monitorData ? 'Ainda não foi possível consultar os trabalhos de impressão.' :
                queueTotal > 0 || hasPrintingProblems ? 'A contagem acima está disponível, mas a lista não foi retornada.' :
                  undefined}
            />
          )}
        </section>

        <section id={`${viewId}-history`} className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel" aria-labelledby={`${viewId}-history-heading`}>
          <div className="bg-koma-card px-3.5 py-2.5 sm:px-5">
            <h4 id={`${viewId}-history-heading`} className="font-display text-xl leading-tight font-semibold tracking-tight text-koma-foreground">Impressões de hoje</h4>
            {historyAtLimit && <p className="mt-0.5 text-xs text-koma-muted">Mostrando até {historyLimit} registros recentes.</p>}
          </div>
          {historyJobs.length > 0 && (
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,6rem)] items-end gap-2 border-t border-koma-border px-3.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(8rem,10rem)] sm:px-5">
              <label className="grid gap-1 text-xs font-medium text-koma-muted">
                Buscar pedido, mesa ou impressora
                <input type="search" value={historyQuery} onChange={event => setHistoryQuery(event.target.value)}
                  placeholder="Ex.: 42"
                  style={{ minHeight: 44 }}
                  className="min-h-11 min-w-0 rounded-xl border border-koma-border bg-[var(--koma-surface-input)] px-3 text-sm text-koma-foreground" />
              </label>
              <label className="grid gap-1 text-xs font-medium text-koma-muted">
                Estado
                <select value={historyStatus} onChange={event => setHistoryStatus(event.target.value)}
                  style={{ minHeight: 44 }}
                  className="min-h-11 min-w-0 rounded-xl border border-koma-border bg-[var(--koma-surface-input)] px-2 text-sm text-koma-foreground">
                  <option value="all">Todos</option>
                  <option value="spooler_accepted">Enviadas</option>
                  <option value="failed">Falhou</option>
                  <option value="failed_archived">Arquivada</option>
                  <option value="cancelled">Cancelado</option>
                  <option value="expired">Expirado</option>
                </select>
              </label>
            </div>
          )}
          <p role="status" className={reprintFeedback ? 'border-t border-koma-border px-3 py-2 text-xs font-semibold text-koma-foreground' : 'sr-only'}>
            {reprintFeedback}
          </p>
          {historyPreview.length > 0 ? (
            <>
            <div aria-hidden="true" className="hidden grid-cols-[minmax(0,1fr)_minmax(0,0.48fr)_7.5rem] gap-x-3 border-t border-koma-border bg-koma-card px-5 py-1.5 text-xs font-medium text-koma-muted sm:grid">
              <span>Pedido ou documento</span><span>Situação</span><span className="text-right">Ação</span>
            </div>
            <ul className="m-0 list-none divide-y divide-koma-border border-t border-koma-border p-0">
              {historyPreview.map(job => {
                const displayStatus = job.display_status || job.status;
                return (
                  <li key={job.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-3.5 py-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.48fr)_7.5rem] sm:items-center sm:px-5">
                    <div className="min-w-0">
                      <strong className="block break-words text-base leading-tight font-semibold text-koma-foreground">
                        {job.reference || friendlyDocumentType(job.document_type)}
                      </strong>
                      <span className="block break-words text-xs text-koma-muted">
                        {friendlyDocumentType(job.document_type)} · {job.destination}{job.is_reprint ? ' · Segunda via' : ''}
                      </span>
                      {job.printer_name && <span className="block break-words text-xs text-koma-muted">{friendlyPrinterName(job.printer_name)}</span>}
                    </div>
                    <div className="col-span-2 row-start-2 min-w-0 text-xs sm:col-span-1 sm:row-auto">
                      <span title={displayStatus === 'spooler_accepted' ? 'O envio foi aceito, mas não há confirmação no papel.' : undefined} className={`inline-flex rounded-md px-2 py-0.5 leading-5 font-semibold ${STATUS_STYLES[displayStatus] || STATUS_STYLES.cancelled}`}>
                        {STATUS_LABELS[displayStatus] || displayStatus}
                      </span>
                      <span className="ml-2 text-koma-muted tabular-nums sm:ml-0 sm:block">{formatDate(job.printed_at || job.created_at)}</span>
                      {displayStatus === 'failed_archived' && <span className="mt-1 block text-koma-muted">Prazo de nova tentativa encerrado.</span>}

                    </div>
                    <div className="col-start-2 row-start-1 text-right sm:col-auto sm:row-auto">
                      {job.status !== 'failed' && job.can_reprint ? (
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={event => { if (event.detail < 2) void requestReprint(job); }}
                            style={{ minHeight: 44 }}
                            disabled={busyPrintJobIds.has(job.id)}
                            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-koma-border bg-koma-raised px-3 py-1 text-sm font-semibold text-koma-foreground transition hover:border-[var(--koma-action-bg)] disabled:opacity-50 cursor-pointer"
                          >
                            {busyPrintJobIds.has(job.id)
                              ? <RefreshCw size={10} className="animate-spin" />
                              : null}
                            Reimprimir
                          </button>
                        </div>
                      ) : isRetryableFailedJob(job) ? (
                        <button
                          type="button"
                          onClick={() => void handleRetryFailedJobs([job])}
                          aria-label={`Tentar novamente: ${job.reference || friendlyDocumentType(job.document_type)}`}
                          disabled={busyPrintJobIds.has(job.id)}
                          className="min-h-11 rounded-lg border border-koma-border px-3 text-sm font-semibold text-koma-foreground hover:bg-koma-raised disabled:opacity-50"
                        >
                          {busyPrintJobIds.has(job.id) ? 'Reenviando…' : 'Tentar novamente'}
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
            {filteredHistory.length > historyPreview.length || (showAllHistory && !query && historyStatus === 'all' && filteredHistory.length > 5) ? (
              <button type="button" aria-expanded={showAllHistory} onClick={() => setShowAllHistory(current => !current)}
                className="min-h-11 w-full border-t border-koma-border px-4 text-left text-sm font-semibold text-koma-foreground hover:bg-koma-raised sm:px-5">
                {showAllHistory ? 'Ver menos impressões' : 'Ver mais impressões'}
              </button>
            ) : null}
            </>
          ) : (
            <PrintWorkspaceEmpty
              asset="print-history-v1"
              title={firstMonitorReadPending ? 'Consultando impressões de hoje…' : !monitorData ? 'Histórico não disponível' : historyJobs.length ? 'Nenhum trabalho corresponde aos filtros.' : 'Nenhum trabalho registrado hoje'}
              detail={firstMonitorReadPending ? undefined : !monitorData ? 'Ainda não foi possível consultar os registros de impressão.' :
                historyJobs.length ? (historyAtLimit ? `A busca cobre as ${historyLimit} impressões mais recentes de hoje.` : 'Altere a busca ou o filtro para ver outros resultados.') : 'Os envios e as falhas aparecem aqui quando saem da fila.'}
            />
          )}
        </section>

        <div className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel">
        <details className="group">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 text-sm font-semibold text-koma-foreground hover:bg-koma-raised sm:px-5 [&::-webkit-details-marker]:hidden">
            Impressoras
            <ChevronRight size={16} className="shrink-0 group-open:rotate-90" aria-hidden="true" />
          </summary>
          <div className="border-t border-koma-border" aria-label="Equipamentos de impressão">
          <div className="border-b border-koma-border px-4 py-4 text-sm sm:px-5 text-koma-foreground"
            aria-label="Agente principal do restaurante">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <strong className="block font-semibold">Impressora principal do restaurante</strong>
                <span className="mt-1 block text-koma-muted">
                  {restaurantPrimary
                    ? `${restaurantPrimary.online ? 'O aparelho principal enviou um sinal recente.' : 'O aparelho principal não enviou sinal recente.'}`
                    : 'Nenhuma instalação principal definida'}
                </span>
              </div>
              {!restaurantPrimary && localAgentId && monitorData?.agents.some(agent => agent.agent_id === localAgentId) && (
                <button
                  type="button"
                  onClick={() => void handleSetPrimaryAgent(localAgentId)}
                  disabled={settingPrimaryAgentId !== null}
                  className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl border border-koma-border bg-koma-panel px-3.5 py-2 text-sm font-semibold text-koma-foreground hover:bg-koma-raised disabled:opacity-50"
                >
                  Usar este aparelho como principal
                </button>
              )}
            </div>
          </div>

              {replacementCandidates.length > 0 && (
                <details className="border-b border-koma-border px-4 py-2 sm:px-5">
                  <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">Trocar de computador</summary>
                  <p className="text-sm text-koma-muted">O principal {restaurantPrimary?.agent_id} está sem comunicação. Escolha o Windows que vai receber a fila.</p>
                  {replacementCandidates.map(agent => (
                    <button key={agent.agent_id} type="button"
                      disabled={settingPrimaryAgentId !== null || !!error || attemptedSnapshot === monitorData}
                      onClick={() => void transferComputer(agent.agent_id)}
                      className="my-2 block min-h-11 rounded-xl border border-koma-border px-3 text-sm font-semibold hover:bg-koma-raised disabled:opacity-50">
                      Transferir para {agent.agent_id}
                    </button>
                  ))}
                </details>
              )}
              <PrintDestinationRouting key={connectionScope} apiBaseUrl={apiBaseUrl}
                authHeaders={authHeaders} enabled={!!monitorData} />

              <section className="space-y-3 px-4 py-4 text-left sm:px-5" aria-label="Impressoras disponíveis">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-base font-semibold text-koma-foreground">Impressoras deste aparelho</h3>
              <span className="rounded-full border border-koma-border bg-koma-raised px-2.5 py-1 text-xs font-semibold text-koma-muted">
                {connectionNeedsPermission ? 'Aguardando acesso' : `${allDetectedPrinters.length} ${allDetectedPrinters.length === 1 ? 'encontrada' : 'encontradas'}`}
              </span>
            </div>

            <div className="space-y-3">
              {allDetectedPrinters.length ? (
                allDetectedPrinters.map((printer, index) => {
                  const ready = isPrinterReady(printer);
                  const badge = getFriendlyTransportBadge(undefined, printer.connection);
                  const endpoint = configuredEndpoints.find(item => (
                    item.name === printer.name
                    || (
                      Boolean(printer.address)
                      && item.address === printer.address
                    )
                  )) || null;
                  const paperWidthMm = Number(endpoint?.options?.paper_width_mm || 0);
                  const detectedWidthMm = printer.paper_detection_source === 'model_hint'
                    ? printer.detected_paper_width_mm
                    : null;
                  const paperLabel = paperWidthMm > 0
                    ? `Papel em uso: ${paperWidthMm} mm`
                    : detectedWidthMm
                      ? `Modelo indica ${detectedWidthMm} mm`
                      : printer.paper_detection_source === 'unknown'
                        ? 'Largura não identificada'
                        : null;
                  const physicallyPresent = Boolean(
                    printer.present === true || printer.available === true
                  );
                  const androidBluetooth = isAndroidClient && printer.connection === 'bluetooth';
                  const statusLabel = androidBluetooth
                    ? printer.paired === true ? 'Pareada no Android' : 'Pareamento não confirmado'
                    : ready
                      ? 'Pronta para imprimir'
                      : physicallyPresent
                        ? 'Impressora encontrada'
                        : 'Desconectada';
                  const statusClass = !androidBluetooth && ready
                    ? 'text-emerald-700 dark:text-emerald-400 font-semibold'
                    : !androidBluetooth && physicallyPresent
                      ? 'text-amber-700 dark:text-amber-400 font-semibold'
                      : 'text-koma-muted font-semibold';
                  return (
                    <div
                      key={`${printer.agentId}-${printer.uri || printer.name}-${index}`}
                      className="border-b border-koma-border pb-3 last:border-b-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                            ready && !androidBluetooth
                              ? 'koma-badge-success'
                              : 'bg-koma-raised text-koma-muted'
                          }`}>
                            <img src="/brand/cashier/detail-print-v2.svg" width={24} height={24} alt="" />
                          </div>
                          <div className="min-w-0">
                            <strong className="block break-words text-sm font-bold text-koma-foreground">
                              {friendlyPrinterName(printer.name)}
                            </strong>
                            <span className={`mt-0.5 block text-xs ${statusClass}`}>
                              {statusLabel}
                            </span>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className={`rounded-full px-2 py-0.5 text-xs font-extrabold ${badge.badgeClass}`}>
                            {badge.label}
                          </span>
                          {paperLabel && (
                            <span className="rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-xs font-bold text-koma-muted">
                              {paperLabel}
                            </span>
                          )}
                          {printer.is_default && (!androidBluetooth || androidSelectedPrinter) && (
                            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${androidBluetooth
                              ? 'border border-koma-border bg-koma-raised text-koma-muted' : 'koma-badge-success'}`}>
                              {androidBluetooth ? 'Selecionada no app' : 'Impressora principal'}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="mt-3 text-xs text-koma-muted">
                        {androidBluetooth
                          ? (isPrinterDispatchable(printer)
                            ? 'Pode receber uma tentativa de envio quando escolhida no app.'
                            : 'Confira o Bluetooth e a impressora no KÔMA Print.')
                          : ready
                          ? 'O KÔMA pode usar esta impressora nos pedidos.'
                          : isPrinterDispatchable(printer)
                            ? 'Configurada. O Bluetooth conecta somente durante a impressão.'
                            : 'Esta impressora não está disponível agora.'}
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="flex items-center gap-3 py-3">
                  <img src="/brand/cashier/detail-print-v2.svg" width={48} height={48} alt="" className="h-11 w-11 shrink-0" />
                  <div className="min-w-0">
                    <strong className="block text-sm font-semibold text-koma-foreground">
                      {connectionNeedsPermission || isAndroidClient ? 'Impressoras não verificadas' : 'Desconectada'}
                    </strong>
                    <span className="block text-xs text-koma-muted">
                      {connectionNeedsPermission
                        ? 'Autorize o navegador para consultar as impressoras deste computador.'
                        : isMobileClient
                          ? 'Nenhuma impressora encontrada no app do celular.'
                          : 'Nenhuma impressora encontrada neste computador.'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </section>

          {!isAndroidClient && <AndroidPrintSetup
            key={monitorData?.restaurante_id ?? 'unidentified'}
            apiBaseUrl={apiBaseUrl}
            authHeaders={authHeaders}
            restaurantId={monitorData?.restaurante_id}
            paired={false}
            online={false}
            printerConfigured={false}
            observedAgents={monitorData?.agents}
            anotherAndroid
          />}
          </div>
        </details>
        <div className="border-t border-koma-border">
            <button
              type="button"
              onClick={() => setShowDiagnostics(current => !current)}
              className="flex min-h-11 w-full items-center justify-between gap-2 px-4 py-2.5 text-sm sm:px-5 font-bold text-koma-secondary transition hover:bg-koma-raised cursor-pointer"
              aria-expanded={showDiagnostics}
            >
              <span className="flex items-center gap-2">
                <img src="/brand/cashier/print-diagnostics-v1.svg" width={28} height={28} alt="" />
                Detalhes para o suporte

              </span>
              <ChevronRight size={16} aria-hidden="true" className={showDiagnostics ? "rotate-90" : ""} />
            </button>

            {showDiagnostics && (
              <div className="space-y-4 border-t border-koma-border p-4 text-left sm:px-5">
                <div>
                  <h4 className="text-sm font-bold text-koma-foreground">Neste aparelho</h4>
                  {diagnosticAgent ? (
                    <dl className="mt-2 grid grid-cols-2 gap-2 text-xs text-koma-muted">
                      <div><dt>Instalação local</dt><dd className="break-all font-semibold text-koma-foreground">{diagnosticAgent.agent_id}</dd></div>
                      <div><dt>Versão do agente</dt><dd className="font-semibold text-koma-foreground">{diagnosticAgent.printer_diagnostics?.agent_version || 'Não informada'}</dd></div>
                      <div><dt>Sistema</dt><dd className="font-semibold text-koma-foreground">{diagnosticAgent.printer_diagnostics?.platform || 'Não informado'}</dd></div>
                      <div><dt>Último sinal</dt><dd className="font-semibold text-koma-foreground">{heartbeatAge == null ? 'Não registrado' : `há ${formatAge(heartbeatAge)}`}</dd></div>
                      <div><dt>Diagnóstico da impressora</dt><dd className="font-semibold text-koma-foreground">{diagnosticAge == null ? 'Não recebido' : `há ${formatAge(diagnosticAge)}${diagnosticAgent.diagnostics_fresh === false ? ' · desatualizado' : ''}`}</dd></div>
                    </dl>
                  ) : <p className="mt-1 text-xs text-koma-muted">O agente deste aparelho não foi identificado.</p>}
                </div>
                {jobsWithErrors.length > 0 && (
                  <div>
                    <h4 className="text-sm font-semibold text-koma-foreground">Erros de impressão</h4>
                    <ul className="mt-2 space-y-2 text-xs text-koma-muted">
                      {jobsWithErrors.map(job => (
                        <li key={job.id} className="[overflow-wrap:anywhere]">
                          <strong>{job.reference || friendlyDocumentType(job.document_type)}:</strong> {job.last_error}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <div>
                  <h4 className="text-xs font-bold text-koma-foreground">Destinos e rotas de impressão</h4>
                  <p className="mt-0.5 text-xs text-koma-muted">
                    {Object.keys(configuredDestinations).length === 0 ? 'Nenhum destino local informado.' : 'Vínculos disponíveis neste aparelho.'}
                  </p>
                  {Object.keys(configuredDestinations).length > 0 && (
                    <div className="mt-3 rounded-xl border border-koma-border bg-koma-card p-3">
                      <span className="block text-xs font-bold uppercase tracking-wider text-koma-muted">
                        Rotas ativas
                      </span>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {Object.entries(configuredDestinations).map(([destination, endpointId]) => {
                          const endpoint = configuredEndpoints.find(
                            item => item.id === endpointId || item.name === endpointId
                          );
                          return (
                            <span
                              key={destination}
                              className="rounded-lg border border-koma-border px-2 py-1 text-xs text-koma-secondary"
                            >
                              {destination} → {endpoint?.display_name || endpoint?.name || endpointId}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {configuredEndpoints.length > 0 && (
                    <div className="mt-3 space-y-2">
                      {configuredEndpoints.map(ep => {
                        const badge = getTransportBadge(ep.transport);
                        return (
                          <div key={ep.id} className="flex items-center justify-between rounded-xl border border-koma-border bg-koma-card p-2 text-xs">
                            <div>
                              <span className="font-bold text-koma-foreground">{ep.name}</span>
                              {ep.address && (
                                <span className="ml-2 font-mono text-xs text-koma-muted">({ep.address})</span>
                              )}
                              <span className="ml-2 text-xs text-koma-subtle font-mono">id: {ep.id}</span>
                              {Number(ep.options?.paper_width_mm || 0) > 0 && (
                                <span className="ml-2 text-xs text-koma-muted">
                                  {String(ep.options?.paper_width_mm)} mm · {String(ep.options?.columns || '?')} col.
                                </span>
                              )}
                            </div>
                            <span className={`rounded-full px-2 py-0.5 text-xs font-extrabold ${badge.badgeClass}`}>
                              {badge.label}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {bluetoothPrinters.length > 0 && (
                  <div>
                    <h4 className="text-xs font-bold text-koma-foreground">
                      Impressoras Bluetooth (SPP)
                    </h4>
                    <p className="mt-0.5 text-xs text-koma-muted">
                      Conexão sem fio direta via RFCOMM sob demanda, sem necessidade de fila CUPS no sistema.
                    </p>
                    <div className="mt-2 space-y-2">
                      {bluetoothPrinters.map((printer, i) => (
                        <div key={`bt-diag-${i}`} className="rounded-xl border border-koma-border bg-koma-card p-2 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-bold">{printer.name}</span>
                            <span className="rounded-full px-2 py-0.5 text-xs font-extrabold koma-badge-info">
                              Bluetooth SPP
                            </span>
                          </div>
                          <div className="mt-1 font-mono text-xs text-koma-muted space-x-2">
                            {printer.address && <span>MAC: {printer.address}</span>}
                            <span>Pareada: {printer.paired ? 'sim' : 'não'}</span>
                            <span>SPP: {printer.spp !== false ? 'sim' : 'não'}</span>
                            {printer.cups_queue && <span>CUPS: {printer.cups_queue}</span>}
                          </div>
                          <button
                            type="button"
                            onClick={() => void requestBluetoothTest(printer.agentId, printer)}
                            disabled={commandRunning || Boolean(pendingCommandId) || !printer.supportsBluetoothTest || !printer.paired}
                            className="mt-2 inline-flex min-h-8 items-center gap-2 rounded-lg border border-koma-border px-2.5 py-1 text-xs font-bold disabled:opacity-50"
                          >
                            <Printer size={11} />
                            Testar esta impressora
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {networkPrinters.length > 0 && (
                  <div>
                    <h4 className="text-xs font-bold text-koma-foreground">
                      Impressoras de rede (TCP / IP)
                    </h4>
                    <p className="mt-0.5 text-xs text-koma-muted">
                      Impressoras conectadas via cabo de rede Ethernet ou Wi-Fi por socket direto.
                    </p>
                    <div className="mt-2 space-y-2">
                      {networkPrinters.map((printer, i) => (
                        <div key={`net-diag-${i}`} className="rounded-xl border border-koma-border bg-koma-card p-2 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-bold">{printer.name}</span>
                            <span className="rounded-full px-2 py-0.5 text-xs font-extrabold koma-badge-info">
                              Rede TCP
                            </span>
                          </div>
                          <div className="mt-1 font-mono text-xs text-koma-muted space-x-2">
                            {printer.address && <span>Endereço: {printer.address}</span>}
                            <span>Disponível: {printer.available ? 'sim' : 'não'}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <h4 className="text-xs font-bold text-koma-foreground">
                    Spooler e CUPS do sistema operacional
                  </h4>
                  <p className="mt-0.5 text-xs text-koma-muted">
                    Filas locais gerenciadas pelo CUPS (Linux/macOS) ou Spooler (Windows).
                  </p>
                  {hasUsbCommandAgent && (
                    <button
                      type="button"
                      onClick={() => void requestUsbConnection()}
                      disabled={commandRunning || Boolean(pendingCommandId)}
                      className="mt-3 inline-flex min-h-9 items-center gap-2 rounded-lg border border-koma-border bg-koma-card px-3 py-2 text-xs font-bold text-koma-foreground disabled:opacity-50"
                    >
                      <Usb size={13} />
                      Preparar conexão USB
                    </button>
                  )}
                </div>
              </div>
            )}
        </div>

        <section id={`${viewId}-settings`} className="border-t border-koma-border" aria-labelledby={`${viewId}-settings-heading`}>
          <div className="bg-koma-card px-3.5 py-2.5 sm:px-5">
            <h4 id={`${viewId}-settings-heading`} className="font-display text-lg leading-tight font-semibold tracking-tight text-koma-foreground">Ajustes de impressão</h4>
          </div>
          <div className="space-y-2 px-3.5 pb-3 pt-2.5 sm:px-5">
            {typeof children === 'function' ? children({ activePaperWidthMm }) : children}
          </div>
        </section>
      </div>
    </div>
  );
}

function PrintWorkspaceEmpty({ asset, title, detail }: { asset: string; title: string; detail?: string }) {
  return (
    <div className="flex items-center gap-2.5 border-t border-koma-border px-3.5 py-2.5 sm:px-5">
      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-koma-raised">
        <img src={`/brand/cashier/${asset}.svg`} width={24} height={24} alt="" />
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-koma-foreground">{title}</p>
        {detail && <p className="mt-0.5 text-sm leading-snug text-koma-muted">{detail}</p>}
      </div>
    </div>
  );
}
