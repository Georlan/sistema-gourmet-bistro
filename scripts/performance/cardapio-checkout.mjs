#!/usr/bin/env node
// npm run build && BENCH_OUT=/tmp/menu.json node scripts/performance/cardapio-checkout.mjs
// Optional BENCH_REFERENCE=<previous dist> alternates builds. No order is submitted.
// Use a real loopback origin instead of page.route(), which disables the HTTP cache.
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';

const builds = { candidate: path.resolve(process.env.BENCH_DIST || 'dist') };
if (process.env.BENCH_REFERENCE) builds.reference = path.resolve(process.env.BENCH_REFERENCE);
let root = builds.candidate;
const rounds = Number(process.env.BENCH_RUNS || 5);
const url = 'http://127.0.0.1:8000';
const network = { offline: false, latency: 150, downloadThroughput: 1_600_000 / 8, uploadThroughput: 750_000 / 8 };
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const results = [];
const cache = new Map();
const photo = fs.readFileSync(path.join(root, 'koma-pagbank-connect.png'));

function catalog(count) {
  const categories = count === 20 ? 4 : 20;
  return {
    restaurante: {
      id: 999,
      nome: 'Cozinha QA',
      slug: 'cozinha-qa',
      endereco: 'Rua QA, 100',
      status_override: 'Forçado Aberto',
      aceitando_pedidos: true,
      delivery_ativo: true,
      retirada_ativa: true,
      pagamento_online_ativo: true,
      pix_proprio: true,
      taxa_entrega_padrao: 5,
      formas_pagamento_aceitas: ['Dinheiro', 'Pix'],
      pedido_minimo: 10,
    },
    categorias: Array.from({ length: categories }, (_, i) => ({ id: i + 1, nome: 'Categoria ' + (i + 1) })),
    produtos: Array.from({ length: count }, (_, i) => ({
      id: 1000 + i,
      nome: 'Prato da casa ' + (i + 1),
      categoria_id: (i % categories) + 1,
      preco: 20 + (i % 25),
      descricao: 'Preparado na hora, acompanha salada e arroz integral.',
      imagem_url: '/fixture/' + i + '.png',
      ativo: true,
      disponivel: true,
      grupos_modificadores: [],
    })),
  };
}
let products;
const server = createServer((req, res) => {
  const p = new URL(req.url, url).pathname;
  if (p.startsWith('/api/') || p.startsWith('/cardapio/')) {
    const body =
      {
        '/api/cardapio-digital/public': products,
        '/api/cardapio-digital/populares': { produtos: [] },
        '/api/restaurant-features/public/scheduled-orders': { enabled: false },
        '/cardapio/clientes/reconhecer': { encontrado: false },
      }[p] || {};
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Content-Encoding': 'gzip',
    });
    res.end(gzipSync(JSON.stringify(body)));
    return;
  }
  const file = path.resolve(root, p.startsWith('/c/') ? 'index.html' : '.' + p);
  if (
    !file.startsWith(root + path.sep) ||
    (!p.startsWith('/fixture/') && !fs.statSync(file, { throwIfNoEntry: false })?.isFile())
  ) {
    res.writeHead(404).end();
    return;
  }
  if (!cache.has(file)) cache.set(file, gzipSync(p.startsWith('/fixture/') ? photo : fs.readFileSync(file)));
  res.writeHead(200, {
    'Content-Type': types[path.extname(file)] || 'application/octet-stream',
    'Content-Encoding': 'gzip',
    'Cache-Control': p.startsWith('/c/') || p === '/theme-init.js' ? 'no-store' : 'public,max-age=3600',
    'Content-Security-Policy': "default-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'",
  });
  res.end(cache.get(file));
});

async function measure(context, warm, scenario) {
  const page = await context.newPage();
  page.setDefaultTimeout(25000);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await cdp.send('Network.emulateNetworkConditions', network);
  await page.addInitScript(() => {
    performance.setResourceTimingBufferSize(1500);
    window.taps = 0;
    document.addEventListener(
      'touchstart',
      () => {
        window.taps++;
      },
      { passive: true, capture: true },
    );
    window.tasks = [];
    window.lcp = null;
    window.latencies = [];
    new PerformanceObserver((list) => window.tasks.push(...list.getEntries().map((e) => e.duration))).observe({
      type: 'longtask',
      buffered: true,
    });
    new PerformanceObserver((list) => (window.lcp = list.getEntries().at(-1).startTime)).observe({
      type: 'largest-contentful-paint',
      buffered: true,
    });
    new PerformanceObserver((list) =>
      window.latencies.push(
        ...list
          .getEntries()
          .filter((e) => e.interactionId)
          .map((e) => e.duration),
      ),
    ).observe({ type: 'event', durationThreshold: 16 });
  });
  const item = page.locator('.km-hero-showcase__media, #koma-art-hero-showcase .km-product-card__hitbox').first();
  const modal = page.locator('#btn-add-to-cart-action');
  const cart = page.locator('#cart-drawer-container');
  const next = cart.locator('#btn-confirm-order');
  const now = () => page.evaluate(() => performance.now());
  const painted = () =>
    page.evaluate(
      () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now())))),
    );
  const fields = [];
  async function enter(selector, text) {
    const field = cart.locator(selector);
    if (!(await field.evaluate((el) => el === document.activeElement))) await field.tap();
    await field.fill(text);
    fields.push(selector);
  }
  try {
    await page.goto(url + '/c/cozinha-qa', { waitUntil: 'commit' });
    await item.waitFor();
    const itemMs = await painted();
    if ((await item.boundingBox()).y >= 844) throw Error('Item fora da primeira tela');
    const start = await now();
    await item.tap();
    await modal.waitFor();
    const modalMs = (await painted()) - start;
    const add = await now();
    await modal.tap();
    await modal.waitFor({ state: 'hidden' });
    if (!(await cart.isVisible())) await page.locator('#mobile-nav-cart').tap();
    await next.waitFor();
    const cartMs = (await painted()) - add;
    for (let i = 0; i < 4; i++) {
      const step = await cart.locator('[aria-current="step"]').getAttribute('data-step-id');
      if (step === 'delivery') {
        if (scenario === 'pickup')
          await cart
            .getByRole('button', { name: /Retirada/i })
            .first()
            .tap();
        else {
          await enter('#delivery-address-logradouro', 'Av. das Flores');
          await enter('#delivery-address-numero', '250');
          await enter('#delivery-address-bairro', 'Centro');
        }
      }
      if (step === 'payment') {
        await cart.locator(scenario === 'pix' ? '#payment-option-pix' : '#payment-option-dinheiro').tap();
        if (scenario === 'change') {
          await cart.getByRole('button', { name: 'Sim', exact: true }).tap();
          await enter('#payment-change-for', '50');
        }
      }
      if (step === 'contact') {
        await enter('#input-guest-phone', '85999999999');
        await enter('#input-guest-name', 'Cliente QA');
      }
      await next.tap();
    }
    await page.locator('#checkout-card').waitFor();
    const reviewMs = await painted();
    const data = await page.evaluate((itemTime) => {
      const all = performance.getEntriesByType('resource');
      const before = all.filter((r) => r.startTime <= itemTime);
      const js = before.filter((r) => r.name.endsWith('.js') && !r.name.endsWith('/theme-init.js'));
      const images = before.filter((r) => r.initiatorType === 'img');
      const bytes = (entries) => entries.reduce((s, r) => s + r.transferSize, 0);
      const api = all
        .filter((r) => r.initiatorType === 'fetch')
        .map((r) => ({ path: new URL(r.name).pathname, ms: r.duration }));
      return {
        taps: window.taps,
        themeBytes: bytes(before.filter((r) => r.name.endsWith('/theme-init.js'))),
        lcpMs: window.lcp,
        maxInteractionMs: Math.max(0, ...window.latencies),
        longTasks: window.tasks.length,
        blockingMs: window.tasks.reduce((sum, d) => sum + d - 50, 0),
        jsBytes: bytes(js),
        jsCount: js.length,
        images: images.length,
        imageBytes: bytes(images),
        apiCalls: api.length,
        menuMs: api.find((r) => r.path.endsWith('/public'))?.ms,
        api,
        chunks: js.map((r) => new URL(r.name).pathname),
        resources: all.length,
      };
    }, itemMs);
    if (warm && data.jsBytes !== 0) throw Error('Cache JS não aquecido');
    if (!data.menuMs || !data.lcpMs || !data.taps) throw Error('Medição incompleta');
    await cdp.send('Storage.clearDataForOrigin', { origin: url, storageTypes: 'local_storage,indexeddb' });
    return { itemMs, modalMs, cartMs, reviewMs, fields, ...data };
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(-900));
    throw error;
  } finally {
    await page.close();
  }
}
await new Promise((resolve) => server.listen(8000, '127.0.0.1', resolve));
const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
try {
  async function run(n, count, scenario, build) {
    root = builds[build];
    products = catalog(count);
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      serviceWorkers: 'block',
    });
    try {
      for (const warm of scenario === 'pickup' ? [false, true] : [false]) {
        const result = await measure(context, warm, scenario);
        console.log(
          n,
          build,
          scenario,
          count,
          warm,
          result.itemMs,
          result.reviewMs,
          result.jsBytes,
          result.taps,
          result.fields.length,
        );
        results.push({ n, build, scenario, count, warm, ...result });
        if (process.env.BENCH_OUT)
          fs.writeFileSync(
            process.env.BENCH_OUT,
            JSON.stringify({ network, browser: browser.version(), photoBytes: photo.length, results }, null, 2),
          );
        await context.clearCookies();
      }
    } finally {
      await context.close();
    }
  }
  for (let n = 1; n <= rounds; n++)
    for (const count of [20, 500]) {
      const order = Object.keys(builds);
      if (n % 2) order.reverse();
      for (const build of order) await run(n, count, 'pickup', build);
    }
  // Additional paths are diagnostic samples, separate from the main series.
  for (const scenario of ['pix', 'change'])
    for (const build of Object.keys(builds)) await run(1, 20, scenario, build);
} finally {
  await browser.close();
  server.close();
}
