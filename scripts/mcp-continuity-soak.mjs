#!/usr/bin/env node
/**
 * KÔMA MCP V2 continuity & availability runner.
 * Strictly separates:
 *   1) Passive infrastructure availability (--availability / --preflight / --inspect)
 *   2) Real authenticated OAuth + MCP session continuity (--authenticated-continuity)
 * Never injects artificial keep-alives to bypass 7d idle / 30d absolute policy.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { KomaMcpOAuthClient } from "./lib/mcp-oauth-client.mjs";

const DEFAULT_BASE_URL = "https://sistema-gourmet-bistro-production.up.railway.app";

export function parseArgs(argv) {
  const opts = {
    mode: "availability",
    baseUrl: process.env.KOMA_API_URL || DEFAULT_BASE_URL,
    clientId: process.env.KOMA_MCP_CLIENT_ID || "chatgpt",
    sessionFile: process.env.KOMA_MCP_SESSION_FILE || "",
    soakHours: 24,
    followUpDays: 7,
    hasSoakHours: false,
    hasFollowUpDays: false,
    intervalMinutes: 15,
    expectedMinTools: 21,
    output: "",
    once: false,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--preflight" || arg === "--inspect" || arg === "--availability") {
      opts.mode = "availability";
      if (arg === "--preflight" || arg === "--inspect") opts.once = true;
    } else if (arg === "--authenticated-continuity") {
      opts.mode = "authenticated_continuity";
    } else if (arg === "--once") {
      opts.once = true;
    } else if (arg === "--soak-hours") {
      opts.hasSoakHours = true;
      opts.soakHours = Math.max(0.01, Number(argv[++i] || 24));
    } else if (arg === "--follow-up-days") {
      opts.hasFollowUpDays = true;
      opts.followUpDays = Math.max(1, Number(argv[++i] || 7));
    } else if (arg === "--interval-minutes") {
      opts.intervalMinutes = Math.max(1, Number(argv[++i] || 15));
    } else if (arg === "--base-url") {
      opts.baseUrl = String(argv[++i] || DEFAULT_BASE_URL);
    } else if (arg === "--client-id") {
      opts.clientId = String(argv[++i] || "chatgpt");
    } else if (arg === "--session-file") {
      opts.sessionFile = String(argv[++i] || "");
    } else if (arg === "--expected-min-tools") {
      opts.expectedMinTools = Math.max(1, Number(argv[++i] || 21));
    } else if (arg === "--output") {
      opts.output = String(argv[++i] || "");
    }
  }
  return opts;
}

export function computeDurationMs(opts) {
  if (opts.once) return 0;
  const soakMs = opts.hasSoakHours ? opts.soakHours * 3600 * 1000 : 0;
  const followUpMs = opts.hasFollowUpDays ? opts.followUpDays * 24 * 3600 * 1000 : 0;
  if (soakMs > 0 || followUpMs > 0) {
    return Math.max(soakMs, followUpMs);
  }
  return 0;
}

async function fetchJson(fetchImpl, url, timeoutMs = 6000) {
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    const elapsedMs = Number((performance.now() - started).toFixed(2));
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return {
      ok: res.ok,
      status: res.status,
      elapsedMs,
      headers: {
        catalogVersion: res.headers.get("x-koma-mcp-catalog-version"),
      },
      json,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      elapsedMs: Number((performance.now() - started).toFixed(2)),
      error: err instanceof Error ? err.name : "FetchError",
      headers: {},
      json: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runPassiveAvailabilitySample(baseUrl, { fetchImpl = fetch } = {}) {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const observedAt = new Date().toISOString();
  const ready = await fetchJson(fetchImpl, `${cleanBase}/health/ready`);
  const resourceMeta = await fetchJson(fetchImpl, `${cleanBase}/.well-known/oauth-protected-resource/mcp`);

  let issuerUrl = null;
  let issuerMeta = null;
  if (
    resourceMeta.ok &&
    resourceMeta.json &&
    Array.isArray(resourceMeta.json.authorization_servers) &&
    resourceMeta.json.authorization_servers.length > 0
  ) {
    issuerUrl = String(resourceMeta.json.authorization_servers[0]).replace(/\/+$/, "");
    issuerMeta = await fetchJson(fetchImpl, `${issuerUrl}/.well-known/oauth-authorization-server`);
  }

  const challengeStarted = performance.now();
  let challengeStatus = 0;
  try {
    const ch = await fetchImpl(`${cleanBase}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    challengeStatus = ch.status;
  } catch {
    challengeStatus = 0;
  }
  const challengeMs = Number((performance.now() - challengeStarted).toFixed(2));

  return {
    mode: "availability",
    observed_at: observedAt,
    api_base: cleanBase,
    health_ready: {
      status: ready.status,
      ok: ready.ok,
      elapsed_ms: ready.elapsedMs,
      commit: ready.json?.commit || null,
    },
    protected_resource: {
      status: resourceMeta.status,
      ok: resourceMeta.ok,
      elapsed_ms: resourceMeta.elapsedMs,
      catalog_version: resourceMeta.headers?.catalogVersion || null,
      scopes_supported: resourceMeta.json?.scopes_supported || [],
      authorization_server: issuerUrl,
    },
    oauth_issuer_discovery: issuerMeta
      ? {
          status: issuerMeta.status,
          ok: issuerMeta.ok,
          elapsed_ms: issuerMeta.elapsedMs,
          issuer: issuerMeta.json?.issuer || null,
          grant_types_supported: issuerMeta.json?.grant_types_supported || [],
          code_challenge_methods_supported: issuerMeta.json?.code_challenge_methods_supported || [],
        }
      : { ok: false, status: 0 },
    unauthenticated_mcp_challenge: {
      status: challengeStatus,
      expected_401: challengeStatus === 401,
      elapsed_ms: challengeMs,
    },
    keep_alives_sent: 0,
    secrets_present: false,
  };
}

export function createFileTokenStore(sessionFilePath) {
  const resolved = path.resolve(sessionFilePath);
  return {
    async get() {
      if (!fs.existsSync(resolved)) return null;
      return JSON.parse(fs.readFileSync(resolved, "utf8"));
    },
    async set(data) {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    },
    async clear() {
      if (fs.existsSync(resolved)) fs.unlinkSync(resolved);
    },
  };
}

export async function runAuthenticatedContinuityCheck({
  baseUrl,
  clientId,
  tokenStore,
  fetchImpl = fetch,
  expectedMinTools = 21,
  sleep,
}) {
  const cleanBase = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const resourceUrl = `${cleanBase}/mcp`;
  const started = performance.now();
  const initialCreds = await tokenStore.get();
  if (!initialCreds || (!initialCreds.access_token && !initialCreds.refresh_token)) {
    return {
      mode: "authenticated_continuity",
      observed_at: new Date().toISOString(),
      api_base: cleanBase,
      ok: false,
      reauth_required: true,
      error: "missing_oauth_session_credentials",
      keep_alives_sent: 0,
      secrets_present: false,
    };
  }

  let refreshCount = 0;
  const trackingStore = {
    async get() {
      return tokenStore.get();
    },
    async set(next) {
      refreshCount += 1;
      return tokenStore.set(next);
    },
    async clear() {
      return tokenStore.clear?.();
    },
  };

  const client = new KomaMcpOAuthClient({
    resourceUrl,
    clientId,
    fetchImpl,
    tokenStore: trackingStore,
    ...(sleep ? { sleep } : {}),
  });

  try {
    const toolsResp = await client.callMcp("tools/list", {});
    const tools = toolsResp?.result?.tools || [];
    const toolNames = tools.map((t) => t.name);

    const selfHealthResp = await client.callMcp("tools/call", {
      name: "ops_get_mcp_self_health",
      arguments: {},
    });
    const selfHealth = selfHealthResp?.result?.structuredContent || {};

    const totalMs = Number((performance.now() - started).toFixed(2));
    const ok = tools.length >= expectedMinTools && !selfHealthResp?.result?.isError;

    return {
      mode: "authenticated_continuity",
      observed_at: new Date().toISOString(),
      api_base: cleanBase,
      ok,
      reauth_required: false,
      refresh_occurred: refreshCount > 0,
      refresh_count: refreshCount,
      tools_count: tools.length,
      expected_min_tools: expectedMinTools,
      has_all_expected_count: tools.length >= expectedMinTools,
      sample_tool_names: toolNames.slice(0, 5),
      self_health_status: selfHealth?.status || null,
      catalog_version: selfHealth?.catalog_version || null,
      elapsed_ms: totalMs,
      keep_alives_sent: 0,
      secrets_present: false,
    };
  } catch (err) {
    return {
      mode: "authenticated_continuity",
      observed_at: new Date().toISOString(),
      api_base: cleanBase,
      ok: false,
      reauth_required: err?.code === "reauth_required",
      error_code: err?.code || "continuity_check_failed",
      http_status: err?.status || 0,
      refresh_count: refreshCount,
      elapsed_ms: Number((performance.now() - started).toFixed(2)),
      keep_alives_sent: 0,
      secrets_present: false,
    };
  }
}

function appendJsonl(filePath, record) {
  if (!filePath) return;
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, "utf8");
}

function samplePassed(sample) {
  if (sample.mode === "authenticated_continuity") return Boolean(sample.ok);
  return Boolean(
    sample.health_ready?.ok &&
    sample.protected_resource?.ok &&
    sample.oauth_issuer_discovery?.ok &&
    sample.unauthenticated_mcp_challenge?.expected_401,
  );
}

async function main() {
  const opts = parseArgs(process.argv);
  const runOnce = async () => {
    if (opts.mode === "authenticated_continuity") {
      if (!opts.sessionFile) {
        throw new Error("--session-file <path> or KOMA_MCP_SESSION_FILE is required for --authenticated-continuity.");
      }
      return runAuthenticatedContinuityCheck({
        baseUrl: opts.baseUrl,
        clientId: opts.clientId,
        tokenStore: createFileTokenStore(opts.sessionFile),
        expectedMinTools: opts.expectedMinTools,
      });
    }
    return runPassiveAvailabilitySample(opts.baseUrl);
  };

  const first = await runOnce();
  appendJsonl(opts.output, first);
  console.log(JSON.stringify(first, null, 2));

  const totalMs = computeDurationMs(opts);
  if (totalMs <= 0) {
    process.exit(samplePassed(first) ? 0 : 1);
  }

  // Wait passively across --soak-hours / --follow-up-days without synthetic keep-alives.
  const stepMs = opts.intervalMinutes * 60 * 1000;
  const endAt = Date.now() + totalMs;
  let allPassed = samplePassed(first);
  while (Date.now() < endAt) {
    const sleepMs = Math.min(stepMs, Math.max(0, endAt - Date.now()));
    if (sleepMs <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, sleepMs));
    const sample = await runOnce();
    if (!samplePassed(sample)) allPassed = false;
    appendJsonl(opts.output, sample);
    console.log(JSON.stringify(sample));
  }
  process.exit(allPassed ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("mcp-continuity-soak error:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
