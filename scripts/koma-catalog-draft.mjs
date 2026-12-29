#!/usr/bin/env node
// External agents interpret the attachment; this CLI only calls the existing
// authenticated catalog API. No OCR provider, SQL, or automatic publication.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

const sha = value => createHash('sha256').update(value).digest('hex');
const normalize = value => String(value).normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase().trim();
const key = (prefix, label) => prefix + '-' + sha(normalize(label)).slice(0, 24);

async function stdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}
const usage = 'koma-catalog-draft discover|preview|apply|check --restaurant-id ID [--source FILE --input FILE|- --out FILE] [--preview FILE --confirm FINGERPRINT]';
const [command, ...args] = process.argv.slice(2);
if (!command || command === '--help') { console.log(usage); process.exit(0); }

async function main() {
  const flags = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!['--restaurant-id', '--source', '--input', '--out', '--preview', '--confirm'].includes(flag)
        || !args[i + 1] || args[i + 1].startsWith('--') || flag in flags) throw new Error(usage);
    flags[flag] = args[i + 1];
  }
  const tenant = flags['--restaurant-id'];
  if (!/^[1-9]\d*$/.test(tenant || '') || !Number.isSafeInteger(Number(tenant))) throw new Error('Informe o ID exato do restaurante.');
  const token = process.env.KOMA_SUPERADMIN_TOKEN?.trim();
  if (!token) throw new Error('Sessão autorizada KOMA_SUPERADMIN_TOKEN com catalog:maintenance necessária.');
  if (!process.env.KOMA_API_URL) throw new Error('Defina KOMA_API_URL explicitamente para evitar confundir laboratório e produção.');
  const base = new URL(process.env.KOMA_API_URL);
  if (base.username || base.password || base.search || base.hash || base.pathname !== '/' ||
      (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)))) {
    throw new Error('URL de API inválida (HTTPS ou laboratório local).');
  }
  const root = '/api/super-admin/catalog-assistance/' + tenant;
  async function api(path, body) {
    const response = await fetch(new URL(root + path, base), {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error('API HTTP ' + response.status + ': ' + (typeof data.detail === 'string' ? data.detail : 'requisição recusada'));
    if (String(data.restaurant?.id) !== tenant) throw new Error('Resposta não corresponde ao restaurante solicitado.');
    return data;
  }
  const discover = () => api('/draft-context');
  function verify(result, context) {
    const byId = new Map(context.products.map(p => [p.id, p]));
    const expected = result.itens.filter(p => p.acao === 'criar_pausado');
    const missing = expected.filter(p => {
      const saved = byId.get(p.id);
      return !saved || saved.ativo !== false || saved.cardapio_id !== result.cardapio.id ||
        saved.categoria_id !== p.categoria_id || saved.nome !== p.nome || Number(saved.preco) !== Number(p.preco || 0);
    }).map(p => p.id);
    for (const family of result.familias || []) {
      if (family.acao !== 'criar_pausado') continue;
      const entries = Object.entries(family.variantes);
      const ids = new Set(entries.map(([id]) => byId.get(id)?.familia_id));
      if (ids.size !== 1 || ids.has(null) || ids.has(undefined) ||
          entries.some(([id, label]) => byId.get(id)?.variacao_rotulo !== label)) missing.push('familia:' + family.nome);
    }
    for (const { grupo, acao } of result.modifier_groups || []) {
      if (acao !== 'criar') continue;
      if (grupo.produto_ids.some(id => !byId.get(id)?.modifier_groups?.some(g => g.nome === grupo.nome))) missing.push('grupo:' + grupo.nome);
    }
    return { verified: missing.length === 0, differences: missing, checked_products: expected.length };
  }
  let result;
  if (command === 'discover' || command === 'check') {
    result = await discover();
  } else if (command === 'preview') {
    if (!flags['--source'] || !flags['--input']) throw new Error(usage);
    const file = readFileSync(flags['--source']);
    if (!file.length || file.length > 10 * 1024 * 1024) throw new Error("Arquivo vazio ou maior que 10 MB.");
    const input = JSON.parse(flags['--input'] === '-' ? await stdin() : readFileSync(flags['--input'], 'utf8'));
    const context = await discover();
    const menu = input.cardapio_id || (context.menus.length === 1 ? context.menus[0].id : null);
    if (!menu || !context.menus.some(m => m.id === menu)) throw new Error('Escolha o cardápio correto a partir de discover; não adivinhe.');
    const payload = { ...input, cardapio_id: menu, source_sha256: sha(file), products: input.products.map(p => ({
      ...p, id: p.id || key('ai', p.nome), categoria_id: p.categoria_id || key('cat-ai', p.categoria_nome),
    })) };
    if ('impact_confirmation_token' in payload || 'confirmacao' in payload) throw new Error('Prévia não aceita confirmação.');
    const plan = await api('/draft', payload);
    result = { api: base.origin, restaurant_id: Number(tenant), payload, plan };
  } else if (command === 'apply') {
    if (!flags['--preview'] || !flags['--confirm']) throw new Error(usage);
    const saved = JSON.parse(readFileSync(flags['--preview'], 'utf8'));
    if (saved.api !== base.origin || String(saved.restaurant_id) !== tenant ||
        saved.plan?.confirmacao !== flags['--confirm'] || saved.plan?.status !== 'previa' ||
        saved.plan?.cardapio?.id !== saved.payload?.cardapio_id ||
        saved.plan?.source_sha256 !== saved.payload?.source_sha256) throw new Error('Confirmação não corresponde à prévia, ao ambiente ou ao restaurante.');
    const receipt = await api('/draft', { ...saved.payload, impact_confirmation_token: saved.plan.impact_confirmation_token });
    const context = await discover(); // Never confuse an HTTP receipt with current state.
    const verification = verify(receipt, context);
    const slug = context.restaurant.slug;
    result = { ...receipt, verification, links: {
      ...(base.hostname === 'sistema-gourmet-bistro-production.up.railway.app'
        ? { panel: 'https://app.komafood.com.br/',
            ...(slug && /^[a-z0-9-]+$/.test(slug) ? { public_menu: 'https://app.komafood.com.br/c/' + slug } : {}) }
        : { panel_path: '/', ...(slug && /^[a-z0-9-]+$/.test(slug) ? { public_menu_path: '/c/' + slug } : {}) }),
    } };
    if (!verification.verified) process.exitCode = 2;
  } else throw new Error(usage);
  const json = JSON.stringify(result, null, 2) + '\n';
  if (flags['--out']) writeFileSync(flags['--out'], json, { mode: 0o600, flag: 'wx' });
  else process.stdout.write(json);
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
