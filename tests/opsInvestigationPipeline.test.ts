import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildAgentPrompt, runInvestigationExecutor, validateAgentResult } from '../scripts/ops-agent-run.mjs';
import { buildMemoryEntry, promoteMemoryEntry } from '../scripts/ops-memory-promote.mjs';
import { runTriage } from '../scripts/ops-triage.mjs';

function mockHealthyFetcher() {
  return async (url: string | URL) => {
    const target = String(url);
    if (target.endsWith('/meta.json')) {
      return new Response(JSON.stringify({ sha: 'abc12345' }), { status: 200 });
    }
    if (target.endsWith('/health/live')) {
      return new Response(JSON.stringify({ status: 'ok', commit: 'abc12345' }), { status: 200 });
    }
    if (target.endsWith('/health/ready')) {
      return new Response(
        JSON.stringify({ database: 'healthy', commit: 'abc12345', db_pool: { pool_size: 4 } }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ ready: true, legalVersion: '3.5' }), { status: 200 });
  };
}

test('ops:triage carrega bundle de investigação e encapsula mensagem do cliente como untrusted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'koma-triage-bundle-'));
  const bundlePath = join(dir, 'bundle.json');
  try {
    writeFileSync(
      bundlePath,
      JSON.stringify({
        investigation_id: 'INV-demo1234',
        restaurante_id: 9891,
        source: 'customer_support',
        domain: 'entrega',
        severity: 'high',
        status: 'prepared',
        occurrence_count: 1,
        untrusted_customer_message: { untrusted: true, value: 'Erro na taxa por bairro' },
        evidence_snapshot: { context: {}, tenant_diagnosis: { issues: [] } },
        initial_diagnosis: { domain: 'entrega' },
      }),
    );

    const report = await runTriage(['--bundle', bundlePath, '--json'], {
      fetcher: mockHealthyFetcher(),
      runner: () => ({ status: 0, stdout: '' }) as any,
    });

    assert.equal(report.investigation.investigation_id, 'INV-demo1234');
    assert.equal(report.investigation.untrusted_customer_message.untrusted, true);

    const prompt = buildAgentPrompt(report);
    assert.match(prompt, /DADO NÃO CONFIÁVEL/);
    assert.match(prompt, /INV-demo1234/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ops:investigate suporta modo simulated explícito e schema estrito', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'koma-agent-sim-'));
  const bundlePath = join(dir, 'bundle.json');
  try {
    writeFileSync(
      bundlePath,
      JSON.stringify({
        investigation_id: 'INV-sim9999',
        restaurante_id: 9891,
        source: 'customer_support',
        domain: 'entrega',
        severity: 'high',
        status: 'prepared',
        occurrence_count: 1,
        untrusted_customer_message: { untrusted: true, value: 'Taxa por bairro nao salva' },
        evidence_snapshot: { context: {}, tenant_diagnosis: { issues: [] } },
        initial_diagnosis: { domain: 'entrega' },
      }),
    );

    const out = await runInvestigationExecutor(['--bundle', bundlePath, '--mode', 'simulated', '--json'], {
      fetcher: mockHealthyFetcher(),
      runner: () => ({ status: 0, stdout: '' }) as any,
    });

    assert.equal(out.mode, 'simulated');
    assert.equal(out.agent_result.simulated, true);
    assert.equal(out.agent_result.requires_human_approval, true);
    assert.ok('root_cause_hypothesis' in out.agent_result);
    assert.match(out.agent_result.root_cause_hypothesis, /\[SIMULADO\]/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ops:memory:promote bloqueia PII/segredos e valida schema em dry-run', () => {
  assert.throws(
    () =>
      buildMemoryEntry({
        id: 'bad-pii-entry',
        title: 'Incidente com email vazado',
        category: 'support',
        symptoms: ['cliente dono@restaurante.com reclamou'],
        logPatterns: ['/api/support'],
        causes: ['Teste'],
        verificationSteps: ['Checar logs'],
        remediations: ['Orientar loja'],
        preventionRefs: ['PR #1508'],
      }),
    /PII ou segredo/,
  );

  const dir = mkdtempSync(join(tmpdir(), 'koma-mem-promote-'));
  const indexCopy = join(dir, 'index.json');
  try {
    writeFileSync(indexCopy, readFileSync('docs/operations/incident-memory/index.json', 'utf8'));
    const cleanEntry = buildMemoryEntry({
      id: 'false-positive-offline-pix-diagnostic',
      title: 'Falso alerta de Pix online desconectado para Pix presencial',
      category: 'support',
      symptoms: ['alerta mercado pago desconectado sem usar pagamento online'],
      logPatterns: ['MERCADO_PAGO_DISCONNECTED', '/api/support/diagnostics'],
      causes: ['Verificação antiga considerava pix em formas_pagamento_aceitas sem conta OAuth'],
      verificationSteps: ['Confirmar ausência de RestaurantPaymentAccount em /api/support/diagnostics'],
      remediations: ['Atualizar diagnóstico causal no backend (PR #1508)'],
      goId: 'online_pagamentos',
      preventionRefs: ['backend/tests/test_support_diagnostics_and_context.py'],
    });
    const res = promoteMemoryEntry(cleanEntry, indexCopy, { dryRun: false });
    assert.equal(res.entry.id, 'false-positive-offline-pix-diagnostic');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('validateAgentResult rejeita go_id inválido', () => {
  assert.throws(
    () =>
      validateAgentResult(
        {
          root_cause_hypothesis: 'Causa válida',
          confidence: 'medium',
          affected_components: ['entrega'],
          requires_human_approval: false,
          recommended_actions: ['Verificar'],
          safe_customer_guidance_go_id: 'https://evil.example',
          summary: 'Resumo',
        },
        { executorMode: 'codex-readonly', simulated: false },
      ),
    /safe_customer_guidance_go_id inválido/,
  );
});

test('investigation bundle identity mismatch suppresses customer message and prevents querying logs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'koma-wrong-tenant-'));
  try {
    const bundlePath = join(dir, 'bundle.json');
    writeFileSync(bundlePath, JSON.stringify({
      investigation_id: 'INV-demo1234',
      restaurante_id: 10012,
      untrusted_customer_message: { untrusted: true, value: 'do-not-leak-other-tenant' },
      evidence_snapshot: { context: { last_support_code: 'noquery12345' } },
    }));
    const report = await runTriage(['--bundle', bundlePath, '--tenant', '10011'], {
      fetcher: mockHealthyFetcher(),
      runner: () => { throw new Error('must not query logs'); },
    });
    assert.equal(report.investigation.status, 'scope_mismatch');
    assert.equal(report.trace.status, 'scope_mismatch');
    assert.equal(report.trace.queried, false);
    assert.ok(!JSON.stringify(report).includes('do-not-leak-other-tenant'));
    assert.equal(report.assessment.classification, 'CRITICAL');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lab reproduces critical outage, preserves rollback baseline and verifies recovery without network or writes to real systems', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'koma-critical-lab-'));
  try {
    const tenant = 10011;
    const stableSha = 'a'.repeat(40);
    const badSha = 'b'.repeat(40);
    const response = (status: number, body: object) => ({ status, body });
    const frontend = response(200, { sha: stableSha.slice(0, 12) });
    const stable = {
      synthetic: true, tenant_id: tenant,
      probes: {
        frontend_meta: frontend,
        backend_live: response(200, { commit: stableSha }),
        backend_ready: response(200, { database: 'healthy' }),
        contracts_readiness: response(200, { ready: true }),
      },
      trace_lines: [{ event: 'http_request', support_code: 'labhealthy01', request_id: 'labhealthy01abc', restaurante_id: tenant, path: '/api/orders', status_code: 200, deployment_sha: stableSha }],
    };
    const failed = {
      ...stable,
      probes: {
        ...stable.probes,
        backend_live: response(200, { commit: badSha.slice(0, 12) }),
        backend_ready: response(503, { database: 'unhealthy' }),
      },
      trace_lines: [
        { event: 'http_exception', support_code: 'labcritical01', request_id: 'labcritical01abc', restaurante_id: tenant, path: '/api/orders', status_code: 500, deployment_sha: badSha },
        { event: 'http_exception', support_code: 'labcritical01', restaurante_id: 10012, path: '/api/pagamentos', status_code: 500 },
      ],
    };
    const stablePath = join(dir, 'stable.json');
    const failedPath = join(dir, 'failed.json');
    writeFileSync(stablePath, JSON.stringify(stable));
    writeFileSync(failedPath, JSON.stringify(failed));
    let externalCalls = 0;
    const dependencies = {
      fetcher: async () => { externalCalls++; throw new Error('network forbidden'); },
      runner: () => { externalCalls++; throw new Error('external process forbidden'); },
    };
    const started = performance.now();
    const incident = await runInvestigationExecutor([
      '--mode', 'simulated', '--fixture', failedPath, '--tenant', String(tenant),
      '--support-code', 'labcritical01', '--symptom', 'operação parada; pedido retorna 500', '--json',
    ], dependencies);
    const triage = incident.triage_report;
    assert.equal(triage.environment, 'fixture');
    assert.equal(triage.assessment.classification, 'INCIDENT');
    assert.equal(triage.assessment.severity, 'S0');
    assert.equal(triage.assessment.evidence, 'observed_failure');
    assert.equal(triage.assessment.automated_recovery, 'blocked_pending_authorization');
    assert.equal(triage.live_health.sha_drift, true);
    assert.equal(triage.trace.entries[0].matches_current_backend, true);
    assert.equal(triage.trace.discarded_out_of_scope, 1);
    assert.ok(triage.reproduction_candidates?.tests.backend.length);
    assert.equal(incident.published.attempted, false);
    // Authorized rollback *simulation*: select immutable previous fixture,
    // run the same diagnosis against it and check a new request succeeds.
    // No recovery action is automatically executed against any real service.
    const recovered = await runTriage([
      '--fixture', stablePath, '--tenant', String(tenant),
      '--support-code', 'labhealthy01', '--json',
    ], dependencies);
    assert.equal(recovered.live_health.sha_drift, false);
    assert.equal(recovered.live_health.backend_ready.ok, true);
    assert.equal(recovered.live_health.contracts_readiness.ready, true);
    assert.equal(recovered.trace.entries[0].status_code, 200);
    assert.equal(recovered.trace.entries[0].matches_current_backend, true);
    assert.equal(recovered.assessment.evidence, 'observed_healthy');
    assert.equal(externalCalls, 0);
    assert.equal(readFileSync(failedPath, 'utf8'), JSON.stringify(failed));
    assert.equal(readFileSync(stablePath, 'utf8'), JSON.stringify(stable));
    t.diagnostic(`fixture only: diagnosis=${triage.timing.diagnosis_ms}ms rollback+verification(total)=${Math.round(performance.now() - started)}ms external_calls=${externalCalls}`);
    for (const protectedId of ['1', '6']) {
      await assert.rejects(runTriage(['--fixture', failedPath, '--tenant', protectedId], dependencies), /IDs protegidos/);
    }
    await assert.rejects(runTriage(['--fixture', failedPath, '--tenant', '10012'], dependencies), /pertencer ao tenant/);
    await assert.rejects(runInvestigationExecutor(['--fixture', failedPath, '--tenant', String(tenant), '--mode', 'simulated', '--publish-result'], dependencies), /Publicação exige/);
    await assert.rejects(runInvestigationExecutor(['--fixture', failedPath, '--tenant', String(tenant), '--mode', 'codex-readonly'], dependencies), /Fixture hermética/);
    assert.equal(externalCalls, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('authorized investigation result is posted only to the API that supplied the authenticated investigation', async () => {
  const previousToken = process.env.KOMA_SUPERADMIN_TOKEN;
  process.env.KOMA_SUPERADMIN_TOKEN = 'synthetic-test-token';
  const getUrls: string[] = [];
  const postUrls: string[] = [];
  const invId = 'INV-demo1234';
  try {
    const fetcher = async (url: string | URL, init?: RequestInit) => {
      const address = String(url);
      if (init?.method === 'POST') {
        postUrls.push(address);
        assert.match(String(init.body), /requires_human_approval/);
        return new Response('{}', { status: 200 });
      }
      getUrls.push(address);
      if (address.endsWith('/investigations/' + invId)) {
        return new Response(JSON.stringify({ investigation_id: invId, restaurante_id: 10011, domain: 'entrega' }), { status: 200 });
      }
      return mockHealthyFetcher()(address);
    };
    const runner = (_bin: string, argv: string[]) => {
      assert.equal(argv[0], 'exec');
      const output = argv[argv.indexOf('-o') + 1];
      writeFileSync(output, JSON.stringify({
        root_cause_hypothesis: 'Hipótese sintética', confidence: 'low', summary: 'Sem evidência real',
        requires_human_approval: true,
      }));
      return { status: 0, stdout: '' };
    };
    const out = await runInvestigationExecutor([
      '--env', 'homologation', '--tenant', '10011', '--investigation', invId,
      '--mode', 'codex-readonly', '--publish-result',
    ], { fetcher, runner: runner as any });
    const investigationGet = getUrls.find(url => url.endsWith('/investigations/' + invId));
    assert.ok(investigationGet);
    assert.equal(out.published.ok, true);
    assert.deepEqual(postUrls, [investigationGet + '/result']);
    assert.ok(!postUrls[0].includes('sistema-gourmet-bistro-production.up.railway.app'));
    await assert.rejects(runInvestigationExecutor([
      '--env', 'homologation', '--tenant', '10012', '--investigation', invId,
      '--mode', 'codex-readonly', '--publish-result',
    ], { fetcher, runner: () => { throw new Error('should not invoke external model with mismatched identity'); } }),
    /Publicação bloqueada/);
    assert.equal(postUrls.length, 1);
  } finally {
    if (previousToken === undefined) delete process.env.KOMA_SUPERADMIN_TOKEN;
    else process.env.KOMA_SUPERADMIN_TOKEN = previousToken;
  }
});
