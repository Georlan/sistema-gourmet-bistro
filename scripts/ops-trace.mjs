#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

import { KOMA_RAILWAY_TARGETS } from './lib/ops-contract.mjs';

export function parseTraceLines(lines, id) {
  return lines.flatMap(line => {
    try {
      const railway = JSON.parse(line);
      let entry = railway;
      if (!entry.event && typeof railway.message === 'string') {
        try { entry = JSON.parse(railway.message); } catch { return []; }
      }
      if (!['http_request', 'http_exception'].includes(entry.event)) return [];
      if (entry.request_id !== id && entry.support_code !== id) return [];
      return [{ ...entry, timestamp: entry.timestamp || railway.timestamp }];
    } catch { return []; }
  }).slice(-20);
}

// Filter before exposing log contents or using them as evidence.
export function scopeTraceEntries(entries, tenantId = null) {
  const observedTenants = new Set(entries.map(entry => entry.restaurante_id).filter(id => id != null).map(String));
  const ambiguous = !tenantId && observedTenants.size > 1;
  const scoped = ambiguous ? [] : tenantId
    ? entries.filter(entry => String(entry.restaurante_id) === String(tenantId))
    : entries;
  return { entries: scoped, discarded: entries.length - scoped.length, ambiguous };
}

function main() {
  const [id, ...args] = process.argv.slice(2);
  const environmentName = args[0] && !args[0].startsWith('--') ? args.shift() : 'production';
  const tenantFlag = args[0] === '--tenant' && args.length === 2;
  const tenantId = tenantFlag ? args[1] : null;
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)
    || (args.length && (!tenantFlag || !/^[1-9][0-9]*$/.test(tenantId)))) {
    console.error('Uso: npm run ops:trace -- <request-id-ou-support-code> [production|homologation] [--tenant <id>]');
    process.exitCode = 2;
    return;
  }
  const target = KOMA_RAILWAY_TARGETS[environmentName];
  if (!target?.environment || !target.service) {
    console.error('Serviço Railway não configurado para este ambiente (KOMA_API_SERVICE_ID / KOMA_HOMOL_API_SERVICE_ID).');
    process.exitCode = 2;
    return;
  }
  const result = spawnSync(process.env.RAILWAY_BIN || 'railway', [
    'logs', '--project', target.project, '--environment', target.environment, '--service', target.service,
    '--since', process.env.KOMA_TRACE_SINCE || '24h', '--lines', '100',
    '--filter', id.length <= 12 ? `@support_code:${id}` : `@request_id:${id}`, '--json',
  ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 30000 });
  if (result.error || result.status !== 0) {
    console.error('Não foi possível consultar os logs Railway; confira a sessão CLI e os IDs do serviço.');
    process.exitCode = 1;
    return;
  }
  const scoped = scopeTraceEntries(parseTraceLines(result.stdout.split('\n'), id), tenantId);
  const matches = scoped.entries;
  if (scoped.discarded) console.error(scoped.ambiguous
    ? 'Código de suporte ambíguo; informe --tenant.'
    : 'Eventos fora do tenant solicitado foram omitidos.');
  if (!matches.length) {
    console.log(`Nenhum log estruturado encontrado para ${id} nas últimas ${process.env.KOMA_TRACE_SINCE || '24h'}.`);
    process.exitCode = 1;
    return;
  }
  for (const entry of matches) {
    console.log(JSON.stringify({
      timestamp: entry.timestamp, request_id: entry.request_id, event: entry.event,
      method: entry.method, path: entry.path, status: entry.status_code,
      duration_ms: entry.duration_ms, instance: entry.instance, deployment_sha: entry.deployment_sha ?? null,
      restaurante_id: entry.restaurante_id, exception_type: entry.exception_type,
    }));
  }
}

if (process.argv[1]?.endsWith('ops-trace.mjs')) main();
