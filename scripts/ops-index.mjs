#!/usr/bin/env node
/**
 * Catálogo unificado e despachante somente leitura dos pontos de entrada
 * operacionais, de smoke, verificação e manutenção assistida por IA do KÔMA.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const OPS_CATALOG_SCHEMA_VERSION = '1.0';

export const OPS_ENTRYPOINTS = Object.freeze([
  {
    id: 'ops:help',
    npmScript: null,
    command: 'node scripts/ops-index.mjs',
    file: 'scripts/ops-index.mjs',
    defaultArgs: [],
    category: 'discovery',
    safety: 'read-only',
    auth: 'none',
    ciContract: null,
    summary: 'Lista pontos de entrada operacionais, nível de segurança, pré-requisitos e permite despacho com `run <id>`.',
  },
  {
    id: 'ops:locate',
    npmScript: 'ops:locate',
    command: 'npm run ops:locate',
    file: 'scripts/ops-locate.mjs',
    defaultArgs: [],
    category: 'locate',
    safety: 'read-only',
    auth: 'none',
    ciContract: null,
    summary: 'Localiza arquivos, rotas FastAPI e testes por sintoma ou domínio (~60-90ms).',
  },
  {
    id: 'ops:preflight',
    npmScript: 'ops:preflight',
    command: 'npm run ops:preflight',
    file: 'scripts/support-preflight.mjs',
    defaultArgs: [],
    category: 'workflow',
    safety: 'preview-and-apply',
    auth: 'gh CLI para --ship; nenhuma para baseline/watch-deploy',
    ciContract: null,
    summary: 'Baseline de produção, criação/limpeza de worktree isolado, PR seguro (--ship) e watch de deploy.',
  },
  {
    id: 'focus:check',
    npmScript: 'focus:check',
    command: 'npm run focus:check',
    file: 'scripts/focus-check.mjs',
    defaultArgs: [],
    category: 'verification',
    safety: 'read-only',
    auth: 'none',
    ciContract: '.github/workflows/quality-gate.yml',
    summary: 'Validação focal pré-PR (lint, test:unit, build, pytest afetado e --e2e opcional).',
  },
  {
    id: 'ops:doctor',
    npmScript: 'ops:doctor',
    command: 'npm run ops:doctor',
    file: 'scripts/ops-doctor.mjs',
    defaultArgs: [],
    category: 'health',
    safety: 'read-only',
    auth: 'railway CLI opcional (--deep e freshness de backup)',
    ciContract: null,
    summary: 'Diagnóstico de saúde pública, pool PostgreSQL, WebSocket, smoke e backup.',
  },
  {
    id: 'ops:triage',
    npmScript: 'ops:triage',
    command: 'npm run ops:triage',
    file: 'scripts/ops-triage.mjs',
    defaultArgs: [],
    category: 'triage',
    safety: 'read-only',
    auth: 'railway CLI opcional para trace; KOMA_SUPERADMIN_TOKEN opcional para INV-*',
    ciContract: null,
    summary: 'Triagem read-only estruturada (schema 1.0) com proteção untrusted e incident-memory.',
  },
  {
    id: 'ops:trace',
    npmScript: 'ops:trace',
    command: 'npm run ops:trace',
    file: 'scripts/ops-trace.mjs',
    defaultArgs: [],
    category: 'triage',
    safety: 'read-only',
    auth: 'railway CLI autenticado',
    ciContract: null,
    summary: 'Correlaciona request_id ou support_code nos logs estruturados Railway.',
  },
  {
    id: 'ops:investigate',
    npmScript: 'ops:investigate',
    command: 'npm run ops:investigate',
    file: 'scripts/ops-agent-run.mjs',
    defaultArgs: [],
    category: 'triage',
    safety: 'read-only',
    auth: 'codex CLI para --mode codex-readonly; KOMA_SUPERADMIN_TOKEN para --publish-result',
    ciContract: null,
    summary: 'Executa investigação read-only (dry-run, simulated ou codex-readonly) sobre pacote de triagem.',
  },
  {
    id: 'ops:memory:promote',
    npmScript: 'ops:memory:promote',
    command: 'npm run ops:memory:promote',
    file: 'scripts/ops-memory-promote.mjs',
    defaultArgs: [],
    category: 'memory',
    safety: 'preview-and-apply',
    auth: 'none (gravação local versionada em PR)',
    ciContract: 'tests/incidentMemorySchema.test.ts',
    summary: 'Promove entrada verificada sem PII/segredos para docs/operations/incident-memory/index.json.',
  },
  {
    id: 'smoke:prod',
    npmScript: null,
    command: 'node scripts/production-smoke.mjs',
    file: 'scripts/production-smoke.mjs',
    defaultArgs: [],
    category: 'smoke',
    safety: 'read-only',
    auth: 'none (somente GET/OPTIONS)',
    ciContract: '.github/workflows/production-smoke.yml + .github/workflows/production-deploy-gate.yml',
    summary: 'Smoke não destrutivo de produção (health, readiness jurídica, assets hashed, 404 real, CORS e --json).',
  },
  {
    id: 'ops:backup',
    npmScript: null,
    command: 'node scripts/check-backup-freshness.mjs',
    file: 'scripts/check-backup-freshness.mjs',
    defaultArgs: [],
    category: 'health',
    safety: 'read-only',
    auth: 'railway CLI autenticado',
    ciContract: '.github/workflows/backup-freshness-monitor.yml',
    summary: 'Verifica frescor e integridade do último backup Postgres S3 via logs Railway.',
  },
  {
    id: 'ops:mcp:soak',
    npmScript: null,
    command: 'node scripts/mcp-continuity-soak.mjs --preflight',
    file: 'scripts/mcp-continuity-soak.mjs',
    defaultArgs: ['--preflight'],
    category: 'health',
    safety: 'read-only',
    auth: 'none para --preflight; OAuth session-file para --authenticated-continuity',
    ciContract: null,
    summary: 'Verifica descoberta OAuth/MCP e desafio 401 sem injetar keep-alive artificial.',
  },
  {
    id: 'ops:onboarding',
    npmScript: 'ops:onboarding',
    command: 'npm run ops:onboarding',
    file: 'scripts/ops-onboarding.mjs',
    defaultArgs: [],
    category: 'provisioning',
    safety: 'preview-and-apply',
    auth: 'KOMA_SUPERADMIN_TOKEN (dispensado em --dry-run)',
    ciContract: null,
    summary: 'Prévia (--dry-run) e acionamento de janela QA ou convite contratual para tenant não-ID6.',
  },
  {
    id: 'ops:provision',
    npmScript: null,
    command: 'node scripts/koma-provision.mjs',
    file: 'scripts/koma-provision.mjs',
    defaultArgs: [],
    category: 'provisioning',
    safety: 'preview-and-apply',
    auth: 'KOMA_AGENT_READ_TOKEN (--dry-run) ou KOMA_PROVISIONING_API_TOKEN (--apply)',
    ciContract: null,
    summary: 'Provisionamento expresso idempotente com prévia obrigatória e acesso QA provisório.',
  },
  {
    id: 'ops:deprovision',
    npmScript: null,
    command: 'node scripts/koma-deprovision.mjs',
    file: 'scripts/koma-deprovision.mjs',
    defaultArgs: [],
    category: 'provisioning',
    safety: 'preview-and-apply',
    auth: 'KOMA_AGENT_READ_TOKEN (--dry-run/--verify) ou KOMA_OFFBOARDING/DEPROVISIONING_API_TOKEN',
    ciContract: null,
    summary: 'Offboarding ou qa_purge auditado com dry-run, fingerprint e verificação residual.',
  },
  {
    id: 'capacity:smoke',
    npmScript: 'capacity:smoke',
    command: 'npm run capacity:smoke',
    file: 'scripts/capacity-smoke.mjs',
    defaultArgs: [],
    category: 'capacity',
    safety: 'isolated-qa-only',
    auth: 'KOMA_CAPACITY_API_URL + KOMA_CAPACITY_ALLOW_HOST (recusa produção)',
    ciContract: 'tests/capacitySmokeSafety.test.ts',
    summary: 'Smoke de carga GET read-only estritamente bloqueado contra produção.',
  },
  {
    id: 'capacity:five-tenants',
    npmScript: 'capacity:five-tenants',
    command: 'npm run capacity:five-tenants',
    file: 'scripts/capacity-five-tenants.mjs',
    defaultArgs: [],
    category: 'capacity',
    safety: 'isolated-qa-only',
    auth: 'railway CLI + KOMA_CAPACITY_PASSWORD_FILE (recusa produção)',
    ciContract: 'tests/capacityFiveTenantsSafety.test.ts',
    summary: 'Teste multi-tenant isolado em homologação com WebSocket e pedidos QA.',
  },
  {
    id: 'audit:perf',
    npmScript: 'audit:perf',
    command: 'npm run audit:perf',
    file: 'scripts/audit-cashier-loading.mjs',
    defaultArgs: [],
    category: 'verification',
    safety: 'read-only',
    auth: 'none (requer npm run build prévio)',
    ciContract: '.github/workflows/quality-gate.yml',
    summary: 'Audita orçamento de bundle crítico do Caixa e do Cardápio em dist/.',
  },
  {
    id: 'audit:light',
    npmScript: 'audit:light',
    command: 'npm run audit:light',
    file: 'scripts/light_mode_contrast_check.mjs',
    defaultArgs: [],
    category: 'verification',
    safety: 'read-only',
    auth: 'none',
    ciContract: null,
    summary: 'Verifica contraste de tokens em modo claro.',
  },
]);

export function verifyOpsCatalog(cwd = process.cwd()) {
  const pkg = JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8'));
  const scripts = pkg.scripts || {};
  const missingScripts = [];
  const missingFiles = [];
  const coveredNpmScripts = new Set();

  for (const entry of OPS_ENTRYPOINTS) {
    if (entry.npmScript) {
      coveredNpmScripts.add(entry.npmScript);
      if (!(entry.npmScript in scripts)) {
        missingScripts.push(entry.npmScript);
      }
    }
    if (!existsSync(resolve(cwd, entry.file))) {
      missingFiles.push(entry.file);
    }
  }

  const uncoveredPkgOpsScripts = Object.keys(scripts).filter(
    name => /^(ops:|capacity:|focus:check$|audit:)/.test(name) && !coveredNpmScripts.has(name),
  );

  return {
    ok: missingScripts.length === 0 && missingFiles.length === 0 && uncoveredPkgOpsScripts.length === 0,
    missingScripts,
    missingFiles,
    uncoveredPkgOpsScripts,
    total: OPS_ENTRYPOINTS.length,
  };
}

export function resolveDispatcherCommand(targetId, passthroughArgs = []) {
  const entry = OPS_ENTRYPOINTS.find(item => item.id === targetId);
  if (!entry) {
    throw new Error(`Ponto de entrada desconhecido: '${targetId}'. Rode 'node scripts/ops-index.mjs' para listar.`);
  }
  if (entry.id === 'ops:help') {
    throw new Error('Use `node scripts/ops-index.mjs` diretamente para listar o catálogo.');
  }
  const extraArgs = Array.isArray(passthroughArgs) ? passthroughArgs : [];
  const args = [entry.file, ...entry.defaultArgs, ...extraArgs];
  return { entry, bin: process.execPath, args };
}

function formatTextCatalog() {
  const lines = [
    `KÔMA Ops Catalog (schema ${OPS_CATALOG_SCHEMA_VERSION}) — ${OPS_ENTRYPOINTS.length} pontos de entrada`,
    'Despacho unificado: node scripts/ops-index.mjs run <id> [args...]',
    '',
  ];
  for (const entry of OPS_ENTRYPOINTS) {
    lines.push(`- ${entry.id} -> ${entry.command} [${entry.safety}] (${entry.category})`);
    lines.push(`    ${entry.summary}`);
    lines.push(`    Arquivo: ${entry.file} | Auth: ${entry.auth}${entry.ciContract ? ` | CI: ${entry.ciContract}` : ''}`);
  }
  lines.push('');
  lines.push('Docs canônicos: docs/operations/ai-maintenance-and-conversational-ops.md | docs/operations/support/ai-investigation-protocol.md');
  return lines.join('\n');
}

function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === 'run') {
    const targetId = argv[1];
    if (!targetId) {
      console.error('Uso: node scripts/ops-index.mjs run <id> [args...]');
      process.exitCode = 1;
      return;
    }
    const { bin, args } = resolveDispatcherCommand(targetId, argv.slice(2));
    const res = spawnSync(bin, args, { stdio: 'inherit' });
    process.exitCode = res.status ?? 1;
    return;
  }

  const args = new Set(argv);
  const check = verifyOpsCatalog(process.cwd());
  if (args.has('--verify') && !check.ok) {
    console.error(JSON.stringify(check, null, 2));
    process.exitCode = 1;
    return;
  }
  if (args.has('--json')) {
    console.log(JSON.stringify({
      schema_version: OPS_CATALOG_SCHEMA_VERSION,
      verification: check,
      entrypoints: OPS_ENTRYPOINTS,
    }, null, 2));
    return;
  }
  console.log(formatTextCatalog());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
