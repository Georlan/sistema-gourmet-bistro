#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { createOpsTrace, KOMA_DEFAULT_URLS } from './lib/ops-contract.mjs';

const DEFAULT_FRONTEND_URL = KOMA_DEFAULT_URLS.frontend;
const DEFAULT_CENTRAL_URL = KOMA_DEFAULT_URLS.central;
const DEFAULT_API_URL = KOMA_DEFAULT_URLS.api;
const DEFAULT_CORS_PATH = '/cardapio/pedidos';
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_DEPLOY_WAIT_MS = 5 * 60_000;
class PublishedAssetNotFound extends Error {}

const CONTRACT_PATHS = ['/contratar/pocket', '/contratar/pro', '/contratar/premium'];

function normalizeBaseUrl(value, fallback) {
  const raw = (value || fallback).trim();
  const url = new URL(raw);
  url.pathname = url.pathname.replace(/\/+$/, '');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

function originOf(url) {
  return new URL(url).origin;
}

function splitHeader(value) {
  return (value || '')
    .split(',')
    .map(item => item.trim().toLowerCase())
    .filter(Boolean);
}

function hasCorsValue(actual, expected) {
  const values = splitHeader(actual);
  return values.includes('*') || values.includes(expected.toLowerCase());
}

async function request(url, options = {}, retries = 2) {
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    const controller = new AbortController();
    const timeoutMs = Number(process.env.KOMA_SMOKE_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        redirect: 'follow',
        ...options,
        signal: controller.signal,
      });
    } catch (error) {
      if (attempt <= retries) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }
      const cause = error && typeof error === 'object' && 'cause' in error && error.cause
        ? ` [cause: ${error.cause}]`
        : '';
      throw new Error(`fetch failed for ${url}${cause}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

function assertOk(response, label) {
  if (!response.ok) {
    throw new Error(`${label}: HTTP ${response.status} ${response.statusText}`);
  }
}

let suppressLogsInJsonMode = false;
function logInfo(message) {
  if (!suppressLogsInJsonMode) console.log(message);
}

async function checkHtml(url, label) {
  const response = await request(url, { method: 'GET' });
  assertOk(response, label);
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.toLowerCase().includes('text/html')) {
    throw new Error(`${label}: content-type inesperado: ${contentType || '(ausente)'}`);
  }
  logInfo(`✓ ${label} ${response.status} — ${url}`);
}

export async function waitForDeployment(frontendUrl, apiUrl, {
  expectedFrontendSha, expectedApiSha, waitMs, now = Date.now,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  probe = (url, timeoutMs) => fetch(url, {
    method: 'GET', redirect: 'follow', headers: { 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(timeoutMs),
  }),
}) {
  if (!Number.isSafeInteger(waitMs) || waitMs <= 0) {
    throw new Error('Janela de espera de deploy inválida');
  }
  if (expectedFrontendSha && !/^(?:[a-f0-9]{12}|[a-f0-9]{40})$/.test(expectedFrontendSha)) {
    throw new Error('SHA de frontend deve ter 12 ou 40 caracteres hexadecimais');
  }
  if (expectedApiSha && !/^[a-f0-9]{40}$/.test(expectedApiSha)) {
    throw new Error('SHA de API deve ter 40 caracteres hexadecimais');
  }

  const targets = [
    { name: 'Frontend', url: `${frontendUrl}/meta.json`, key: 'sha', expected: expectedFrontendSha.slice(0, 12) },
    { name: 'API', url: `${apiUrl}/api/contracts/readiness`, key: 'deploymentGitSha', expected: expectedApiSha },
  ].filter(target => target.expected);
  if (!targets.length) return;
  const deadline = now() + waitMs;
  const lastSeen = new Map();
  while (now() < deadline) {
    // Require agreement in the same probe round, not two historical successes.
    const converged = await Promise.all(targets.map(async target => {
      const remaining = deadline - now();
      if (remaining <= 0) return false;
      try {
        const response = await probe(`${target.url}?probe=${now()}`, Math.min(10_000, remaining));
        if (!response.ok) {
          lastSeen.set(target.name, `HTTP ${response.status}`);
          return false;
        }
        const payload = await response.json();
        const actual = payload?.[target.key];
        lastSeen.set(target.name, typeof actual === 'string' && /^[a-f0-9]{7,40}$/.test(actual) ? actual : 'SHA ausente ou inválido');
        return actual === target.expected;
      } catch {
        lastSeen.set(target.name, 'resposta indisponível ou inválida');
        return false;
      }
    }));
    if (converged.every(Boolean)) {
      for (const target of targets) logInfo(`✓ ${target.name} deploy ativo — ${target.expected.slice(0, 12)}`);
      return;
    }
    const remaining = deadline - now();
    if (remaining > 0) await sleep(Math.min(10_000, remaining));
  }

  const details = targets.map(({ name, expected }) =>
    `${name}: esperado ${expected.slice(0, 12)}; observado ${(lastSeen.get(name) || 'indisponível').slice(0, 40)}`,
  ).join(' | ');
  throw new Error(`Deploy não convergiu em ${waitMs / 1000}s (${details})`);
}

async function checkApiReadiness(apiUrl) {
  const liveUrl = `${apiUrl}/health/live`;
  const liveResponse = await request(liveUrl, { method: 'GET' });
  assertOk(liveResponse, 'Backend liveness');
  logInfo(`✓ Backend liveness ${liveResponse.status} — ${liveUrl}`);

  const readyUrl = `${apiUrl}/health/ready`;
  const response = await request(readyUrl, { method: 'GET' });
  assertOk(response, 'Backend readiness');
  const body = await response.text();
  logInfo(`✓ Backend readiness ${response.status} — ${readyUrl}${body ? ` — ${body.slice(0, 180)}` : ''}`);
}

async function checkContractReadiness(apiUrl, expectedApiSha) {
  const url = `${apiUrl}/api/contracts/readiness`;
  const response = await request(url, { method: 'GET' });
  assertOk(response, 'Contract readiness');

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error('Contract readiness: resposta não é JSON válido');
  }

  if (payload?.ready !== true || payload?.providerIdentityConfigured !== true) {
    throw new Error('Contract readiness: identidade jurídica do prestador não está pronta para emitir comprovantes');
  }
  if (typeof payload?.legalVersion !== 'string' || !payload.legalVersion.trim()) {
    throw new Error('Contract readiness: versão jurídica vigente não foi informada');
  }
  if (expectedApiSha && payload?.deploymentGitSha !== expectedApiSha) {
    const actual = typeof payload?.deploymentGitSha === 'string' && payload.deploymentGitSha
      ? payload.deploymentGitSha.slice(0, 12)
      : 'ausente';
    throw new Error(
      `Contract readiness: deploy ainda não corresponde ao commit esperado ${expectedApiSha.slice(0, 12)} (atual: ${actual})`,
    );
  }

  const deploySuffix = expectedApiSha ? ` — deploy ${expectedApiSha.slice(0, 12)}` : '';
  logInfo(`✓ Contract readiness ${response.status} — Legal v${payload.legalVersion} — identidade jurídica configurada${deploySuffix}`);
}

async function checkFrontend(frontendUrl) {
  const response = await request(frontendUrl, { method: 'GET' });
  assertOk(response, 'Frontend HTML');
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/html')) {
    throw new Error(`Frontend: content-type inesperado: ${contentType || '(ausente)'}`);
  }
  const cacheControl = (response.headers.get('cache-control') || '').toLowerCase();
  if (!cacheControl.includes('no-store') && !cacheControl.includes('no-cache')) {
    throw new Error(`Frontend HTML: cache-control inseguro para version skew: ${cacheControl || '(ausente)'}`);
  }

  const html = await response.text();
  logInfo(`✓ Frontend shell ${response.status} — ${frontendUrl}`);

  const scriptRegex = /<script\b[^>]*src=["']([^"']+\.js)["']/gi;
  const linkCssRegex = /<link\b[^>]*href=["']([^"']+\.css)["']/gi;
  const assets = new Set();
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    if (match[1].startsWith('/assets/')) assets.add(match[1]);
  }
  while ((match = linkCssRegex.exec(html)) !== null) {
    if (match[1].startsWith('/assets/')) assets.add(match[1]);
  }

  if (assets.size === 0) {
    throw new Error('Frontend: nenhum asset hashed (/assets/*) encontrado no HTML inicial.');
  }

  for (const assetPath of assets) {
    const assetUrl = `${frontendUrl}${assetPath}`;
    const assetRes = await request(assetUrl, { method: 'GET' });
    if (assetRes.status === 404) throw new PublishedAssetNotFound(`Asset ${assetPath}: HTTP 404`);
    assertOk(assetRes, `Asset ${assetPath}`);
    const type = (assetRes.headers.get('content-type') || '').toLowerCase();
    if (type.includes('text/html')) {
      throw new Error(`Asset ${assetPath}: retornou text/html; possível fallback SPA/version skew.`);
    }
    if (assetPath.endsWith('.js') && !type.includes('javascript')) {
      throw new Error(`Asset ${assetPath}: esperado JavaScript, recebido ${type || '(ausente)'}`);
    }
    if (assetPath.endsWith('.css') && !type.includes('text/css')) {
      throw new Error(`Asset ${assetPath}: esperado CSS, recebido ${type || '(ausente)'}`);
    }
    logInfo(`✓ Asset íntegro [${type.split(';')[0]}] — ${assetPath}`);
  }

  const fakeAssetUrl = `${frontendUrl}/assets/__koma_skew_test_nonexistent__.js?probe=${Date.now()}`;
  const fakeRes = await request(fakeAssetUrl, {
    method: 'GET',
    headers: { 'Cache-Control': 'no-cache' },
  });
  const fakeType = (fakeRes.headers.get('content-type') || '').toLowerCase();
  const fakeCache = (fakeRes.headers.get('cache-control') || '').toLowerCase();

  if (fakeRes.status !== 404) {
    throw new Error(
      `Asset inexistente deve retornar 404 real; recebeu ${fakeRes.status} (${fakeType || 'sem content-type'})`,
    );
  }
  if (fakeType.includes('text/html')) {
    throw new Error('Asset inexistente retornou HTML; fallback SPA ainda está mascarando o 404.');
  }
  if (!fakeCache.includes('no-store')) {
    throw new Error(`Asset inexistente deve ser no-store; recebeu ${fakeCache || '(ausente)'}`);
  }
  logInfo('✓ Asset inexistente retorna 404 real + no-store');
}

async function checkContractPages(frontendUrl) {
  for (const path of CONTRACT_PATHS) {
    await checkHtml(`${frontendUrl}${path}`, `Contratação ${path.split('/').at(-1)}`);
  }
}

async function checkCheckoutCors(apiUrl, frontendUrl, corsPath) {
  const origin = originOf(frontendUrl);
  const checkoutHeaders = ['content-type', 'x-idempotency-key', 'x-koma-qa-token'];
  const url = `${apiUrl}${corsPath.startsWith('/') ? corsPath : `/${corsPath}`}`;
  const response = await request(url, {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': checkoutHeaders.join(','),
    },
  });

  assertOk(response, 'Checkout CORS preflight');

  const allowOrigin = response.headers.get('access-control-allow-origin');
  const allowMethods = response.headers.get('access-control-allow-methods');
  const allowHeaders = response.headers.get('access-control-allow-headers');

  if (allowOrigin !== origin) {
    throw new Error(`Checkout CORS preflight: allow-origin esperado ${origin}, recebido ${allowOrigin || '(ausente)'}`);
  }
  if (!hasCorsValue(allowMethods, 'post')) {
    throw new Error(`Checkout CORS preflight: POST ausente em access-control-allow-methods (${allowMethods || 'ausente'})`);
  }
  for (const header of checkoutHeaders) {
    if (!hasCorsValue(allowHeaders, header)) {
      throw new Error(`Checkout CORS preflight: ${header} ausente em access-control-allow-headers (${allowHeaders || 'ausente'})`);
    }
  }

  logInfo(`✓ Checkout CORS preflight ${response.status} — origin=${origin} — headers ${checkoutHeaders.join(" + ")}`);
}

export async function main() {
  const frontendUrl = normalizeBaseUrl(process.env.KOMA_FRONTEND_URL, DEFAULT_FRONTEND_URL);
  const centralUrl = normalizeBaseUrl(process.env.KOMA_CENTRAL_URL, DEFAULT_CENTRAL_URL);
  const apiUrl = normalizeBaseUrl(process.env.KOMA_API_URL, DEFAULT_API_URL);
  const corsPath = (process.env.KOMA_CORS_PATH || DEFAULT_CORS_PATH).trim();
  const expectedApiSha = (process.env.KOMA_EXPECTED_API_SHA || '').trim();
  const expectedFrontendSha = (process.env.KOMA_EXPECTED_FRONTEND_SHA || '').trim();

  const deployGate = process.argv.includes('--deploy-gate');
  const jsonMode = process.argv.includes('--json');
  if (deployGate && !expectedFrontendSha) throw new Error('Gate de deploy exige o SHA do frontend');
  const waitMs = Number(process.env.KOMA_FRONTEND_DEPLOY_WAIT_MS || DEFAULT_DEPLOY_WAIT_MS);
  const waitForExpected = () => waitForDeployment(frontendUrl, apiUrl, { expectedFrontendSha, expectedApiSha, waitMs });
  const trace = createOpsTrace({
    command: deployGate ? 'production-smoke --deploy-gate' : 'production-smoke',
    mode: 'read',
    targetEnv: 'production',
  });
  suppressLogsInJsonMode = jsonMode;

  try {
    logInfo('KÔMA production smoke (somente GET/OPTIONS; nenhuma mutação)');
    logInfo(`Frontend: ${frontendUrl}`);
    logInfo(`API: ${apiUrl}`);

    const runCheck = async (name, fn) => {
      const startedAt = Date.now();
      try {
        await fn();
        trace.addStep(name, 'ok', null, Date.now() - startedAt);
      } catch (err) {
        trace.addStep(name, 'error', err instanceof Error ? err.message : String(err), Date.now() - startedAt);
        if (jsonMode) {
          console.log(JSON.stringify(trace.finish({ ok: false, summary: err instanceof Error ? err.message : String(err) }), null, 2));
        }
        throw err;
      }
    };

    await runCheck('waitForDeployment', async () => { await waitForExpected(); });
    await runCheck('apiReadiness', async () => { await checkApiReadiness(apiUrl); });
    await runCheck('contractReadiness', () => checkContractReadiness(apiUrl, expectedApiSha));
    await runCheck('frontendAssetsAndSkew', async () => {
      try {
        await checkFrontend(frontendUrl);
      } catch (error) {
        if (!deployGate || !(error instanceof PublishedAssetNotFound)) throw error;
        // A newly served HTML can precede its hashed asset at the edge. Recheck
        // once, only after the same deployment is reconfirmed. A repeat still fails.
        console.warn(`::warning::${error.message}; rechecando uma vez após 15s`);
        await new Promise(resolve => setTimeout(resolve, 15_000));
        await waitForDeployment(frontendUrl, apiUrl, { expectedFrontendSha, expectedApiSha, waitMs: 30_000 });
        await checkFrontend(frontendUrl);
      }
    });
    await runCheck('centralHtml', () => checkHtml(centralUrl, 'SuperAdmin público'));
    await runCheck('contractPages', () => checkContractPages(frontendUrl));
    await runCheck('checkoutCors', () => checkCheckoutCors(apiUrl, frontendUrl, corsPath));

    if (jsonMode) {
      console.log(JSON.stringify(trace.finish({
        ok: true,
        summary: 'Smoke de produção concluído sem falhas.',
        artifacts: {
          frontendUrl,
          apiUrl,
          expectedFrontendSha: expectedFrontendSha || null,
          expectedApiSha: expectedApiSha || null,
        },
      }), null, 2));
    } else {
      console.log('✓ Smoke de produção concluído sem falhas.');
    }
  } finally {
    suppressLogsInJsonMode = false;
  }
}


if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`✗ Smoke de produção falhou: ${message}`);
  process.exitCode = 1;
});
