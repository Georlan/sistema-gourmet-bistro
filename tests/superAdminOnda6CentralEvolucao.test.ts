import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  getB15ContractModules,
  isEvolutionPreviewEnabled,
  summarizeRealOperationalSignals,
} from "../src/super-admin/evolutionContract";
import { maskContact, redactSensitiveData } from "../src/super-admin/redaction";

test("evolutionContract protege prévias B15/B17 em produção e lê contrato canônico", () => {
  assert.equal(isEvolutionPreviewEnabled({ envFlag: undefined, runtimeEnvironment: "production", storageValue: "1" }), false);
  assert.equal(isEvolutionPreviewEnabled({ envFlag: undefined, runtimeEnvironment: null, storageValue: "1" }), false);
  assert.equal(isEvolutionPreviewEnabled({ envFlag: "false", runtimeEnvironment: "staging", storageValue: "0" }), false);
  assert.equal(isEvolutionPreviewEnabled({ envFlag: undefined, runtimeEnvironment: "staging", storageValue: "1" }), true);
  assert.equal(isEvolutionPreviewEnabled({ envFlag: "true", runtimeEnvironment: "production", storageValue: null }), true);

  const modules = getB15ContractModules();
  assert.equal(modules.length, 2);
  for (const mod of modules) {
    assert.equal(mod.available, false);
    assert.equal(mod.purchasable, false);
  }
});

test("summarizeRealOperationalSignals não inventa zero quando fila ou restaurantes estão indisponíveis", () => {
  const loadingOrError = summarizeRealOperationalSignals([], { items: [], status: "unavailable" }, false);
  assert.equal(loadingOrError.tenantsAvailable, false);
  assert.equal(loadingOrError.realTenantsCount, null);
  assert.equal(loadingOrError.activeRealCount, null);
  assert.equal(loadingOrError.operatingRealCount, null);
  assert.equal(loadingOrError.queueItemsCount, null);
  assert.equal(loadingOrError.criticalOrHighCount, null);

  const unavailableQueue = summarizeRealOperationalSignals(
    [
      { id: "1", name: "Real", plan: "pro", status: "ACTIVE", accountType: "real", operationalStage: "operating" },
      { id: "2", name: "Teste", plan: "pocket", status: "ACTIVE", accountType: "test" },
    ],
    { items: [], status: "unavailable" },
    true,
  );
  assert.equal(unavailableQueue.realTenantsCount, 1);
  assert.equal(unavailableQueue.operatingRealCount, 1);
  assert.equal(unavailableQueue.queueItemsCount, null);
  assert.equal(unavailableQueue.criticalOrHighCount, null);

  const emptyReady = summarizeRealOperationalSignals([], { items: [], status: "ready" }, true);
  assert.equal(emptyReady.realTenantsCount, 0);
  assert.equal(emptyReady.operatingRealCount, 0);

  const ready = summarizeRealOperationalSignals(
    [{ id: "1", name: "Real", plan: "pro", status: "ACTIVE", accountType: "real" }],
    {
      status: "ready",
      items: [
        { id: "a", severity: "critical", title: "Impressora offline", detail: "Sem heartbeat" },
        { id: "b", severity: "low", title: "Aviso", detail: "Informativo" },
      ],
    },
    true,
  );
  assert.equal(ready.queueItemsCount, 2);
  assert.equal(ready.criticalOrHighCount, 1);
});

test("redaction mascara PII de contato e segredos em snapshots de auditoria/incidentes", () => {
  assert.equal(maskContact("gestor@cantina.com.br"), "ge***@cantina.com.br");
  assert.equal(maskContact("+55 85 99988-7766"), "***7766");
  assert.equal(maskContact(null), "—");

  const sanitized = redactSensitiveData({
    delivery: true,
    api_token: "secret-123",
    nested: { password_hash: "abc", cpf: "123.456.789-00", attempts: 2 },
  }) as Record<string, unknown>;

  assert.equal(sanitized.delivery, true);
  assert.equal(sanitized.api_token, "[REDACTED]");
  assert.deepEqual(sanitized.nested, {
    password_hash: "[REDACTED]",
    cpf: "[REDACTED]",
    attempts: 2,
  });
});

test("componentes revisados da Central usam tokens semânticos sem classes escuras fixas ou backdrop-blur", () => {
  const files = [
    "../src/super-admin/SuperAdminAccessTab.tsx",
    "../src/super-admin/SuperAdminAuditTab.tsx",
    "../src/super-admin/SuperAdminWhatsAppPanel.tsx",
    "../src/super-admin/SuperAdminLgpdTab.tsx",
    "../src/super-admin/SuperAdminEvolutionTab.tsx",
    "../src/super-admin/SuperAdminMultistore.tsx",
  ];
  const forbidden = /\b(bg-zinc-|bg-rose-|bg-emerald-950|bg-amber-950|bg-blue-950|bg-\[#00b894\]|backdrop-blur)/;
  for (const rel of files) {
    const src = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.equal(src.match(forbidden), null, `${rel} não deve conter classes fixas fora dos tokens --koma-*`);
  }
});
