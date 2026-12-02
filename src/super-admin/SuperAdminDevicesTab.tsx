import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Cpu,
  Laptop,
  PackagePlus,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Smartphone,
  Terminal,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import { parseBackendTimestamp } from "../utils/dateTime";
import { SuperAdminApiError, superAdminErrorMessage, superAdminFetch } from "./superAdminApi";
import { SuperAdminDialog } from "./SuperAdminDialog";
import { deviceCurrentState, isDevicePreviewCurrent, readDeviceImpactPreview, supportsTypedDeviceCommands, type DeviceImpactPreview } from "./deviceManagementContract";
import type { Tenant } from "./superAdminTypes";

export type DeviceType =
  | "print_agent_pc"
  | "print_agent_android"
  | "smartpos_terminal"
  | "waiter_mobile"
  | "web_kiosk";

export type LinkState = "paired" | "active" | "disabled" | "revoked";
export type ObservedState = "working" | "degraded" | "offline" | "unverified";

export type ManagedDeviceRecord = {
  id: string;
  restaurante_id?: number;
  tenant_id?: number;
  restaurant_name?: string;
  tenant_name?: string;
  device_uid: string;
  friendly_name: string;
  device_type: DeviceType | string;
  os_family: string;
  os_version?: string | null;
  app_name: string;
  app_version?: string | null;
  protocol_version: number;
  capabilities?: string[];
  capabilities_json?: string[];
  link_state: LinkState | string;
  observed_state: ObservedState | string;
  online?: boolean;
  working?: boolean;
  current_state?: string;
  is_primary: boolean;
  last_seen_at?: string | null;
  last_working_at?: string | null;
  desired_config?: Record<string, unknown>;
  desired_config_json?: Record<string, unknown>;
  desired_config_rev: number;
  applied_config?: Record<string, unknown>;
  applied_config_json?: Record<string, unknown>;
  applied_config_rev: number;
  diagnostics?: Record<string, unknown> | null;
  diagnostics_json?: Record<string, unknown> | null;
  replaced_by_device_id?: string | null;
  revoked_at?: string | null;
  revoked_reason?: string | null;
};

export type DeviceCommandRecord = {
  id: string;
  command_type: string;
  status: string;
  actor_username?: string;
  actor_role?: string;
  min_protocol_version?: number;
  result_code?: string | null;
  result_message?: string | null;
  created_at?: string | null;
  completed_at?: string | null;
};

export type DeviceReleaseRecord = {
  id: string;
  app_name: string;
  platform: string;
  version: string;
  channel: string;
  min_protocol_version: number;
  sha256: string;
  download_url: string;
  rollback_version?: string | null;
  release_notes?: string | null;
  active: boolean;
  created_at?: string | null;
};

type CapabilityPlatformRow = {
  platform: string;
  label?: string;
  silent_commands?: string[];
  local_confirmation?: string[];
  unsupported?: string[];
  notes?: string;
};

const COMMAND_CATALOG: Array<{
  id: string;
  label: string;
  sensitive: boolean;
  description: string;
}> = [
  { id: "request_diagnostics", label: "Coletar diagnóstico", sensitive: false, description: "Hardware, spooler, rede e impressoras sem travar a fila." },
  { id: "collect_sanitized_logs", label: "Coletar logs sanitizados", sensitive: false, description: "Últimas linhas sem tokens, senhas ou dados pessoais." },
  { id: "sync_config", label: "Sincronizar configuração", sensitive: false, description: "Aplica desired_config pendente no dispositivo." },
  { id: "update_print_config", label: "Atualizar config de impressão", sensitive: false, description: "Atualiza perfil de polling, largura ou mapeamento seguro." },
  { id: "recover_communication", label: "Recuperar comunicação", sensitive: false, description: "Reestabelece sessão/polling ou transporte local." },
  { id: "restart_component", label: "Reiniciar componente", sensitive: true, description: "Reinício gracioso do serviço/componente após fila atual." },
  { id: "request_app_update", label: "Solicitar atualização do app", sensitive: true, description: "Valida SHA-256 e origem HTTPS oficial antes de atualizar." },
  { id: "disable_koma_feature", label: "Desabilitar recurso KÔMA", sensitive: true, description: "Desabilita módulo/recurso controlado no terminal." },
  { id: "request_managed_install_action", label: "Ação de instalação gerenciada", sensitive: true, description: "Respeita política do SO (confirmação local no Android/SmartPOS)." },
];

const SENSITIVE_COMMANDS = new Set(COMMAND_CATALOG.filter(c => c.sensitive).map(c => c.id));

const DEVICE_TYPE_LABELS: Record<string, string> = {
  print_agent_pc: "Print Agent PC",
  print_agent_android: "Print Android",
  smartpos_terminal: "SmartPOS",
  waiter_mobile: "Garçom Mobile",
  web_kiosk: "Caixa / Web",
};

const DEFAULT_CAPABILITIES_MATRIX: CapabilityPlatformRow[] = [
  {
    platform: "windows",
    label: "Windows (Print Agent Python)",
    silent_commands: ["request_diagnostics", "collect_sanitized_logs", "sync_config", "update_print_config", "recover_communication", "restart_component"],
    local_confirmation: ["Instalação pela distribuição oficial", "request_managed_install_action"],
    unsupported: ["Desinstalação remota se máquina desligada/offline"],
    notes: "Fila de impressão FIFO sempre tem prioridade sobre comandos remotos.",
  },
  {
    platform: "linux",
    label: "Linux (Print Agent systemd/launcher)",
    silent_commands: ["request_diagnostics", "collect_sanitized_logs", "sync_config", "update_print_config", "recover_communication", "restart_component"],
    local_confirmation: ["request_managed_install_action"],
    unsupported: ["Escalonamento root sem unidade gerenciada"],
    notes: "Atualização autônoma bloqueada até homologação do instalador; instalação local pela distribuição oficial.",
  },
  {
    platform: "android",
    label: "Android Celular/Tablet (Print Android & Garçom)",
    silent_commands: ["request_diagnostics", "sync_config", "update_print_config", "recover_communication"],
    local_confirmation: ["request_app_update (PackageInstaller exige ação local)", "Pareamento Bluetooth SPP"],
    unsupported: ["Instalação ou remoção silenciosa fora de MDM Device Owner"],
    notes: "Doze mode pode atrasar entrega quando tela bloqueada.",
  },
  {
    platform: "smartpos",
    label: "SmartPOS (PagBank, Stone, Cielo, Rede)",
    silent_commands: ["request_diagnostics (telemetria app)", "sync_config"],
    local_confirmation: ["Atualizações via loja da adquirente"],
    unsupported: ["Instalar APK silenciosamente", "Reiniciar SO da maquininha", "Alterar fluxo PlugPag remotamente"],
    notes: "Restrições de segurança da adquirente são preservadas sem contorno.",
  },
  {
    platform: "web",
    label: "Aplicações Web (Caixa / KDS / Garçom)",
    silent_commands: ["sync_config", "revoke_device_link (revoga JWT no servidor)"],
    local_confirmation: ["Atualização de Service Worker no próximo carregamento"],
    unsupported: ["Desinstalação remota de aba ou leitura de hardware local"],
    notes: "Revogação server-side invalida sessão na próxima chamada autenticada.",
  },
];

function deviceTenantId(device: ManagedDeviceRecord): number {
  return Number(device.restaurante_id ?? device.tenant_id ?? 0);
}

function formatTs(value?: string | null): string {
  if (!value) return "—";
  const parsed = parseBackendTimestamp(value);
  return parsed ? parsed.toLocaleString("pt-BR") : "—";
}

function isDeviceOnline(device: ManagedDeviceRecord): boolean {
  return !["offline", "revoked", "disabled"].includes(deviceCurrentState(device));
}

function linkBadge(state: string) {
  if (state === "active" || state === "paired") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-koma-success-border bg-koma-success-bg px-2 py-0.5 text-[11px] font-bold text-koma-success-text">
        {state === "paired" ? "Pareado" : "Registrado ativo"}
      </span>
    );
  }
  if (state === "revoked") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-koma-danger-border bg-koma-danger-bg px-2 py-0.5 text-[11px] font-bold text-koma-danger-text">
        Revogado
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-koma-warning-border bg-koma-warning-bg px-2 py-0.5 text-[11px] font-bold text-koma-warning-text">
      Desativado
    </span>
  );
}

function onlineBadge(online: boolean) {
  return online ? (
    <span className="inline-flex items-center gap-1 rounded-full border border-koma-success-border bg-koma-success-bg px-2 py-0.5 text-[11px] font-bold text-koma-success-text">
      <Wifi className="h-3 w-3" aria-hidden="true" /> Online
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-[11px] font-semibold text-koma-muted">
      <WifiOff className="h-3 w-3" aria-hidden="true" /> Offline
    </span>
  );
}

function workingBadge(observed: string) {
  if (observed === "revoked" || observed === "disabled") return linkBadge(observed);
  if (observed === "working") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-koma-success-border bg-koma-success-bg px-2 py-0.5 text-[11px] font-bold text-koma-success-text">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> Funcionando
      </span>
    );
  }
  if (observed === "degraded") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-koma-warning-border bg-koma-warning-bg px-2 py-0.5 text-[11px] font-bold text-koma-warning-text">
        <AlertTriangle className="h-3 w-3" aria-hidden="true" /> Degradado
      </span>
    );
  }
  if (observed === "offline") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-koma-danger-border bg-koma-danger-bg px-2 py-0.5 text-[11px] font-bold text-koma-danger-text">
        Offline
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-[11px] font-semibold text-koma-muted">
      Não verificado
    </span>
  );
}

interface SuperAdminDevicesTabProps {
  tenants?: Tenant[];
  tenantId?: string;
  globalSearch?: string;
  preloadedDevices?: { items: ManagedDeviceRecord[]; status: "loading" | "ready" | "error" };
}

export function SuperAdminDevicesTab({
  tenants = [],
  tenantId,
  globalSearch = "",
  preloadedDevices,
}: SuperAdminDevicesTabProps) {
  const [devices, setDevices] = useState<ManagedDeviceRecord[]>(() => preloadedDevices?.items ?? []);
  const [releases, setReleases] = useState<DeviceReleaseRecord[]>([]);
  const [matrix, setMatrix] = useState<CapabilityPlatformRow[]>(DEFAULT_CAPABILITIES_MATRIX);
  const [loading, setLoading] = useState(() => !(preloadedDevices && preloadedDevices.status === "ready"));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [subView, setSubView] = useState<"inventory" | "releases" | "matrix">("inventory");
  const [tenantFilter, setTenantFilter] = useState(tenantId || "ALL");
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [linkFilter, setLinkFilter] = useState("ALL");
  const [observedFilter, setObservedFilter] = useState("ALL");
  const [activeOnly, setActiveOnly] = useState(true);
  const [includeTest, setIncludeTest] = useState(Boolean(tenantId));
  const [localSearch, setLocalSearch] = useState("");

  const [selectedDevice, setSelectedDevice] = useState<ManagedDeviceRecord | null>(null);
  const [commandHistory, setCommandHistory] = useState<DeviceCommandRecord[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);

  // Command dispatch + Impact preview modal
  const [cmdDevice, setCmdDevice] = useState<ManagedDeviceRecord | null>(null);
  const [cmdType, setCmdType] = useState<string>("request_diagnostics");
  const [cmdParamsText, setCmdParamsText] = useState("{}");
  const [cmdPreview, setCmdPreview] = useState<DeviceImpactPreview | null>(null);
  const [cmdIdempotencyKey, setCmdIdempotencyKey] = useState("");
  const [cmdConfirmChecked, setCmdConfirmChecked] = useState(false);
  const [cmdReason, setCmdReason] = useState("");
  const [cmdBusy, setCmdBusy] = useState(false);
  const [cmdError, setCmdError] = useState<string | null>(null);

  // Config editor modal
  const [configDevice, setConfigDevice] = useState<ManagedDeviceRecord | null>(null);
  const [configName, setConfigName] = useState("");
  const [configJsonText, setConfigJsonText] = useState("{}");
  const [configIsPrimary, setConfigIsPrimary] = useState(false);
  const [configBusy, setConfigBusy] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);

  // Revoke modal
  const [revokeDevice, setRevokeDevice] = useState<ManagedDeviceRecord | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revokePreview, setRevokePreview] = useState<DeviceImpactPreview | null>(null);
  const [revokeConfirmed, setRevokeConfirmed] = useState(false);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  // Replace modal
  const [replaceDevice, setReplaceDevice] = useState<ManagedDeviceRecord | null>(null);
  const [replacementId, setReplacementId] = useState("");
  const [replaceReason, setReplaceReason] = useState("");
  const [replacePreview, setReplacePreview] = useState<DeviceImpactPreview | null>(null);
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [replaceRevokeOld, setReplaceRevokeOld] = useState(false);
  const [replaceBusy, setReplaceBusy] = useState(false);
  const [replaceError, setReplaceError] = useState<string | null>(null);

  // Register device modal
  const [registerOpen, setRegisterOpen] = useState(false);
  const [regTenantId, setRegTenantId] = useState(tenantId || "");
  const [regUid, setRegUid] = useState("");
  const [regName, setRegName] = useState("");
  const [regType, setRegType] = useState<DeviceType>("print_agent_pc");
  const [regOs, setRegOs] = useState("windows");
  const [regAppName, setRegAppName] = useState("koma-print-agent");
  const [regPrimary, setRegPrimary] = useState(false);
  const [regBusy, setRegBusy] = useState(false);
  const [regError, setRegError] = useState<string | null>(null);

  // Release modal
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [relAppName, setRelAppName] = useState("koma-print-agent");
  const [relPlatform, setRelPlatform] = useState("windows");
  const [relVersion, setRelVersion] = useState("");
  const [relChannel, setRelChannel] = useState("stable");
  const [relSha, setRelSha] = useState("");
  const [relUrl, setRelUrl] = useState("");
  const [relMinProto, setRelMinProto] = useState("2");
  const [relNotes, setRelNotes] = useState("");
  const [relBusy, setRelBusy] = useState(false);
  const [relError, setRelError] = useState<string | null>(null);

  useEffect(() => {
    if (tenantId) {
      setTenantFilter(tenantId);
      setRegTenantId(tenantId);
    }
  }, [tenantId]);

  const effectiveSearch = (globalSearch || localSearch).trim().toLowerCase();

  const isDefaultView = !tenantId && tenantFilter === "ALL" && typeFilter === "ALL" && linkFilter === "ALL" && observedFilter === "ALL" && activeOnly && !includeTest && !effectiveSearch;

  useEffect(() => {
    if (isDefaultView && preloadedDevices?.status === "ready") {
      setDevices(preloadedDevices.items);
      setLoading(false);
    }
  }, [isDefaultView, preloadedDevices]);

  const loadDevices = useCallback(async () => {
    if (!(isDefaultView && preloadedDevices?.status === "ready")) {
      setLoading(true);
    }
    setError(null);
    try {
      const params = new URLSearchParams();
      const targetTenant = tenantId || (tenantFilter !== "ALL" ? tenantFilter : "");
      if (targetTenant) params.set("tenant_id", targetTenant);
      if (typeFilter !== "ALL") params.set("device_type", typeFilter);
      if (linkFilter !== "ALL") params.set("link_state", linkFilter);
      if (activeOnly && linkFilter === "ALL") params.set("active_only", "true");
      params.set("include_test", includeTest || Boolean(targetTenant) || Boolean(effectiveSearch) ? "true" : "false");
      if (observedFilter !== "ALL") params.set("observed_state", observedFilter);
      if (effectiveSearch) params.set("q", effectiveSearch);

      const query = params.toString();
      const [devRes, relRes, matRes] = await Promise.allSettled([
        superAdminFetch(`/api/super-admin/devices${query ? `?${query}` : ""}`),
        superAdminFetch("/api/super-admin/devices/releases"),
        superAdminFetch("/api/super-admin/devices/capabilities-matrix"),
      ]);

      if (devRes.status === "rejected" || !devRes.value.ok) {
        const msg = devRes.status === "rejected"
          ? superAdminErrorMessage(devRes.reason)
          : `Inventário de dispositivos indisponível (HTTP ${devRes.value.status}).`;
        throw new Error(msg);
      }

      const devData = await devRes.value.json();
      const list = Array.isArray(devData) ? devData : Array.isArray(devData?.items) ? devData.items : [];
      setDevices(list as ManagedDeviceRecord[]);

      if (relRes.status === "fulfilled" && relRes.value.ok) {
        const relData = await relRes.value.json();
        setReleases(Array.isArray(relData) ? relData : Array.isArray(relData?.items) ? relData.items : []);
      }

      if (matRes.status === "fulfilled" && matRes.value.ok) {
        const matData = await matRes.value.json();
        const rows = Array.isArray(matData) ? matData : Array.isArray(matData?.platforms) ? matData.platforms : null;
        if (rows?.length) setMatrix(rows as CapabilityPlatformRow[]);
      }
    } catch (err) {
      setDevices([]);
      setError(superAdminErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [tenantId, tenantFilter, typeFilter, linkFilter, activeOnly, includeTest, observedFilter, effectiveSearch, isDefaultView, preloadedDevices?.status]);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const loadDeviceDetail = async (device: ManagedDeviceRecord) => {
    setSelectedDevice(device);
    setDetailLoading(true);
    setCommandHistory([]);
    try {
      const res = await superAdminFetch(`/api/super-admin/devices/${deviceTenantId(device)}/${encodeURIComponent(device.id)}`);
      if (res.ok) {
        const body = await res.json();
        const detailed = (body?.device || body) as ManagedDeviceRecord;
        setSelectedDevice(detailed);
        setCommandHistory(Array.isArray(body?.commands) ? body.commands : Array.isArray(detailed && (body as { recent_commands?: DeviceCommandRecord[] }).recent_commands) ? (body as { recent_commands: DeviceCommandRecord[] }).recent_commands : []);
      }
    } catch {
      // Keep list projection if detail request fails
    } finally {
      setDetailLoading(false);
    }
  };

  const openCommandModal = (device: ManagedDeviceRecord) => {
    if (!supportsTypedDeviceCommands(device.protocol_version)) return;
    setCmdDevice(device);
    setCmdIdempotencyKey(crypto.randomUUID());
    setCmdType("request_diagnostics");
    setCmdParamsText("{}");
    setCmdPreview(null);
    setCmdConfirmChecked(false);
    setCmdReason("");
    setCmdError(null);
  };

  const submitCommand = async (dryRun: boolean) => {
    if (!cmdDevice || cmdBusy) return;
    let parsedParams: Record<string, unknown> = {};
    try {
      const raw = JSON.parse(cmdParamsText || "{}");
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        parsedParams = raw as Record<string, unknown>;
      } else {
        throw new Error("Parâmetros devem ser um objeto JSON.");
      }
    } catch (err) {
      setCmdError(err instanceof Error ? err.message : "JSON de parâmetros inválido.");
      return;
    }

    const isSensitive = SENSITIVE_COMMANDS.has(cmdType);
    if (cmdType === "request_app_update") {
      setCmdError("Atualização autônoma bloqueada até homologação do instalador. Use a distribuição oficial com instalação local.");
      return;
    }
    if (!dryRun && isSensitive && !isDevicePreviewCurrent(cmdPreview)) {
      setCmdConfirmChecked(false);
      await submitCommand(true);
      return;
    }
    if (!dryRun && isSensitive && !cmdConfirmChecked) {
      setCmdError("Confirme a prévia de impacto antes de executar o comando sensível.");
      return;
    }

    setCmdBusy(true);
    setCmdError(null);
    try {
      const res = await superAdminFetch(
        `/api/super-admin/devices/${deviceTenantId(cmdDevice)}/${encodeURIComponent(cmdDevice.id)}/commands`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            command_type: cmdType,
            params: parsedParams,
            dry_run: dryRun,
            confirm_impact: !dryRun,
            reason: cmdReason.trim() || undefined,
            idempotency_key: cmdIdempotencyKey,
            impact_confirmation_token: !dryRun ? cmdPreview?.impact_confirmation_token : undefined,
          }),
        },
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(body?.detail || `Falha ao enviar comando (HTTP ${res.status}).`);
      }

      if (dryRun) {
        const preview = readDeviceImpactPreview(body);
        setCmdPreview(preview);
        setCmdConfirmChecked(false);
        if (!preview) setCmdError("A API não forneceu uma prévia assinada. Atualize a Central após a publicação do servidor.");
      } else {
        setNotice(`Comando "${cmdType}" enfileirado para ${cmdDevice.friendly_name}.`);
        setCmdDevice(null);
        await loadDevices();
        if (selectedDevice?.id === cmdDevice.id) {
          void loadDeviceDetail(cmdDevice);
        }
      }
    } catch (err) {
      if (err instanceof SuperAdminApiError && err.status === 409) {
        setCmdPreview(readDeviceImpactPreview(err.detail));
        setCmdConfirmChecked(false);
      }
      setCmdError(superAdminErrorMessage(err));
    } finally {
      setCmdBusy(false);
    }
  };

  const handleCancelCommand = async (device: ManagedDeviceRecord, commandId: string) => {
    try {
      const res = await superAdminFetch(
        `/api/super-admin/devices/${deviceTenantId(device)}/${encodeURIComponent(device.id)}/commands/${encodeURIComponent(commandId)}/cancel`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: "Cancelamento solicitado pelo operador na Central" }) },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.detail || "Não foi possível cancelar o comando.");
      }
      setNotice("Comando cancelado antes da conclusão.");
      void loadDeviceDetail(device);
    } catch (err) {
      setError(superAdminErrorMessage(err));
    }
  };

  const openConfigModal = (device: ManagedDeviceRecord) => {
    setConfigDevice(device);
    setConfigName(device.friendly_name);
    const desired = device.desired_config ?? device.desired_config_json ?? {};
    setConfigJsonText(JSON.stringify(desired, null, 2));
    setConfigIsPrimary(device.is_primary);
    setConfigError(null);
  };

  const handleSaveConfig = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!configDevice || configBusy) return;
    let parsed: Record<string, unknown> = {};
    try {
      const val = JSON.parse(configJsonText || "{}");
      if (!val || typeof val !== "object" || Array.isArray(val)) throw new Error("Config deve ser objeto JSON.");
      parsed = val as Record<string, unknown>;
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : "JSON inválido.");
      return;
    }

    setConfigBusy(true);
    setConfigError(null);
    try {
      const res = await superAdminFetch(
        `/api/super-admin/devices/${deviceTenantId(configDevice)}/${encodeURIComponent(configDevice.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            friendly_name: configName.trim(),
            desired_config: parsed,
            is_primary: configIsPrimary,
          }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.detail || "Falha ao salvar configuração desejada.");
      }
      setNotice(`Configuração desejada atualizada para ${configName.trim()}.`);
      setConfigDevice(null);
      await loadDevices();
    } catch (err) {
      setConfigError(superAdminErrorMessage(err));
    } finally {
      setConfigBusy(false);
    }
  };

  const handleRevoke = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!revokeDevice || revokeBusy) return;
    if (revokeReason.trim().length < 5) {
      setRevokeError("Informe o motivo da revogação (mínimo 5 caracteres).");
      return;
    }
    const confirming = Boolean(revokeConfirmed && isDevicePreviewCurrent(revokePreview));
    if (revokeConfirmed && !confirming) { setRevokeConfirmed(false); setRevokePreview(null); }
    setRevokeBusy(true);
    setRevokeError(null);
    try {
      const res = await superAdminFetch(
        `/api/super-admin/devices/${deviceTenantId(revokeDevice)}/${encodeURIComponent(revokeDevice.id)}/revoke`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reason: revokeReason.trim(),
            dry_run: !confirming,
            confirm_impact: confirming,
            impact_confirmation_token: confirming ? revokePreview?.impact_confirmation_token : undefined,
          }),
        },
      );
      const body = await res.json().catch(() => ({}));
      if (!confirming) { setRevokePreview(readDeviceImpactPreview(body)); setRevokeConfirmed(false); return; }
      setNotice(`Vínculo de "${revokeDevice.friendly_name}" revogado no servidor.`);
      setRevokeDevice(null);
      setRevokeReason("");
      await loadDevices();
    } catch (err) {
      if (err instanceof SuperAdminApiError && err.status === 409) { setRevokePreview(readDeviceImpactPreview(err.detail)); setRevokeConfirmed(false); }
      setRevokeError(superAdminErrorMessage(err));
    } finally {
      setRevokeBusy(false);
    }
  };

  const handleReplace = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!replaceDevice || replaceBusy) return;
    if (!replacementId.trim() || replaceReason.trim().length < 5) {
      setReplaceError("Selecione o dispositivo substituto e informe o motivo (mínimo 5 caracteres).");
      return;
    }
    const confirming = Boolean(replaceConfirmed && isDevicePreviewCurrent(replacePreview));
    if (replaceConfirmed && !confirming) { setReplaceConfirmed(false); setReplacePreview(null); }
    setReplaceBusy(true);
    setReplaceError(null);
    try {
      const res = await superAdminFetch(
        `/api/super-admin/devices/${deviceTenantId(replaceDevice)}/${encodeURIComponent(replaceDevice.id)}/replace`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            replacement_device_id: replacementId.trim(),
            reason: replaceReason.trim(),
            revoke_old: replaceRevokeOld,
            dry_run: !confirming,
            confirm_impact: confirming,
            impact_confirmation_token: confirming ? replacePreview?.impact_confirmation_token : undefined,
          }),
        },
      );
      const body = await res.json().catch(() => ({}));
      if (!confirming) { setReplacePreview(readDeviceImpactPreview(body)); setReplaceConfirmed(false); return; }
      setNotice(`Troca concluída para "${replaceDevice.friendly_name}". Outros equipamentos não foram interrompidos.`);
      setReplaceDevice(null);
      setReplacementId("");
      setReplaceReason("");
      await loadDevices();
    } catch (err) {
      if (err instanceof SuperAdminApiError && err.status === 409) { setReplacePreview(readDeviceImpactPreview(err.detail)); setReplaceConfirmed(false); }
      setReplaceError(superAdminErrorMessage(err));
    } finally {
      setReplaceBusy(false);
    }
  };

  const handleRegister = async (event: React.FormEvent) => {
    event.preventDefault();
    const targetTenant = tenantId || regTenantId;
    if (!targetTenant || !regUid.trim() || !regName.trim() || regBusy) {
      setRegError("Informe restaurante, identificador do dispositivo e nome amigável.");
      return;
    }
    setRegBusy(true);
    setRegError(null);
    try {
      const res = await superAdminFetch(`/api/super-admin/devices/${encodeURIComponent(targetTenant)}/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device_uid: regUid.trim(),
          friendly_name: regName.trim(),
          device_type: regType,
          os_family: regOs,
          app_name: regAppName.trim() || "koma-print-agent",
          is_primary: regPrimary,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.detail || "Não foi possível registrar dispositivo.");
      }
      setNotice(`Dispositivo "${regName.trim()}" registrado.`);
      setRegisterOpen(false);
      setRegUid("");
      setRegName("");
      await loadDevices();
    } catch (err) {
      setRegError(superAdminErrorMessage(err));
    } finally {
      setRegBusy(false);
    }
  };

  const handlePublishRelease = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!relVersion.trim() || !relSha.trim() || !relUrl.trim() || relBusy) {
      setRelError("Informe versão, SHA-256 e URL HTTPS oficial.");
      return;
    }
    setRelBusy(true);
    setRelError(null);
    try {
      const res = await superAdminFetch("/api/super-admin/devices/releases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          app_name: relAppName.trim(),
          platform: relPlatform,
          version: relVersion.trim(),
          channel: relChannel,
          min_protocol_version: Number(relMinProto) || 1,
          sha256: relSha.trim(),
          download_url: relUrl.trim(),
          release_notes: relNotes.trim() || undefined,
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.detail || "Falha ao registrar release.");
      }
      setNotice(`Release ${relAppName} v${relVersion.trim()} publicada.`);
      setReleaseOpen(false);
      setRelVersion("");
      setRelSha("");
      setRelUrl("");
      setRelNotes("");
      await loadDevices();
    } catch (err) {
      setRelError(superAdminErrorMessage(err));
    } finally {
      setRelBusy(false);
    }
  };

  const stats = useMemo(() => {
    const registered = devices.filter(d => d.link_state !== "revoked").length;
    const online = devices.filter(d => d.link_state !== "revoked" && isDeviceOnline(d)).length;
    const working = devices.filter(d => deviceCurrentState(d) === "working").length;
    const drift = devices.filter(d => d.desired_config_rev > d.applied_config_rev).length;
    return { registered, online, working, drift };
  }, [devices]);

  const tenantNameFor = (id: number, fallback?: string) =>
    fallback || tenants.find(t => String(t.id) === String(id))?.name || `Restaurante #${id}`;

  return (
    <div className="space-y-5" data-testid="superadmin-devices-tab">
      <div className="rounded-2xl border border-koma-border bg-koma-card p-5">
        <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div>
            <h2 className="font-display flex items-center gap-2 text-lg font-bold text-koma-foreground">
              <Cpu className="h-5 w-5" style={{ color: "var(--koma-accent-text)" }} aria-hidden="true" />
              {tenantId ? "Equipamentos & Aplicativos vinculados" : "Dispositivos & Agentes KÔMA"}
            </h2>
            <p className="mt-1 text-xs text-koma-muted">
              Vínculo, comunicação e evidência de funcionamento são sinais distintos. Heartbeat e diagnóstico não comprovam papel impresso.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setRegisterOpen(true)}
              className="sa-btn-primary text-xs"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Registrar dispositivo
            </button>
            <button
              type="button"
              onClick={() => void loadDevices()}
              disabled={loading}
              className="sa-btn-secondary min-w-11 px-3 text-xs"
              aria-label="Atualizar dispositivos"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
              Atualizar
            </button>
          </div>
        </div>

        <div className="sa-subtabs mt-4 border-t border-koma-border pt-4">
          {[
            { id: "inventory" as const, label: "Inventário", icon: Laptop },
            { id: "releases" as const, label: "Releases", icon: PackagePlus },
            { id: "matrix" as const, label: "Matriz de compatibilidade", icon: ShieldAlert },
          ].map(item => {
            const Icon = item.icon;
            const active = subView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSubView(item.id)}
                aria-pressed={active}
                className={`sa-focus-ring inline-flex min-h-11 items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors ${
                  active ? "" : "border-koma-border bg-koma-page text-koma-secondary hover:border-koma-border-strong hover:text-koma-foreground"
                }`}
                style={
                  active
                    ? {
                        backgroundColor: "var(--koma-accent-soft)",
                        borderColor: "var(--koma-accent-border)",
                        color: "var(--koma-accent-text)",
                      }
                    : undefined
                }
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {notice && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-koma-success-border bg-koma-success-bg p-3 text-xs text-koma-success-text">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-bold underline">Fechar</button>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-4 text-xs text-koma-danger-text">
          <p className="font-bold">Não foi possível consultar o inventário de dispositivos</p>
          <p className="mt-1">{error}</p>
        </div>
      )}

      {subView === "inventory" && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
              <span className="text-xs text-koma-muted">Registrados ativos</span>
              <strong className="sa-tabular font-display mt-2 block text-2xl text-koma-foreground">
                {error || loading ? "…" : stats.registered}
              </strong>
              <span className="text-[11px] text-koma-subtle">
                {loading ? "Atualizando filtro…" : "Vínculo ativo/pareado"}
              </span>
            </div>
            <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
              <span className="text-xs text-koma-muted">Online (heartbeat &le; 90s)</span>
              <strong className="sa-tabular font-display mt-2 block text-2xl text-koma-foreground">
                {error || loading ? "…" : stats.online}
              </strong>
              <span className="text-[11px] text-koma-subtle">
                {loading ? "Atualizando filtro…" : "Comunicação recente"}
              </span>
            </div>
            <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
              <span className="text-xs text-koma-muted">Funcionando</span>
              <strong className="sa-tabular font-display mt-2 block text-2xl text-koma-success-text">
                {error || loading ? "…" : stats.working}
              </strong>
              <span className="text-[11px] text-koma-subtle">
                {loading ? "Atualizando filtro…" : "Pronto operacionalmente"}
              </span>
            </div>
            <div className="rounded-2xl border border-koma-border bg-koma-card p-4">
              <span className="text-xs text-koma-muted">Config pendente</span>
              <strong className="sa-tabular font-display mt-2 block text-2xl text-koma-warning-text">
                {error || loading ? "…" : stats.drift}
              </strong>
              <span className="text-[11px] text-koma-subtle">
                {loading ? "Atualizando filtro…" : "Desired &gt; Applied"}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-2xl border border-koma-border bg-koma-card p-4 lg:flex-row lg:items-center lg:justify-between">
            <div className="relative w-full lg:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-koma-subtle" aria-hidden="true" />
              <input
                type="search"
                value={localSearch}
                onChange={e => setLocalSearch(e.target.value)}
                placeholder="Buscar nome, UID ou app..."
                aria-label="Buscar dispositivos"
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input pl-9 pr-3 text-xs text-koma-foreground placeholder:text-koma-subtle"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              {!tenantId && (
                <select
                  aria-label="Filtrar por restaurante"
                  value={tenantFilter}
                  onChange={e => setTenantFilter(e.target.value)}
                  className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
                >
                  <option value="ALL">Todos os restaurantes</option>
                  {tenants.map(t => (
                    <option key={t.id} value={t.id}>#{t.id} · {t.name}</option>
                  ))}
                </select>
              )}

              <select
                aria-label="Filtrar tipo de dispositivo"
                value={typeFilter}
                onChange={e => setTypeFilter(e.target.value)}
                className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
              >
                <option value="ALL">Todos os tipos</option>
                {Object.entries(DEVICE_TYPE_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>{label}</option>
                ))}
              </select>

              <select
                aria-label="Filtrar vínculo"
                value={linkFilter}
                onChange={e => setLinkFilter(e.target.value)}
                className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
              >
                <option value="ALL">{activeOnly ? "Vínculos ativos" : "Todos os vínculos"}</option>
                <option value="active">Registrado ativo</option>
                <option value="paired">Pareado</option>
                <option value="disabled">Desativado</option>
                <option value="revoked">Revogado</option>
              </select>

              <button
                type="button"
                onClick={() => setActiveOnly(prev => !prev)}
                aria-pressed={activeOnly}
                className={`sa-focus-ring min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                  activeOnly
                    ? "border-koma-accent-border bg-koma-accent-soft text-koma-accent-text"
                    : "border-koma-border bg-koma-input text-koma-muted hover:text-koma-foreground"
                }`}
              >
                {activeOnly ? "Somente ativos" : "Mostrando inativos"}
              </button>

              {!tenantId && (
                <button
                  type="button"
                  onClick={() => setIncludeTest(prev => !prev)}
                  aria-pressed={includeTest}
                  className={`sa-focus-ring min-h-11 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                    includeTest
                      ? "border-koma-accent-border bg-koma-accent-soft text-koma-accent-text"
                      : "border-koma-border bg-koma-input text-koma-muted hover:text-koma-foreground"
                  }`}
                >
                  {includeTest ? "Incluindo testes" : "Somente reais"}
                </button>
              )}

              <select
                aria-label="Filtrar funcionamento"
                value={observedFilter}
                onChange={e => setObservedFilter(e.target.value)}
                className="sa-focus-ring rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
              >
                <option value="ALL">Todo estado operacional</option>
                <option value="working">Funcionando</option>
                <option value="degraded">Degradado</option>
                <option value="offline">Offline</option>
                <option value="unverified">Não verificado</option>
              </select>
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-koma-border bg-koma-card">
            {loading ? (
              <div className="p-10 text-center text-xs text-koma-muted" role="status">
                Carregando inventário de dispositivos…
              </div>
            ) : devices.length === 0 ? (
              <div className="p-10 text-center text-xs text-koma-muted">
                <Smartphone className="mx-auto mb-2 h-8 w-8 text-koma-subtle" aria-hidden="true" />
                <p className="font-bold text-koma-foreground">Nenhum dispositivo encontrado</p>
                <p className="mt-1">Os dispositivos aparecem após pareamento/heartbeat v2 ou registro manual.</p>
              </div>
            ) : (
              <div className="sa-table-region">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-koma-border bg-koma-panel font-medium text-koma-muted">
                      <th className="px-4 py-3">Equipamento</th>
                      {!tenantId && <th className="px-4 py-3">Restaurante</th>}
                      <th className="px-4 py-3">Registrado</th>
                      <th className="px-4 py-3">Online</th>
                      <th className="px-4 py-3">Funcionando</th>
                      <th className="px-4 py-3">Config (Desired / Applied)</th>
                      <th className="px-4 py-3 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-koma-border-subtle">
                    {devices.map(device => {
                      const online = isDeviceOnline(device);
                      const hasDrift = device.desired_config_rev > device.applied_config_rev;
                      return (
                        <tr key={device.id} className="hover:bg-koma-raised/40">
                          <td className="px-4 py-3 align-top">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <strong className="text-koma-foreground">{device.friendly_name}</strong>
                              {device.is_primary && (
                                <span className="rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-[10px] font-bold text-koma-accent">
                                  Primário
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 font-mono text-[11px] text-koma-muted">
                              {DEVICE_TYPE_LABELS[device.device_type] || device.device_type} · {device.os_family} {device.os_version || ""} · v{device.app_version || "?"} (p{device.protocol_version})
                            </p>
                            {!supportsTypedDeviceCommands(device.protocol_version) && (
                              <p className="mt-1 text-[11px] text-koma-muted">Protocolo v1 · somente impressão</p>
                            )}
                            <p className="font-mono text-[10px] text-koma-subtle">{device.device_uid}</p>
                          </td>
                          {!tenantId && (
                            <td className="px-4 py-3 align-top text-koma-secondary">
                              {tenantNameFor(deviceTenantId(device), device.tenant_name || device.restaurant_name)}
                              <div className="font-mono text-[10px] text-koma-subtle">#{deviceTenantId(device)}</div>
                            </td>
                          )}
                          <td className="px-4 py-3 align-top">{linkBadge(device.link_state)}</td>
                          <td className="px-4 py-3 align-top">
                            {onlineBadge(online)}
                            <div className="mt-1 text-[10px] text-koma-subtle">{formatTs(device.last_seen_at)}</div>
                          </td>
                          <td className="px-4 py-3 align-top">
                            {workingBadge(deviceCurrentState(device))}
                            <div className="mt-1 text-[10px] text-koma-subtle">Última evidência: {formatTs(device.last_working_at)}</div>
                          </td>
                          <td className="sa-tabular px-4 py-3 align-top font-mono text-[11px]">
                            <span className={hasDrift ? "font-bold text-koma-warning-text" : "text-koma-secondary"}>
                              rev {device.desired_config_rev} / {device.applied_config_rev}
                            </span>
                            {hasDrift && <div className="font-sans text-[10px] text-koma-warning-text">Aguardando sync</div>}
                          </td>
                          <td className="px-4 py-3 align-top text-right">
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => void loadDeviceDetail(device)}
                                className="sa-btn-secondary min-h-10 px-2.5 py-1.5 text-xs"
                              >
                                Detalhes
                              </button>
                              <button
                                type="button"
                                onClick={() => openCommandModal(device)}
                                disabled={device.link_state === "revoked" || !supportsTypedDeviceCommands(device.protocol_version)}
                                className="sa-btn-primary min-h-10 px-2.5 py-1.5 text-xs"
                              >
                                <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
                                Comando
                              </button>
                              <button
                                type="button"
                                onClick={() => openConfigModal(device)}
                                className="sa-btn-secondary min-h-10 px-2.5 py-1.5 text-xs"
                              >
                                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                                Config
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setReplaceDevice(device);
                                  setReplacePreview(null); setReplaceConfirmed(false); setReplaceRevokeOld(false);
                                  setReplacementId("");
                                  setReplaceReason("");
                                  setReplaceError(null);
                                }}
                                disabled={device.link_state === "revoked"}
                                className="sa-btn-secondary min-h-10 px-2.5 py-1.5 text-xs"
                              >
                                <ArrowLeftRight className="h-3.5 w-3.5" aria-hidden="true" />
                                Trocar
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRevokeDevice(device);
                                  setRevokePreview(null); setRevokeConfirmed(false);
                                  setRevokeReason("");
                                  setRevokeError(null);
                                }}
                                disabled={device.link_state === "revoked"}
                                className="sa-btn-danger min-h-10 px-2.5 py-1.5 text-xs"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                                Revogar
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {subView === "releases" && (
        <div className="space-y-4 rounded-2xl border border-koma-border bg-koma-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-koma-foreground">Releases & Compatibilidade</h3>
              <p className="mt-0.5 text-xs text-koma-muted">
                Pacotes versionados por plataforma com verificação obrigatória de SHA-256 e versão mínima de protocolo.
              </p>
            </div>
            <button type="button" onClick={() => setReleaseOpen(true)} className="sa-btn-primary text-xs">
              <PackagePlus className="h-4 w-4" aria-hidden="true" />
              Publicar release
            </button>
          </div>

          {releases.length === 0 ? (
            <p className="rounded-xl border border-koma-border bg-koma-page p-6 text-center text-xs text-koma-muted">
              Nenhuma release catalogada ainda.
            </p>
          ) : (
            <div className="sa-table-region">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-koma-border text-koma-muted">
                    <th className="px-3 py-2">Aplicativo</th>
                    <th className="px-3 py-2">Plataforma</th>
                    <th className="px-3 py-2">Versão / Canal</th>
                    <th className="px-3 py-2">Protocolo mín.</th>
                    <th className="px-3 py-2">SHA-256</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-koma-border-subtle">
                  {releases.map(rel => (
                    <tr key={rel.id}>
                      <td className="px-3 py-2.5 font-semibold text-koma-foreground">{rel.app_name}</td>
                      <td className="px-3 py-2.5 text-koma-secondary">{rel.platform}</td>
                      <td className="px-3 py-2.5 font-mono text-koma-foreground">v{rel.version} · {rel.channel}</td>
                      <td className="sa-tabular px-3 py-2.5 text-koma-secondary">v{rel.min_protocol_version}</td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-koma-muted">{rel.sha256.slice(0, 16)}…</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subView === "matrix" && (
        <div className="grid gap-4 md:grid-cols-2">
          <p className="text-xs text-koma-warning-text md:col-span-2">Atualização autônoma indisponível até homologação do instalador. O catálogo registra pacotes oficiais; não confirma instalação.</p>
          {matrix.map(row => (
            <article key={row.platform} className="space-y-3 rounded-2xl border border-koma-border bg-koma-card p-5 text-xs">
              <h3 className="font-display text-sm font-bold text-koma-foreground">{row.label || row.platform}</h3>
              {row.silent_commands && row.silent_commands.length > 0 && (
                <div>
                  <span className="font-bold text-koma-success-text">Suportado silenciosamente:</span>
                  <ul className="mt-1 list-inside list-disc text-koma-secondary">
                    {row.silent_commands.filter(c => !c.startsWith("request_app_update")).map(c => <li key={c}>{c}</li>)}
                  </ul>
                </div>
              )}
              {row.local_confirmation && row.local_confirmation.length > 0 && (
                <div>
                  <span className="font-bold text-koma-warning-text">Exige confirmação local:</span>
                  <ul className="mt-1 list-inside list-disc text-koma-secondary">
                    {row.local_confirmation.map(c => <li key={c}>{c}</li>)}
                  </ul>
                </div>
              )}
              {row.unsupported && row.unsupported.length > 0 && (
                <div>
                  <span className="font-bold text-koma-danger-text">Não suportado remotamente:</span>
                  <ul className="mt-1 list-inside list-disc text-koma-muted">
                    {row.unsupported.map(c => <li key={c}>{c}</li>)}
                  </ul>
                </div>
              )}
              {row.notes && <p className="text-[11px] text-koma-subtle">{row.notes}</p>}
            </article>
          ))}
        </div>
      )}

      {selectedDevice && (
        <SuperAdminDialog
          title={`${selectedDevice.friendly_name} (${selectedDevice.device_uid})`}
          subtitle={`Restaurante #${deviceTenantId(selectedDevice)} · Protocolo v${selectedDevice.protocol_version}`}
          onClose={() => setSelectedDevice(null)}
          size="lg"
          testId="device-detail-dialog"
        >
          <div className="space-y-4 text-xs">
            <div className="flex flex-wrap gap-2">
              {linkBadge(selectedDevice.link_state)}
              {onlineBadge(isDeviceOnline(selectedDevice))}
              {workingBadge(deviceCurrentState(selectedDevice))}
            </div>

            <p className="text-koma-muted">Última comunicação: {formatTs(selectedDevice.last_seen_at)} · Última evidência: {formatTs(selectedDevice.last_working_at)}. Diagnóstico e heartbeat não comprovam impressão física.</p>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-xl border border-koma-border bg-koma-page p-3">
                <p className="font-bold text-koma-foreground">Desired Config (rev {selectedDevice.desired_config_rev})</p>
                <pre className="mt-2 max-h-40 overflow-auto font-mono text-[11px] text-koma-secondary">
                  {JSON.stringify(selectedDevice.desired_config ?? selectedDevice.desired_config_json ?? {}, null, 2)}
                </pre>
              </div>
              <div className="rounded-xl border border-koma-border bg-koma-page p-3">
                <p className="font-bold text-koma-foreground">Applied Config (rev {selectedDevice.applied_config_rev})</p>
                <pre className="mt-2 max-h-40 overflow-auto font-mono text-[11px] text-koma-secondary">
                  {JSON.stringify(selectedDevice.applied_config ?? selectedDevice.applied_config_json ?? {}, null, 2)}
                </pre>
              </div>
            </div>

            <div>
              <h4 className="font-bold text-koma-foreground">Histórico de comandos remotos</h4>
              {detailLoading ? (
                <p className="mt-2 text-koma-muted">Carregando histórico…</p>
              ) : commandHistory.length === 0 ? (
                <p className="mt-2 text-koma-muted">Nenhum comando emitido para este dispositivo.</p>
              ) : (
                <div className="mt-2 space-y-2">
                  {commandHistory.map(cmd => (
                    <div key={cmd.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-koma-border bg-koma-page p-3">
                      <div>
                        <span className="font-mono font-bold text-koma-foreground">{cmd.command_type}</span>
                        <span className="ml-2 rounded-full border border-koma-border bg-koma-raised px-2 py-0.5 text-[10px] font-bold text-koma-secondary">
                          {cmd.status}
                        </span>
                        {cmd.result_message && <p className="mt-1 text-koma-muted">{cmd.result_message}</p>}
                        <p className="mt-0.5 text-[10px] text-koma-subtle">{formatTs(cmd.created_at)} · {cmd.actor_username || "sistema"}</p>
                      </div>
                      {(cmd.status === "requested" || cmd.status === "pending" || cmd.status === "delivered") && (
                        <button
                          type="button"
                          onClick={() => void handleCancelCommand(selectedDevice, cmd.id)}
                          aria-label={`Cancelar comando ${cmd.id}`}
                          className="sa-btn-secondary min-h-9 px-2.5 text-[11px]"
                        >
                          Cancelar
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </SuperAdminDialog>
      )}

      {cmdDevice && (
        <SuperAdminDialog
          title={`Enviar comando — ${cmdDevice.friendly_name}`}
          subtitle="Catálogo fechado tipado (proibido shell ou comando arbitrário)"
          onClose={() => setCmdDevice(null)}
          busy={cmdBusy}
          size="md"
          testId="device-command-dialog"
          footer={(
            <>
              <button type="button" onClick={() => setCmdDevice(null)} disabled={cmdBusy} className="sa-btn-secondary text-xs">
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void submitCommand(true)}
                disabled={cmdBusy || cmdType === "request_app_update"}
                className="sa-btn-secondary text-xs"
              >
                Prévia de impacto
              </button>
              <button
                type="button"
                onClick={() => void submitCommand(false)}
                disabled={cmdBusy || cmdType === "request_app_update" || (SENSITIVE_COMMANDS.has(cmdType) && (!cmdPreview || !cmdConfirmChecked))}
                className="sa-btn-primary text-xs"
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                {cmdBusy ? "Enviando…" : "Executar comando"}
              </button>
            </>
          )}
        >
          <div className="space-y-4 text-xs">
            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Comando permitido</span>
              <select
                aria-label="Comando permitido"
                value={cmdType}
                onChange={e => {
                  setCmdType(e.target.value);
                  setCmdIdempotencyKey(crypto.randomUUID());
                  setCmdPreview(null);
                  setCmdConfirmChecked(false);
                }}
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
              >
                {COMMAND_CATALOG.map(c => (
                  <option key={c.id} value={c.id} disabled={c.id === "request_app_update" || Boolean(cmdDevice.capabilities?.length && !cmdDevice.capabilities.includes(c.id))}>
                    {c.label} ({c.id}){c.id === "request_app_update" ? " · Bloqueada para homologação" : c.sensitive ? " · Sensível" : ""}
                  </option>
                ))}
              </select>
            </label>

            <p className="text-koma-muted">Atualização autônoma permanece bloqueada até homologação do instalador. Comandos incompatíveis com as capacidades informadas ficam indisponíveis.</p>
            <p className="rounded-xl border border-koma-border bg-koma-page p-3 text-koma-muted">
              {COMMAND_CATALOG.find(c => c.id === cmdType)?.description}
            </p>

            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Parâmetros tipados (JSON)</span>
              <textarea
                rows={3}
                value={cmdParamsText}
                onChange={e => { setCmdParamsText(e.target.value); setCmdPreview(null); setCmdConfirmChecked(false); setCmdIdempotencyKey(crypto.randomUUID()); }}
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 font-mono text-xs text-koma-foreground"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Motivo operacional</span>
              <input
                type="text"
                value={cmdReason}
                onChange={e => { setCmdReason(e.target.value); setCmdPreview(null); setCmdConfirmChecked(false); }}
                placeholder="Ex.: impressora travada no spooler após troca de cabo"
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
              />
            </label>

            {cmdPreview && (
              <div className="space-y-2 rounded-xl border border-koma-warning-border bg-koma-warning-bg p-3 text-koma-warning-text" data-testid="device-impact-preview">
                <p className="font-bold">Prévia de impacto</p>
                <p>{cmdPreview.impact_summary?.summary || cmdPreview.warning}</p>
                <p>Válida até {formatTs(cmdPreview.preview_expires_at)}. Se expirar, gere uma nova prévia.</p>
                {SENSITIVE_COMMANDS.has(cmdType) && (
                  <label className="flex min-h-10 cursor-pointer items-center gap-2 pt-1 font-semibold">
                    <input
                      type="checkbox"
                      checked={cmdConfirmChecked}
                      onChange={e => setCmdConfirmChecked(e.target.checked)}
                    />
                    Confirmo o impacto desta ação sensível neste equipamento
                  </label>
                )}
              </div>
            )}

            {cmdError && (
              <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">
                {cmdError}
              </p>
            )}
          </div>
        </SuperAdminDialog>
      )}

      {configDevice && (
        <SuperAdminDialog
          title={`Configuração desejada — ${configDevice.friendly_name}`}
          onClose={() => setConfigDevice(null)}
          busy={configBusy}
          size="md"
          footer={(
            <>
              <button type="button" onClick={() => setConfigDevice(null)} className="sa-btn-secondary text-xs">Cancelar</button>
              <button type="submit" form="device-config-form" disabled={configBusy} className="sa-btn-primary text-xs">
                {configBusy ? "Salvando…" : "Salvar desired_config"}
              </button>
            </>
          )}
        >
          <form id="device-config-form" onSubmit={handleSaveConfig} className="space-y-4 text-xs">
            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Nome amigável</span>
              <input
                type="text"
                required
                value={configName}
                onChange={e => setConfigName(e.target.value)}
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
              />
            </label>
            <label className="flex min-h-11 cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={configIsPrimary}
                onChange={e => setConfigIsPrimary(e.target.checked)}
              />
              <span className="font-semibold text-koma-secondary">Definir como equipamento primário do restaurante</span>
            </label>
            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">desired_config (JSON)</span>
              <textarea
                rows={5}
                value={configJsonText}
                onChange={e => setConfigJsonText(e.target.value)}
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 font-mono text-xs text-koma-foreground"
              />
            </label>
            {configError && <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">{configError}</p>}
          </form>
        </SuperAdminDialog>
      )}

      {replaceDevice && (
        <SuperAdminDialog
          title={`Trocar computador — ${replaceDevice.friendly_name}`}
          subtitle="Transfere o papel primário sem interromper outros equipamentos do restaurante"
          onClose={() => setReplaceDevice(null)}
          busy={replaceBusy}
          size="md"
          footer={(
            <>
              <button type="button" onClick={() => setReplaceDevice(null)} className="sa-btn-secondary text-xs">Cancelar</button>
              <button type="submit" form="device-replace-form" disabled={replaceBusy} className="sa-btn-primary text-xs">
                {replaceBusy ? "Aguarde…" : replacePreview && replaceConfirmed ? "Confirmar troca" : "Prévia da troca"}
              </button>
            </>
          )}
        >
          <form id="device-replace-form" onSubmit={handleReplace} className="space-y-4 text-xs">
            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Dispositivo substituto (mesmo restaurante)</span>
              <select
                value={replacementId}
                onChange={e => { setReplacementId(e.target.value); setReplacePreview(null); setReplaceConfirmed(false); }}
                required
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
              >
                <option value="">Selecione…</option>
                {devices
                  .filter(d => deviceTenantId(d) === deviceTenantId(replaceDevice) && d.id !== replaceDevice.id && d.link_state !== "revoked")
                  .map(d => (
                    <option key={d.id} value={d.id}>{d.friendly_name} ({d.device_uid})</option>
                  ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Motivo da troca *</span>
              <textarea
                rows={2}
                required
                value={replaceReason}
                onChange={e => { setReplaceReason(e.target.value); setReplacePreview(null); setReplaceConfirmed(false); }}
                placeholder="Ex.: troca de computador do balcão mantendo cozinha ativa"
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 text-koma-foreground"
              />
            </label>
            <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={replaceRevokeOld} onChange={e => { setReplaceRevokeOld(e.target.checked); setReplacePreview(null); setReplaceConfirmed(false); }} />Revogar também o vínculo antigo no servidor</label>
            {replacePreview && <div className="space-y-2 rounded-xl border border-koma-warning-border bg-koma-warning-bg p-3 text-koma-warning-text"><p>{replacePreview.impact_summary?.summary || replacePreview.warning}</p><p>Válida até {formatTs(replacePreview.preview_expires_at)}</p><label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={replaceConfirmed} onChange={e => setReplaceConfirmed(e.target.checked)} />Confirmo a troca e o impacto no equipamento antigo</label></div>}
            {replaceError && <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">{replaceError}</p>}
          </form>
        </SuperAdminDialog>
      )}

      {revokeDevice && (
        <SuperAdminDialog
          title={`Revogar vínculo — ${revokeDevice.friendly_name}`}
          subtitle="A revogação é imediata no servidor mesmo se o equipamento estiver offline (não desinstala o app fisicamente)."
          onClose={() => setRevokeDevice(null)}
          busy={revokeBusy}
          size="sm"
          footer={(
            <>
              <button type="button" onClick={() => setRevokeDevice(null)} className="sa-btn-secondary text-xs">Cancelar</button>
              <button type="submit" form="device-revoke-form" disabled={revokeBusy} className="sa-btn-danger text-xs">
                {revokeBusy ? "Aguarde…" : revokePreview && revokeConfirmed ? "Confirmar revogação" : "Prévia da revogação"}
              </button>
            </>
          )}
        >
          <form id="device-revoke-form" onSubmit={handleRevoke} className="space-y-4 text-xs">
            <label className="block">
              <span className="mb-1.5 block font-semibold text-koma-secondary">Motivo da revogação *</span>
              <textarea
                rows={3}
                required
                value={revokeReason}
                onChange={e => { setRevokeReason(e.target.value); setRevokePreview(null); setRevokeConfirmed(false); }}
                placeholder="Ex.: equipamento extraviado ou substituído definitivamente"
                className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 text-koma-foreground"
              />
            </label>
            {revokePreview && <div className="space-y-2 rounded-xl border border-koma-warning-border bg-koma-warning-bg p-3 text-koma-warning-text"><p>{revokePreview.impact_summary?.summary || revokePreview.warning}</p><p>Válida até {formatTs(revokePreview.preview_expires_at)}</p><label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={revokeConfirmed} onChange={e => setRevokeConfirmed(e.target.checked)} />Confirmo a revogação de acesso deste equipamento</label></div>}
            {revokeError && <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">{revokeError}</p>}
          </form>
        </SuperAdminDialog>
      )}

      {registerOpen && (
        <SuperAdminDialog
          title="Registrar dispositivo administrativamente"
          onClose={() => setRegisterOpen(false)}
          busy={regBusy}
          size="md"
          footer={(
            <>
              <button type="button" onClick={() => setRegisterOpen(false)} className="sa-btn-secondary text-xs">Cancelar</button>
              <button type="submit" form="device-register-form" disabled={regBusy} className="sa-btn-primary text-xs">
                {regBusy ? "Registrando…" : "Registrar"}
              </button>
            </>
          )}
        >
          <form id="device-register-form" onSubmit={handleRegister} className="space-y-3 text-xs">
            {!tenantId && (
              <label className="block">
                <span className="mb-1 block font-semibold text-koma-secondary">Restaurante *</span>
                <select
                  required
                  value={regTenantId}
                  onChange={e => setRegTenantId(e.target.value)}
                  className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
                >
                  <option value="">Selecione…</option>
                  {tenants.map(t => (
                    <option key={t.id} value={t.id}>#{t.id} · {t.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">UID do dispositivo *</span>
              <input
                type="text"
                required
                value={regUid}
                onChange={e => setRegUid(e.target.value)}
                placeholder="ex: caixa-pc-01"
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-koma-foreground"
              />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Nome amigável *</span>
              <input
                type="text"
                required
                value={regName}
                onChange={e => setRegName(e.target.value)}
                placeholder="ex: Balcão Principal"
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block font-semibold text-koma-secondary">Tipo</span>
                <select value={regType} onChange={e => setRegType(e.target.value as DeviceType)} className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground">
                  {Object.entries(DEVICE_TYPE_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-koma-secondary">Sistema</span>
                <select value={regOs} onChange={e => setRegOs(e.target.value)} className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground">
                  <option value="windows">Windows</option>
                  <option value="linux">Linux</option>
                  <option value="android">Android</option>
                  <option value="web">Web</option>
                </select>
              </label>
            </div>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Aplicativo</span>
              <input
                type="text"
                value={regAppName}
                onChange={e => setRegAppName(e.target.value)}
                className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground"
              />
            </label>
            <label className="flex min-h-11 cursor-pointer items-center gap-2">
              <input type="checkbox" checked={regPrimary} onChange={e => setRegPrimary(e.target.checked)} />
              <span>Marcar como primário</span>
            </label>
            {regError && <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">{regError}</p>}
          </form>
        </SuperAdminDialog>
      )}

      {releaseOpen && (
        <SuperAdminDialog
          title="Publicar release de aplicativo"
          onClose={() => setReleaseOpen(false)}
          busy={relBusy}
          size="md"
          footer={(
            <>
              <button type="button" onClick={() => setReleaseOpen(false)} className="sa-btn-secondary text-xs">Cancelar</button>
              <button type="submit" form="device-release-form" disabled={relBusy} className="sa-btn-primary text-xs">
                {relBusy ? "Publicando…" : "Publicar"}
              </button>
            </>
          )}
        >
          <form id="device-release-form" onSubmit={handlePublishRelease} className="space-y-3 text-xs">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block font-semibold text-koma-secondary">App</span>
                <input type="text" required value={relAppName} onChange={e => setRelAppName(e.target.value)} className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground" />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-koma-secondary">Plataforma</span>
                <select value={relPlatform} onChange={e => setRelPlatform(e.target.value)} className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground">
                  <option value="windows">windows</option>
                  <option value="linux">linux</option>
                  <option value="android">android</option>
                  <option value="smartpos">smartpos</option>
                  <option value="web">web</option>
                </select>
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block font-semibold text-koma-secondary">Versão *</span>
                <input type="text" required value={relVersion} onChange={e => setRelVersion(e.target.value)} placeholder="2.1.0" className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground" />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-koma-secondary">Canal</span>
                <select value={relChannel} onChange={e => setRelChannel(e.target.value)} className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground">
                  <option value="stable">stable</option>
                  <option value="beta">beta</option>
                  <option value="canary">canary</option>
                </select>
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-koma-secondary">Proto mín.</span>
                <input type="number" min={1} value={relMinProto} onChange={e => setRelMinProto(e.target.value)} className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-koma-foreground" />
              </label>
            </div>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">SHA-256 *</span>
              <input type="text" required value={relSha} onChange={e => setRelSha(e.target.value)} className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-koma-foreground" />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">URL HTTPS oficial *</span>
              <input type="url" required value={relUrl} onChange={e => setRelUrl(e.target.value)} placeholder="https://github.com/Georlan/..." className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-koma-foreground" />
            </label>
            <label className="block">
              <span className="mb-1 block font-semibold text-koma-secondary">Notas</span>
              <textarea rows={2} value={relNotes} onChange={e => setRelNotes(e.target.value)} className="sa-focus-ring w-full rounded-xl border border-koma-border bg-koma-input p-3 text-koma-foreground" />
            </label>
            {relError && <p role="alert" className="rounded-xl border border-koma-danger-border bg-koma-danger-bg p-3 text-koma-danger-text">{relError}</p>}
          </form>
        </SuperAdminDialog>
      )}
    </div>
  );
}

export default SuperAdminDevicesTab;
