#!/usr/bin/env node
/**
 * KÔMA MCP V2 continuity preflight, passive inspection, and scheduled soak harness.
 * Never injects artificial keep-alives that bypass OAuth 7d idle / 30d absolute policy.
 */

import fs from "node:fs";
import path from "node:path";

const DEFAULT_BASE_URL = "https://sistema-gourmet-bistro-production.up.railway.app";

function parseArgs(argv) {
  const opts = {
    mode: "preflight",
    baseUrl: process.env.KOMA_API_URL || DEFAULT_BASE_URL,
    soakHours: 24,
    followUpDays: 7,
    intervalMinutes: 15,
    output: "",
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--preflight") opts.mode = "preflight";
    else if (arg === "--inspect") opts.mode = "inspect";
    else if (arg === "--soak-hours") {
      opts.mode = "soak";
      opts.soakHours = Math.max(0.01, Number(argv[++i] || 24));
    } else if (arg === "--follow-up-days") {
      opts.mode = "soak";
      opts.followUpDays = Math.max(1, Number(argv[++i] || 7));
    } else if (arg === "--interval-minutes") {
      opts.intervalMinutes = Math.max(1, Number(argv[++i] || 15));
    } else if (arg === "--base-url") {
      opts.baseUrl = String(argv[++i] || DEFAULT_BASE_URL);
    } else if (arg === "--output") {
      opts.output = String(argv[++i] || "");
    }
  }
  return opts;
}

async function fetchJson(url, timeoutMs = 6000) {
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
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

async function runSample(baseUrl) {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const observedAt = new Date().toISOString();
  const ready = await fetchJson(`${cleanBase}/health/ready`);
  const resourceMeta = await fetchJson(`${cleanBase}/.well-known/oauth-protected-resource/mcp`);

  let issuerUrl = null;
  let issuerMeta = null;
  if (
    resourceMeta.ok &&
    resourceMeta.json &&
    Array.isArray(resourceMeta.json.authorization_servers) &&
    resourceMeta.json.authorization_servers.length > 0
  ) {
    issuerUrl = String(resourceMeta.json.authorization_servers[0]).replace(/\/+$/, "");
    issuerMeta = await fetchJson(`${issuerUrl}/.well-known/oauth-authorization-server`);
  }

  // Also check passive unauthenticated challenge on /mcp without forging tokens or issuing refresh keep-alives.
  const challengeStarted = performance.now();
  let challengeStatus = 0;
  try {
    const ch = await fetch(`${cleanBase}/mcp`, {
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

function appendJsonl(filePath, record) {
  if (!filePath) return;
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, "utf8");
}

async function main() {
  const opts = parseArgs(process.argv);
  const first = await runSample(opts.baseUrl);
  appendJsonl(opts.output, first);
  console.log(JSON.stringify(first, null, 2));

  const healthy =
    first.health_ready.ok &&
    first.protected_resource.ok &&
    Boolean(first.oauth_issuer_discovery?.ok) &&
    first.unauthenticated_mcp_challenge.expected_401;

  if (opts.mode === "preflight" || opts.mode === "inspect") {
    process.exit(healthy ? 0 : 1);
  }

  // Soak mode waits passively at coarse intervals without artificial OAuth token keep-alives.
  const totalMs = opts.soakHours * 3600 * 1000;
  const stepMs = opts.intervalMinutes * 60 * 1000;
  const endAt = Date.now() + totalMs;
  while (Date.now() < endAt) {
    const sleepMs = Math.min(stepMs, Math.max(0, endAt - Date.now()));
    if (sleepMs <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, sleepMs));
    const sample = await runSample(opts.baseUrl);
    appendJsonl(opts.output, sample);
    console.log(JSON.stringify(sample));
  }
}

main().catch((err) => {
  console.error("mcp-continuity-soak error:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
