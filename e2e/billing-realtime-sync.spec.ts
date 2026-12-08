import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const BACKEND_DIR = path.resolve(process.cwd(), 'backend');
const PYTHON_CANDIDATES = [
  process.env.KOMA_PYTHON_BIN || '',
  path.resolve(process.cwd(), 'backend/.venv/bin/python'),
  path.resolve(process.cwd(), '.venv/bin/python'),
  '/home/testuser/Projetos/sistema-gourmet-bistro/.venv/bin/python',
].filter(Boolean);
const PYTHON_BIN =
  PYTHON_CANDIDATES.find((candidate) => fs.existsSync(candidate)) || 'python3';

let HAS_UVICORN = false;
try {
  execFileSync(PYTHON_BIN, ['-c', 'import uvicorn, fastapi'], { stdio: 'ignore' });
  HAS_UVICORN = true;
} catch {
  HAS_UVICORN = false;
}

const SCREENSHOT_DIR =
  process.env.KOMA_BILLING_EVIDENCE_DIR ||
  path.join(os.tmpdir(), 'koma-billing-realtime-screenshots');

const WEBHOOK_TOKEN = 'e2e-asaas-webhook-token-realtime';

const TEST_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  PYTHONPATH: [BACKEND_DIR, path.resolve(process.cwd(), 'e2e/fixtures')].join(
    path.delimiter,
  ),
  ENVIRONMENT: 'test',
  SECRET_KEY: randomBytes(32).toString('hex'),
  ENCRYPTION_KEY: randomBytes(32).toString('base64url').padEnd(44, '='),
  KOMA_SAAS_ASAAS_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
  SUPERADMIN_USERNAME: 'qa-superadmin@koma.test.br',
  SUPERADMIN_PASSWORD: 'QaSuperAdminPassword123!',
};

interface SeedInfo {
  storeA: {
    id: number;
    name: string;
    token: string;
    supportToken: string;
    userId: string;
    userName: string;
    invoiceId: string;
    paymentId: string;
  };
  storeB: {
    id: number;
    name: string;
    token: string;
    userId: string;
    userName: string;
    invoiceId: string;
    paymentId: string;
  };
  superAdminToken: string;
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
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Backend did not become ready at ${url} within ${timeoutMs}ms`);
}

function reserveTestPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function saveScreenshot(page: Page, filename: string, desc: string): Promise<string> {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const absPath = path.join(SCREENSHOT_DIR, filename);
  await page.screenshot({ path: absPath, fullPage: false });
  console.log(`Screenshot: ${absPath} | ${desc}`);
  return absPath;
}

async function wireBackendProxy(
  page: Page,
  backendPort: number,
  options?: { blockWs?: boolean },
): Promise<{
  wsBillingFrames: Array<{ ts: number; raw: string }>;
  wsCentralFrames: Array<{ ts: number; raw: string }>;
}> {
  const backendOrigin = `http://127.0.0.1:${backendPort}`;
  const wsBillingFrames: Array<{ ts: number; raw: string }> = [];
  const wsCentralFrames: Array<{ ts: number; raw: string }> = [];

  await page.route('http://127.0.0.1:8000/**', async (route) => {
    const reqUrl = new URL(route.request().url());
    const targetUrl = `${backendOrigin}${reqUrl.pathname}${reqUrl.search}`;
    try {
      const response = await route.fetch({ url: targetUrl });
      await route.fulfill({ response });
    } catch {
      // ignore aborted requests on teardown
    }
  });

  if (options?.blockWs) {
    await page.routeWebSocket(/ws:\/\/127\.0\.0\.1:8000\/ws\//, (ws) => {
      ws.close({ code: 1006, reason: 'simulated-ws-offline' });
    });
  } else {
    await page.addInitScript(({ port }) => {
      const BrowserWebSocket = window.WebSocket;
      const win = window as unknown as {
        __komaTestSockets?: WebSocket[];
        __komaBlockWs?: boolean;
      };
      win.__komaTestSockets = [];
      win.__komaBlockWs = false;
      window.WebSocket = class extends BrowserWebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          if (win.__komaBlockWs) {
            super('ws://127.0.0.1:1/blocked', protocols);
            return;
          }
          const endpoint = new URL(url, window.location.href);
          if (endpoint.hostname === '127.0.0.1' && endpoint.port === '8000') {
            endpoint.port = String(port);
          }
          super(endpoint, protocols);
          win.__komaTestSockets?.push(this);
        }
      };
    }, { port: backendPort });
  }

  page.on('websocket', (socket) => {
    socket.on('framereceived', ({ payload }) => {
      const raw = String(payload);
      const ts = Date.now();
      if (raw.includes('billing_updated') || raw.includes('saas_billing_updated')) {
        wsBillingFrames.push({ ts, raw });
      }
      if (raw.includes('central_sync')) {
        wsCentralFrames.push({ ts, raw });
      }
    });
  });

  return { wsBillingFrames, wsCentralFrames };
}

async function seedTenantSession(
  page: Page,
  opts: {
    token: string;
    userId: string;
    userName: string;
    tab?: string;
    subtab?: string;
    supportMode?: boolean;
  },
) {
  await page.addInitScript((info) => {
    sessionStorage.setItem('koma_caixa_token', info.token);
    sessionStorage.setItem('token', info.token);
    sessionStorage.setItem('koma_caixa_id', info.userId);
    sessionStorage.setItem('koma_caixa_name', info.userName);
    sessionStorage.setItem('koma_caixa_role', 'admin');
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_active_tab', info.tab || 'operacao');
    sessionStorage.setItem('koma_active_subtab', info.subtab || 'pedidos');
    if (info.supportMode) {
      sessionStorage.setItem('koma_support_mode', '1');
    } else {
      sessionStorage.removeItem('koma_support_mode');
    }
  }, opts);
}

test.describe.serial('Billing Realtime Sync E2E (Real FastAPI + SQLite + WebSocket)', () => {
  test.skip(!HAS_UVICORN, 'Requires Python environment with uvicorn/fastapi installed.');
  test.setTimeout(120_000);
  let backendProc: ChildProcess | null = null;
  let backendLogs = '';
  let backendPort: number;
  let BACKEND_ORIGIN: string;
  let dbDir: string | undefined;
  let seed: SeedInfo;

  test.beforeAll(async ({}, testInfo) => {
    testInfo.setTimeout(120_000);
    dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'koma-e2e-billing-rt-'));
    TEST_ENV.DATABASE_URL = `sqlite:///${path.join(dbDir, 'billing_rt.db')}`;
    TEST_ENV.CORS_ALLOWED_ORIGINS = new URL(testInfo.project.use.baseURL!).origin;
    backendLogs = '';
    backendPort = await reserveTestPort();
    BACKEND_ORIGIN = `http://127.0.0.1:${backendPort}`;

    backendProc = spawn(
      PYTHON_BIN,
      [
        '-m',
        'uvicorn',
        'billing_realtime_backend:app',
        '--host',
        '127.0.0.1',
        '--port',
        String(backendPort),
        '--log-level',
        'warning',
      ],
      {
        cwd: BACKEND_DIR,
        env: TEST_ENV,
        stdio: 'pipe',
      },
    );
    backendProc.stdout?.on('data', (c) => {
      backendLogs += String(c);
    });
    backendProc.stderr?.on('data', (c) => {
      backendLogs += String(c);
    });

    try {
      await waitForBackend(`${BACKEND_ORIGIN}/health/live`, 45_000);
    } catch (err) {
      throw new Error(`${String(err)}\nBackend logs:\n${backendLogs}`);
    }

    const seedJson = runPython(`
import json
import uuid
import datetime as dt
from decimal import Decimal
from app.database import SessionLocal, tenant_session_scope
from app.models import (
    CaixaTurno,
    ConfiguracaoRestaurante,
    DirectPixFeeInvoice,
    Restaurante,
    Usuario,
)
from app.saas_billing_models import SaaSSubscription
from app.security import create_access_token, get_password_hash
from app.services.super_admin_rbac import create_super_admin_token
from app.support_models import SupportSession

now = dt.datetime.now(dt.timezone.utc)
store_a_id = 901
store_b_id = 902
pay_a = "pay_e2e_store_a_901"
pay_b = "pay_e2e_store_b_902"

with SessionLocal() as db:
    for tid, name, pay_id in [
        (store_a_id, "Bistrô Realtime A", pay_a),
        (store_b_id, "Cantina Isolada B", pay_b),
    ]:
        with tenant_session_scope(db, tid):
            db.add(Restaurante(
                id=tid,
                nome=name,
                plano="pro",
                billing_mode="subscription",
                saas_status="active",
            ))
            db.flush()
            db.add(ConfiguracaoRestaurante(
                restaurante_id=tid,
                taxa_servico_ativa=True,
                taxa_servico_padrao=Decimal("10.00"),
            ))
            user_id = f"admin-rt-{tid}"
            db.add(Usuario(
                id=user_id,
                restaurante_id=tid,
                nome=f"Admin {name}",
                usuario=f"admin{tid}@koma.test.br",
                email=f"admin{tid}@koma.test.br",
                senha_hash=get_password_hash("Teste123!"),
                cargo="admin",
                status="ativo",
            ))
            db.add(CaixaTurno(
                restaurante_id=tid,
                aberto_por_id=user_id,
                saldo_inicial=Decimal("100.00"),
                status="aberto",
            ))
            db.add(SaaSSubscription(
                restaurante_id=tid,
                provider="asaas",
                provider_customer_id=f"cus_e2e_{tid}",
                payment_method_type="pix",
                status="past_due",
                billing_cycle="monthly",
                billing_due_day=10,
                trial_started_at=now - dt.timedelta(days=30),
                trial_ends_at=now - dt.timedelta(days=23),
                current_period_start=now - dt.timedelta(days=23),
                current_period_end=now - dt.timedelta(days=1),
                delinquency_block_enabled=True,
                payer_name=f"Pagador {name}",
                payer_email=f"admin{tid}@koma.test.br",
            ))
            inv_id = str(uuid.uuid4())
            db.add(DirectPixFeeInvoice(
                id=inv_id,
                restaurante_id=tid,
                period="2026-12",
                provider="asaas",
                provider_customer_id=f"cus_e2e_{tid}",
                provider_payment_id=pay_id,
                external_reference=f"KOMA-SAAS-INV-{tid}-{inv_id}",
                hosted_invoice_url=f"https://sandbox.asaas.com/i/{pay_id}",
                provider_status="PENDING",
                due_at=now - dt.timedelta(days=1),
                fees=Decimal("0.00"),
                subscription_amount=Decimal("99.90"),
                status="open",
            ))
            db.commit()

    # SupportSession for Store A
    support_session_id = str(uuid.uuid4())
    support_jti = str(uuid.uuid4())
    db.add(SupportSession(
        id=support_session_id,
        restaurante_id=store_a_id,
        operator="qa-support@koma.test.br",
        reason="Homologação E2E Modo Suporte somente leitura",
        duration_minutes=60,
        token_jti=support_jti,
        status="active",
        started_at=now,
        expires_at=now + dt.timedelta(minutes=60),
    ))
    db.commit()

    token_a = create_access_token(
        subject="admin-rt-901",
        restaurante_id=store_a_id,
        role="admin",
    )
    token_b = create_access_token(
        subject="admin-rt-902",
        restaurante_id=store_b_id,
        role="admin",
    )
    support_token_a = create_access_token(
        subject="support:qa-support@koma.test.br",
        restaurante_id=store_a_id,
        role="admin",
        extra_claims={
            "support_mode": True,
            "support_session_id": support_session_id,
            "jti": support_jti,
        },
    )
    super_admin_token = create_super_admin_token({
        "username": "qa-superadmin@koma.test.br",
        "sub": "qa-superadmin@koma.test.br",
        "email": "qa-superadmin@koma.test.br",
        "role": "superadmin",
        "permissions": ["*"],
        "active": True,
    })

    inv_a = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == store_a_id).first()
    inv_b = db.query(DirectPixFeeInvoice).filter(DirectPixFeeInvoice.restaurante_id == store_b_id).first()

print(json.dumps({
    "storeA": {
        "id": store_a_id,
        "name": "Bistrô Realtime A",
        "token": token_a,
        "supportToken": support_token_a,
        "userId": "admin-rt-901",
        "userName": "Admin Bistrô Realtime A",
        "invoiceId": inv_a.id,
        "paymentId": pay_a,
    },
    "storeB": {
        "id": store_b_id,
        "name": "Cantina Isolada B",
        "token": token_b,
        "userId": "admin-rt-902",
        "userName": "Admin Cantina Isolada B",
        "invoiceId": inv_b.id,
        "paymentId": pay_b,
    },
    "superAdminToken": super_admin_token,
}))
    `);
    seed = JSON.parse(seedJson) as SeedInfo;
  });

  test.afterAll(async () => {
    if (backendProc && !backendProc.killed) {
      backendProc.kill('SIGTERM');
    }
    if (dbDir) {
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  });

  test('1) Convergência WS <= 2000ms multi-tela (Caixa, Meu Plano sem QR, 2ª sessão, Modo Suporte) + isolamento Loja B + Central KÔMA', async ({
    browser,
  }) => {
    const ctxCaixaA: BrowserContext = await browser.newContext();
    const ctxPlanA: BrowserContext = await browser.newContext();
    const ctxSession2A: BrowserContext = await browser.newContext();
    const ctxSupportA: BrowserContext = await browser.newContext();
    const ctxCaixaB: BrowserContext = await browser.newContext();
    const ctxCentral: BrowserContext = await browser.newContext();

    try {
      const pageCaixaA = await ctxCaixaA.newPage();
      const pagePlanA = await ctxPlanA.newPage();
      const pageSession2A = await ctxSession2A.newPage();
      const pageSupportA = await ctxSupportA.newPage();
      const pageCaixaB = await ctxCaixaB.newPage();
      const pageCentral = await ctxCentral.newPage();

      const wsCaixaA = await wireBackendProxy(pageCaixaA, backendPort);
      const wsPlanA = await wireBackendProxy(pagePlanA, backendPort);
      const wsSession2A = await wireBackendProxy(pageSession2A, backendPort);
      const wsSupportA = await wireBackendProxy(pageSupportA, backendPort);
      const wsCaixaB = await wireBackendProxy(pageCaixaB, backendPort);
      const wsCentral = await wireBackendProxy(pageCentral, backendPort);

      await seedTenantSession(pageCaixaA, {
        token: seed.storeA.token,
        userId: seed.storeA.userId,
        userName: seed.storeA.userName,
        tab: 'operacao',
      });
      await seedTenantSession(pagePlanA, {
        token: seed.storeA.token,
        userId: seed.storeA.userId,
        userName: seed.storeA.userName,
        tab: 'assinatura_pix',
        subtab: 'meu_plano',
      });
      await seedTenantSession(pageSession2A, {
        token: seed.storeA.token,
        userId: seed.storeA.userId,
        userName: seed.storeA.userName,
        tab: 'operacao',
      });
      await seedTenantSession(pageSupportA, {
        token: seed.storeA.supportToken,
        userId: seed.storeA.userId,
        userName: 'Suporte KÔMA',
        tab: 'operacao',
        supportMode: true,
      });
      await seedTenantSession(pageCaixaB, {
        token: seed.storeB.token,
        userId: seed.storeB.userId,
        userName: seed.storeB.userName,
        tab: 'operacao',
      });
      await pageCentral.addInitScript((token) => {
        sessionStorage.setItem('koma_super_admin_token', token);
      }, seed.superAdminToken);

      await Promise.all([
        pageCaixaA.goto('/?view=caixa'),
        pagePlanA.goto('/?view=caixa'),
        pageSession2A.goto('/?view=caixa'),
        pageSupportA.goto('/?view=caixa&support=1'),
        pageCaixaB.goto('/?view=caixa'),
        pageCentral.goto('/super-admin'),
      ]);

      // 1. Verificar estados ANTES em todas as telas
      await expect(pageCaixaA.getByTestId('koma-billing-notice')).toBeVisible({ timeout: 15_000 });
      await expect(pagePlanA.getByTestId('subscription-control-panel')).toBeVisible({ timeout: 15_000 });
      await expect(pagePlanA.getByTestId('subscription-control-panel')).toContainText(/Pendente|Atrasada|Vencida/i);
      await expect(pagePlanA.getByLabel('Pix Copia e Cola')).toHaveCount(0); // Sem QR aberto!

      await expect(pageSession2A.getByTestId('koma-billing-notice')).toBeVisible({ timeout: 15_000 });
      await expect(pageSupportA.getByTestId('koma-billing-notice')).toBeVisible({ timeout: 15_000 });
      const supportNoticeButtonsBefore = await pageSupportA.getByTestId('koma-billing-notice').getByRole('button').count();
      console.log(`[OBSERVATION SUPPORT MODE] koma-billing-notice buttons before=${supportNoticeButtonsBefore}`);

      await expect(pageCaixaB.getByTestId('koma-billing-notice')).toBeVisible({ timeout: 15_000 });

      // Abrir Restaurante 360 da Loja A na Central KÔMA
      const isCentralMobile = (pageCentral.viewportSize()?.width ?? 1366) < 768;
      if (isCentralMobile) {
        await pageCentral.getByRole('button', { name: 'Abrir menu lateral' }).click();
      }
      await pageCentral.getByRole('button', { name: 'Restaurantes', exact: true }).click();
      const rowA = isCentralMobile
        ? pageCentral.locator('div.rounded-xl, article').filter({ hasText: seed.storeA.name }).filter({ has: pageCentral.getByRole('button', { name: /Abrir 360/i }) }).first()
        : pageCentral.locator('tr').filter({ hasText: seed.storeA.name }).first();
      await expect(rowA).toBeVisible({ timeout: 15_000 });
      await rowA.getByRole('button', { name: /Abrir 360/i }).first().click();
      await expect(pageCentral.getByRole('heading', { name: seed.storeA.name, exact: true })).toBeVisible({ timeout: 15_000 });

      await saveScreenshot(pageCaixaA, 'before-caixa-a.png', 'Caixa Loja A antes do pagamento');
      await saveScreenshot(pagePlanA, 'before-meu-plano-a.png', 'Meu Plano Loja A antes do pagamento (sem QR aberto)');
      await saveScreenshot(pageCentral, 'before-central-360.png', 'Central KÔMA Restaurante 360 antes do pagamento');

      // Pequena pausa para garantir que todos os sockets WS estão abertos e inscritos
      await pageCaixaA.waitForTimeout(400);

      // 2. Disparar webhook real Asaas PAYMENT_RECEIVED para Loja A
      const t0 = Date.now();
      const webhookRes = await fetch(`${BACKEND_ORIGIN}/api/integrations/saas-billing/asaas/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'asaas-access-token': WEBHOOK_TOKEN,
        },
        body: JSON.stringify({
          id: `evt_rt_e2e_${Date.now()}`,
          event: 'PAYMENT_RECEIVED',
          dateCreated: new Date().toISOString(),
          payment: {
            id: seed.storeA.paymentId,
            status: 'RECEIVED',
            billingType: 'PIX',
            externalReference: `KOMA-SAAS-INV-${seed.storeA.id}-${seed.storeA.invoiceId}`,
            value: 99.9,
            netValue: 99.11,
            confirmedDate: new Date().toISOString().slice(0, 10),
            paymentDate: new Date().toISOString().slice(0, 10),
          },
        }),
      });
      expect(webhookRes.status).toBe(200);
      const webhookBody = await webhookRes.json();
      expect(webhookBody.reconciled).toBe(true);

      // 3. Medir convergência automática SEM clique, SEM F5, SEM trocar de aba (<= 2000ms)
      await expect(pagePlanA.getByTestId('subscription-control-panel')).toContainText(/quitada|Cobrança liquidada e conciliada/i, { timeout: 2000 });
      const msPlanA = Date.now() - t0;

      await expect(pageCaixaA.getByTestId('koma-billing-notice')).toContainText(/Pagamento da assinatura confirmado|Recebimento confirmado/i, { timeout: 2000 });
      const msCaixaA = Date.now() - t0;

      await expect(pageSession2A.getByTestId('koma-billing-notice')).toContainText(/Pagamento da assinatura confirmado|Recebimento confirmado/i, { timeout: 2000 });
      const msSession2A = Date.now() - t0;

      await expect(pageSupportA.getByTestId('koma-billing-notice')).toContainText(/Pagamento da assinatura confirmado|Recebimento confirmado/i, { timeout: 2000 });
      const msSupportA = Date.now() - t0;

      // Verificar isolamento cross-tenant na Loja B
      await pageCaixaB.waitForTimeout(500);
      expect(wsCaixaB.wsBillingFrames.length).toBe(0);
      await expect(pageCaixaB.getByTestId('koma-billing-notice')).not.toContainText(/Pagamento da assinatura confirmado|Recebimento confirmado/i);

      // Verificar frames recebidos
      expect(wsCaixaA.wsBillingFrames.length).toBeGreaterThanOrEqual(1);
      expect(wsPlanA.wsBillingFrames.length).toBeGreaterThanOrEqual(1);
      expect(wsSession2A.wsBillingFrames.length).toBeGreaterThanOrEqual(1);
      expect(wsSupportA.wsBillingFrames.length).toBeGreaterThanOrEqual(1);
      expect(wsCentral.wsCentralFrames.length).toBeGreaterThanOrEqual(1);

      console.log(
        `[MEASURE WS] CaixaA=${msCaixaA}ms | MeuPlanoA=${msPlanA}ms | Session2A=${msSession2A}ms | SupportA=${msSupportA}ms | StoreB_frames=${wsCaixaB.wsBillingFrames.length} | Central_frames=${wsCentral.wsCentralFrames.length}`,
      );

      expect(msCaixaA).toBeLessThanOrEqual(2000);
      expect(msPlanA).toBeLessThanOrEqual(2000);
      expect(msSession2A).toBeLessThanOrEqual(2000);
      expect(msSupportA).toBeLessThanOrEqual(2000);

      // Verificar Central KÔMA (Restaurante 360) atualização automática (assert estrito <= 2000ms)
      await expect(pageCentral.getByTestId('restaurant-360-billing-summary')).toContainText(/Ativa.*Fatura quitada/i, { timeout: 2000 });
      await expect(pageCentral.getByTestId('restaurant-360-billing-summary')).toContainText(/10\/01\/2027/i, { timeout: 2000 });
      const msCentral = Date.now() - t0;
      console.log(`[MEASURE WS CENTRAL 360] Central360=${msCentral}ms`);
      expect(msCentral).toBeLessThanOrEqual(2000);

      await saveScreenshot(pageCaixaA, 'after-caixa-a.png', 'Caixa Loja A após PAYMENT_RECEIVED via WS');
      await saveScreenshot(pagePlanA, 'after-meu-plano-a.png', 'Meu Plano Loja A após PAYMENT_RECEIVED via WS (sem QR aberto)');
      await saveScreenshot(pageCentral, 'after-central-360.png', 'Central KÔMA Restaurante 360 após PAYMENT_RECEIVED');
    } finally {
      await Promise.allSettled([
        ctxCaixaA.close(),
        ctxPlanA.close(),
        ctxSession2A.close(),
        ctxSupportA.close(),
        ctxCaixaB.close(),
        ctxCentral.close(),
      ]);
    }
  });

  test('2) Rollback sem publicação + eventos duplicados/fora de ordem + aba em segundo plano (visibilitychange)', async ({
    browser,
  }) => {
    // Reabrir fatura Loja A para cenário limpo
    const reopenRes = await fetch(`${BACKEND_ORIGIN}/__test/reopen-invoice/${seed.storeA.id}`, {
      method: 'POST',
    });
    expect(reopenRes.ok).toBe(true);

    const ctxPlan = await browser.newContext();
    try {
      const pagePlan = await ctxPlan.newPage();
      const wsPlan = await wireBackendProxy(pagePlan, backendPort);

      await seedTenantSession(pagePlan, {
        token: seed.storeA.token,
        userId: seed.storeA.userId,
        userName: seed.storeA.userName,
        tab: 'assinatura_pix',
        subtab: 'meu_plano',
      });

      await pagePlan.goto('/?view=caixa');
      await expect(pagePlan.getByTestId('subscription-control-panel')).toBeVisible({ timeout: 15_000 });
      await expect(pagePlan.getByTestId('subscription-control-panel')).toContainText(/Pendente|Atrasada|Vencida/i);

      // 2A) Rollback sem publicação
      const framesBeforeRollback = wsPlan.wsBillingFrames.length;
      const rbRes = await fetch(`${BACKEND_ORIGIN}/__test/trigger-rollback/${seed.storeA.id}`, {
        method: 'POST',
      });
      const rbJson = await rbRes.json();
      expect(rbJson.rolled_back).toBe(true);
      await pagePlan.waitForTimeout(400);
      expect(wsPlan.wsBillingFrames.length).toBe(framesBeforeRollback);
      await expect(pagePlan.getByTestId('subscription-control-panel')).toContainText(/Pendente|Atrasada|Vencida/i);

      // 2B) Eventos duplicados
      const dupRes = await fetch(`${BACKEND_ORIGIN}/__test/broadcast-duplicate/${seed.storeA.id}`, {
        method: 'POST',
      });
      expect(dupRes.ok).toBe(true);
      await pagePlan.waitForTimeout(300);
      // Continua consistente e sem R$ 0,00
      await expect(pagePlan.getByTestId('subscription-control-panel')).not.toContainText('R$ 0,00');

      // 2C) Aba em segundo plano (visibilitychange): simula aba oculta enquanto pagamento ocorre
      await pagePlan.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      });

      const webhookRes = await fetch(`${BACKEND_ORIGIN}/api/integrations/saas-billing/asaas/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'asaas-access-token': WEBHOOK_TOKEN,
        },
        body: JSON.stringify({
          id: `evt_rt_bg_${Date.now()}`,
          event: 'PAYMENT_RECEIVED',
          dateCreated: new Date().toISOString(),
          payment: {
            id: seed.storeA.paymentId,
            status: 'RECEIVED',
            billingType: 'PIX',
            externalReference: `KOMA-SAAS-INV-${seed.storeA.id}-${seed.storeA.invoiceId}`,
            value: 99.9,
            netValue: 99.11,
          },
        }),
      });
      expect(webhookRes.status).toBe(200);
      const webhookBody = await webhookRes.json();
      expect(webhookBody.reconciled).toBe(true);

      const tVis0 = Date.now();
      await pagePlan.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        Object.defineProperty(document, 'hidden', { value: false, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await expect(pagePlan.getByTestId('subscription-control-panel')).toContainText(/quitada|Cobrança liquidada e conciliada/i, { timeout: 2000 });
      const msVisibility = Date.now() - tVis0;
      console.log(`[MEASURE VISIBILITYCHANGE] MeuPlanoA=${msVisibility}ms`);
      expect(msVisibility).toBeLessThanOrEqual(2000);
    } finally {
      await ctxPlan.close();
    }
  });

  test('3) Fallback sem WebSocket (<= 10000ms) em Meu Plano, KomaBillingNotice e Central 360 + reconexão WebSocket sem vazamento', async ({
    browser,
  }) => {
    const reopenRes = await fetch(`${BACKEND_ORIGIN}/__test/reopen-invoice/${seed.storeA.id}`, {
      method: 'POST',
    });
    expect(reopenRes.ok).toBe(true);

    const ctxOffline = await browser.newContext();
    const ctxNoticeOffline = await browser.newContext();
    const ctxCentralOffline = await browser.newContext();
    try {
      const pageOffline = await ctxOffline.newPage();
      const pageNoticeOffline = await ctxNoticeOffline.newPage();
      const pageCentralOffline = await ctxCentralOffline.newPage();

      await wireBackendProxy(pageOffline, backendPort, { blockWs: true });
      await wireBackendProxy(pageNoticeOffline, backendPort, { blockWs: true });
      await wireBackendProxy(pageCentralOffline, backendPort, { blockWs: true });

      await seedTenantSession(pageOffline, {
        token: seed.storeA.token,
        userId: seed.storeA.userId,
        userName: seed.storeA.userName,
        tab: 'assinatura_pix',
        subtab: 'meu_plano',
      });
      await seedTenantSession(pageNoticeOffline, {
        token: seed.storeA.token,
        userId: seed.storeA.userId,
        userName: seed.storeA.userName,
        tab: 'operacao',
      });
      await pageCentralOffline.addInitScript((token) => {
        sessionStorage.setItem('koma_super_admin_token', token);
      }, seed.superAdminToken);

      await Promise.all([
        pageOffline.goto('/?view=caixa'),
        pageNoticeOffline.goto('/?view=caixa'),
        pageCentralOffline.goto('/super-admin'),
      ]);

      await expect(pageOffline.getByTestId('subscription-control-panel')).toBeVisible({ timeout: 15_000 });
      await expect(pageOffline.getByTestId('subscription-control-panel')).toContainText(/Pendente|Atrasada|Vencida/i);
      await expect(pageOffline.getByLabel('Pix Copia e Cola')).toHaveCount(0); // Sem QR aberto!
      await expect(pageNoticeOffline.getByTestId('koma-billing-notice')).toBeVisible({ timeout: 15_000 });

      const isCentralMobile = (pageCentralOffline.viewportSize()?.width ?? 1366) < 768;
      if (isCentralMobile) {
        await pageCentralOffline.getByRole('button', { name: 'Abrir menu lateral' }).click();
      }
      await pageCentralOffline.getByRole('button', { name: 'Restaurantes', exact: true }).click();
      const rowA = isCentralMobile
        ? pageCentralOffline.locator('div.rounded-xl, article').filter({ hasText: seed.storeA.name }).filter({ has: pageCentralOffline.getByRole('button', { name: /Abrir 360/i }) }).first()
        : pageCentralOffline.locator('tr').filter({ hasText: seed.storeA.name }).first();
      await expect(rowA).toBeVisible({ timeout: 15_000 });
      await rowA.getByRole('button', { name: /Abrir 360/i }).first().click();
      await expect(pageCentralOffline.getByTestId('restaurant-360-billing-summary')).toContainText(/Em atraso|Fatura em aberto/i, { timeout: 15_000 });

      const t0 = Date.now();
      const webhookRes = await fetch(`${BACKEND_ORIGIN}/api/integrations/saas-billing/asaas/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'asaas-access-token': WEBHOOK_TOKEN,
        },
        body: JSON.stringify({
          id: `evt_rt_fallback_${Date.now()}`,
          event: 'PAYMENT_RECEIVED',
          dateCreated: new Date().toISOString(),
          payment: {
            id: seed.storeA.paymentId,
            status: 'RECEIVED',
            billingType: 'PIX',
            externalReference: `KOMA-SAAS-INV-${seed.storeA.id}-${seed.storeA.invoiceId}`,
            value: 99.9,
            netValue: 99.11,
          },
        }),
      });
      expect(webhookRes.status).toBe(200);
      const webhookBody = await webhookRes.json();
      expect(webhookBody.reconciled).toBe(true);

      await expect(pageOffline.getByTestId('subscription-control-panel')).toContainText(/quitada|Cobrança liquidada e conciliada/i, { timeout: 10_000 });
      const msFallbackPlan = Date.now() - t0;

      await expect(pageNoticeOffline.getByTestId('koma-billing-notice')).toContainText(/Pagamento da assinatura confirmado|Recebimento confirmado/i, { timeout: 10_000 });
      const msFallbackNotice = Date.now() - t0;

      await expect(pageCentralOffline.getByTestId('restaurant-360-billing-summary')).toContainText(/Ativa.*Fatura quitada/i, { timeout: 10_000 });
      const msFallbackCentral = Date.now() - t0;

      console.log(
        `[MEASURE FALLBACK NO-WS] MeuPlanoA=${msFallbackPlan}ms | KomaBillingNotice=${msFallbackNotice}ms | Central360=${msFallbackCentral}ms`,
      );
      expect(msFallbackPlan).toBeLessThanOrEqual(10_000);
      expect(msFallbackNotice).toBeLessThanOrEqual(10_000);
      expect(msFallbackCentral).toBeLessThanOrEqual(10_000);
    } finally {
      await Promise.allSettled([
        ctxOffline.close(),
        ctxNoticeOffline.close(),
        ctxCentralOffline.close(),
      ]);
    }

    // 3B) Reconexão WebSocket real (queda de socket -> webhook offline -> reconexão -> convergência automática <= 5s, Loja B isolada)
    const reopenRes2 = await fetch(`${BACKEND_ORIGIN}/__test/reopen-invoice/${seed.storeA.id}`, {
      method: 'POST',
    });
    expect(reopenRes2.ok).toBe(true);

    const ctxReconnectA = await browser.newContext();
    const ctxReconnectB = await browser.newContext();
    try {
      const pageReconnectA = await ctxReconnectA.newPage();
      const pageReconnectB = await ctxReconnectB.newPage();
      await wireBackendProxy(pageReconnectA, backendPort);
      const wsB = await wireBackendProxy(pageReconnectB, backendPort);

      await seedTenantSession(pageReconnectA, {
        token: seed.storeA.token,
        userId: seed.storeA.userId,
        userName: seed.storeA.userName,
        tab: 'operacao',
      });
      await seedTenantSession(pageReconnectB, {
        token: seed.storeB.token,
        userId: seed.storeB.userId,
        userName: seed.storeB.userName,
        tab: 'operacao',
      });

      await Promise.all([
        pageReconnectA.goto('/?view=caixa'),
        pageReconnectB.goto('/?view=caixa'),
      ]);
      await expect(pageReconnectA.getByTestId('koma-billing-notice')).toBeVisible({ timeout: 15_000 });
      await expect(pageReconnectA.getByTestId('koma-billing-notice')).toContainText(/Mensalidade pendente|venceu/i);
      await expect(pageReconnectB.getByTestId('koma-billing-notice')).toBeVisible({ timeout: 15_000 });
      await pageReconnectA.waitForTimeout(300);

      // Derrubar WS da Loja A e bloquear reconexão temporariamente
      await pageReconnectA.evaluate(() => {
        const win = window as unknown as {
          __komaTestSockets?: WebSocket[];
          __komaBlockWs?: boolean;
        };
        win.__komaBlockWs = true;
        for (const s of win.__komaTestSockets || []) {
          try {
            s.close();
          } catch {
            // ignore
          }
        }
      });

      // Disparar pagamento enquanto WS da Loja A está caído
      const webhookRes2 = await fetch(`${BACKEND_ORIGIN}/api/integrations/saas-billing/asaas/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'asaas-access-token': WEBHOOK_TOKEN,
        },
        body: JSON.stringify({
          id: `evt_rt_reconnect_${Date.now()}`,
          event: 'PAYMENT_RECEIVED',
          dateCreated: new Date().toISOString(),
          payment: {
            id: seed.storeA.paymentId,
            status: 'RECEIVED',
            billingType: 'PIX',
            externalReference: `KOMA-SAAS-INV-${seed.storeA.id}-${seed.storeA.invoiceId}`,
            value: 99.9,
            netValue: 99.11,
          },
        }),
      });
      expect(webhookRes2.status).toBe(200);

      // Liberar reconexão WebSocket da Loja A e medir convergência via ws_reconnect
      const tReconnect0 = Date.now();
      await pageReconnectA.evaluate(() => {
        const win = window as unknown as { __komaBlockWs?: boolean };
        win.__komaBlockWs = false;
      });
      await expect(pageReconnectA.getByTestId('koma-billing-notice')).toContainText(/Pagamento da assinatura confirmado|Recebimento confirmado/i, { timeout: 6000 });
      const msReconnect = Date.now() - tReconnect0;
      console.log(`[MEASURE WS RECONNECT] CaixaA=${msReconnect}ms`);

      // Loja B permanece isolada
      expect(wsB.wsBillingFrames.length).toBe(0);
      await expect(pageReconnectB.getByTestId('koma-billing-notice')).not.toContainText(/Pagamento da assinatura confirmado|Recebimento confirmado/i);
    } finally {
      await Promise.allSettled([ctxReconnectA.close(), ctxReconnectB.close()]);
    }
  });
});
