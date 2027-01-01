import { expect, test } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const BACKEND_DIR = path.resolve(process.cwd(), 'backend');
const PYTHON_BIN = process.env.KOMA_PYTHON_BIN || 'python3';
const WEBHOOK_MERCHANT = 'e8072f12-e3da-592d-b661-0d47b25825e4';
const WEBHOOK_SECRET = randomBytes(32).toString('hex');
const WEBHOOK_ORDERS: Record<string, string> = {
  retirada: 'bc9055c0-a6e6-5e09-bf89-3ae99f157206',
  entrega: 'c9e4de5a-5e35-51f7-af90-557b09fd8d72',
};

const TEST_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  PYTHONPATH: [BACKEND_DIR, path.resolve(process.cwd(), 'e2e/fixtures')].join(path.delimiter),
  ENVIRONMENT: 'test',
  KOMA_IFOOD_PILOT_ENABLED: '1',
  KOMA_IFOOD_PILOT_ENVIRONMENT: 'test',
  KOMA_IFOOD_PILOT_RESTAURANT_ID: '992281',
  KOMA_IFOOD_PILOT_MERCHANT_ID: WEBHOOK_MERCHANT,
  KOMA_IFOOD_PILOT_PRESENCE: '0',
  KOMA_IFOOD_CLIENT_ID: 'synthetic-e2e',
  KOMA_IFOOD_CLIENT_SECRET: WEBHOOK_SECRET,
  KOMA_IFOOD_APPROVED_CLIENT_ID: '',
  SECRET_KEY: randomBytes(32).toString('hex'),
  ENCRYPTION_KEY: randomBytes(32).toString('base64url').padEnd(44, '='),
};

interface SeedInfo {
  token: string;
  user_id: string;
  user_name: string;
  prod_id: string;
  insumo_id: string;
  motoboy_id: number;
  pickup_check_id: string;
  keeta_check_id: string;
  ifood_b_check_id: string;
}

function runPython(script: string, args: string[] = []): string {
  return execFileSync(PYTHON_BIN, ['-c', script, ...args], {
    cwd: BACKEND_DIR,
    env: TEST_ENV,
    encoding: 'utf-8',
  }).trim();
}

async function waitForBackend(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // ignore until ready
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Backend did not become ready at ${url} within ${timeoutMs}ms`);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function reserveTestPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

test.describe.serial('Marketplace PDV Kanban E2E (Real FastAPI + SQLite)', () => {
  test.setTimeout(120_000);
  let backendProc: ChildProcess | null = null;
  let backendLogs = '';
  let backendPort: number;
  let BACKEND_ORIGIN: string;
  let dbDir: string | undefined;
  let seed: SeedInfo;

  test.beforeAll(async ({}, testInfo) => {
    testInfo.setTimeout(120_000);
    dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koma-e2e-marketplace-'));
    TEST_ENV.DATABASE_URL = `sqlite:///${path.join(dbDir, 'orders.db')}`;
    TEST_ENV.CORS_ALLOWED_ORIGINS = new URL(testInfo.project.use.baseURL!).origin;
    backendLogs = '';
    backendPort = await reserveTestPort();
    BACKEND_ORIGIN = `http://127.0.0.1:${backendPort}`;
    backendProc = spawn(
      PYTHON_BIN,
      ['-m', 'uvicorn', 'marketplace_inbox_backend:app', '--host', '127.0.0.1', '--port', String(backendPort), '--log-level', 'warning'],
      {
        cwd: BACKEND_DIR,
        env: TEST_ENV,
        stdio: 'pipe',
      },
    );
    backendProc.stdout?.on('data', chunk => { backendLogs += String(chunk); });
    backendProc.stderr?.on('data', chunk => { backendLogs += String(chunk); });

    try {
      await waitForBackend(`${BACKEND_ORIGIN}/openapi.json`, 45_000);
    } catch (err) {
      throw new Error(`${String(err)}\nBackend logs:\n${backendLogs}`);
    }

    const seedJson = runPython(`
import json
from decimal import Decimal
from app.database import SessionLocal
from app.models import (
    CaixaTurno,
    Categoria,
    ConfiguracaoRestaurante,
    Insumo,
    Motoboy,
    Produto,
    ProdutoInsumo,
    Restaurante,
    Usuario,
    MarketplaceMerchantBinding as PersistedBinding,
)
from app.security import create_access_token
from app.domain.orders.types import FulfillmentType
from app.application.orders.commands import CustomerInput, DeliveryAddressInput
from app.application.orders.marketplace_ingress import (
    MarketplaceIngressService,
    MarketplaceMerchantBinding,
    MarketplaceOrderIntake,
    MarketplaceOrderItem,
    MarketplaceOrderLogistics,
    MarketplaceOrderPayment,
)

with SessionLocal() as db:
    rest = db.get(Restaurante, 992281)
    if rest is None:
        rest = Restaurante(id=992281, nome="Restaurante E2E B7", plano="premium")
        db.add(rest)
        db.flush()
    else:
        rest.plano = "premium"
        db.flush()

    user = Usuario(
        restaurante_id=992281,
        nome="Operador Caixa E2E",
        email="caixa-e2e@koma.local",
        senha_hash="x",
        role="caixa",
        cargo="caixa",
        status="ativo",
    )
    db.add(user)
    db.flush()

    db.add(CaixaTurno(
        restaurante_id=992281,
        aberto_por_id=user.id,
        status="aberto",
        saldo_inicial=100.0,
    ))
    cfg = db.query(ConfiguracaoRestaurante).filter_by(restaurante_id=992281).first()
    if cfg is None:
        cfg = ConfiguracaoRestaurante(
            restaurante_id=992281,
            delivery_ativo=True,
            tipos_pedido_ativos=["delivery", "retirada", "mesa"],
        )
        db.add(cfg)
    else:
        cfg.delivery_ativo = True
        cfg.tipos_pedido_ativos = ["delivery", "retirada", "mesa"]

    cat = Categoria(id="cat-e2e-1", restaurante_id=992281, nome="Lanches")
    db.add(cat)
    db.flush()

    prod = Produto(
        id="prod-e2e-burger",
        restaurante_id=992281,
        categoria_id=cat.id,
        nome="Burger Artesanal E2E",
        preco=30.00,
        ativo=True,
    )
    db.add(prod)
    db.flush()

    insumo = Insumo(
        id="ins-e2e-pao",
        restaurante_id=992281,
        nome="Pão Brioche E2E",
        unidade_medida="un",
        estoque_atual=10.0,
        estoque_minimo=2.0,
    )
    db.add(insumo)
    db.flush()

    db.add(ProdutoInsumo(
        restaurante_id=992281,
        produto_id=prod.id,
        insumo_id=insumo.id,
        quantidade=1.0,
    ))

    motoboy = Motoboy(
        restaurante_id=992281,
        nome="Motoboy E2E",
        telefone="11999990000",
        ativo=True,
    )
    db.add(motoboy)
    db.flush()

    db.add(PersistedBinding(restaurante_id=992281, provider="ifood", merchant_id="e8072f12-e3da-592d-b661-0d47b25825e4", active=True, auto_accept=False, environment="test", authorization_status="authorized", authorized_modules={"events": True, "order": True}))
    db.commit()

    # 1. iFood pickup (retirada, prepaid)
    res_pickup = MarketplaceIngressService.ingest_order(
        db,
        MarketplaceOrderIntake(
            provider="ifood",
            merchant_id="merchant_A",
            external_order_id="ord-ifood-pickup-1",
            external_display_id="IF-101",
            customer=CustomerInput(name="Ana Retirada iFood", phone="11988881111"),
            logistics=MarketplaceOrderLogistics(
                fulfillment=FulfillmentType.PICKUP,
                delivered_by="pickup",
            ),
            items=(
                MarketplaceOrderItem(
                    external_item_id="ext-burger-1",
                    product_id=prod.id,
                    quantity=Decimal("2"),
                    unit_price=Decimal("35.00"),
                    notes="Sem cebola",
                ),
            ),
            payment=MarketplaceOrderPayment(
                status="prepaid",
                method="online",
                customer_total=Decimal("70.00"),
            ),
        ),
        binding=MarketplaceMerchantBinding(provider="ifood", merchant_id="merchant_A", restaurant_id=992281),
        commit=True,
    )

    # 2. Keeta delivery (merchant, collect_on_delivery) with shared external_order_id
    res_keeta = MarketplaceIngressService.ingest_order(
        db,
        MarketplaceOrderIntake(
            provider="keeta",
            merchant_id="merchant_A",
            external_order_id="ord-shared-ext-999",
            external_display_id="KT-202",
            customer=CustomerInput(name="Bruno Entrega Keeta", phone="11977772222"),
            logistics=MarketplaceOrderLogistics(
                fulfillment=FulfillmentType.DELIVERY,
                delivered_by="merchant",
                address="Rua Augusta, 500",
                neighborhood="Consolação",
            ),
            items=(
                MarketplaceOrderItem(
                    external_item_id="keeta-burger-1",
                    product_id=prod.id,
                    quantity=Decimal("1"),
                    unit_price=Decimal("32.00"),
                ),
            ),
            payment=MarketplaceOrderPayment(
                status="collect_on_delivery",
                method="dinheiro",
                customer_total=Decimal("39.00"),
                delivery_fee=Decimal("7.00"),
                change_for="50.00",
            ),
        ),
        binding=MarketplaceMerchantBinding(provider="keeta", merchant_id="merchant_A", restaurant_id=992281),
        commit=True,
    )

    # 3. iFood delivery from second store (merchant_B) with SAME external_order_id as Keeta/merchant_A
    res_ifood_b = MarketplaceIngressService.ingest_order(
        db,
        MarketplaceOrderIntake(
            provider="ifood",
            merchant_id="merchant_B",
            external_order_id="ord-shared-ext-999",
            external_display_id="IF-303",
            customer=CustomerInput(name="Carla Loja B iFood", phone="11966663333"),
            logistics=MarketplaceOrderLogistics(
                fulfillment=FulfillmentType.DELIVERY,
                delivered_by="marketplace",
                address="Av. Paulista, 1000",
                neighborhood="Bela Vista",
                address_snapshot=DeliveryAddressInput(
                    street="Av. Paulista",
                    number="1000",
                    neighborhood="Bela Vista",
                    city="São Paulo",
                    state="SP",
                    postal_code="01310100",
                ),
            ),
            items=(
                MarketplaceOrderItem(
                    external_item_id="ifood-b-burger-1",
                    product_id=prod.id,
                    quantity=Decimal("1"),
                    unit_price=Decimal("34.00"),
                ),
            ),
            payment=MarketplaceOrderPayment(
                status="prepaid",
                method="pix",
                customer_total=Decimal("41.00"),
                delivery_fee=Decimal("6.00"),
                prepaid_platform_fee=Decimal("1.00"),
                platform_fee_type="SMALL_ORDER_FEE_35_PROMOTIONS",
            ),
        ),
        binding=MarketplaceMerchantBinding(provider="ifood", merchant_id="merchant_B", restaurant_id=992281),
        commit=True,
    )

    token = create_access_token(subject=user.id, restaurante_id=992281, role="caixa")
    print(json.dumps({
        "token": token,
        "user_id": str(user.id),
        "user_name": user.nome,
        "prod_id": prod.id,
        "insumo_id": insumo.id,
        "motoboy_id": motoboy.id,
        "pickup_check_id": res_pickup.order.check_id,
        "keeta_check_id": res_keeta.order.check_id,
        "ifood_b_check_id": res_ifood_b.order.check_id,
    }))
`);
    seed = JSON.parse(seedJson) as SeedInfo;
  });

  test.afterAll(async () => {
    if (backendProc && backendProc.exitCode === null && backendProc.signalCode === null) {
      const process = backendProc;
      await new Promise<void>(resolve => {
        process.once('exit', () => resolve());
        process.kill('SIGTERM');
      });
    }
    if (dbDir) fs.rmSync(dbDir, { recursive: true, force: true });
  });

  test('ingests iFood/Keeta orders, accepts, advances Kanban lifecycle, blocks replay, and measures latency', async ({ page }) => {
    // Route all frontend API calls (http://127.0.0.1:8000/**) to our real FastAPI backend (http://127.0.0.1:18765/**)
    await page.route('http://127.0.0.1:8000/**', async route => {
      const req = route.request();
      if (req.url().includes('/conversas/events') || req.headers()['accept']?.includes('text/event-stream')) {
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
        return;
      }
      const targetUrl = req.url().replace('http://127.0.0.1:8000', BACKEND_ORIGIN);
      try {
        const response = await route.fetch({ url: targetUrl });
        if (response.status() >= 400) {
          console.log('[API ERROR]', req.method(), req.url(), response.status(), await response.text());
          if (response.status() >= 500 && backendLogs) {
            console.log('[BACKEND TRACEBACK]\n', backendLogs.slice(-2500));
          }
        }
        await route.fulfill({ response });
      } catch {
        // Ignore in-flight requests aborted during navigation/teardown
      }
    });

    await page.addInitScript(({ port }) => {
      const BrowserWebSocket = window.WebSocket;
      window.WebSocket = class extends BrowserWebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          const endpoint = new URL(url, window.location.href);
          if (endpoint.hostname === '127.0.0.1' && endpoint.port === '8000') {
            endpoint.port = String(port);
          }
          super(endpoint, protocols);
        }
      };
    }, { port: backendPort });
    await page.addInitScript((info: { token: string; userId: string; userName: string }) => {
      sessionStorage.setItem('koma_operator_session_caixa', JSON.stringify({
        token: info.token, expiresAt: Date.now() + 600_000,
        user: { id: info.userId, nome: info.userName, role: 'caixa', restaurante_id: 992281 },
      }));
      sessionStorage.setItem('koma_caixa_token', info.token);
      sessionStorage.setItem('token', info.token);
      sessionStorage.setItem('koma_caixa_id', info.userId);
      sessionStorage.setItem('koma_caixa_name', info.userName);
      sessionStorage.setItem('koma_caixa_role', 'caixa');
      sessionStorage.setItem('koma_active_operational_portal', 'caixa');
      sessionStorage.setItem('koma_active_tab', 'operacao');
      sessionStorage.setItem('koma_active_subtab', 'pedidos');
    }, { token: seed.token, userId: seed.user_id, userName: seed.user_name });

    let realtimeUpdates = 0;
    page.on('websocket', socket => {
      if (new URL(socket.url()).port !== String(backendPort)) return;
      socket.on('framereceived', ({ payload }) => {
        if (String(payload).includes('"tables_updated"')) realtimeUpdates += 1;
      });
    });
    await page.goto('/?view=caixa');

    // 1. Pending drawer ("Novos pedidos") shows all 3 external orders with iFood and Keeta origins
    const pendingButton = page.getByRole('button', { name: /Novos pedidos/ });
    await expect(pendingButton).toBeVisible({ timeout: 15_000 });
    await pendingButton.click();

    const drawer = page.getByRole('dialog', { name: 'Novos pedidos' });
    await expect(drawer).toBeVisible();
    const pendingCards = drawer.locator('.orders-pending-card');
    await expect(pendingCards).toHaveCount(3);

    await expect(drawer.locator('[data-partner="ifood"]')).toHaveCount(2);
    await expect(drawer.locator('[data-partner="keeta"]')).toHaveCount(1);
    await expect(drawer).toContainText('Ana Retirada iFood');
    await expect(drawer).toContainText('Bruno Entrega Keeta');
    await expect(drawer).toContainText('Carla Loja B iFood');
    await expect(drawer.getByText('PAGO ONLINE / NÃO COBRAR', { exact: true })).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath('entrada.png') });

    // Accept all 3 orders in the UI and wait for each backend transition to finish
    for (let i = 0; i < 3; i += 1) {
      const acceptRes = page.waitForResponse(
        res => res.url().includes('/delivery/status') && res.url().includes('status_novo=aceito') && res.request().method() === 'PUT',
      );
      await pendingCards.first().getByRole('button', { name: 'Aceitar', exact: true }).click();
      const res = await acceptRes;
      expect(res.status()).toBe(200);
    }
    await expect(pendingCards).toHaveCount(0, { timeout: 10_000 });
    if (await drawer.isVisible()) {
      await drawer.getByRole('button', { name: 'Fechar novos pedidos' }).click();
    }

    // Verify stock dropped once per order (10.0 - 2 - 1 - 1 = 6.0) and PrintJob created once per order (3 total)
    const dbAfterAccept = JSON.parse(runPython(`
import json
from app.database import SessionLocal
from app.models import Insumo, PrintJob, IntegrationOutbox

with SessionLocal() as db:
    ins = db.get(Insumo, "ins-e2e-pao")
    pj_counts = {
        cid: db.query(PrintJob).filter_by(restaurante_id=992281, source_id=cid).count()
        for cid in ("${seed.pickup_check_id}", "${seed.keeta_check_id}", "${seed.ifood_b_check_id}")
    }
    outbox_count = db.query(IntegrationOutbox).filter_by(restaurante_id=992281).count()
    print(json.dumps({
        "estoque_atual": float(ins.estoque_atual),
        "pj_counts": pj_counts,
        "outbox_count": outbox_count,
    }))
`));
    expect(dbAfterAccept.estoque_atual).toBe(6);
    expect(dbAfterAccept.pj_counts[seed.pickup_check_id]).toBe(1);
    expect(dbAfterAccept.pj_counts[seed.keeta_check_id]).toBe(1);
    expect(dbAfterAccept.pj_counts[seed.ifood_b_check_id]).toBe(1);

    // 2. Verify cards moved to Kanban columns (Retiradas and Entregas)
    const pickupLane = page.locator('.orders-column--digital');
    const deliveryLane = page.locator('.orders-column--delivery');
    await expect(pickupLane).toContainText('Ana Retirada iFood');
    await expect(pickupLane.locator('[data-partner="ifood"]')).toHaveCount(1);
    await expect(deliveryLane).toContainText('Bruno Entrega Keeta');
    await expect(deliveryLane).toContainText('Carla Loja B iFood');
    await expect(deliveryLane.locator('[data-partner="keeta"]')).toHaveCount(1);
    await expect(deliveryLane.locator('[data-partner="ifood"]')).toHaveCount(1);

    const origin = page.getByRole('combobox', { name: 'Origem', exact: true });
    await origin.focus();
    await origin.press('ArrowDown');
    await expect(origin).toHaveValue('ifood');
    await expect(deliveryLane.locator('[data-partner="keeta"]')).toHaveCount(0);
    await expect(page.locator('.orders-column [data-partner="ifood"]')).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath('kanban-ifood.png') });
    await page.reload();
    await expect(origin).toHaveValue('', { timeout: 15_000 });
    await page.getByRole('button', { name: 'Usar tema claro' }).click();
    await expect(page.getByRole('button', { name: 'Usar tema escuro' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', 'light');
    await expect(page.getByRole('button', { name: 'Usar tema escuro' })).toBeEnabled();
    await origin.selectOption('ifood');
    await expect(page.locator('.orders-column [data-partner="ifood"]')).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath('kanban-ifood-light.png') });
    await origin.selectOption('keeta');
    await expect(page.locator('.orders-column [data-partner="ifood"]')).toHaveCount(0);
    await expect(deliveryLane.locator('[data-partner="keeta"]')).toHaveCount(1);
    await origin.selectOption('');
    await expect(page.locator('.orders-column [data-partner="ifood"]')).toHaveCount(2);

    const pickupTab = page.getByRole('tab', { name: /^Retiradas/ });
    if (await pickupTab.isVisible()) await pickupTab.click();

    // 3. Exercise Ready -> Dispatch/Finalize in the UI
    // 3a. Pickup (iFood prepaid): Pronto para retirada -> Confirmar retirada
    const pickupCard = pickupLane.locator('.orders-card', { hasText: 'Ana Retirada iFood' });
    await expect(pickupCard).toContainText('PAGO ONLINE / NÃO COBRAR');
    const recordSync = (command: string, status: string) => runPython(`
import sys
from app.database import SessionLocal
from app.models import ExternalOrderReference
from app.services.marketplace_outbound_sync import MarketplaceOutboundSyncService

with SessionLocal(restaurante_id=992281) as db:
    ref = db.query(ExternalOrderReference).filter_by(
        restaurante_id=992281, provider="ifood", merchant_id="merchant_A", external_order_id="ord-ifood-pickup-1",
    ).one()
    MarketplaceOutboundSyncService._record_sync_state(
        db, ref, outbound_command=sys.argv[1], outbound_status=sys.argv[2],
    )
    db.commit()
`, [command, status]);
    const refreshDigitalOrders = async () => {
      const response = page.waitForResponse(res => res.url().includes('/comandas/delivery/ativos') && res.ok());
      await page.evaluate(() => window.dispatchEvent(new Event('koma_orders_updated')));
      await response;
    };

    recordSync('confirm', 'needs_reconciliation');
    recordSync('start_preparation', 'pending_external_confirm');
    await refreshDigitalOrders();
    await expect(pickupCard).toContainText('Conferir no iFood');
    await page.screenshot({ path: test.info().outputPath('divergencia.png') });
    await pickupCard.click();
    await expect(page.getByLabel('Pagamento do pedido')).toContainText('Não cobrar');
    await expect(page.getByLabel('Pagamento do pedido')).toContainText('Pago online no iFood');
    const divergence = page.locator('[data-sync="divergence"]');
    const pending = page.locator('[data-sync="pending"]');
    await expect(divergence).toHaveText('Divergência externa');
    recordSync('confirm', 'confirmed');
    await refreshDigitalOrders();
    await expect(divergence).toHaveCount(0);
    await expect(pending).toHaveText('Confirmação externa pendente');
    await expect(pickupCard).toContainText('Aguardando confirmação do iFood');
    recordSync('start_preparation', 'confirmed');
    await refreshDigitalOrders();
    await expect(pending).toHaveCount(0);
    await expect(pickupCard).not.toContainText('Aguardando confirmação do iFood');
    await page.getByRole('button', { name: 'Fechar detalhes' }).click();
    await pickupCard.getByRole('button', { name: 'Pronto para retirada', exact: true }).click();
    const pickupFinishBtn = pickupLane.locator('.orders-card', { hasText: 'Ana Retirada iFood' }).getByRole('button', { name: 'Confirmar retirada', exact: true });
    await expect(pickupFinishBtn).toBeVisible();
    const pickupClosePromise = page.waitForResponse(
      res => res.request().method() === 'PUT' && res.url().includes(`/comandas/${seed.pickup_check_id}/fechar`),
    );
    await expect(pickupFinishBtn).toHaveText('Confirmar retirada');
    await pickupFinishBtn.click();
    const pickupCloseRes = await pickupClosePromise;
    expect(pickupCloseRes.status(), await pickupCloseRes.text()).toBe(200);
    await expect(pickupLane.locator('.orders-card', { hasText: 'Ana Retirada iFood' })).toHaveCount(0, { timeout: 10_000 });

    // 3b. Delivery Keeta (merchant, collect_on_delivery): Marcar como pronto -> select motoboy -> Despachar -> Receber pagamento
    const deliveryTab = page.getByRole('tab', { name: /^Entregas/ });
    if (await deliveryTab.isVisible()) {
      await deliveryTab.click();
    }
    const keetaCard = deliveryLane.locator('.orders-card', { hasText: 'Bruno Entrega Keeta' });
    await keetaCard.getByRole('button', { name: 'Marcar como pronto', exact: true }).click();
    const keetaClosingCard = deliveryLane.locator('.orders-card--closing', { hasText: 'Bruno Entrega Keeta' });
    await expect(keetaClosingCard).toBeVisible();
    const assignment = page.waitForResponse(res =>
      res.request().method() === 'PUT' && res.url().includes('/delivery/entregador'));
    await keetaClosingCard.getByRole('combobox').selectOption(String(seed.motoboy_id));
    expect((await assignment).ok()).toBe(true);
    await keetaClosingCard.getByRole('button', { name: 'Despachar pedido', exact: true }).click();
    await expect(keetaClosingCard).toContainText('Em rota');
    await keetaClosingCard.getByRole('button', { name: 'Receber pagamento', exact: true }).click();
    const payDialog = page.getByRole('dialog', { name: 'Receber pagamento' });
    await expect(payDialog).toBeVisible();
    await payDialog.getByRole('button', { name: 'Dinheiro', exact: true }).click();
    const keetaPayPromise = page.waitForResponse(
      res => res.url().includes(`/caixa/comandas/${seed.keeta_check_id}/pagar`),
    );
    await payDialog.getByRole('button', { name: /Receber saldo total/i }).click();
    const keetaPayRes = await keetaPayPromise;
    expect(keetaPayRes.status(), await keetaPayRes.text()).toBe(201);
    const confirmKeetaHandoff = keetaClosingCard.getByRole('button', { name: 'Marcar entregue', exact: true });
    await expect(confirmKeetaHandoff).toBeVisible();
    await confirmKeetaHandoff.click();
    await expect(deliveryLane.locator('.orders-card', { hasText: 'Bruno Entrega Keeta' })).toHaveCount(0, { timeout: 10_000 });

    // 3c. Delivery iFood Loja B (marketplace, prepaid): Marcar como pronto -> Entregar ao parceiro -> Marcar entregue
    const ifoodBCard = deliveryLane.locator('.orders-card', { hasText: 'Carla Loja B iFood' });
    await expect(ifoodBCard).toContainText('PAGO ONLINE / NÃO COBRAR');
    await ifoodBCard.click();
    await expect(page.getByLabel('Pagamento do pedido')).toContainText('Pago online no iFood');
    const breakdown = page.getByRole('region', { name: 'Composição do total' });
    await expect(breakdown).toContainText(/Taxa de serviço iFood \(pré-paga\).*1,00/);
    await expect(breakdown).toContainText(/Taxa de entrega.*6,00/);
    await expect(breakdown).toContainText(/Total do pedido.*41,00/);
    await expect(page.getByLabel('Pagamento do pedido')).toContainText('Não cobrar');
    await page.getByRole('button', { name: 'Fechar detalhes' }).click();
    await ifoodBCard.getByRole('button', { name: 'Marcar como pronto', exact: true }).click();
    const ifoodBClosing = deliveryLane.locator('.orders-card--closing', { hasText: 'Carla Loja B iFood' });
    await expect(ifoodBClosing).toBeVisible();
    await ifoodBClosing.getByRole('button', { name: 'Entregar ao parceiro', exact: true }).click();
    await expect(ifoodBClosing).toContainText('Em rota');
    await expect(ifoodBClosing).toContainText('PAGO ONLINE / NÃO COBRAR');
    const ifoodBFinishBtn = ifoodBClosing.getByRole('button', { name: 'Marcar entregue', exact: true });
    const ifoodBClosePromise = page.waitForResponse(
      res => res.url().includes(`/comandas/${seed.ifood_b_check_id}/`),
    );
    await ifoodBFinishBtn.click();
    const ifoodBCloseRes = await ifoodBClosePromise;
    expect(ifoodBCloseRes.status()).toBe(200);
    await expect(deliveryLane.locator('.orders-card', { hasText: 'Carla Loja B iFood' })).toHaveCount(0, { timeout: 10_000 });

    // 4. Inject replay for (keeta, merchant_A, ord-shared-ext-999) and verify strict idempotency
    const replayResult = JSON.parse(runPython(`
import json
from decimal import Decimal
from app.database import SessionLocal
from app.domain.orders.types import FulfillmentType
from app.application.orders.commands import CustomerInput
from app.application.orders.marketplace_ingress import (
    MarketplaceIngressService,
    MarketplaceMerchantBinding,
    MarketplaceOrderIntake,
    MarketplaceOrderItem,
    MarketplaceOrderLogistics,
    MarketplaceOrderPayment,
)
from app.models import Comanda, Insumo, IntegrationOutbox, PrintJob

with SessionLocal() as db:
    pj_before = db.query(PrintJob).filter_by(restaurante_id=992281, source_id="${seed.keeta_check_id}").count()
    outbox_before = db.query(IntegrationOutbox).filter_by(restaurante_id=992281).count()
    res = MarketplaceIngressService.ingest_order(
        db,
        MarketplaceOrderIntake(
            provider="keeta",
            merchant_id="merchant_A",
            external_order_id="ord-shared-ext-999",
            external_display_id="KT-202",
            customer=CustomerInput(name="Bruno Entrega Keeta", phone="11977772222"),
            logistics=MarketplaceOrderLogistics(
                fulfillment=FulfillmentType.DELIVERY,
                delivered_by="merchant",
                address="Rua Augusta, 500",
                neighborhood="Consolação",
            ),
            items=(
                MarketplaceOrderItem(
                    external_item_id="keeta-burger-1",
                    product_id="prod-e2e-burger",
                    quantity=Decimal("1"),
                    unit_price=Decimal("32.00"),
                ),
            ),
            payment=MarketplaceOrderPayment(
                status="collect_on_delivery",
                method="dinheiro",
                customer_total=Decimal("39.00"),
                delivery_fee=Decimal("7.00"),
                change_for="50.00",
            ),
        ),
        binding=MarketplaceMerchantBinding(provider="keeta", merchant_id="merchant_A", restaurant_id=992281),
        commit=True,
    )
    ins = db.get(Insumo, "ins-e2e-pao")
    pj_count = db.query(PrintJob).filter_by(restaurante_id=992281, source_id="${seed.keeta_check_id}").count()
    pj_producao_count = db.query(PrintJob).filter_by(restaurante_id=992281, source_id="${seed.keeta_check_id}", document_type="producao").count()
    outbox_count = db.query(IntegrationOutbox).filter_by(restaurante_id=992281).count()
    comanda_count = db.query(Comanda).filter_by(restaurante_id=992281).count()
    print(json.dumps({
        "created": res.created,
        "deduplicated": res.deduplicated,
        "check_id": res.order.check_id,
        "estoque_atual": float(ins.estoque_atual),
        "pj_before": pj_before,
        "pj_count": pj_count,
        "pj_producao_count": pj_producao_count,
        "outbox_before": outbox_before,
        "outbox_count": outbox_count,
        "comanda_count": comanda_count,
    }))
`));
    expect(replayResult.created).toBe(false);
    expect(replayResult.deduplicated).toBe(true);
    expect(replayResult.check_id).toBe(seed.keeta_check_id);
    expect(replayResult.estoque_atual).toBe(6);
    expect(replayResult.pj_count).toBe(replayResult.pj_before);
    expect(replayResult.pj_producao_count).toBe(1);
    expect(replayResult.outbox_count).toBe(replayResult.outbox_before);
    expect(replayResult.comanda_count).toBe(3);

    await page.reload();
    await expect(page.getByRole('button', { name: /Novos pedidos/ })).toBeVisible({ timeout: 15_000 });
    await expect(deliveryLane.locator('.orders-card', { hasText: 'Bruno Entrega Keeta' })).toHaveCount(0);

    // Feed the durable inbox while the same Kanban page is open.
    const samplesMs: number[] = [];
    for (const kind of ['retirada', 'entrega']) {
      const t0 = performance.now();
      const before = realtimeUpdates;
      const wire = JSON.stringify({ id: `placed-${kind}`, merchantId: WEBHOOK_MERCHANT,
        orderId: WEBHOOK_ORDERS[kind], code: 'PLC', fullCode: 'PLACED', createdAt: new Date().toISOString() });
      const headers = { 'Content-Type': 'application/json', 'X-IFood-Signature': createHmac('sha256', WEBHOOK_SECRET).update(wire).digest('hex') };
      const signed = await page.request.post(`${BACKEND_ORIGIN}/api/webhooks/ifood`, { data: wire, headers });
      expect(signed.status(), await signed.text()).toBe(202);
      const arrival = await page.request.post(`${BACKEND_ORIGIN}/_e2e/marketplace-inbox/${kind}`);
      expect(arrival.status(), await arrival.text()).toBe(200);
      expect(await arrival.json()).toEqual({ inbox_count: 1, created: 1 });
      await expect.poll(() => realtimeUpdates).toBeGreaterThan(before);

      const button = page.getByRole('button', { name: /Novos pedidos/ });
      await button.click();
      const drawer = page.getByRole('dialog', { name: 'Novos pedidos' });
      const order = drawer.locator('.orders-pending-card', { hasText: `Inbox ao vivo ${kind}` });
      await expect(order).toHaveCount(1, { timeout: 15_000 });
      samplesMs.push(Math.round((performance.now() - t0) * 100) / 100);

      await page.screenshot({ path: test.info().outputPath(`webhook-kanban-${kind}.png`) });
      const signedReplay = await page.request.post(`${BACKEND_ORIGIN}/api/webhooks/ifood`, { data: wire, headers });
      expect(signedReplay.status()).toBe(202);
      const replay = await page.request.post(`${BACKEND_ORIGIN}/_e2e/marketplace-inbox/${kind}`);
      expect(await replay.json()).toEqual({ inbox_count: 1, created: 0 });
      await expect(order).toHaveCount(1);
      await drawer.getByRole('button', { name: 'Fechar novos pedidos' }).click();
    }

    const sorted = [...samplesMs].sort((a, b) => a - b);
    const p50 = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    console.log(JSON.stringify({
      metric: 'event_to_kanban_render_latency_ms',
      samples_ms: samplesMs,
      p50_ms: p50,
      p95_ms: p95,
      volume_orders: samplesMs.length,
      environment: {
        node: process.version,
        os: `${os.platform()} ${os.release()}`,
        cpus: os.cpus().length,
        backend: 'FastAPI/uvicorn + SQLite descartável, worker acionado pela bancada',
      },
    }, null, 2));

    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});
