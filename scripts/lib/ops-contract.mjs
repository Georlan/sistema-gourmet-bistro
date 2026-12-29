// Shared operational constants, safety guards, structured traceability, and
// preview -> confirmation -> apply contract for KÔMA CLI and conversational ops.
import { createHash, randomUUID } from 'node:crypto';

export const KOMA_DEFAULT_URLS = Object.freeze({
  frontend: 'https://app.komafood.com.br',
  central: 'https://central.komafood.com.br',
  api: 'https://sistema-gourmet-bistro-production.up.railway.app',
});

export const KOMA_PRODUCTION_HOSTS = Object.freeze([
  'sistema-gourmet-bistro-production.up.railway.app',
  'sistema-gourmet-bistro.pages.dev',
  'app.komafood.com.br',
  'central.komafood.com.br',
]);

export const KOMA_RAILWAY_TARGETS = Object.freeze({
  production: Object.freeze({
    project: '19ab597e-8aad-458f-bea2-57f793e0a53f',
    environment: '3399896f-98b3-47c8-aec4-bfa0f3afa755',
    service: 'adedb907-3bee-4bca-ace7-b41910743fe2',
    backupService: '11fb4931-73f2-45b1-ac43-07be08f40c26',
  }),
  homologation: Object.freeze({
    project: '6aca32bc-4b1e-4499-a014-dd14791341bb',
    environment: 'b8cb3831-25f3-4697-81af-29e35f595b81',
    service: '615adbd7-17e9-4f5e-b455-0d1e9edb750d',
    host: 'koma-production-3b05.up.railway.app',
  }),
});

export const PROTECTED_TENANT_IDS = Object.freeze([1, 6]);

const SENSITIVE_PATTERNS = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]'],
  [/Bearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [redacted-token]'],
  [/(sk_live|sk_test|pk_live|ghp_|gho_|glpat-)[A-Za-z0-9_-]{8,}/gi, '[redacted-secret]'],
  [/postgres(?:ql)?:\/\/[^\s"']+/gi, 'postgresql://[redacted]'],
  [/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, '[redacted-cpf]'],
  [/\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, '[redacted-cnpj]'],
  [/([?&#](?:qa_token|token|access_token|refresh_token)=)[^\s&#"']+/gi, '$1[redacted-token]'],
];

/**
 * Redact common PII and secret patterns from operational text and trace payloads.
 */
export function redactSensitiveText(input) {
  let out = String(input ?? '');
  for (const [rx, replacement] of SENSITIVE_PATTERNS) {
    out = out.replace(rx, replacement);
  }
  return out;
}

// Structured trace fields can contain credentials even when plain-text patterns do not match.
function redactTraceValue(value) {
  if (typeof value === 'string') return redactSensitiveText(value);
  if (Array.isArray(value)) return value.map(redactTraceValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      /^(?:authorization|password|senha|token|access_token|refresh_token|qa_token|qaAccessToken|api_key|secret)$/i.test(key)
        ? '[redacted-secret]' : redactTraceValue(item),
    ]));
  }
  return value;
}

/**
 * Compare abbreviated and full git commit SHAs safely.
 */
export function shaMatches(actual, expected) {
  const a = String(actual || '').trim().toLowerCase();
  const e = String(expected || '').trim().toLowerCase();
  if (!a || !e) return false;
  return a === e || a.startsWith(e) || e.startsWith(a);
}

/**
 * Guard non-production load/smoke tools from targeting production hosts.
 */
export function assertNonProductionTarget(url, allowedHost = process.env.KOMA_CAPACITY_ALLOW_HOST || '') {
  const parsed = url instanceof URL ? url : new URL(String(url));
  const host = parsed.hostname.toLowerCase();
  if (KOMA_PRODUCTION_HOSTS.some(value => host === value || host.endsWith(`.${value}`))) {
    throw new Error('Capacity smoke bloqueado contra produção. Use somente homologação.');
  }
  const allowedHint = String(allowedHost || '').trim().toLowerCase();
  if (!allowedHint) {
    throw new Error('Defina KOMA_CAPACITY_ALLOW_HOST explicitamente para o hostname de homologação.');
  }
  if (host !== allowedHint) {
    throw new Error(`Host ${host} difere de KOMA_CAPACITY_ALLOW_HOST=${allowedHint}`);
  }
  return parsed;
}

/**
 * Block synthetic, QA, purge, or unapproved test mutations against protected tenants.
 */
export function assertNotProtectedTenant(tenantId, action = 'mutacao_sintetica', { allowId1 = false } = {}) {
  const id = Number(tenantId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error('tenantId deve ser um inteiro positivo.');
  }
  if (id === 6 || (!allowId1 && id === 1)) {
    throw new Error(`Operação '${action}' bloqueada para o tenant protegido ID ${id}.`);
  }
  return id;
}

/**
 * Build a structured, PII-safe execution trace for ops and smoke scripts.
 * @param {Record<string, any>} [opts]
 */
export function createOpsTrace({
  command = 'ops',
  mode = 'read',
  targetEnv = 'production',
  actor = 'cli',
  tenantId = null,
  traceId = randomUUID().slice(0, 12),
} = {}) {
  const startedAtMs = Date.now();
  const steps = [];

  return {
    traceId,
    /**
     * @param {string} name
     * @param {string} status
     * @param {any} [detail]
     * @param {number|null} [durationMs]
     */
    addStep(name, status, detail = null, durationMs = null) {
      steps.push({
        name: redactSensitiveText(name),
        status: redactSensitiveText(status),
        detail: detail === null || detail === undefined ? null : (typeof detail === "object" ? JSON.stringify(redactTraceValue(detail)) : redactSensitiveText(detail)),
        duration_ms: typeof durationMs === 'number' ? Math.round(durationMs) : null,
      });
    },
    /** @param {{ ok?: boolean, summary?: string, artifacts?: Record<string, any> }} [outcome] */
    finish({ ok = false, summary = '', artifacts = {} } = {}) {
      const finishedAtMs = Date.now();
      return {
        schema_version: '1.0',
        trace_id: traceId,
        command: String(command || 'ops'),
        mode: String(mode),
        target_env: String(targetEnv),
        actor: redactSensitiveText(actor || 'cli'),
        tenant_id: tenantId ?? null,
        started_at: new Date(startedAtMs).toISOString(),
        finished_at: new Date(finishedAtMs).toISOString(),
        duration_ms: Math.max(0, finishedAtMs - startedAtMs),
        ok: Boolean(ok),
        summary: redactSensitiveText(summary),
        steps,
        artifacts: redactTraceValue(artifacts),
      };
    },
  };
}

export function formatOpsTraceLine(trace) {
  const tenantPart = trace.tenant_id ? ` tenant=${trace.tenant_id}` : '';
  return `[ops-trace] id=${trace.trace_id} cmd=${trace.command} mode=${trace.mode} env=${trace.target_env}${tenantPart} ok=${trace.ok} duration_ms=${trace.duration_ms}`;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function computePlanFingerprint(payload) {
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

function buildPlanFingerprintPayload(plan) {
  // Bind the exact proposal, the raw-content fingerprint and all confirmation constraints.
  // These digests defend against inconsistent CLI inputs, not replace server authentication.
  return {
    schema_version: plan.schema_version,
    action: plan.action,
    target_env: plan.target_env,
    tenant_id: plan.tenant_id,
    actor: plan.actor,
    summary: plan.summary,
    changes: plan.changes,
    payload_fingerprint: plan.payload_fingerprint,
    risk_level: plan.risk_level,
    idempotency_key: plan.idempotency_key,
    requires_explicit_confirmation: plan.requires_explicit_confirmation,
    blocked_reasons: plan.blocked_reasons,
    ready_to_confirm: plan.ready_to_confirm,
    created_at: plan.created_at,
    expires_at: plan.expires_at,
  };
}

function checkPlanFingerprint(plan, expectedFingerprint = plan.fingerprint) {
  const recomputed = computePlanFingerprint(buildPlanFingerprintPayload(plan));
  if (!expectedFingerprint || recomputed !== plan.fingerprint || recomputed !== expectedFingerprint ||
      plan.plan_id !== `plan-${recomputed.slice(0, 12)}`) {
    throw new Error('Fingerprint divergente: o plano mudou desde a última prévia.');
  }
}

function checkPlanTimeWindow(plan, now, label) {
  const from = Date.parse(plan.created_at);
  const until = Date.parse(plan.expires_at);
  if (!Number.isFinite(from) || !Number.isFinite(until) || !Number.isFinite(now) || now < from || now >= until) {
    throw new Error(`${label} expirada ou com validade inválida; gere uma nova prévia antes de confirmar.`);
  }
}

function confirmationFingerprint(plan) {
  return computePlanFingerprint({
    preview_fingerprint: plan.fingerprint,
    confirmed_by: plan.confirmed_by,
    confirmed_at: plan.confirmed_at,
    confirmation_phrase: plan.confirmation_phrase,
  });
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const prop of Object.values(value)) {
    if (prop !== null && typeof prop === 'object' && !Object.isFrozen(prop)) {
      deepFreeze(prop);
    }
  }
  return value;
}

const VALID_RISK_LEVELS = new Set(['low', 'medium', 'high', 'critical']);

/**
 * Stage 1 (Prévia): build a fingerprinted, serializable preview plan without mutating state.
 * @param {Record<string, any>} [opts]
 */
export function createPreviewPlan({
  action = '',
  targetEnv = 'production',
  tenantId = null,
  actor = 'operator',
  summary = '',
  changes = [],
  riskLevel = 'medium',
  idempotencyKey = null,
  requiresExplicitConfirmation = true,
  isProtectedTenantMutation = false,
  ttlMinutes = 15,
  now = Date.now(),
} = {}) {
  const cleanAction = String(action || '').trim();
  const cleanSummary = redactSensitiveText(summary || '').trim();
  const cleanRisk = String(riskLevel || 'medium').toLowerCase();
  if (!cleanAction) throw new Error('action é obrigatório para gerar prévia.');
  if (cleanSummary.length < 5) throw new Error('summary precisa ter ao menos 5 caracteres.');
  if (!VALID_RISK_LEVELS.has(cleanRisk)) {
    throw new Error(`riskLevel inválido: ${cleanRisk}`);
  }
  if (!Array.isArray(changes)) {
    throw new Error('changes deve ser uma lista.');
  }

  const normalizedTenantId = tenantId === null || tenantId === undefined ? null : Number(tenantId);
  if (normalizedTenantId !== null && (!Number.isInteger(normalizedTenantId) || normalizedTenantId <= 0)) {
    throw new Error('tenantId deve ser inteiro positivo quando informado.');
  }

  const blockedReasons = [];
  if (isProtectedTenantMutation && PROTECTED_TENANT_IDS.includes(normalizedTenantId)) {
    blockedReasons.push(`Tenant ID ${normalizedTenantId} é operação real protegida contra mutação sintética/QA.`);
  }
  if ((cleanRisk === 'high' || cleanRisk === 'critical') && !String(idempotencyKey || '').trim()) {
    blockedReasons.push('Operações de risco high/critical exigem idempotencyKey explícita.');
  }

  const sanitizedChanges = redactTraceValue(changes);
  const ttl = Number(ttlMinutes);
  if (!Number.isFinite(ttl) || ttl <= 0 || !Number.isFinite(now)) throw new Error('Validade de prévia inválida.');
  const ttlMs = ttl * 60_000;

  const preview = {
    schema_version: '1.1',
    stage: 'preview',
    action: cleanAction,
    target_env: String(targetEnv),
    tenant_id: normalizedTenantId,
    actor: redactSensitiveText(actor),
    summary: cleanSummary,
    changes: sanitizedChanges,
    // Two different confidential inputs must not collide after redaction.
    payload_fingerprint: computePlanFingerprint(changes),
    risk_level: cleanRisk,
    idempotency_key: idempotencyKey ? String(idempotencyKey).trim() : null,
    requires_explicit_confirmation: Boolean(requiresExplicitConfirmation),
    blocked_reasons: blockedReasons,
    ready_to_confirm: blockedReasons.length === 0,
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + ttlMs).toISOString(),
  };
  const fingerprint = computePlanFingerprint(buildPlanFingerprintPayload(preview));
  return { ...preview, plan_id: `plan-${fingerprint.slice(0, 12)}`, fingerprint };
}

/**
 * Stage 2 (Confirmação): bind explicit human/operator confirmation to exact fingerprint and TTL.
 * @param {Record<string, any>} plan
 * @param {Record<string, any>} [opts]
 */
export function confirmPreviewPlan(
  plan,
  {
    expectedFingerprint = '',
    confirmationPhrase = '',
    expectedPhrase = null,
    actor = null,
    now = Date.now(),
  } = {},
) {
  if (!plan || plan.stage !== 'preview') {
    throw new Error('Confirmação exige um plano válido no estágio preview.');
  }
  if (Array.isArray(plan.blocked_reasons) && plan.blocked_reasons.length > 0) {
    throw new Error(`Plano bloqueado: ${plan.blocked_reasons.join('; ')}`);
  }
  if (!plan.ready_to_confirm) throw new Error('Plano bloqueado para confirmação.');
  checkPlanTimeWindow(plan, now, 'Prévia');
  checkPlanFingerprint(plan, expectedFingerprint);
  const cleanPhrase = String(confirmationPhrase || '').trim();
  if (plan.requires_explicit_confirmation && !cleanPhrase) {
    throw new Error('Confirmação explícita obrigatória (confirmationPhrase ausente).');
  }
  if (expectedPhrase && cleanPhrase !== expectedPhrase) {
    throw new Error(`Frase de confirmação inválida (esperado '${expectedPhrase}').`);
  }

  const cloned = structuredClone(plan);
  const confirmed = {
    ...cloned,
    stage: 'confirmed',
    confirmed_by: redactSensitiveText(actor || cloned.actor),
    confirmed_at: new Date(now).toISOString(),
    confirmation_phrase: redactSensitiveText(cleanPhrase),
  };
  return deepFreeze({ ...confirmed, confirmation_fingerprint: confirmationFingerprint(confirmed) });
}

/**
 * Stage 3 (Aplicação): execute only a confirmed, unexpired, unblocked plan and return trace.
 */
export async function executeConfirmedPlan(confirmedPlan, executor, { now = Date.now() } = {}) {
  if (!confirmedPlan || confirmedPlan.stage !== 'confirmed') {
    throw new Error('Aplicação bloqueada: o plano precisa estar no estágio confirmed.');
  }
  if (Array.isArray(confirmedPlan.blocked_reasons) && confirmedPlan.blocked_reasons.length > 0) {
    throw new Error(`Aplicação bloqueada: ${confirmedPlan.blocked_reasons.join('; ')}`);
  }
  checkPlanTimeWindow(confirmedPlan, now, 'Confirmação');
  checkPlanFingerprint(confirmedPlan);
  const confirmedAt = Date.parse(confirmedPlan.confirmed_at);
  if (!confirmedPlan.ready_to_confirm || !confirmedPlan.confirmed_by ||
      !Number.isFinite(confirmedAt) || confirmedAt < Date.parse(confirmedPlan.created_at) || confirmedAt > now ||
      (confirmedPlan.requires_explicit_confirmation && !String(confirmedPlan.confirmation_phrase || '').trim()) ||
      confirmedPlan.confirmation_fingerprint !== confirmationFingerprint(confirmedPlan)) {
    throw new Error('Aplicação bloqueada: confirmação ausente ou alterada.');
  }
  if (typeof executor !== 'function') {
    throw new Error('executor deve ser uma função.');
  }

  const frozenPlan = deepFreeze(structuredClone(confirmedPlan));
  const trace = createOpsTrace({
    command: frozenPlan.action,
    mode: 'apply',
    targetEnv: frozenPlan.target_env,
    actor: frozenPlan.confirmed_by || frozenPlan.actor,
    tenantId: frozenPlan.tenant_id,
  });

  try {
    const result = await executor(frozenPlan, trace);
    trace.addStep('apply', 'ok', frozenPlan.summary);
    const finishedTrace = trace.finish({
      ok: true,
      summary: frozenPlan.summary,
      artifacts: {
        plan_id: frozenPlan.plan_id,
        fingerprint: frozenPlan.fingerprint,
        idempotency_key: frozenPlan.idempotency_key,
      },
    });
    return {
      schema_version: '1.0',
      stage: 'applied',
      plan_id: frozenPlan.plan_id,
      fingerprint: frozenPlan.fingerprint,
      result,
      trace: finishedTrace,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    trace.addStep('apply', 'error', message);
    const failedTrace = trace.finish({
      ok: false,
      summary: message,
      artifacts: {
        plan_id: frozenPlan.plan_id,
        fingerprint: frozenPlan.fingerprint,
      },
    });
    const wrapped = new Error(`Falha ao aplicar plano ${frozenPlan.plan_id}: ${redactSensitiveText(message)}`);
    wrapped.trace = failedTrace;
    throw wrapped;
  }
}
