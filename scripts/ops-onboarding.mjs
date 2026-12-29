#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { assertNotProtectedTenant, confirmPreviewPlan, computePlanFingerprint, createPreviewPlan, executeConfirmedPlan, KOMA_DEFAULT_URLS, redactSensitiveText } from "./lib/ops-contract.mjs";

const DEFAULT_API_URL = KOMA_DEFAULT_URLS.api;
const DEFAULT_PUBLIC_APP_URL = KOMA_DEFAULT_URLS.frontend;

export function parseArgs(argv) {
  const args = [...argv];
  const command = args.shift() || "";
  const positionals = [];
  const flags = Object.create(null);

  while (args.length > 0) {
    const token = args.shift();
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const rawKey = token.slice(2);
    if (rawKey.startsWith("no-")) {
      flags[rawKey.slice(3)] = false;
      continue;
    }
    if (rawKey.includes("=")) {
      const delimiter = rawKey.indexOf("=");
      flags[rawKey.slice(0, delimiter)] = rawKey.slice(delimiter + 1);
      continue;
    }
    const next = args[0];
    if (next !== undefined && !next.startsWith("--")) {
      flags[rawKey] = args.shift();
    } else {
      flags[rawKey] = true;
    }
  }
  return { command, positionals, flags };
}

function usage() {
  console.error([
    "Uso (aplicação exige a sessão Super Admin existente; sem modo de escrita implícito):",
    '  node scripts/ops-onboarding.mjs qa-start <tenant_id> --reason "Homologação inicial" [--hours 24]',
    '  node scripts/ops-onboarding.mjs qa-end <tenant_id> --reason "Fim da homologação"',
    '  node scripts/ops-onboarding.mjs contract-invite <tenant_id> [--cycle mensal|anual] [--payment-method pix|none] [--auto-release|--no-auto-release] [--expires-hours 72] [--reason "..."]',
    "  --dry-run                  Prévia local sem credencial (padrão, não aplicável)",
    "  --dry-run --plan-file PATH Prévia autenticada, vinculada ao estado e validade; grava arquivo privado",
    "  --apply --plan-file PATH --fingerprint SHA --confirm CONFIRMAR  Aplica exatamente a mesma ação após autorização",
    "  --json                     Inclui trace; links privados somente ao operador autorizado",
    "Não reenviar automaticamente convite ou reabrir QA após resultado incerto. Consultar release/offer-status.",
  ].join("\n"));
}

function integerFlag(value, fallback, min, max, name) {
  const raw = value ?? fallback;
  if (!/^[0-9]+$/.test(String(raw))) throw new Error(`${name} precisa ser inteiro entre ${min} e ${max}.`);
  const number = Number(raw);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error(`${name} precisa ser inteiro entre ${min} e ${max}.`);
  return number;
}

function buildOnboardingRequest({ command, tenantId, flags = {} }) {
  if (!["qa-start", "qa-end", "contract-invite"].includes(command)) throw new Error(`Comando inválido para ops:onboarding: ${command}`);
  if (!Number.isSafeInteger(tenantId) || tenantId <= 0) throw new Error("tenantId precisa ser inteiro positivo.");
  const qa = command === "qa-start" || command === "qa-end";
  if (qa) assertNotProtectedTenant(tenantId, command);
  const reasonRaw = flags.reason ?? (command === "qa-end" ? "Encerramento da homologação operacional" : qa ? "" : "Envio de link único para aceite contratual pelo lojista");
  if (typeof reasonRaw !== "string") throw new Error("--reason precisa ser texto.");
  const reason = reasonRaw.trim();
  if (reason.length < (qa ? 10 : 3) || reason.length > 1000) throw new Error("--reason inválido para esta ação.");
  const endpoint = `/api/super-admin/onboarding/restaurantes/${tenantId}/operational-qa`;
  if (command === "qa-start") return { endpoint, body: { action: "start", hours: integerFlag(flags.hours, 24, 1, 72, "--hours"), reason } };
  if (command === "qa-end") return { endpoint, body: { action: "end", reason } };
  const cycle = String(flags.cycle ?? "mensal").trim().toLowerCase();
  if (!["mensal", "anual"].includes(cycle)) throw new Error("--cycle precisa ser mensal ou anual.");
  const paymentMethod = String(flags["payment-method"] ?? "none").toLowerCase();
  if (!["none", "pix"].includes(paymentMethod)) throw new Error("--payment-method precisa ser none ou pix.");
  const autoRelease = flags["auto-release"] ?? false;
  if (typeof autoRelease !== "boolean") throw new Error("Use --auto-release ou --no-auto-release, sem valor.");
  if (autoRelease && paymentMethod !== "pix") throw new Error("Liberação automática exige opção de Pix explícita.");
  return {
    endpoint: "/api/super-admin/contracts/invite",
    body: {
      restaurant_id: tenantId,
      billing_cycle: cycle,
      expires_hours: integerFlag(flags["expires-hours"], 72, 1, 168, "--expires-hours"),
      payment_method_type: paymentMethod === "none" ? null : paymentMethod,
      auto_release_on_accept: autoRelease,
      reason,
    },
  };
}

export function buildOnboardingPreview({ command, tenantId, flags = {}, apiUrl = DEFAULT_API_URL, snapshot = null, now = Date.now() }) {
  const request = buildOnboardingRequest({ command, tenantId, flags });
  const invite = command === "contract-invite";
  const changes = [{ ...request, observed: snapshot }];
  return createPreviewPlan({
    action: `ops:onboarding:${command}`,
    targetEnv: apiUrl,
    tenantId,
    actor: flags.actor || "superadmin-cli",
    summary: command === "qa-start" ? `Abrir janela QA de ${request.body.hours}h para tenant ${tenantId}`
      : command === "qa-end" ? `Encerrar janela QA do tenant ${tenantId}`
      : `Gerar convite contratual (${request.body.billing_cycle}) para tenant ${tenantId}${request.body.auto_release_on_accept ? " com liberação no aceite" : " sem liberação no aceite"}`,
    changes,
    riskLevel: invite ? "high" : "medium",
    // Local attempt identifier (the current QA/contract routes do not accept an idempotency header).
    idempotencyKey: `onboarding-${computePlanFingerprint({ apiUrl, tenantId, changes }).slice(0, 32)}`,
    isProtectedTenantMutation: !invite,
    now,
  });
}

function safeApiUrl(value) {
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("KOMA_API_URL deve ser a origem HTTPS canônica (HTTP apenas local).");
  }
  return url.origin;
}

async function callSuperAdmin({ apiUrl, token, path, body, method = "POST" }) {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`HTTP ${response.status} em ${path}`);
  return data;
}

async function readTarget({ apiUrl, token, tenantId, command }) {
  const data = await callSuperAdmin({ apiUrl, token, method: "GET", path: `/api/super-admin/onboarding/restaurantes/${tenantId}/release` });
  if (String(data.restaurant?.id) !== String(tenantId) || !data.restaurant.slug || typeof data.operationalQa?.active !== "boolean") {
    throw new Error("Backend não confirmou a identidade do restaurante e o estado QA.");
  }
  const snapshot = {
    restaurant: data.restaurant,
    operationalQa: data.operationalQa,
    subscription: data.subscription ?? null,
    trialStarted: Boolean(data.trialStarted),
    onboardingMode: data.onboarding?.mode ?? null,
    provisional: Boolean(data.onboarding?.provisionalPreparation),
  };
  if (command === "contract-invite") {
    const offer = await callSuperAdmin({ apiUrl, token, method: "GET", path: `/api/super-admin/contracts/offer-status/${tenantId}` });
    if (String(offer.restaurantId) !== String(tenantId) || typeof offer.offerStatus !== "string") throw new Error("Backend não confirmou o estado contratual.");
    snapshot.offer = {
      status: offer.offerStatus,
      acceptedAt: offer.acceptedAt ?? null,
      lastQueuedAt: offer.lastQueuedAt ?? null,
      lastSentAt: offer.lastSentAt ?? null,
    };
  }
  return snapshot;
}

function assertTargetReady(snapshot, command) {
  if (command === "qa-start" && (snapshot.operationalQa.active || !snapshot.provisional || snapshot.subscription || snapshot.trialStarted)) {
    throw new Error("Restaurante não elegível para abrir nova janela QA.");
  }
  if (command === "qa-end" && (!snapshot.operationalQa.active || snapshot.subscription || snapshot.trialStarted)) {
    throw new Error("Não há janela de QA provisória elegível para encerramento.");
  }
  if (command === "contract-invite" && snapshot.offer.status !== "not_configured") {
    throw new Error("Estado contratual já existente. Conferir a oferta pelo fluxo comercial, sem reenviar automaticamente.");
  }
}

async function main() {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2));
  if (!command || command === "--help" || command === "-h" || flags.help) { usage(); return; }
  const allowed = new Set(["reason", "hours", "cycle", "payment-method", "auto-release", "expires-hours", "actor", "dry-run", "apply", "plan-file", "fingerprint", "confirm", "json"]);
  for (const key of Object.keys(flags)) if (!allowed.has(key)) throw new Error(`Opção desconhecida: --${key}`);
  if (positionals.length !== 1 || !/^[1-9][0-9]*$/.test(positionals[0])) throw new Error("Informe o ID inteiro do tenant como alvo único.");
  const tenantId = Number(positionals[0]);
  const dryRun = !flags.apply;
  if (flags.apply !== undefined && flags.apply !== true) throw new Error("Use --apply sem valor.");
  if (flags["dry-run"] !== undefined && flags["dry-run"] !== true) throw new Error("Use --dry-run sem valor.");
  if (flags.apply && flags["dry-run"]) throw new Error("Escolha --dry-run ou --apply.");
  const request = buildOnboardingRequest({ command, tenantId, flags });
  const planFile = flags["plan-file"];
  if (planFile !== undefined && (typeof planFile !== "string" || !planFile.trim())) throw new Error("Informe --plan-file com caminho privado.");
  const apiUrl = safeApiUrl((process.env.KOMA_API_URL || DEFAULT_API_URL).trim());
  if (dryRun && !planFile) {
    const preview = buildOnboardingPreview({ command, tenantId, flags, apiUrl });
    console.log(JSON.stringify({ ...preview, offline: true, can_apply: false }, null, 2));
    return;
  }
  if (!dryRun && (!planFile || typeof flags.fingerprint !== "string" || flags.confirm !== "CONFIRMAR")) {
    throw new Error("Aplicação exige --plan-file, --fingerprint da prévia autenticada e --confirm CONFIRMAR após autorização.");
  }
  const token = (process.env.KOMA_SUPERADMIN_TOKEN || "").trim();
  if (!token) throw new Error("Defina a sessão Super Admin existente em KOMA_SUPERADMIN_TOKEN; não envie a credencial na conversa.");
  const snapshot = await readTarget({ apiUrl, token, tenantId, command });
  assertTargetReady(snapshot, command);
  const freshPreview = buildOnboardingPreview({ command, tenantId, flags, apiUrl, snapshot });
  if (dryRun) {
    writeFileSync(planFile, JSON.stringify(freshPreview, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    console.log(JSON.stringify(freshPreview, null, 2));
    return;
  }
  const preview = JSON.parse(readFileSync(planFile, "utf8"));
  const confirmed = confirmPreviewPlan(preview, { expectedFingerprint: flags.fingerprint, confirmationPhrase: flags.confirm, expectedPhrase: "CONFIRMAR" });
  if (preview.payload_fingerprint !== freshPreview.payload_fingerprint || preview.target_env !== apiUrl || preview.action !== freshPreview.action || preview.tenant_id !== tenantId) {
    throw new Error("Estado, alvo ou parâmetros mudaram. Gere nova prévia antes de aplicar.");
  }
  const applied = await executeConfirmedPlan(confirmed, async (plan, trace) => {
    // One attempt per local plan file, including lost responses. Never auto-retry a non-idempotent route.
    writeFileSync(`${planFile}.attempt`, JSON.stringify({ plan_id: plan.plan_id, fingerprint: plan.fingerprint, started_at: new Date().toISOString() }) + "\n", { flag: "wx", mode: 0o600 });
    const data = await callSuperAdmin({ apiUrl, token, path: request.endpoint, body: request.body });
    trace.addStep("canonical-api", "ok", request.endpoint);
    const after = await readTarget({ apiUrl, token, tenantId, command });
    const verified = command === "qa-start" ? after.operationalQa.active && !after.subscription && !after.trialStarted
      : command === "qa-end" ? !after.operationalQa.active && !after.subscription && !after.trialStarted
      : after.offer.status !== "not_configured" && Boolean(data.inviteId);
    if (!verified || String(data.restaurantId) !== String(tenantId)) throw new Error("Aplicação ainda não verificada; confira o estado e não repita a escrita.");
    trace.addStep("readback", "ok", "Identidade e estado pós-execução conferidos");
    const publicAppUrl = (process.env.KOMA_PUBLIC_APP_URL || DEFAULT_PUBLIC_APP_URL).replace(/\/$/, "");
    if (command === "contract-invite") return { inviteId: data.inviteId, restaurantId: data.restaurantId, inviteUrl: data.inviteUrl, expiresAt: data.expiresAt, offerStatus: after.offer.status };
    return { restaurantId: data.restaurantId, qaActive: after.operationalQa.active, expiresAt: data.expiresAt, qaMenuPath: data.qaMenuPath, qaMenuUrl: data.qaMenuPath ? `${publicAppUrl}${data.qaMenuPath}` : null, warning: "Link de QA temporário e privado. Nunca divulgar ao público." };
  });
  console.log(JSON.stringify({ ...applied.result, verified: true, ...(flags.json ? { trace: applied.trace } : {}) }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error("Falha em ops-onboarding:", redactSensitiveText(error instanceof Error ? error.message : String(error)));
    process.exit(1);
  });
}
