#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { KOMA_DEFAULT_URLS, KOMA_RAILWAY_TARGETS, KOMA_PRODUCTION_HOSTS, PROTECTED_TENANT_IDS, shaMatches } from './lib/ops-contract.mjs';
import { parseTraceLines, scopeTraceEntries } from './ops-trace.mjs';
import { locateFeature } from './ops-locate.mjs';

export const TRIAGE_SCHEMA_VERSION = '1.0';

const DEFAULT_TARGETS = {
  production: {
    frontendUrl: process.env.KOMA_FRONTEND_URL || KOMA_DEFAULT_URLS.frontend,
    apiUrl: process.env.KOMA_API_URL || KOMA_DEFAULT_URLS.api,
    railway: KOMA_RAILWAY_TARGETS.production,
  },
  homologation: {
    frontendUrl: process.env.KOMA_HOMOL_FRONTEND_URL || null,
    apiUrl: process.env.KOMA_HOMOL_API_URL || `https://${KOMA_RAILWAY_TARGETS.homologation.host}`,
    railway: KOMA_RAILWAY_TARGETS.homologation,
  },
};

export function resolveTriageTarget(environment) {
  const target = DEFAULT_TARGETS[environment];
  if (!target) throw new Error('Ambiente sem alvo HTTP.');
  if (environment === 'homologation') {
    for (const url of [target.apiUrl, target.frontendUrl].filter(Boolean)) {
      if (KOMA_PRODUCTION_HOSTS.includes(new URL(url).hostname)) {
        throw new Error('Alvo de homologação não pode apontar para produção.');
      }
    }
  }
  return target;
}

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function wrapUntrusted(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object' && 'untrusted' in value && 'value' in value) {
    return { untrusted: true, value: String(value.value) };
  }
  return { untrusted: true, value: String(value) };
}

export function parseArgs(argv = []) {
  const result = {
    supportCode: null,
    tenantId: null,
    investigationId: null,
    domain: null,
    bundlePath: null,
    environment: 'production',
    symptom: '',
    json: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const valueFlags = ['--support-code', '--tenant', '--investigation', '--domain', '--bundle', '--fixture', '--env', '--symptom'];
    if (valueFlags.includes(token) && (i + 1 >= argv.length || String(argv[i + 1]).startsWith('--'))) {
      throw new Error(`Informe o valor de ${token}.`);
    }
    if (valueFlags.some(flag => token === flag + '=')) throw new Error(`Informe o valor de ${token.slice(0, -1)}.`);
    if (token === '--json') {
      result.json = true;
    } else if (token === '--support-code' && i + 1 < argv.length) {
      result.supportCode = String(argv[++i]).trim();
    } else if (token.startsWith('--support-code=')) {
      result.supportCode = token.slice('--support-code='.length).trim();
    } else if (token === '--tenant' && i + 1 < argv.length) {
      result.tenantId = String(argv[++i]).trim();
    } else if (token.startsWith('--tenant=')) {
      result.tenantId = token.slice('--tenant='.length).trim();
    } else if (token === '--investigation' && i + 1 < argv.length) {
      result.investigationId = String(argv[++i]).trim();
    } else if (token.startsWith('--investigation=')) {
      result.investigationId = token.slice('--investigation='.length).trim();
    } else if (token === '--domain' && i + 1 < argv.length) {
      result.domain = String(argv[++i]).trim().toLowerCase();
    } else if (token.startsWith('--domain=')) {
      result.domain = token.slice('--domain='.length).trim().toLowerCase();
    } else if (token === '--bundle' && i + 1 < argv.length) {
      result.bundlePath = String(argv[++i]).trim();
    } else if (token.startsWith('--bundle=')) {
      result.bundlePath = token.slice('--bundle='.length).trim();
    } else if (token === '--fixture' && i + 1 < argv.length) {
      result.fixturePath = String(argv[++i]).trim();
    } else if (token.startsWith('--fixture=')) {
      result.fixturePath = token.slice('--fixture='.length).trim();
    } else if (token === '--env' && i + 1 < argv.length) {
      result.environment = String(argv[++i]).trim().toLowerCase() || 'production';
    } else if (token.startsWith('--env=')) {
      result.environment = token.slice('--env='.length).trim().toLowerCase() || 'production';
    } else if (token === '--symptom' && i + 1 < argv.length) {
      result.symptom = String(argv[++i]).trim();
    } else if (token.startsWith('--symptom=')) {
      result.symptom = token.slice('--symptom='.length).trim();
    } else {
      throw new Error('Argumento de triagem desconhecido.');
    }
  }

  if (result.supportCode && !/^[A-Za-z0-9_-]{8,64}$/.test(result.supportCode)) {
    throw new Error('Código de suporte inválido (--support-code). Use 8 a 64 caracteres alfanuméricos/_/-.');
  }
  if (result.tenantId && !/^[1-9][0-9]*$/.test(result.tenantId)) {
    throw new Error('ID de tenant inválido (--tenant). Informe inteiro positivo.');
  }
  if (result.investigationId && !/^INV-[A-Za-z0-9_-]{4,36}$/.test(result.investigationId)) {
    throw new Error('ID de investigação inválido (--investigation). Use o formato INV-<id>.');
  }
  if (result.domain && !/^[a-z0-9_-]{2,48}$/.test(result.domain)) {
    throw new Error('Domínio inválido (--domain).');
  }
  if (!['production', 'homologation'].includes(result.environment)) {
    throw new Error('Ambiente inválido (--env). Use production ou homologation.');
  }
  if ('fixturePath' in result) {
    if (!result.fixturePath || !result.tenantId || PROTECTED_TENANT_IDS.includes(Number(result.tenantId))
      || result.bundlePath || result.investigationId) {
      throw new Error('--fixture exige tenant sintético explícito, fora dos IDs protegidos, sem --bundle ou --investigation.');
    }
    result.environment = 'fixture';
  }
  return result;
}

export function loadIncidentMemory(indexPath = resolve(process.cwd(), 'docs/operations/incident-memory/index.json')) {
  const parsed = JSON.parse(readFileSync(indexPath, 'utf8'));
  return Array.isArray(parsed?.entries) ? parsed.entries : [];
}

export function matchIncidentMemory(entries, { symptom = '', traceEntries = [], liveHealth = null } = {}) {
  const signalTexts = [];
  if (symptom) signalTexts.push(symptom);
  for (const item of traceEntries) {
    signalTexts.push(
      item.path || '',
      item.exception_type || '',
      item.status_code ? `HTTP ${item.status_code}` : '',
      item.event || '',
    );
  }
  if (liveHealth) {
    if (liveHealth.dbPool?.waitTimeoutsTotal > 0) signalTexts.push('wait_timeouts_total QueuePool');
    if (liveHealth.dbPool?.slowWaitsTotal > 0) signalTexts.push('slow_waits_total');
    if (liveHealth.websocket?.connected === false) signalTexts.push('websocket transport_connected false');
    if (liveHealth.shaDrift === true) signalTexts.push('/meta.json /health/ready commit frontend diferente');
    if (liveHealth.databaseHealthy === false) signalTexts.push('/health/ready unhealthy');
  }

  const haystack = normalizeText(signalTexts.filter(Boolean).join(' '));
  if (!haystack) return [];

  const haystackTokens = new Set(haystack.split(/[^a-z0-9_./-]+/).filter(token => token.length >= 3));
  const matches = [];

  for (const entry of entries) {
    const matchedSignals = [];
    let score = 0;

    for (const signature of entry.symptom_signatures || []) {
      const normalizedSig = normalizeText(signature);
      if (!normalizedSig) continue;
      if (haystack.includes(normalizedSig)) {
        score += 4;
        matchedSignals.push(signature);
        continue;
      }
      const sigTokens = normalizedSig.split(/[^a-z0-9_./-]+/).filter(token => token.length >= 4);
      const overlap = sigTokens.filter(token => haystackTokens.has(token));
      if (overlap.length >= 2) {
        score += 2;
        matchedSignals.push(signature);
      } else if (overlap.length === 1 && sigTokens.length === 1) {
        score += 1;
        matchedSignals.push(signature);
      }
    }

    for (const pattern of entry.log_patterns || []) {
      const normalizedPat = normalizeText(pattern);
      if (normalizedPat && haystack.includes(normalizedPat)) {
        score += 3;
        matchedSignals.push(pattern);
      }
    }

    if (score > 0) {
      matches.push({
        id: entry.id,
        title: entry.title,
        category: entry.category,
        score,
        matched_signals: matchedSignals.slice(0, 5),
        customer_guidance_go_id: entry.customer_guidance_go_id ?? null,
        verification_steps: entry.verification_steps || [],
        safe_remediation: entry.safe_remediation || [],
        prevention_refs: entry.prevention_refs || [],
      });
    }
  }

  return matches.sort((a, b) => b.score - a.score).slice(0, 3);
}

async function fetchJsonSafely(fetcher, url) {
  try {
    const res = await fetcher(url, { signal: AbortSignal.timeout(10000) });
    const status = res.status;
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { ok: res.ok, status, body, error: null };
  } catch (error) {
    return { ok: false, status: null, body: null, error: error instanceof Error ? error.message : String(error) };
  }
}

function queryRailwayTrace(args, target, runner) {
  if (!args.supportCode) {
    return { queried: false, status: 'skipped', reason: 'Nenhum --support-code informado.', entries: [] };
  }
  const bin = process.env.RAILWAY_BIN || 'railway';
  const filterArg = args.supportCode.length <= 12
    ? `@support_code:${args.supportCode}`
    : `@request_id:${args.supportCode}`;
  const res = runner(bin, [
    'logs',
    '--project', target.railway.project,
    '--environment', target.railway.environment,
    '--service', target.railway.service,
    '--since', process.env.KOMA_TRACE_SINCE || '24h',
    '--lines', '100',
    '--filter', filterArg,
    '--json',
  ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 30000 });

  if (res.error || res.status !== 0) {
    return {
      queried: true,
      status: 'unavailable',
      reason: 'Railway CLI indisponível ou não autenticado neste ambiente.',
      entries: [],
    };
  }
  const parsed = parseTraceLines(String(res.stdout || '').split('\n'), args.supportCode);
  return {
    queried: true,
    status: parsed.length ? 'matched' : 'empty',
    reason: parsed.length ? null : 'Nenhum evento estruturado encontrado na janela.',
    entries: parsed,
  };
}

// A classificação prioriza investigação, não autoriza ações. Um relato ou um
// único erro não comprova indisponibilidade geral, tampouco a causa raiz.
export function classifyIncident({ symptom = '', paths = [], traceEntries = [], severityHint,
  metaProbe, liveProbe, readyProbe, contractsProbe, identityMismatch = false }) {
  const signal = normalizeText([symptom, ...paths].join(' ')).replace(/[_/.-]+/g, ' ');
  const sensitive = /\b(pix|pagamento\w*|payment\w*|pagbank|mercado\s*pago|mercadopago|estorno|fiscal|nfce|billing|auth\w*|login|senha|sessao|rls|seguranca|security|cross[- ]tenant|vazamento|migration\w*|multitenancy)\b/.test(signal);
  const outageHint = /\b(operacao parada|todos os restaurantes|fora do ar|indisponibilidade geral|sistema (?:caiu|parado)|ninguem consegue)\b/.test(signal);
  const probes = [metaProbe, liveProbe, readyProbe, contractsProbe];
  const failedProbes = probes.filter(probe => probe?.status >= 500);
  const observedOutage = liveProbe?.status >= 500 || readyProbe?.status >= 500;
  const serverErrors = traceEntries.filter(entry => Number(entry.status_code) >= 500);
  const operational = /\b(pedido\w*|order\w*|caixa|pdv|impress\w*|print\w*|estoque|inventory)\b/.test(signal);
  const reasons = [];
  if (observedOutage) reasons.push('backend-health-5xx');
  if (failedProbes.length) reasons.push('public-probe-5xx');
  if (serverErrors.length) reasons.push('correlated-request-5xx');
  if (sensitive) reasons.push('sensitive-domain');
  if (outageHint) reasons.push('reported-outage-unverified');
  if (identityMismatch) reasons.push('identity-mismatch');
  if (String(severityHint).toLowerCase() === 'critical') reasons.push('investigation-critical');
  const criticalHint = reasons.includes('investigation-critical');
  const observedHealthy = probes.every(probe => probe?.ok) && traceEntries.length > 0
    && traceEntries.every(entry => Number(entry.status_code) >= 200 && Number(entry.status_code) < 400);
  const highHint = String(severityHint).toLowerCase() === 'high';
  const incident = observedOutage || outageHint;
  const risk = sensitive || identityMismatch || criticalHint;
  const classification = incident ? 'INCIDENT' : risk ? 'CRITICAL'
    : operational || serverErrors.length || failedProbes.length || highHint ? 'STANDARD' : 'FAST';
  return {
    classification,
    severity: incident || identityMismatch || criticalHint || (sensitive && serverErrors.length) ? 'S0' : classification === 'FAST' ? 'S2' : 'S1',
    evidence: observedOutage || failedProbes.length || serverErrors.length ? 'observed_failure' : observedHealthy && !outageHint && !identityMismatch ? 'observed_healthy' : 'reported_or_unknown',
    reasons,
    requires_human_approval: true,
    automated_recovery: 'blocked_pending_authorization',
    next_gates: [
      'Reproduzir em fixture/worktree isolado, sem escrita em produção.',
      'Registrar regressão focal e executar focus:check.',
      'Preparar PR focal, SHA anterior e rollback; validar gates obrigatórios.',
      'Solicitar autorização para merge/deploy e verificar saúde e sintoma após publicação.',
    ],
  };
}

function fixtureProbes(fixture) {
  const raw = fixture.probes;
  if (!raw || typeof raw !== 'object') throw new Error('Fixture sem probes.');
  const names = ['frontend_meta', 'backend_live', 'backend_ready', 'contracts_readiness'];
  return names.map(name => {
    const value = raw[name];
    if (!value || !Number.isInteger(value.status) || value.status < 100 || value.status > 599) {
      throw new Error(`Resposta sintética inválida: ${name}.`);
    }
    return { ok: value.status >= 200 && value.status < 300, status: value.status, body: value.body ?? null, error: null };
  });
}

function scopeTrace(traceResult, tenantId) {
  const scoped = scopeTraceEntries(traceResult.entries, tenantId);
  if (!scoped.discarded) return traceResult;
  return {
    ...traceResult,
    entries: scoped.entries,
    status: scoped.entries.length ? 'matched' : 'scope_mismatch',
    reason: scoped.ambiguous
      ? 'Código de suporte ambíguo; informe o tenant.'
      : 'Eventos sem vínculo com o tenant solicitado foram omitidos.',
    discarded_out_of_scope: scoped.discarded,
  };
}

export function buildTriageReport({
  args,
  frontendUrl,
  metaProbe,
  liveProbe,
  readyProbe,
  contractsProbe,
  traceResult,
  incidentEntries,
  investigationResult = { queried: false, status: 'skipped', reason: 'Nenhum --investigation informado.', bundle: null },
}) {
  const frontendSha = metaProbe?.body?.commit || metaProbe?.body?.sha || metaProbe?.body?.buildSha || null;
  const backendSha = liveProbe?.body?.commit || readyProbe?.body?.commit || contractsProbe?.body?.deploymentGitSha || null;
  const shaDrift = Boolean(frontendSha && backendSha && !shaMatches(frontendSha, backendSha));
  const pool = readyProbe?.body?.db_pool || null;
  const dbPoolSummary = pool && typeof pool === 'object'
    ? {
        poolType: String(pool.pool_type || 'unknown'),
        poolSize: Number(pool.pool_size ?? 0),
        checkedOut: Number(pool.checked_out ?? 0),
        overflow: Number(pool.overflow ?? 0),
        waitTimeoutsTotal: Number(pool.wait_timeouts_total ?? 0),
        slowWaitsTotal: Number(pool.slow_waits_total ?? 0),
        slowHoldsTotal: Number(pool.slow_holds_total ?? 0),
        waitMsP95: Number(pool.wait_ms?.p95 ?? 0),
        holdMsP95: Number(pool.hold_ms?.p95 ?? 0),
      }
    : null;
  const websocketSummary = readyProbe?.body?.websocket
    ? {
        connected: Boolean(readyProbe.body.websocket.transport_connected),
        activeConnections: Number(readyProbe.body.websocket.active_connections ?? 0),
        instance: wrapUntrusted(readyProbe.body.websocket.instance),
      }
    : null;

  // A probe sem resposta não prova falha do banco.
  const databaseHealthy = readyProbe?.body?.database
    ? Boolean(readyProbe.ok && readyProbe.body.database === 'healthy') : null;
  const liveHealthSignals = {
    databaseHealthy,
    shaDrift,
    dbPool: dbPoolSummary,
    websocket: websocketSummary,
  };

  const bundle = investigationResult?.bundle || null;
  const effectiveTenantId = args.tenantId || bundle?.restaurante_id || null;
  traceResult = scopeTrace(traceResult, effectiveTenantId);
  const bundleUntrustedText = bundle?.untrusted_customer_message?.value || '';
  const combinedSymptom = [
    args.symptom || '',
    args.domain || '',
    bundle?.domain || '',
    bundleUntrustedText,
  ].filter(Boolean).join(' ');

  const matched = matchIncidentMemory(incidentEntries, {
    symptom: combinedSymptom,
    traceEntries: traceResult.entries,
    liveHealth: liveHealthSignals,
  });

  const formattedTraceEntries = traceResult.entries.map(entry => ({
    timestamp: wrapUntrusted(entry.timestamp),
    event: wrapUntrusted(entry.event),
    method: wrapUntrusted(entry.method),
    path: wrapUntrusted(entry.path),
    status_code: Number(entry.status_code ?? 0) || null,
    duration_ms: typeof entry.duration_ms === 'number' ? entry.duration_ms : null,
    restaurante_id: entry.restaurante_id ?? null,
    request_id: wrapUntrusted(entry.request_id),
    support_code: wrapUntrusted(entry.support_code),
    exception_type: wrapUntrusted(entry.exception_type),
    instance: wrapUntrusted(entry.instance),
    deployment_sha: wrapUntrusted(entry.deployment_sha),
    // Legacy logs have no SHA; current health alone is not evidence of which
    // release served the incident (rolling deploys/restarts can intervene).
    matches_current_backend: entry.deployment_sha && backendSha ? shaMatches(entry.deployment_sha, backendSha) : null,
  }));

  const incidentMatches = matched.map(match => ({
    ...match,
    customer_guidance_url: match.customer_guidance_go_id && frontendUrl
      ? `${frontendUrl.replace(/\/$/, '')}/?go=${match.customer_guidance_go_id}`
      : null,
  }));

  const assessment = classifyIncident({
    symptom: combinedSymptom,
    paths: traceResult.entries.map(entry => entry.path || ''),
    traceEntries: traceResult.entries,
    severityHint: bundle?.severity,
    identityMismatch: Boolean(traceResult.discarded_out_of_scope) || investigationResult.status === 'scope_mismatch',
    metaProbe, liveProbe, readyProbe, contractsProbe,
  });

  const recommendedNextSteps = [
    'Confirmar isolamento por tenant sem mutar dados de produção (IDs 1 e 6 protegidos contra escrita sintética).',
  ];
  for (const match of incidentMatches) {
    if (match.customer_guidance_url) {
      recommendedNextSteps.push(`Orientação direta ao cliente: ${match.customer_guidance_url} (${match.title})`);
    } else if (match.verification_steps?.[0]) {
      recommendedNextSteps.push(`${match.title}: ${match.verification_steps[0]}`);
    }
  }
  if (args.supportCode && traceResult.status === 'unavailable') {
    recommendedNextSteps.push('Autenticar Railway CLI (`railway login`) para correlacionar logs estruturados do support_code.');
  }
  if (args.investigationId && !bundle && investigationResult.status !== 'scope_mismatch') {
    recommendedNextSteps.push('Definir KOMA_SUPERADMIN_TOKEN ou --bundle <arquivo.json> para carregar o pacote completo da investigação.');
  }

  return {
    schema_version: TRIAGE_SCHEMA_VERSION,
    read_only: true,
    timestamp: new Date().toISOString(),
    environment: args.environment,
    assessment,
    query: {
      support_code: wrapUntrusted(args.supportCode || bundle?.evidence_snapshot?.context?.last_support_code || null),
      tenant_id: args.tenantId ? Number(args.tenantId) : (bundle?.restaurante_id ?? null),
      investigation_id: wrapUntrusted(args.investigationId || bundle?.investigation_id || null),
      domain: wrapUntrusted(args.domain || bundle?.domain || null),
      symptom: wrapUntrusted(args.symptom || null),
    },
    investigation: bundle
      ? {
          queried: investigationResult.queried,
          status: investigationResult.status,
          investigation_id: bundle.investigation_id,
          restaurante_id: bundle.restaurante_id ?? null,
          source: bundle.source,
          domain: bundle.domain,
          severity: bundle.severity,
          investigation_status: bundle.status,
          occurrence_count: bundle.occurrence_count,
          untrusted_customer_message: wrapUntrusted(bundleUntrustedText || null),
          evidence_snapshot: bundle.evidence_snapshot || {},
          initial_diagnosis: bundle.initial_diagnosis || {},
          agent_result: bundle.agent_result || null,
        }
      : {
          queried: investigationResult.queried,
          status: investigationResult.status,
          reason: investigationResult.reason,
        },
    live_health: {
      frontend_meta: {
        ok: Boolean(metaProbe?.ok),
        status: metaProbe?.status ?? null,
        commit: wrapUntrusted(frontendSha),
        error: wrapUntrusted(metaProbe?.error),
      },
      backend_live: {
        ok: Boolean(liveProbe?.ok),
        status: liveProbe?.status ?? null,
        commit: wrapUntrusted(backendSha),
        error: wrapUntrusted(liveProbe?.error),
      },
      backend_ready: {
        ok: Boolean(readyProbe?.ok),
        status: readyProbe?.status ?? null,
        database: wrapUntrusted(readyProbe?.body?.database ?? null),
        database_latency_ms: readyProbe?.body?.database_latency_ms ?? null,
        db_pool: dbPoolSummary,
        websocket: websocketSummary,
        error: wrapUntrusted(readyProbe?.error),
      },
      contracts_readiness: {
        ok: Boolean(contractsProbe?.ok),
        status: contractsProbe?.status ?? null,
        ready: typeof contractsProbe?.body?.ready === 'boolean' ? contractsProbe.body.ready : null,
        legal_version: wrapUntrusted(contractsProbe?.body?.legalVersion ?? contractsProbe?.body?.legal_version ?? null),
        error: wrapUntrusted(contractsProbe?.error),
      },
      sha_drift: shaDrift,
    },
    trace: {
      queried: traceResult.queried,
      status: traceResult.status,
      reason: traceResult.reason,
      discarded_out_of_scope: traceResult.discarded_out_of_scope ?? 0,
      entries: formattedTraceEntries,
    },
    incident_matches: incidentMatches,
    recommended_next_steps: recommendedNextSteps,
  };
}

async function fetchInvestigationBundle(args, target, fetcher) {
  if (args.bundlePath) {
    const parsed = JSON.parse(readFileSync(resolve(process.cwd(), args.bundlePath), 'utf8'));
    return { queried: true, status: 'loaded_from_bundle', reason: null, bundle: parsed };
  }
  if (!args.investigationId) {
    return { queried: false, status: 'skipped', reason: 'Nenhum --investigation informado.', bundle: null };
  }
  const token = String(process.env.KOMA_SUPERADMIN_TOKEN || '').trim();
  if (!token) {
    return {
      queried: false,
      status: 'token_unavailable',
      reason: 'KOMA_SUPERADMIN_TOKEN não definido neste ambiente.',
      bundle: null,
    };
  }
  try {
    const url = `${target.apiUrl.replace(/\/$/, '')}/api/super-admin/support/investigations/${encodeURIComponent(args.investigationId)}`;
    const res = await fetcher(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      return { queried: true, status: 'error', reason: `HTTP ${res.status}`, bundle: null };
    }
    const body = await res.json();
    return { queried: true, status: 'loaded', reason: null, bundle: body };
  } catch (error) {
    return {
      queried: true,
      status: 'error',
      reason: error instanceof Error ? error.message : String(error),
      bundle: null,
    };
  }
}

export async function runTriage(
  argv = process.argv.slice(2),
  {
    fetcher = fetch,
    runner = spawnSync,
    incidentEntries = null,
  } = {},
) {
  const startedAt = performance.now();
  const args = parseArgs(argv);
  const entries = incidentEntries ?? loadIncidentMemory();

  let metaProbe, liveProbe, readyProbe, contractsProbe, investigationResult, traceResult, frontendUrl;
  if (args.fixturePath) {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), args.fixturePath), 'utf8'));
    if (fixture.synthetic !== true || String(fixture.tenant_id) !== args.tenantId) {
      throw new Error('Fixture deve ser explicitamente sintética e pertencer ao tenant informado.');
    }
    if (!Array.isArray(fixture.trace_lines) || fixture.trace_lines.length > 100) throw new Error('trace_lines da fixture inválido.');
    [metaProbe, liveProbe, readyProbe, contractsProbe] = fixtureProbes(fixture);
    frontendUrl = 'https://fixture.invalid';
    investigationResult = { queried: false, status: 'skipped', reason: 'Fixture local, sem API.', bundle: null };
    const matches = args.supportCode ? parseTraceLines(fixture.trace_lines.map(line => JSON.stringify(line)), args.supportCode) : [];
    traceResult = { queried: false, status: matches.length ? 'matched' : 'empty', reason: 'Fixture local, sem Railway.', entries: matches };
  } else {
    const target = resolveTriageTarget(args.environment);
    frontendUrl = target.frontendUrl;
    [metaProbe, liveProbe, readyProbe, contractsProbe, investigationResult] = await Promise.all([
      target.frontendUrl ? fetchJsonSafely(fetcher, `${target.frontendUrl}/meta.json`) : { ok: false, status: null, body: null, error: 'Frontend de homologação não configurado.' },
      fetchJsonSafely(fetcher, `${target.apiUrl}/health/live`),
      fetchJsonSafely(fetcher, `${target.apiUrl}/health/ready`),
      fetchJsonSafely(fetcher, `${target.apiUrl}/api/contracts/readiness`),
      fetchInvestigationBundle(args, target, fetcher),
    ]);
    const bundle = investigationResult.bundle;
    if (bundle && ((args.tenantId && String(bundle.restaurante_id) !== args.tenantId)
      || (args.investigationId && bundle.investigation_id !== args.investigationId))) {
      investigationResult = { queried: true, status: 'scope_mismatch', reason: 'Identidade da investigação diverge do alvo solicitado.', bundle: null };
    }
    const candidate = args.supportCode || investigationResult.bundle?.evidence_snapshot?.context?.last_support_code;
    const effectiveSupportCode = typeof candidate === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(candidate) ? candidate : null;
    traceResult = investigationResult.status === 'scope_mismatch'
      ? { queried: false, status: 'scope_mismatch', reason: 'Investigação rejeitada; trace não consultado.', entries: [] }
      : queryRailwayTrace({ ...args, supportCode: effectiveSupportCode }, target, runner);
  }

  const report = buildTriageReport({
    args,
    frontendUrl,
    metaProbe,
    liveProbe,
    readyProbe,
    contractsProbe,
    traceResult,
    incidentEntries: entries,
    investigationResult,
  });
  const diagnosisMs = Math.round(performance.now() - startedAt);
  // The locator only reads local repository paths; no shell, API mutation or
  // automated application of suggestions from customer input/memory.
  const domainQuery = [args.domain, args.symptom, report.trace.entries.map(e => e.path?.value).join(' ')]
    .filter(Boolean).join(' ').slice(0, 512);
  const located = domainQuery ? locateFeature(domainQuery) : null;
  return {
    ...report,
    timing: { diagnosis_ms: diagnosisMs, total_ms: Math.round(performance.now() - startedAt) },
    reproduction_candidates: located ? {
      frontend: located.frontend.map(item => item.file),
      backend: located.backend.map(item => item.file),
      tests: Object.fromEntries(Object.entries(located.tests).map(([domain, items]) => [domain, items.map(item => item.file)])),
    } : null,
  };
}

function formatTextReport(report) {
  const lines = [
    `KÔMA ops:triage [${report.environment}] — read-only (${report.timestamp})`,
    `Frontend meta: ${report.live_health.frontend_meta.ok ? 'OK' : 'FALHA'} (commit ${report.live_health.frontend_meta.commit?.value || 'indisponível'})`,
    `Backend live/ready: ${report.live_health.backend_live.ok ? 'OK' : 'FALHA'} / ${report.live_health.backend_ready.ok ? 'OK' : 'FALHA'} (DB ${report.live_health.backend_ready.database?.value || '?'}, commit ${report.live_health.backend_live.commit?.value || '?'})`,
    `Contratos readiness: ${report.live_health.contracts_readiness.ok ? 'OK' : 'FALHA'}`,
    `Prioridade: ${report.assessment.classification}/${report.assessment.severity} (${report.assessment.evidence}); recuperação automática bloqueada sem autorização.`,
    `Trace: ${report.trace.status} (${report.trace.entries.length} eventos)`,
  ];
  if (report.live_health.backend_ready.db_pool) {
    const p = report.live_health.backend_ready.db_pool;
    lines.push(`DB pool: ${p.checkedOut}/${p.poolSize} em uso; wait p95 ${p.waitMsP95} ms; timeouts ${p.waitTimeoutsTotal}`);
  }
  if (report.incident_matches.length) {
    lines.push('Incidentes compatíveis:');
    for (const m of report.incident_matches) {
      lines.push(`- [${m.id}] ${m.title} (score ${m.score})${m.customer_guidance_url ? ` -> ${m.customer_guidance_url}` : ''}`);
    }
  } else {
    lines.push('Incidentes compatíveis: nenhum padrão correspondente encontrado.');
  }
  return lines.join('\n');
}

async function main() {
  const report = await runTriage(process.argv.slice(2));
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTextReport(report));
  }
}

if (process.argv[1]?.endsWith('ops-triage.mjs')) {
  main().catch(error => {
    console.error(`ops:triage erro: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
