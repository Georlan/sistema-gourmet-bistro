#!/usr/bin/env node
/**
 * Catálogo unificado e somente leitura dos pontos de entrada operacionais,
 * de smoke, verificação e manutenção assistida por IA do KÔMA.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const OPS_CATALOG_SCHEMA_VERSION = '1.0';

export const OPS_ENTRYPOINTS = Object.freeze([
  {
    npmScript: 'ops:help',
    file: 'scripts/ops-index.mjs',
    category: 'discovery',
    safety: 'read-only',
    auth: 'none',
    ciContract: null,
    summary: 'Lista pontos de entrada operacionais, nível de segurança e pré-requisitos.',
  },
  {
    npmScript: 'ops:locate',
    file: 'scripts/ops-locate.mjs',
    category: 'locate',
    safety: 'read-only',
    auth: 'none',
    ciContract: null,
    summary: 'Localiza arquivos, rotas FastAPI e testes por sintoma ou domínio (~60-90ms).',
  },
  {
    npmScript: 'ops:preflight',
    file: 'scripts/support-preflight.mjs',
    category: 'workflow',
    safety: 'preview-and-apply',
    auth: 'gh CLI para --ship; nenhuma para baseline/watch-deploy',
    ciContract: null,
    summary: 'Baseline de produção, criação/limpeza de worktree isolado, PR seguro (--ship) e watch de deploy.',
  },
  {
    npmScript: 'focus:check',
    file: 'scripts/focus-check.mjs',
    category: 'verification',
    safety: 'read-only',
    auth: 'none',
    ciContract: '.github/workflows/quality-gate.yml',
    summary: 'Validação focal pré-PR (lint, test:unit, build, pytest afetado e --e2e opcional).',
  },
  {
    npmScript: 'ops:doctor',
    file: 'scripts/ops-doctor.mjs',
    category: 'health',
    safety: 'read-only',
    auth: 'railway CLI opcional (--deep e freshness de backup)',
    ciContract: null,
    summary: 'Diagnóstico de saúde pública, pool PostgreSQL, WebSocket, smoke e backup.',
  },
  {
    npmScript: 'ops:triage',
    file: 'scripts/ops-triage.mjs',
    category: 'triage',
    safety: 'read-only',
    auth: 'railway CLI opcional para trace; KOMA_SUPERADMIN_TOKEN opcional para INV-*',
    ciContract: null,
    summary: 'Triagem read-only estruturada (schema 1.0) com proteção untrusted e incident-memory.',
  },
  {
    npmScript: 'ops:trace',
    file: 'scripts/ops-trace.mjs',
    category: 'triage',
    safety: 'read-only',
    auth: 'railway CLI autenticado',
    ciContract: null,
    summary: 'Correlaciona request_id ou support_code nos logs estruturados Railway.',
  },
  {
    npmScript: 'ops:investigate',
    file: 'scripts/ops-agent-run.mjs',
    category: 'triage',
    safety: 'read-only',
    auth: 'codex CLI para --mode codex-readonly; KOMA_SUPERADMIN_TOKEN para --publish-result',
    ciContract: null,
    summary: 'Executa investigação read-only (dry-run, simulated ou codex-readonly) sobre pacote de triagem.',
  },
  {
    npmScript: 'ops:memory:promote',
    file: 'scripts/ops-memory-promote.mjs',
    category: 'memory',
    safety: 'preview-and-apply',
    auth: 'none (gravação local versionada em PR)',
    ciContract: 'tests/incidentMemorySchema.test.ts',
    summary: 'Promove entrada verificada sem PII/segredos para docs/operations/incident-memory/index.json.',
  },
  {
    npmScript: 'smoke:prod',
    file: 'scripts/production-smoke.mjs',
    category: 'smoke',
    safety: 'read-only',
    auth: 'none (somente GET/OPTIONS)',
    ciContract: '.github/workflows/production-smoke.yml + .github/workflows/production-deploy-gate.yml',
    summary: 'Smoke não destrutivo de produção (health, readiness jurídica, assets hashed, 404 real e CORS).',
  },
  {
    npmScript: 'ops:backup',
    file: 'scripts/check-backup-freshness.mjs',
    category: 'health',
    safety: 'read-only',
    auth: 'railway CLI autenticado',
    ciContract: '.github/workflows/backup-freshness-monitor.yml',
    summary: 'Verifica frescor e integridade do último backup Postgres S3 via logs Railway.',
  },
  {
    npmScript: 'ops:mcp:soak',
    file: 'scripts/mcp-continuity-soak.mjs',
    category: 'health',
    safety: 'read-only',
    auth: 'none para --preflight; OAuth session-file para --authenticated-continuity',
    ciContract: null,
    summary: 'Verifica descoberta OAuth/MCP e desafio 401 sem injetar keep-alive artificial.',
  },
  {
    npmScript: 'ops:onboarding',
    file: 'scripts/ops-onboarding.mjs',
    category: 'provisioning',
    safety: 'preview-and-apply',
    auth: 'KOMA_SUPERADMIN_TOKEN (dispensado em --dry-run)',
    ciContract: null,
    summary: 'Prévia (--dry-run) e acionamento de janela QA ou convite contratual para tenant não-ID6.',
  },
  {
    npmScript: 'ops:provision',
    file: 'scripts/koma-provision.mjs',
    category: 'provisioning',
    safety: 'preview-and-apply',
    auth: 'KOMA_AGENT_READ_TOKEN (--dry-run) ou KOMA_PROVISIONING_API_TOKEN (--apply)',
    ciContract: null,
    summary: 'Provisionamento expresso idempotente com prévia obrigatória e acesso QA provisório.',
  },
  {
    npmScript: 'ops:deprovision',
    file: 'scripts/koma-deprovision.mjs',
    category: 'provisioning',
    safety: 'preview-and-apply',
    auth: 'KOMA_AGENT_READ_TOKEN (--dry-run/--verify) ou KOMA_OFFBOARDING/DEPROVISIONING_API_TOKEN',
    ciContract: null,
    summary: 'Offboarding ou qa_purge auditado com dry-run, fingerprint e verificação residual.',
  },
  {
    npmScript: 'capacity:smoke',
    file: 'scripts/capacity-smoke.mjs',
    category: 'capacity',
    safety: 'isolated-qa-only',
    auth: 'KOMA_CAPACITY_API_URL + KOMA_CAPACITY_ALLOW_HOST (recusa produção)',
    ciContract: 'tests/capacitySmokeSafety.test.ts',
    summary: 'Smoke de carga GET read-only estritamente bloqueado contra produção.',
  },
  {
    npmScript: 'capacity:five-tenants',
    file: 'scripts/capacity-five-tenants.mjs',
    category: 'capacity',
    safety: 'isolated-qa-only',
    auth: 'railway CLI + KOMA_CAPACITY_PASSWORD_FILE (recusa produção)',
    ciContract: 'tests/capacityFiveTenantsSafety.test.ts',
    summary: 'Teste multi-tenant isolado em homologação com WebSocket e pedidos QA.',
  },
  {
    npmScript: 'audit:perf',
    file: 'scripts/audit-cashier-loading.mjs',
    category: 'verification',
    safety: 'read-only',
    auth: 'none (requer npm run build prévio)',
    ciContract: '.github/workflows/quality-gate.yml',
    summary: 'Audita orçamento de bundle crítico do Caixa e do Cardápio em dist/.',
  },
  {
    npmScript: 'audit:light',
    file: 'scripts/light_mode_contrast_check.mjs',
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

  for (const entry of OPS_ENTRYPOINTS) {
    if (!(entry.npmScript in scripts)) {
      missingScripts.push(entry.npmScript);
    }
    if (!existsSync(resolve(cwd, entry.file))) {
      missingFiles.push(entry.file);
    }
  }
  return {
    ok: missingScripts.length === 0 && missingFiles.length === 0,
    missingScripts,
    missingFiles,
    total: OPS_ENTRYPOINTS.length,
  };
}

function formatTextCatalog() {
  const lines = [
    `KÔMA Ops Catalog (schema ${OPS_CATALOG_SCHEMA_VERSION}) — ${OPS_ENTRYPOINTS.length} pontos de entrada`,
    '',
  ];
  for (const entry of OPS_ENTRYPOINTS) {
    lines.push(`- npm run ${entry.npmScript} [${entry.safety}] (${entry.category})`);
    lines.push(`    ${entry.summary}`);
    lines.push(`    Arquivo: ${entry.file} | Auth: ${entry.auth}${entry.ciContract ? ` | CI: ${entry.ciContract}` : ''}`);
  }
  lines.push('');
  lines.push('Docs canônicos: docs/operations/ai-maintenance-and-conversational-ops.md | docs/operations/support/ai-investigation-protocol.md');
  return lines.join('\n');
}

function main() {
  const args = new Set(process.argv.slice(2));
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
