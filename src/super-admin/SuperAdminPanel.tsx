import React, { useEffect, useRef, useState } from "react";
import {
  ChevronRight,
  ClipboardCheck,
  Cpu,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Moon,
  ReceiptText,
  Search,
  Settings,
  Store,
  Sun,
  X,
} from "lucide-react";
import { KOMA_SYMBOL_ON_DARK_SRC, KOMA_SYMBOL_ON_LIGHT_SRC } from "../brand/komaBrand";
import { WS_BASE_URL } from "../config/api";
import { readAdminShortcut } from "./adminShortcut";
import type { OperationalAttention } from "./operationalAttention";
import "./superAdmin.css";
import {
  clearSuperAdminSession,
  getSuperAdminToken,
  publicApiFetch,
  superAdminErrorMessage,
  superAdminFetch,
} from "./superAdminApi";
import type { AuditLogItem } from "./SuperAdminAuditTab";
import { SuperAdminBillingTab } from "./SuperAdminBillingTab";
import {
  SuperAdminClientsHub,
  type ClientsView,
  type NewClientsView,
} from "./SuperAdminClientsHub";
import type { ContractInboxItem } from "./SuperAdminContractsTab";
import { SuperAdminCommercialHub } from "./SuperAdminCommercialHub";
import { SuperAdminMoreHub, type MoreHubView } from "./SuperAdminMoreHub";
import type { ManagedDeviceRecord } from "./SuperAdminDevicesTab";
import { SuperAdminOperationsHub, type OperationsHubView } from "./SuperAdminOperationsHub";
import { SuperAdminOverviewTab, type ActionQueueItem, type OverviewNavTarget } from "./SuperAdminOverviewTab";
import type { PlatformView } from "./SuperAdminPlatformHub";
import { SuperAdminSupportToolkitModal } from "./SuperAdminSupportToolkitModal";
import type { Tenant } from "./superAdminTypes";
import { useSuperAdminTheme } from "./useSuperAdminTheme";

type TabId =
  | "overview"
  | "restaurants"
  | "commercial"
  | "finance"
  | "operations"
  | "more";

type GlobalSearchResults = {
  tenants: Array<{ id: string | number; name: string; subdomain?: string | null; slug?: string | null }>;
  devices: Array<{ id: string; restaurante_id?: number; tenant_id?: number; friendly_name: string; device_uid: string }>;
  incidents: Array<{ id: string; tenant_id: number; title: string; severity?: string }>;
};

export default function SuperAdminPanel() {
  const { theme, toggleTheme } = useSuperAdminTheme();
  const frontendBuildSha = import.meta.env.VITE_BUILD_SHA || "desconhecido";
  const [activeTab, setActiveTab] = useState<TabId>(() => {
    const shortcut = readAdminShortcut(window.location.search);
    if (shortcut.finance) return "finance";
    if (shortcut.tenantId) return "restaurants";
    return "overview";
  });
  const [clientsView, setClientsView] = useState<ClientsView>(() =>
    readAdminShortcut(window.location.search).finance ? "billing" : "restaurants",
  );
  const [newClientsView, setNewClientsView] = useState<NewClientsView>("signups");
  const [operationsView, setOperationsView] = useState<OperationsHubView>("devices");
  const [moreView, setMoreView] = useState<MoreHubView>("platform");
  const [platformView, setPlatformView] = useState<PlatformView>("health");
  const [selectedTenantIdShortcut, setSelectedTenantIdShortcut] = useState<string | null>(null);
  const [globalSearch, setGlobalSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchResults, setSearchResults] = useState<GlobalSearchResults | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [tenantSnapshot, setTenantSnapshot] = useState<{
    data: Tenant[];
    hasSnapshot: boolean;
    status: "loading" | "ready" | "refreshing" | "error";
  }>({ data: [], hasSnapshot: false, status: "loading" });
  const tenantFlightRef = useRef<Promise<void> | null>(null);
  const tenantMountedRef = useRef(false);
  const tenantSessionRef = useRef(getSuperAdminToken());
  const tenants = tenantSnapshot.data;
  const tenantsAvailable = tenantSnapshot.hasSnapshot;
  const isLoadingTenants = tenantSnapshot.status === "loading" || tenantSnapshot.status === "refreshing";
  const [contracts, setContracts] = useState<ContractInboxItem[]>([]);
  const [contractsAvailable, setContractsAvailable] = useState(false);
  const [isLoadingContracts, setIsLoadingContracts] = useState(false);
  const [pendingContractsCount, setPendingContractsCount] = useState(0);
  const [queueSnapshot, setQueueSnapshot] = useState<{
    items: ActionQueueItem[];
    status: "loading" | "ready" | "unavailable";
  }>({ items: [], status: "loading" });
  const [attentionSnapshot, setAttentionSnapshot] = useState<{
    items: OperationalAttention[];
    checkedAt: string | null;
    status: "loading" | "ready" | "error";
  }>({ items: [], checkedAt: null, status: "loading" });
  const attentionFlightRef = useRef<Promise<void> | null>(null);
  const [devicesSnapshot, setDevicesSnapshot] = useState<{
    items: ManagedDeviceRecord[];
    status: "loading" | "ready" | "error";
  }>({ items: [], status: "loading" });
  const [, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [runtimeHealth, setRuntimeHealth] = useState<{
    status: "ok" | "unavailable";
    commit?: string | null;
    version?: string;
  } | null>(null);
  const [runtimeEnvironment, setRuntimeEnvironment] = useState<string | null>(null);
  const [apiNotice, setApiNotice] = useState<string | null>(null);
  const [supportToolkitOpen, setSupportToolkitOpen] = useState(false);

  const reportApiError = (context: string, error: unknown) => {
    const message = `${context}: ${superAdminErrorMessage(error)}`;
    setApiNotice(message);
    console.warn(`[SUPERADMIN] ${message}`);
  };

  const addAuditLog = (
    text: string,
    level: "INFO" | "WARNING" | "ERROR" | "CRITICAL" | "info" | "warning" | "error" | "critical" | "success" = "INFO",
    source = "CONSOLE",
  ) => {
    const now = new Date();
    const timeStr = now.toTimeString().split(" ")[0];
    let normalizedLevel: "INFO" | "WARNING" | "ERROR" | "CRITICAL" = "INFO";
    if (level === "WARNING" || level === "warning") normalizedLevel = "WARNING";
    else if (level === "ERROR" || level === "error") normalizedLevel = "ERROR";
    else if (level === "CRITICAL" || level === "critical") normalizedLevel = "CRITICAL";

    const newLog: AuditLogItem = {
      id: `audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: timeStr,
      level: normalizedLevel,
      source,
      message: text,
    };
    setAuditLogs(prev => [newLog, ...prev.slice(0, 99)]);
  };

  const fetchTenants = (): Promise<void> => {
    const session = getSuperAdminToken();
    if (tenantSessionRef.current !== session) {
      tenantSessionRef.current = session;
      tenantFlightRef.current = null;
      setTenantSnapshot({ data: [], hasSnapshot: false, status: "loading" });
    }
    if (tenantFlightRef.current) return tenantFlightRef.current;
    setTenantSnapshot(previous => ({ ...previous, status: previous.hasSnapshot ? "refreshing" : "loading" }));
    const flight = (async () => {
      try {
        const response = await superAdminFetch("/api/super-admin/restaurantes");
        if (!response.ok) throw new Error(`Falha ao carregar restaurantes (${response.status})`);
        const data: unknown = await response.json();
        if (!Array.isArray(data)) throw new Error("Resposta inválida ao carregar restaurantes");
        if (tenantMountedRef.current && tenantSessionRef.current === session && getSuperAdminToken() === session) {
          setTenantSnapshot({ data: data as Tenant[], hasSnapshot: true, status: "ready" });
        }
      } catch {
        if (tenantMountedRef.current && tenantSessionRef.current === session && getSuperAdminToken() === session) {
          setTenantSnapshot(previous => ({ ...previous, status: "error" }));
        }
      } finally {
        if (tenantSessionRef.current === session) tenantFlightRef.current = null;
      }
    })();
    tenantFlightRef.current = flight;
    return flight;
  };

  const fetchContracts = async () => {
    setIsLoadingContracts(true);
    try {
      const response = await superAdminFetch("/api/super-admin/contracts?status=all&limit=200");
      const data = await response.json() as {
        items?: unknown;
        pendingCount?: unknown;
      };
      if (!Array.isArray(data.items)) {
        setContracts([]);
        setPendingContractsCount(0);
        setContractsAvailable(false);
        return;
      }
      const items = data.items as ContractInboxItem[];
      setContracts(items);
      setPendingContractsCount(
        typeof data.pendingCount === "number"
          ? data.pendingCount
          : items.filter(item => item.status === "SIGNED_PENDING_ACTIVATION").length,
      );
      setContractsAvailable(true);
    } catch {
      setContracts([]);
      setPendingContractsCount(0);
      setContractsAvailable(false);
    } finally {
      setIsLoadingContracts(false);
    }
  };

  const fetchOverviewQueue = async () => {
    try {
      const res = await superAdminFetch("/api/super-admin/reports/overview-action-queue?include_test=false");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const items = Array.isArray(body) ? body : Array.isArray(body?.items) ? body.items : null;
      if (!items) throw new Error("Formato inválido");
      if (tenantMountedRef.current) {
        setQueueSnapshot({ items: items as ActionQueueItem[], status: "ready" });
      }
    } catch {
      if (tenantMountedRef.current) {
        setQueueSnapshot(prev => (prev.status === "ready" ? prev : { items: [], status: "unavailable" }));
      }
    }
  };

  const fetchAttentionSnapshot = async () => {
    if (attentionFlightRef.current) return attentionFlightRef.current;
    const flight = (async () => {
      try {
        const res = await superAdminFetch("/api/super-admin/incidents/attention");
        const data = await res.json();
        if (!res.ok || !Array.isArray(data?.items) || typeof data?.checked_at !== "string") {
          throw new Error("Diagnóstico indisponível");
        }
        if (tenantMountedRef.current) {
          setAttentionSnapshot({ items: data.items, checkedAt: data.checked_at, status: "ready" });
        }
      } catch {
        if (tenantMountedRef.current) {
          setAttentionSnapshot(prev => (prev.status === "ready" ? prev : { items: [], checkedAt: null, status: "error" }));
        }
      } finally {
        attentionFlightRef.current = null;
      }
    })();
    attentionFlightRef.current = flight;
    return flight;
  };

  const fetchDevicesSnapshot = async () => {
    try {
      const res = await superAdminFetch("/api/super-admin/devices?active_only=true&include_test=false");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const items = Array.isArray(body) ? body : Array.isArray(body?.items) ? body.items : [];
      if (tenantMountedRef.current) {
        setDevicesSnapshot({ items: items as ManagedDeviceRecord[], status: "ready" });
      }
    } catch {
      if (tenantMountedRef.current) {
        setDevicesSnapshot(prev => (prev.status === "ready" ? prev : { items: [], status: "error" }));
      }
    }
  };

  useEffect(() => {
    tenantMountedRef.current = true;
    publicApiFetch("/health/live")
      .then(res => res.json())
      .then(data => setRuntimeHealth({
        status: data.status === "ok" ? "ok" : "unavailable",
        commit: data.commit,
        version: data.version,
      }))
      .catch(() => setRuntimeHealth({ status: "unavailable" }));

    superAdminFetch("/api/super-admin/integrations/health")
      .then(res => res.json())
      .then(data => setRuntimeEnvironment(
        typeof data.runtime?.environment === "string" && data.runtime.environment.trim()
          ? data.runtime.environment.trim().toLowerCase()
          : null,
      ))
      .catch(() => setRuntimeEnvironment(null));

    void fetchTenants();
    void fetchContracts();
    void fetchOverviewQueue();
    void fetchAttentionSnapshot();
    void fetchDevicesSnapshot();
    addAuditLog("Sessão autenticada de SuperAdmin iniciada.", "INFO", "AUTH");

    const refreshContractInboxWhenVisible = () => {
      if (document.visibilityState === "visible") void fetchContracts();
    };
    const contractInboxPoll = window.setInterval(refreshContractInboxWhenVisible, 30_000);
    document.addEventListener("visibilitychange", refreshContractInboxWhenVisible);
    return () => {
      tenantMountedRef.current = false;
      window.clearInterval(contractInboxPoll);
      document.removeEventListener("visibilitychange", refreshContractInboxWhenVisible);
    };
  }, []);

  useEffect(() => {
    const token = getSuperAdminToken();
    if (!token || typeof WebSocket === "undefined") return;

    let socket: WebSocket | null = null;
    let disposed = false;
    let denied = false;
    let attempt = 0;
    let retryTimer: number | null = null;
    let pingTimer: number | null = null;
    let syncTimer: number | null = null;
    let lastPong = Date.now();
    const pendingScopes = new Set<string>();

    const flushSync = () => {
      syncTimer = null;
      const scopes = new Set(pendingScopes);
      pendingScopes.clear();
      const refreshAll = scopes.has("all");
      if (refreshAll || scopes.has("tenants")) void fetchTenants();
      if (refreshAll || scopes.has("queue")) void fetchOverviewQueue();
      if (refreshAll || scopes.has("incidents") || scopes.has("tenants")) void fetchAttentionSnapshot();
      if (refreshAll || scopes.has("devices")) void fetchDevicesSnapshot();
    };

    const scheduleSync = (scope: string) => {
      pendingScopes.add(scope);
      if (syncTimer !== null) window.clearTimeout(syncTimer);
      syncTimer = window.setTimeout(flushSync, 250);
    };

    const scheduleReconnect = () => {
      if (disposed || denied || retryTimer !== null) return;
      const delay = Math.min(30_000, 1000 * Math.pow(2, Math.min(attempt, 5)));
      attempt += 1;
      retryTimer = window.setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed || denied || socket || !navigator.onLine || document.hidden) return;
      let current: WebSocket;
      try {
        current = new WebSocket(`${WS_BASE_URL}/ws/super-admin`, ["koma-auth", token]);
      } catch {
        scheduleReconnect();
        return;
      }
      socket = current;
      current.onopen = () => {
        if (socket !== current) return;
        attempt = 0;
        lastPong = Date.now();
        pingTimer = window.setInterval(() => {
          if (socket !== current) return;
          if (Date.now() - lastPong > 75_000) {
            current.close();
            return;
          }
          if (current.readyState === WebSocket.OPEN) current.send("ping");
        }, 30_000);
      };
      current.onmessage = event => {
        if (socket !== current) return;
        try {
          const data = JSON.parse(event.data) as { type?: string; scope?: string };
          if (data.type === "pong" || data.type === "central_ready") {
            lastPong = Date.now();
            return;
          }
          if (data.type === "central_sync") {
            scheduleSync(data.scope || "all");
          }
        } catch {
          // Ignore malformed control messages
        }
      };
      current.onclose = event => {
        if (socket !== current) return;
        socket = null;
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (event.code === 1008) {
          denied = true;
          return;
        }
        scheduleReconnect();
      };
      current.onerror = () => {
        current.close();
      };
    };

    const onVisibilityOrOnline = () => {
      if (document.visibilityState === "visible" && navigator.onLine) connect();
    };

    connect();
    document.addEventListener("visibilitychange", onVisibilityOrOnline);
    window.addEventListener("online", onVisibilityOrOnline);

    return () => {
      disposed = true;
      if (syncTimer !== null) window.clearTimeout(syncTimer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      document.removeEventListener("visibilitychange", onVisibilityOrOnline);
      window.removeEventListener("online", onVisibilityOrOnline);
      const old = socket;
      socket = null;
      old?.close();
    };
  }, []);

  useEffect(() => {
    const q = globalSearch.trim();
    if (q.length < 2 && !/^\d$/.test(q)) {
      setSearchResults(null);
      setSearchLoading(false);
      return;
    }
    let cancelled = false;
    setSearchLoading(true);
    const timer = window.setTimeout(async () => {
      const localMatches = tenants
        .filter(t =>
          t.name.toLowerCase().includes(q.toLowerCase())
          || t.id.toLowerCase().includes(q.toLowerCase())
          || Boolean(t.subdomain?.toLowerCase().includes(q.toLowerCase())),
        )
        .slice(0, 5)
        .map(t => ({ id: t.id, name: t.name, subdomain: t.subdomain || null }));

      try {
        const res = await superAdminFetch(`/api/super-admin/search?q=${encodeURIComponent(q)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        if (!cancelled) {
          setSearchResults({
            tenants: Array.isArray(body?.tenants) ? body.tenants : localMatches,
            devices: Array.isArray(body?.devices) ? body.devices : [],
            incidents: Array.isArray(body?.incidents) ? body.incidents : [],
          });
        }
      } catch {
        if (!cancelled) {
          setSearchResults({ tenants: localMatches, devices: [], incidents: [] });
        }
      } finally {
        if (!cancelled) setSearchLoading(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [globalSearch, tenants]);

  const handleToggleTenantStatus = async (
    id: string,
    currentStatus: "ACTIVE" | "SUSPENDED" | "PENDING",
  ) => {
    const targetStatus = currentStatus === "ACTIVE" ? "SUSPENDED" : "ACTIVE";
    try {
      await superAdminFetch(`/api/super-admin/restaurantes/${encodeURIComponent(id)}/status`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: targetStatus }),
      });
      setTenantSnapshot(prev => ({
        ...prev,
        data: prev.data.map(t => (t.id === id ? { ...t, status: targetStatus } : t)),
      }));
      addAuditLog(`Status do restaurante #${id} alterado para ${targetStatus}.`, "INFO", "TENANTS");
      return true;
    } catch (err) {
      reportApiError("Status do restaurante não foi alterado", err);
      return false;
    }
  };

  const navItems = [
    { id: "overview" as TabId, label: "Hoje", icon: LayoutDashboard, badge: 0 },
    { id: "restaurants" as TabId, label: "Restaurantes", icon: Store, badge: 0 },
    { id: "commercial" as TabId, label: "Comercial", icon: ClipboardCheck, badge: pendingContractsCount },
    { id: "finance" as TabId, label: "Financeiro", icon: ReceiptText, badge: 0 },
    { id: "operations" as TabId, label: "Operação", icon: Cpu, badge: 0 },
  ];

  const navigateFromOverview = (target: OverviewNavTarget) => {
    if (target === "incidents") {
      setOperationsView("incidents");
      setActiveTab("operations");
      return;
    }
    if (target === "devices") {
      setOperationsView("devices");
      setActiveTab("operations");
      return;
    }
    if (target === "billing" || target === "payments") {
      setActiveTab("finance");
      return;
    }
    if (target === "reports") {
      setMoreView("reports");
      setActiveTab("more");
      return;
    }
    if (target === "commercial") {
      setActiveTab("commercial");
      return;
    }
    if (target === "operations" || target === "audit" || target === "settings") {
      setMoreView("platform");
      setActiveTab("more");
      setPlatformView(
        target === "operations"
          ? "health"
          : target === "settings"
            ? "integrations"
            : "audit",
      );
      return;
    }

    setActiveTab("restaurants");
    setClientsView("restaurants");
  };

  const backendIsOnline = runtimeHealth?.status === "ok";
  const brandSrc = theme === "light" ? KOMA_SYMBOL_ON_LIGHT_SRC : KOMA_SYMBOL_ON_DARK_SRC;

  const hasAnySearchResults = Boolean(
    searchResults
    && (searchResults.tenants.length > 0 || searchResults.devices.length > 0 || searchResults.incidents.length > 0),
  );

  return (
    <div
      className="sa-shell flex flex-col antialiased"
      id="superadmin-root"
      data-koma-theme={theme}
    >
      {apiNotice && (
        <div
          className="flex items-center justify-between gap-4 border-b border-koma-warning-border bg-koma-warning-bg px-4 py-2 text-xs text-koma-warning-text sm:px-6"
          role="status"
        >
          <span>{apiNotice}</span>
          <button
            type="button"
            className="min-h-8 px-2 font-bold underline"
            onClick={() => setApiNotice(null)}
          >
            fechar
          </button>
        </div>
      )}

      <header
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-koma-border bg-koma-panel px-4 py-3 sm:px-6"
        id="superadmin-header"
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-koma-border bg-koma-raised text-koma-secondary transition-colors hover:border-koma-border-strong hover:text-koma-foreground md:hidden"
            aria-label="Abrir menu lateral"
            aria-expanded={isMobileMenuOpen}
          >
            {isMobileMenuOpen ? <X className="h-5 w-5" aria-hidden="true" /> : <Menu className="h-5 w-5" aria-hidden="true" />}
          </button>

          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-koma-border bg-koma-card">
              <img src={brandSrc} alt="KÔMA" className="h-5 w-5 object-contain" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-display text-sm font-bold tracking-tight text-koma-foreground sm:text-base">
                  KÔMA Central
                </h1>
                <span
                  className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold sm:inline-flex ${
                    backendIsOnline
                      ? "border-koma-success-border bg-koma-success-bg text-koma-success-text"
                      : "border-koma-border bg-koma-raised text-koma-muted"
                  }`}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: "currentColor" }}
                    aria-hidden="true"
                  />
                  {backendIsOnline ? "Backend online" : "Backend não verificado"}
                </span>
              </div>
              <p className="hidden text-[11px] text-koma-muted sm:block">
                Operação, dispositivos, financeiro e governança multi-tenant
              </p>
            </div>
          </div>
        </div>

        <div className="relative order-last w-full md:order-none md:max-w-md md:flex-1">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-koma-subtle" aria-hidden="true" />
            <input
              type="search"
              placeholder="Buscar restaurante, dispositivo ou incidente..."
              value={globalSearch}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => window.setTimeout(() => setSearchFocused(false), 180)}
              onChange={e => setGlobalSearch(e.target.value)}
              aria-label="Busca global"
              data-testid="global-search-input"
              className="sa-focus-ring min-h-11 w-full rounded-xl border border-koma-border bg-koma-input pl-9 pr-3 text-xs text-koma-foreground placeholder:text-koma-subtle focus:border-koma-accent focus:outline-none"
            />
          </div>

          {searchFocused && (globalSearch.trim().length >= 2 || /^\d$/.test(globalSearch.trim())) && (
            <div
              className="absolute left-0 right-0 top-full z-40 mt-1.5 max-h-80 overflow-y-auto rounded-2xl border border-koma-border bg-koma-dialog p-3 text-xs shadow-2xl"
              role="region"
              aria-label="Resultados da busca global"
              data-testid="global-search-results"
            >
              {searchLoading ? (
                <p className="p-2 text-koma-muted">Buscando em restaurantes, dispositivos e incidentes…</p>
              ) : !hasAnySearchResults ? (
                <p className="p-2 text-koma-muted">Nenhum resultado encontrado para &ldquo;{globalSearch.trim()}&rdquo;.</p>
              ) : (
                <div className="space-y-3">
                  {searchResults!.tenants.length > 0 && (
                    <div>
                      <p className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-koma-subtle">Restaurantes</p>
                      {searchResults!.tenants.map(t => (
                        <button
                          key={String(t.id)}
                          type="button"
                          onMouseDown={() => {
                            setSelectedTenantIdShortcut(String(t.id));
                            setClientsView("restaurants");
                            setActiveTab("restaurants");
                            setSearchFocused(false);
                          }}
                          className="flex min-h-10 w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left hover:bg-koma-raised"
                        >
                          <span className="font-semibold text-koma-foreground">{t.name}</span>
                          <span className="font-mono text-[11px] text-koma-muted">#{t.id} {t.subdomain || t.slug ? `· ${t.subdomain || t.slug}` : ""}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {searchResults!.devices.length > 0 && (
                    <div>
                      <p className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-koma-subtle">Dispositivos</p>
                      {searchResults!.devices.map(d => (
                        <button
                          key={d.id}
                          type="button"
                          onMouseDown={() => {
                            setOperationsView("devices");
                            setActiveTab("operations");
                            setSearchFocused(false);
                          }}
                          className="flex min-h-10 w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left hover:bg-koma-raised"
                        >
                          <span className="font-semibold text-koma-foreground">{d.friendly_name}</span>
                          <span className="font-mono text-[11px] text-koma-muted">#{d.restaurante_id ?? d.tenant_id} · {d.device_uid}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  {searchResults!.incidents.length > 0 && (
                    <div>
                      <p className="px-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-koma-subtle">Incidentes</p>
                      {searchResults!.incidents.map(inc => (
                        <button
                          key={inc.id}
                          type="button"
                          onMouseDown={() => {
                            setOperationsView("incidents");
                            setActiveTab("operations");
                            setSearchFocused(false);
                          }}
                          className="flex min-h-10 w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left hover:bg-koma-raised"
                        >
                          <span className="font-semibold text-koma-foreground">{inc.title}</span>
                          <span className="font-mono text-[11px] text-koma-muted">#{inc.tenant_id}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === "dark" ? "Mudar para modo claro" : "Mudar para modo escuro"}
            title={theme === "dark" ? "Modo claro" : "Modo escuro"}
            className="sa-btn-secondary min-w-11 px-2.5 text-xs"
          >
            {theme === "dark" ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
            <span className="hidden lg:inline">{theme === "dark" ? "Modo claro" : "Modo escuro"}</span>
          </button>

          <button
            type="button"
            onClick={() => setSupportToolkitOpen(true)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition-colors"
            style={{
              backgroundColor: "var(--koma-accent-soft)",
              borderColor: "var(--koma-accent-border)",
              color: "var(--koma-accent-text)",
            }}
          >
            <Link2 className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Suporte & Links</span>
            <span className="sm:hidden">Links</span>
          </button>

          <button
            type="button"
            onClick={() => clearSuperAdminSession()}
            className="sa-btn-secondary text-xs hover:border-koma-danger-border hover:bg-koma-danger-bg hover:text-koma-danger-text"
            title="Encerrar sessão de SuperAdmin"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Sair</span>
          </button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1" id="superadmin-body-container">
        <aside
          className={`z-30 flex w-64 shrink-0 flex-col justify-between border-r border-koma-border bg-koma-panel ${
            isMobileMenuOpen ? "absolute inset-y-0 left-0 shadow-2xl" : "hidden md:flex"
          }`}
          id="superadmin-sidebar"
        >
          <div className="space-y-1.5 p-3">
            <div className="px-3 py-2 text-[11px] font-bold uppercase tracking-wider text-koma-subtle">
              Navegação Central
            </div>
            <nav className="space-y-1" aria-label="Menu Super Admin">
              {navItems.map(item => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setIsMobileMenuOpen(false);
                    }}
                    aria-current={isActive ? "page" : undefined}
                    className={`sa-focus-ring flex min-h-11 w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors ${
                      isActive
                        ? "font-bold"
                        : "border-transparent text-koma-secondary hover:bg-koma-raised hover:text-koma-foreground"
                    }`}
                    style={
                      isActive
                        ? {
                            backgroundColor: "var(--koma-accent-soft)",
                            borderColor: "var(--koma-accent-border)",
                            color: "var(--koma-accent-text)",
                          }
                        : undefined
                    }
                  >
                    <div className="flex items-center gap-2.5">
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>{item.label}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {item.badge > 0 && (
                        <span className="sa-tabular min-w-5 rounded-full border border-koma-warning-border bg-koma-warning-bg px-1.5 py-0.5 text-center text-[10px] font-bold text-koma-warning-text">
                          {item.badge > 99 ? "99+" : item.badge}
                        </span>
                      )}
                      {isActive && <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                    </div>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="space-y-2 border-t border-koma-border bg-koma-card/60 p-3 text-[11px] text-koma-muted">
            <button
              type="button"
              onClick={() => {
                setActiveTab("more");
                setIsMobileMenuOpen(false);
              }}
              aria-current={activeTab === "more" ? "page" : undefined}
              className={`sa-focus-ring flex min-h-10 w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs font-semibold transition-colors ${
                activeTab === "more"
                  ? "font-bold"
                  : "border-transparent text-koma-secondary hover:bg-koma-raised hover:text-koma-foreground"
              }`}
              style={
                activeTab === "more"
                  ? {
                      backgroundColor: "var(--koma-accent-soft)",
                      borderColor: "var(--koma-accent-border)",
                      color: "var(--koma-accent-text)",
                    }
                  : undefined
              }
            >
              <span className="flex items-center gap-2">
                <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
                Configurações
              </span>
              {activeTab === "more" && <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
            </button>
            <div className="flex items-center justify-between gap-2 px-2 pt-1">
              <span className="font-semibold text-koma-foreground">KÔMA Central</span>
              <span className="font-bold" style={{ color: "var(--koma-accent-text)" }}>
                {runtimeHealth?.version || "versão não informada"}
              </span>
            </div>
          </div>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto bg-koma-page p-4 sm:p-6" id="superadmin-content">
          {tenantSnapshot.status === "refreshing" && (
            <p role="status" className="mb-3 text-xs text-koma-muted">
              Atualizando restaurantes…
            </p>
          )}

          {tenantSnapshot.status === "error" && (
            <div
              role="alert"
              className="mb-3 rounded-xl border border-koma-warning-border bg-koma-warning-bg p-3 text-xs text-koma-warning-text"
            >
              {tenantsAvailable
                ? "Mostrando os últimos restaurantes carregados. "
                : "Não foi possível carregar os restaurantes. "}
              <button type="button" className="font-bold underline" onClick={() => void fetchTenants()}>
                Tentar novamente
              </button>
            </div>
          )}

          {activeTab === "overview" && (
            <SuperAdminOverviewTab
              tenants={tenants}
              tenantsAvailable={tenantsAvailable}
              isLoadingTenants={isLoadingTenants}
              refreshTenants={fetchTenants}
              onNavigateToTab={navigateFromOverview}
              onSelectTenantDetails={tenant => {
                setSelectedTenantIdShortcut(tenant.id);
                setClientsView("restaurants");
                setActiveTab("restaurants");
              }}
              onToggleStatus={handleToggleTenantStatus}
              globalSearch={globalSearch}
              runtimeHealth={runtimeHealth}
              preloadedQueue={queueSnapshot}
              onQueueRefresh={fetchOverviewQueue}
            />
          )}
          {activeTab === "restaurants" && (
            <SuperAdminClientsHub
              tenants={tenants}
              tenantsAvailable={tenantsAvailable}
              isLoadingTenants={isLoadingTenants}
              refreshTenants={fetchTenants}
              globalSearch={globalSearch}
              contracts={contracts}
              contractsAvailable={contractsAvailable}
              isLoadingContracts={isLoadingContracts}
              pendingContractsCount={pendingContractsCount}
              refreshContracts={fetchContracts}
              activeView={clientsView}
              onChangeView={setClientsView}
              activeNewClientsView={newClientsView}
              onChangeNewClientsView={setNewClientsView}
              initialSelectedTenantId={selectedTenantIdShortcut}
              onSelectTenantHandled={() => setSelectedTenantIdShortcut(null)}
              hideHubHeader
              preloadedAttention={attentionSnapshot}
            />
          )}
          {activeTab === "commercial" && (
            <SuperAdminCommercialHub
              tenants={tenants}
              refreshTenants={fetchTenants}
              globalSearch={globalSearch}
              contracts={contracts}
              contractsAvailable={contractsAvailable}
              isLoadingContracts={isLoadingContracts}
              pendingContractsCount={pendingContractsCount}
              refreshContracts={fetchContracts}
            />
          )}
          {activeTab === "operations" && (
            <SuperAdminOperationsHub
              tenants={tenants}
              globalSearch={globalSearch}
              activeView={operationsView}
              onChangeView={setOperationsView}
              preloadedDevices={devicesSnapshot}
            />
          )}
          {activeTab === "finance" && (
            <SuperAdminBillingTab
              tenants={tenants}
              tenantsAvailable={tenantsAvailable}
            />
          )}

          {activeTab === "more" && (
            <SuperAdminMoreHub
              tenants={tenants}
              activeView={moreView}
              onChangeView={setMoreView}
              platformView={platformView}
              onChangePlatformView={setPlatformView}
              runtimeHealth={runtimeHealth}
              runtimeEnvironment={runtimeEnvironment}
              frontendBuildSha={frontendBuildSha}
            />
          )}
        </main>
      </div>

      <SuperAdminSupportToolkitModal
        open={supportToolkitOpen}
        onClose={() => setSupportToolkitOpen(false)}
      />
    </div>
  );
}
