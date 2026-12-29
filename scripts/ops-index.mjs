#!/usr/bin/env node
/**
 * Catálogo unificado de descoberta e despachante por lista explícita dos pontos de entrada
 * operacionais, de smoke, verificação e manutenção assistida por IA do KÔMA.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const OPS_CATALOG_SCHEMA_VERSION = '1.1';

const catalogDraftCLI = 'scripts/koma-catalog-draft.mjs';
const hasCatalogDraftCLI = existsSync(new URL('./koma-catalog-draft.mjs', import.meta.url));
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
    safety: 'preview-and-apply',
    auth: 'codex CLI para --mode codex-readonly; KOMA_SUPERADMIN_TOKEN para --publish-result',
    ciContract: null,
    summary: 'Investigação somente leitura por padrão; --publish-result é escrita explícita no caso de suporte, não recuperação de produção.',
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
    auth: 'KOMA_SUPERADMIN_TOKEN (dispensado apenas em prévia offline)',
    ciContract: null,
    summary: 'Prévia (--dry-run) e janela QA ou convite contratual (IDs explícitos; sem trial automático pelo agente).',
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
    summary: 'Provisionamento expresso com prévia, chave de idempotência e acesso QA provisório.',
  },
  ...(hasCatalogDraftCLI ? [{
    id: 'ops:catalog-draft',
    npmScript: null,
    command: 'node scripts/koma-catalog-draft.mjs',
    file: catalogDraftCLI,
    defaultArgs: [],
    category: 'catalog',
    safety: 'preview-and-apply',
    auth: 'JWT Super Admin existente com catalog:maintenance; MCP continua somente leitura',
    ciContract: null,
    summary: 'Descobrir, preparar, confirmar e conferir rascunho aditivo de catálogo sem publicação.',
  }] : []),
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

// A descoberta nunca executa comandos nem autoriza ações; a API/CLI canônica
// continua dona de validação, RBAC, idempotência e auditoria.
export const OPS_INTENTS = Object.freeze([
  {
    id: 'catalog.draft',
    keywords: ['cadastro', 'cadastre', 'cadastrar', 'importar', 'importe', 'cardápio', 'foto', 'pdf', 'produto', 'preço', 'complemento', 'catalog', 'menu'],
    summary: 'Preparar itens novos pausados a partir de cardápio parcial; nunca substituir o catálogo por ausência.',
    command: hasCatalogDraftCLI ? 'ops:catalog-draft' : null,
    input: hasCatalogDraftCLI ? ['--restaurant-id ID', '--source <foto/PDF>', '--input <extração feita pela IA>', '--out <arquivo privado>', 'cardapio_id quando houver mais de um possível destino']
      : ['tenant autenticado', 'cardapio_id', 'products (extraídos pelo agente)'],
    auth: hasCatalogDraftCLI ? 'JWT do restaurante com catalogo:administrar (painel); sessão Super Admin com catalog:maintenance (CLI)' : 'JWT do restaurante com catalogo:administrar',
    read: ['GET /produtos/menus', 'GET /produtos/catalogo', ...(hasCatalogDraftCLI ? ['GET /api/super-admin/catalog-assistance/{tenant_id}/draft-context'] : [])],
    preview: hasCatalogDraftCLI ? 'Painel: POST /produtos/importar/rascunho sem confirmacao. CLI: preview --restaurant-id ID --source <arquivo> --input <extração> --out <plano>.' : 'POST /produtos/importar/rascunho sem confirmacao',
    apply: hasCatalogDraftCLI ? 'Após confirmação explícita, CLI apply --restaurant-id ID --preview <plano> --confirm <confirmacao> ou mesmo corpo HTTP com confirmacao devolvida pela prévia.' : 'Após confirmação explícita, enviar o mesmo corpo HTTP com confirmacao devolvida pela prévia.',
    verify: 'Reler catálogo e verificar recibo, campos de produtos, famílias e opções ativas dos grupos contra a prévia aprovada; ativação/publicação são operações independentes.',
    retry: 'Se a aplicação ficou incerta, releia e repita a mesma confirmação assinada para recuperar o recibo. Só gere nova prévia após conflito 409 com necessidade confirmada de nova intenção; nunca use replace.',
  },
  {
    id: 'catalog.existing',
    keywords: ['corrija', 'corrigir', 'altere', 'alterar', 'ajuste', 'ajustar', 'reajuste', 'atualize', 'preços', 'produtos', 'adicione', 'complementos', 'vincule', 'vincular'],
    summary: 'Editar produtos ou complementos existentes, não importar novos rascunhos.',
    command: null,
    input: ['tenant autenticado', 'IDs dos produtos e valores atuais', 'alterações desejadas'],
    auth: 'JWT do restaurante com catalogo:administrar; sessão e tenant precisam ser conferidos',
    read: ['GET /produtos/catalogo', 'GET /produtos/menus'],
    preview: 'Resolver IDs, preços atuais, vínculos e proposta. A rota de edição em lote existente não oferece o contrato de confirmação vinculada exigido para despacho automatizado.',
    apply: 'Não despachável por agente neste contrato. Preservar a operação manual proprietária de /produtos/edicao-lote; não substituir por catalog.draft ou replace.',
    verify: 'Reler os produtos e vínculos no catálogo autorizado.',
    retry: 'Não repetir mutação incerta; conferir e solicitar nova autorização se necessário.',
  },
  {
    id: 'configuration.presential',
    keywords: ['configuração', 'configurar', 'configure', 'atendimento', 'presencial', 'consumo local', 'salão', 'modalidade', 'config'],
    summary: 'Alterar apenas a modalidade de atendimento presencial no tenant autenticado.',
    command: null,
    input: ['tenant_id autenticado', 'enabled (boolean)', 'expected_order_types (leitura atual)'],
    auth: 'JWT admin/gerente do restaurante com configuracoes:administrar; proibido em suporte read-only',
    read: ['GET /caixa/configuracoes'],
    preview: 'Comparar os valores atuais e desejados, vincular tenant e expected_order_types à prévia antes de confirmar.',
    apply: 'PUT /caixa/configuracoes/atendimento-presencial com enabled e expected_order_types após confirmação.',
    verify: 'GET /caixa/configuracoes; comprovar modalidades e nenhuma mudança nas demais.',
    retry: 'Conferir estado; conflito 409 exige nova prévia. Não usar PUT genérico para contornar o controle de concorrência.',
  },
  {
    id: 'configuration.read',
    keywords: ['configuração', 'configurar', 'configure', 'entrega', 'taxa', 'horário', 'delivery', 'aparência', 'config'],
    summary: 'Consultar configurações; localizar a rota especializada antes de qualquer alteração.',
    command: null,
    input: ['tenant_id autenticado'],
    auth: 'JWT do restaurante; mutações exigem permissão específica de cada rota',
    read: ['GET /caixa/configuracoes', 'GET /api/cardapio-digital/config'],
    preview: 'Mapear campo e validar versão, escopo e rota proprietária.',
    apply: 'Não despachável como escrita genérica; alterações sem precondição canônica precisam de execução/revisão humana.',
    verify: 'Reler a rota proprietária.',
    retry: 'Não repetir mutação incerta sem prova do estado; pagamentos e credenciais fora do escopo.',
  },
  {
    id: 'onboarding.provision',
    keywords: ['onboarding', 'implantação', 'provisionar', 'criar', 'nova loja', 'restaurante', 'cadastro'],
    summary: 'Preparar loja nova com blueprint; não publicar, iniciar trial ou enviar convite automaticamente.',
    command: 'ops:provision',
    input: ['--input ou --stdin', '--dry-run', '--idempotency-key estável para aplicar', '--temporary-access quando necessário'],
    auth: 'agent:read (prévia) / agent:provision (aplicar)',
    read: ['GET /api/provisioning/tenants', 'GET /api/provisioning/tenants/{id}/readiness'],
    preview: 'node scripts/koma-provision.mjs --input <briefing> --dry-run --json',
    apply: 'Após confirmar briefing e destino, --apply com a mesma chave de idempotência; não usar credencial de leitura para escrever.',
    verify: 'GET /api/provisioning/tenants/{id}/readiness e links da API.',
    retry: 'Mesmo briefing, destino, arquivo privado e chave conforme contrato de provisionamento.',
  },
  {
    id: 'onboarding.qa',
    keywords: ['onboarding', 'implantação', 'homologação', 'qa', 'janela', 'teste', 'convite', 'contrato'],
    summary: 'Consultar liberação/QA; abertura e encerramento separados de contrato/trial.',
    command: 'ops:onboarding',
    input: ['qa-start | qa-end | contract-invite', 'tenant_id', '--reason', '--dry-run --plan-file PATH'],
    auth: 'sessão Super Admin existente com tenants:read e onboarding:manage; convite exige commercial:read e commercial:manage',
    read: ['GET /api/super-admin/onboarding/restaurantes/{id}/release'],
    preview: 'ops:onboarding <ação> <id> --dry-run --plan-file PATH com sessão autenticada; a prévia offline não é aplicável.',
    apply: 'Mesmo comando/argumentos com --apply --plan-file PATH --fingerprint SHA --confirm CONFIRMAR após aprovação; convite exige decisão comercial própria.',
    verify: 'Reler release/operationalQa; convite tem verificação comercial própria.',
    retry: 'Não reiniciar janela ou reenviar convite automaticamente após timeout.',
  },
  {
    id: 'support.investigate',
    keywords: ['erro', 'bug', 'incidente', 'suporte', 'print', 'falha', 'request_id', 'support_code', 'crítico'],
    summary: 'Localizar, classificar e investigar; diagnóstico não autoriza correção.',
    command: 'ops:triage',
    input: ['relato ou código de suporte', 'tenant quando conhecido', 'ambiente e SHA quando disponíveis'],
    auth: 'Railway leitura opcional; sessão Super Admin somente quando caso autorizado',
    read: ['ops:locate', 'ops:doctor', 'ops:trace', 'ops:triage', 'ops:investigate'],
    preview: 'Triagem read-only e reprodução em ambiente sintético.',
    apply: 'PR focal e gates; nenhuma recuperação autônoma em dados reais, pagamentos, RLS ou migrations destrutivas.',
    verify: 'focus:check, teste de regressão, CI e smoke após publicação autorizada.',
    retry: 'Reclassificar; nunca tratar falta de logs como recuperação comprovada.',
  },
]);

function normalizeIntent(value) {
  return String(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9_]+/g, ' ').trim();
}

export function findOpsIntents(query) {
  const terms = new Set(normalizeIntent(query).split(' ').filter(term => term.length >= 2));
  return OPS_INTENTS.map(intent => ({
    intent,
    score: [...new Set(intent.keywords.flatMap(key => normalizeIntent(key).split(' ')))].filter(term => terms.has(term)).length,
  })).filter(match => match.score > 0)
    .sort((a, b) => b.score - a.score || a.intent.id.localeCompare(b.intent.id))
    .map(match => match.intent);
}

export function verifyOpsCatalog(cwd = process.cwd()) {
  const pkg = JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8'));
  const scripts = pkg.scripts || {};
  const missingScripts = [];
  const missingFiles = [];
  const coveredNpmScripts = new Set();
  const ids = new Set(OPS_ENTRYPOINTS.map(entry => entry.id));
  const invalidIntents = OPS_INTENTS.filter(intent => intent.command && !ids.has(intent.command)).map(intent => intent.id);
  const duplicateIds = ids.size !== OPS_ENTRYPOINTS.length;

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
    ok: missingScripts.length === 0 && missingFiles.length === 0 && uncoveredPkgOpsScripts.length === 0 && invalidIntents.length === 0 && !duplicateIds,
    invalidIntents,
    duplicateIds,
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
  // The direct legacy CLIs remain available; the agent-facing dispatcher may not
  // silently choose write mode or attempt deprovision without its server fingerprint.
  const flagValue = name => {
    const index = extraArgs.indexOf(name);
    return index >= 0 && typeof extraArgs[index + 1] === 'string' && !extraArgs[index + 1].startsWith('--');
  };
  const help = extraArgs.includes('--help') || extraArgs.includes('--h');
  if (!help && targetId === 'ops:provision') {
    if (extraArgs.includes('--dry-run') === extraArgs.includes('--apply')) {
      throw new Error('Provisionamento via agente exige --dry-run ou --apply explícito (não ambos).');
    }
    if (extraArgs.includes('--apply') && !extraArgs.includes('--handoff') && !flagValue('--idempotency-key')) {
      throw new Error('Provisionamento via agente exige --idempotency-key estável para aplicar.');
    }
  }
  if (!help && targetId === 'ops:deprovision' && extraArgs.includes('--execute') && !flagValue('--fingerprint')) {
    throw new Error('Desprovisionamento via agente exige --fingerprint retornado pela prévia.');
  }
  const args = [entry.file, ...entry.defaultArgs, ...extraArgs];
  return { entry, bin: process.execPath, args };
}

function formatTextCatalog() {
  const lines = [
    `KÔMA Ops Catalog (schema ${OPS_CATALOG_SCHEMA_VERSION}) — ${OPS_ENTRYPOINTS.length} pontos de entrada`,
    'Descobrir por intenção: node scripts/ops-index.mjs find "cadastrar foto do cardápio"',
    'Inspecionar contrato: node scripts/ops-index.mjs describe <id>',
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
  if (argv[0] === 'find') {
    const query = argv.slice(1).filter(arg => arg !== '--json').join(' ');
    const intents = findOpsIntents(query);
    console.log(JSON.stringify({ schema_version: OPS_CATALOG_SCHEMA_VERSION, query, intents, requires_confirmation: true }, null, 2));
    if (!intents.length) process.exitCode = 1;
    return;
  }
  if (argv[0] === 'describe') {
    const id = argv[1];
    const intent = OPS_INTENTS.find(item => item.id === id);
    const entrypoint = OPS_ENTRYPOINTS.find(item => item.id === (intent?.command || id));
    if (!intent && !entrypoint) throw new Error('ID desconhecido; use find ou --json.');
    console.log(JSON.stringify({ schema_version: OPS_CATALOG_SCHEMA_VERSION, intent, entrypoint, related_intents: OPS_INTENTS.filter(item => item.command === id) }, null, 2));
    return;
  }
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
      intents: OPS_INTENTS,
    }, null, 2));
    return;
  }
  console.log(formatTextCatalog());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
