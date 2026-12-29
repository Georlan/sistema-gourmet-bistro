import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function makeSignedToken(overrides: Record<string, unknown> = {}) {
  const claims = {
    actor: 'qa-bot',
    role: 'support',
    tenant_id: 9803,
    target_id: 'draft-menu',
    action_key: 'SUPERADMIN_ASSISTED_CATALOG_DRAFT',
    params_hash: 'a'.repeat(64),
    exp: Math.floor(Date.now() / 1000) + 600,
    ...overrides,
  };
  return `${Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')}.${'c'.repeat(64)}`;
}

test('catalog agent uses discovery, confirms saved fingerprint and verifies persisted state without publication', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'koma-draft-cli-'));
  const file = join(dir, 'menu.pdf');
  const input = join(dir, 'extracted.json');
  const preview = join(dir, 'preview.json');
  writeFileSync(file, '%PDF-1.7\nsynthetic listing');
  writeFileSync(input, JSON.stringify({ reason: 'QA', products: [{ id: 'sopa', nome: 'Sopa', categoria_nome: 'Caldos', descricao: 'De legumes', preco: null }] }));
  const restaurant = { id: 9803, name: 'Laboratório', slug: 'laboratorio' };
  let writes = 0;
  let payload: any;
  let catalog: any[] = [];
  const group = { nome: 'Extras', tipo: 'opcional', min_selecoes: 0, max_selecoes: 1,
    regra_preco_meio_a_meio: 'maior_preco', produto_ids: ['sopa'], opcoes: [{ nome: 'Queijo', preco_adicional: 3, ativo: true }] };
  const family = { nome: 'Sopas', eixo: 'tamanho', variantes: { sopa: 'P' }, acao: 'criar_pausado' };
  const families = [{ id: 'family', nome: 'Sopas', eixo: 'tamanho', cardapio_id: 'draft-menu' }];
  const validToken = makeSignedToken();
  const unexpectedToken = makeSignedToken({ params_hash: 'f'.repeat(64) });
  let drift = '';
  let requests = 0;
  let draftPosts = 0;
  const server = createServer(async (req, res) => {
    requests++;
    assert.equal(req.headers.authorization, 'Bearer fake-qa-session');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const menu = { id: 'draft-menu', nome: 'Dia', publicado: true };
    let data: any;
    if (req.url === '/api/super-admin/catalog-assistance/9803/draft-context') {
      data = { restaurant, menus: [menu], categories: [], families: drift === 'family' ? [{ ...families[0], eixo: 'sabor' }] : families,
        products: drift === 'missing' ? [] : catalog.map(p => drift === 'description' ? { ...p, descricao: 'incorreta' } :
          drift === 'group-price' ? { ...p, modifier_groups: [{ ...p.modifier_groups[0], opcoes: [{ nome: 'Queijo', preco_adicional: 9 }] }] } : p) };
    } else {
      draftPosts++;
      assert.equal(req.url, '/api/super-admin/catalog-assistance/9803/draft');
      assert.equal(body.cardapio_id, menu.id);
      assert.match(body.source_sha256, /^[a-f0-9]{64}$/);
      assert.equal(body.products[0].preco, null);
      const item = { ...body.products[0], acao: 'criar_pausado', preco_pendente: true };
      payload = { restaurant, source_sha256: body.source_sha256, cardapio: menu, itens: [item],
        confirmacao: 'a'.repeat(64), familias: [family], modifier_groups: [{ grupo: group, acao: 'criar' }] };
      if (!body.impact_confirmation_token) data = { ...payload, status: 'previa', impact_confirmation_token: validToken };
      else if (drift === 'unexpected-preview') {
        data = { ...payload, status: 'previa', impact_confirmation_token: unexpectedToken };
      } else {
        assert.equal(body.impact_confirmation_token, validToken);
        if (!writes) {
          writes++;
          catalog = [{ ...item, cardapio_id: menu.id, preco: '0', ativo: false, familia_id: 'family', variacao_rotulo: 'P', modifier_groups: [{ ...group, id: 'group' }] }];
        }
        if (drift === 'lost') { req.socket.destroy(); return; }
        data = { ...payload, status: 'salvo', produtos_criados_ids: [item.id], ...(drift === 'receipt' ? { itens: [], produtos_criados_ids: [] } : {}) };
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const env = { ...process.env, KOMA_API_URL: 'http://127.0.0.1:' + addr.port, KOMA_SUPERADMIN_TOKEN: 'fake-qa-session' };
  async function run(...args: string[]) {
    return await new Promise<{code: number | null, stdout: string, stderr: string}>(resolve => {
      const child = spawn(process.execPath, ['scripts/koma-catalog-draft.mjs', ...args], { env });
      let stdout = '', stderr = '';
      child.stdout.on('data', x => stdout += x);
      child.stderr.on('data', x => stderr += x);
      child.on('close', code => resolve({ code, stdout, stderr }));
    });
  }
  try {
    const untrusted = await new Promise<{code: number | null, stderr: string}>(resolve => {
      const child = spawn(process.execPath, ['scripts/koma-catalog-draft.mjs', 'discover', '--restaurant-id', '9803'], {
        env: { ...env, KOMA_API_URL: 'https://catalog.invalid' },
      });
      let stderr = '';
      child.stderr.on('data', x => stderr += x);
      child.on('close', code => resolve({ code, stderr }));
    });
    assert.equal(untrusted.code, 1);
    assert.match(untrusted.stderr, /origem de API não autorizada/i);
    const noFile = await run('preview', '--restaurant-id', '9803', '--source', file, '--input', input);
    assert.equal(noFile.code, 1);
    assert.ok(!noFile.stdout.includes(validToken));
    assert.equal(requests, 0);
    const p = await run('preview', '--restaurant-id', '9803', '--source', file, '--input', input, '--out', preview);
    assert.equal(p.code, 0, p.stderr);
    assert.equal(writes, 0);
    assert.ok(!p.stdout.includes(validToken));
    assert.equal(statSync(preview).mode & 0o077, 0);
    assert.equal(JSON.parse(p.stdout).confirmacao, 'a'.repeat(64));
    const saved = JSON.parse(readFileSync(preview, 'utf8'));
    assert.equal(saved.plan.restaurant.id, 9803);
    assert.equal((await run('apply', '--restaurant-id', '9803', '--preview', preview, '--confirm', 'b'.repeat(64))).code, 1);
    assert.equal((await run('apply', '--restaurant-id', '9804', '--preview', preview, '--confirm', 'a'.repeat(64))).code, 1);
    // Negative regressions: missing/malformed/mismatched token MUST fail with 0 POSTs and 0 writes.
    const postsBeforeNegatives = draftPosts;
    const tamperedCases: Array<[string, Record<string, unknown>]> = [
      ['missing-token', { ...saved, plan: { ...saved.plan, impact_confirmation_token: undefined } }],
      ['null-token', { ...saved, plan: { ...saved.plan, impact_confirmation_token: null } }],
      ['malformed-token', { ...saved, plan: { ...saved.plan, impact_confirmation_token: 'not-a-valid-token' } }],
      ['bad-params-hash', { ...saved, plan: { ...saved.plan, impact_confirmation_token: makeSignedToken({ params_hash: 'e'.repeat(64) }) } }],
      ['bad-tenant', { ...saved, plan: { ...saved.plan, impact_confirmation_token: makeSignedToken({ tenant_id: 9999 }) } }],
      ['bad-target', { ...saved, plan: { ...saved.plan, impact_confirmation_token: makeSignedToken({ target_id: 'other-menu' }) } }],
      ['bad-action', { ...saved, plan: { ...saved.plan, impact_confirmation_token: makeSignedToken({ action_key: 'OTHER_ACTION' }) } }],
    ];
    for (const [label, badPreview] of tamperedCases) {
      const badPath = join(dir, `${label}.json`);
      writeFileSync(badPath, JSON.stringify(badPreview));
      const res = await run('apply', '--restaurant-id', '9803', '--preview', badPath, '--confirm', 'a'.repeat(64));
      assert.equal(res.code, 1, `${label} must exit 1`);
      assert.equal(res.stdout, '', `${label} must not emit stdout`);
    }
    assert.equal(draftPosts, postsBeforeNegatives, 'tampered or missing token must send zero POSTs');
    assert.equal(writes, 0);
    const apply = () => run('apply', '--restaurant-id', '9803', '--preview', preview, '--confirm', 'a'.repeat(64));
    // If API unexpectedly returns a preview with a token during apply, CLI must exit 2 and redact the token.
    drift = 'unexpected-preview';
    const leaked = await apply();
    assert.equal(leaked.code, 2, 'unexpected preview response must fail verification');
    assert.ok(!leaked.stdout.includes(unexpectedToken), 'apply stdout must never contain impact_confirmation_token');
    assert.ok(!('impact_confirmation_token' in JSON.parse(leaked.stdout)), 'apply JSON must not expose impact_confirmation_token');
    assert.equal(writes, 0);
    drift = 'lost';
    const lost = await apply();
    assert.equal(lost.code, 1);
    assert.match(lost.stderr, /repita a mesma confirmação/);
    assert.equal(writes, 1);
    drift = '';
    const ok = await apply();
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).verification.verified, true);
    assert.equal(writes, 1);
    assert.equal((await apply()).code, 0);
    assert.equal(writes, 1);
    drift = 'missing';
    const mismatch = await apply();
    assert.equal(mismatch.code, 2, mismatch.stderr);
    assert.equal(JSON.parse(mismatch.stdout).verification.verified, false);
    assert.ok(!ok.stdout.includes('fake-qa-session'));
    drift = 'description';
    assert.equal((await apply()).code, 2, 'description mismatch must fail verification');
    drift = 'family';
    assert.equal((await apply()).code, 2, 'family axis mismatch must fail verification');
    drift = 'group-price';
    assert.equal((await apply()).code, 2, 'modifier price mismatch must fail verification');
    drift = 'receipt';
    assert.equal((await apply()).code, 2, 'incomplete receipt cannot override expected approved plan');
    assert.equal(writes, 1);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
