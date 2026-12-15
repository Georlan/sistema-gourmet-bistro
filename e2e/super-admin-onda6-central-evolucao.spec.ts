import { expect, test, type Page } from "@playwright/test";

async function installOnda6Mocks(page: Page, runtimeEnvironment = "production") {
  await page.route("**/health/live", route =>
    route.fulfill({ json: { status: "ok", commit: "onda6-qa", version: "v2" } }),
  );
  await page.route("**/api/super-admin/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/restaurantes")) {
      return route.fulfill({
        json: [
          {
            id: "97201",
            name: "Cantina Central QA",
            plan: "pro",
            status: "ACTIVE",
            subdomain: "cantina-qa",
            accountType: "real",
            operationalStage: "operating",
            monthlyOrders: 142,
            onlinePaymentStatus: "connected",
          },
        ],
      });
    }
    if (path.endsWith("/contracts")) return route.fulfill({ json: { items: [], pendingCount: 0 } });
    if (path.endsWith("/reports/overview-action-queue")) {
      return route.fulfill({
        json: {
          items: [
            {
              id: "q1",
              severity: "critical",
              title: "Fila de impressão retida",
              detail: "2 documentos aguardando agente",
              tenant_id: 97201,
              target: "incidents",
            },
          ],
        },
      });
    }
    if (path.endsWith("/integrations/health")) {
      return route.fulfill({
        json: {
          runtime: { environment: runtimeEnvironment },
          database: { status: "available", latency_ms: 15 },
          evolution: { service_status: "available", legacy_session: "open", shared_is_legacy: true },
        },
      });
    }
    if (path.endsWith("/whatsapp/overview")) {
      return route.fulfill({
        json: {
          checked_at: "2026-12-15T18:00:00Z",
          month_utc: "2026-12",
          total_restaurants: 1,
          page_offset: 0,
          page_limit: 25,
          sender: { state: "configured", connection: "matched", interval_seconds: 8, failures: 0 },
          page_totals: { attempts: 12, accepted: 12, waiting: 0, failed: 0, discarded: 0 },
          tenants: [
            {
              restaurant_id: 97201,
              restaurant_name: "Cantina Central QA",
              saas_status: "ACTIVE",
              permissions: {
                managed: true,
                operator_allowed: true,
                customer_allowed: false,
                operator_registered: true,
                customer_requested: false,
                operator_effective: true,
                customer_effective: false,
              },
              usage: { attempts: 12, accepted: 12, failed: 0, discarded: 0, deferred: 0, average_queue_ms: 210, estimated_customer_cost_brl: "0.00" },
              queue: { total: 0, by_kind: {}, oldest_seconds: null, groups_near_expiry: 0, ttl_risk: false, http429_last_24h_in_outbox: 0 },
            },
          ],
        },
      });
    }
    if (path.endsWith("/access")) {
      return route.fulfill({
        json: [
          {
            restaurantId: "97201",
            restaurantName: "Cantina Central QA",
            slug: "cantina-qa",
            plan: "pro",
            saasStatus: "ACTIVE",
            onlinePaymentStatus: "connected",
            totalUsers: 2,
            activeUsers: 2,
            inactiveUsers: 0,
            pendingUsers: 0,
            activeAdmins: 1,
            diagnostics: [{ severity: "warning", code: "sample", message: "Revisar operador", action: "Conferir acesso" }],
          },
        ],
      });
    }
    if (path.includes("/access/restaurantes/")) {
      return route.fulfill({
        json: {
          restaurantId: "97201",
          restaurantName: "Cantina Central QA",
          users: [
            {
              id: "u1",
              name: "Responsável QA",
              email: "gestor@cantina-qa.test",
              role: "admin",
              status: "ativo",
              createdAt: "2026-11-01T10:00:00Z",
            },
          ],
        },
      });
    }
    if (path.endsWith("/audit")) {
      return route.fulfill({
        json: [
          {
            id: "901",
            restauranteId: "97201",
            restaurantName: "Cantina Central QA",
            actor: "founder",
            action: "SUPERADMIN_TENANT_UPDATE",
            reason: "Ajuste auditado QA",
            createdAt: "2026-12-15T17:40:00Z",
            beforeData: { delivery: false, api_token: "secret-should-redact" },
            afterData: { delivery: true, cpf: "12345678900" },
          },
        ],
      });
    }
    if (path.endsWith("/incidents/attention")) return route.fulfill({ json: { checked_at: "2026-12-15T18:00:00Z", items: [] } });
    if (path.endsWith("/incidents") || path.endsWith("/incidents/grouped")) return route.fulfill({ json: [] });
    if (path.endsWith("/incidents/summary")) return route.fulfill({ json: { total: 0, by_severity: {}, by_source: {} } });
    if (path.endsWith("/devices")) return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`Onda 6 Central & Evolução: hierarquia, zero PII, alvos 44px e B15/B17 protegidos (${theme})`, async ({ page }) => {
    await page.addInitScript(t => {
      localStorage.setItem("koma_superadmin_theme", t);
      sessionStorage.setItem("koma_super_admin_token", "e2e-token");
    }, theme);
    await installOnda6Mocks(page, "production");

    await page.goto("/super-admin");
    await expect(page.locator("#superadmin-root")).toHaveAttribute("data-koma-theme", theme);

    // Topbar sem corte horizontal mesmo com título "Configurações"
    const isMobile = (page.viewportSize()?.width ?? 1366) < 768;
    if (isMobile) await page.getByRole("button", { name: "Abrir menu lateral" }).click();
    await page.locator("#superadmin-sidebar").getByRole("button", { name: "Configurações", exact: true }).click();

    const logoutBtn = page.getByRole("button", { name: "Sair", exact: true });
    await expect(logoutBtn).toBeVisible();
    const logoutBox = await logoutBtn.boundingBox();
    expect(logoutBox!.height).toBeGreaterThanOrEqual(44);
    expect(logoutBox!.x + logoutBox!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);

    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);

    // Saúde com detalhes de fila sob demanda
    await page.getByRole("tab", { name: "Plataforma & Operadores", exact: true }).click();
    await expect(page.getByText("Respondendo (live)")).toBeVisible();
    const toggleQueueBtn = page.getByRole("button", { name: "Abrir fila e permissões" });
    await expect(toggleQueueBtn).toBeVisible();
    expect((await toggleQueueBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await toggleQueueBtn.click();
    await expect(page.getByRole("heading", { name: "WhatsApp Business compartilhado", exact: true })).toBeVisible();

    // Auditoria com redação de segredos/PII
    await page.getByRole("button", { name: "Auditoria", exact: true }).click();
    const diffBtn = page.getByRole("button", { name: "Ver alterações (before / after)" });
    expect((await diffBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await diffBtn.click();
    await expect(page.getByText("[REDACTED]").first()).toBeVisible();
    await expect(page.getByText("secret-should-redact")).toHaveCount(0);
    await expect(page.getByText("12345678900")).toHaveCount(0);

    // Redes & Sugestões (B15/B17) protegido por flag em produção e sem CTA falso
    await page.getByRole("tab", { name: "Redes & Sugestões", exact: true }).click();
    await expect(page.getByTestId("b15-evolution-locked")).toBeVisible();
    await expect(page.getByRole("button", { name: /Salvar|Ativar|Publicar/i })).toHaveCount(0);
    await page.getByRole("tab", { name: /Sugestões operacionais/i }).click();
    await expect(page.getByTestId("b17-evolution-locked")).toBeVisible();
    await expect(page.getByRole("button", { name: /Salvar|Ativar|Automatizar/i })).toHaveCount(0);
  });
}

test("B15/B17 com flag QA fora de produção exibe prévia somente leitura e Acessos mascara PII", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("koma_superadmin_theme", "light");
    localStorage.setItem("koma_sa_evolution_preview", "1");
    sessionStorage.setItem("koma_super_admin_token", "e2e-token");
  });
  await installOnda6Mocks(page, "staging");

  await page.goto("/super-admin");
  const isMobile = (page.viewportSize()?.width ?? 1366) < 768;
  if (isMobile) await page.getByRole("button", { name: "Abrir menu lateral" }).click();
  await page.locator("#superadmin-sidebar").getByRole("button", { name: "Configurações", exact: true }).click();
  await page.getByRole("tab", { name: "Redes & Sugestões", exact: true }).click();
  await expect(page.getByTestId("b15-evolution-preview")).toBeVisible();
  await page.getByRole("tab", { name: /Sugestões operacionais/i }).click();
  await expect(page.getByTestId("b17-evolution-preview")).toBeVisible();

  // Acessos cross-tenant mascara e-mail PII e abre diálogo nativo acessível
  if (isMobile) await page.getByRole("button", { name: "Abrir menu lateral" }).click();
  await page.locator("#superadmin-sidebar").getByRole("button", { name: "Restaurantes", exact: true }).click();
  await page.getByRole("button", { name: "Abrir 360°" }).first().click();
  await page.getByRole("button", { name: "Equipe", exact: true }).click();
  await page.getByRole("button", { name: "Gerenciar acessos", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Acessos e equipe", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Gerenciar acessos", exact: true }).click();
  await expect(page.getByText("ge***@cantina-qa.test")).toBeVisible();
  await expect(page.getByText("gestor@cantina-qa.test")).toHaveCount(0);
  const controlBtn = page.getByRole("button", { name: "Controlar", exact: true });
  await expect(controlBtn).toBeVisible();
  expect((await controlBtn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await controlBtn.click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("B15/B17 exibe indisponibilidade sem falsos zeros quando /restaurantes falha", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("koma_superadmin_theme", "light");
    sessionStorage.setItem("koma_super_admin_token", "e2e-token");
  });
  await installOnda6Mocks(page, "production");
  await page.route("**/api/super-admin/restaurantes", route =>
    route.fulfill({ status: 503, json: { detail: "Indisponível" } }),
  );

  await page.goto("/super-admin");
  const isMobile = (page.viewportSize()?.width ?? 1366) < 768;
  if (isMobile) await page.getByRole("button", { name: "Abrir menu lateral" }).click();
  await page.locator("#superadmin-sidebar").getByRole("button", { name: "Configurações", exact: true }).click();
  await page.getByRole("tab", { name: "Redes & Sugestões", exact: true }).click();
  await expect(page.getByText("Cadastro de restaurantes indisponível")).toBeVisible();
  await expect(page.getByText(/0 restaurante\(s\) real\(is\)/)).toHaveCount(0);
  await page.getByRole("tab", { name: /Sugestões operacionais/i }).click();
  await expect(page.getByText("Cadastro de restaurantes indisponível")).toBeVisible();
});
