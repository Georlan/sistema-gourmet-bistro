import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const caixa = readFileSync(new URL("../src/components/CaixaPanel.tsx", import.meta.url), "utf8");
const workspace = readFileSync(new URL("../src/components/caixa/orders/CaixaOrdersWorkspace.tsx", import.meta.url), "utf8");
const alerts = readFileSync(new URL("../src/components/caixa/realtime/useCashierAlerts.ts", import.meta.url), "utf8");
const refund = readFileSync(new URL("../src/components/caixa/EstornoModal.tsx", import.meta.url), "utf8");

test("novo pedido emite uma única nota e não tenta tocar antes do desbloqueio do navegador", () => {
  const block = alerts.match(/if \(type === 'new_order'\) \{[\s\S]*?\} else if \(type === 'bill_requested'\)/)?.[0] || "";
  assert.match(block, /Um único bipe curto confirma um novo pedido/);
  assert.equal((block.match(/\{ freq:/g) || []).length, 1);
  assert.match(caixa, /useCashierAlerts\(/);
  assert.match(alerts, /audioUnlockedRef\.current/);
  assert.match(alerts, /addEventListener\('pointerdown', unlock/);
  assert.doesNotMatch(alerts, /Bipe duplo suave e moderno de novo pedido/);
});

test("pedido digital mantém um alerta por fila pendente, com cancelamento e sem banner invasivo", () => {
  assert.ok(alerts.includes("if (!hasDeliverySnapshot || !soundEnabled || !audioReady || !hasPending) return"));
  assert.ok(alerts.includes("window.setInterval(() => playOrderAlert('delivery_pending'), 4000)"));
  assert.ok(alerts.includes("return () => window.clearInterval(timer)"));
  assert.doesNotMatch(alerts, /pendingAlertTimersRef/);
  assert.match(caixa, /orders: pendingAcceptanceOrders/);
  assert.doesNotMatch(caixa, /O alerta sonoro continua até todos serem aceitos ou recusados/);
  assert.doesNotMatch(caixa, /bg-amber-300 px-5 py-3 text-left text-amber-950/);
});

test("Pedidos tem título acessível e oferece uma ação quando a sincronização falha", () => {
  assert.match(workspace, /<h1 id="orders-heading" className="sr-only">Pedidos<\/h1>/);
  assert.doesNotMatch(workspace, /insights|OperationalBanner/);
  assert.match(caixa, /Pedidos digitais desatualizados\. Os últimos dados continuam visíveis/);
  assert.match(caixa, /fetchDeliveryOrders\(\)\}>Tentar novamente/);
});

test("troca de pagamento na devolução atualiza formulário de forma atômica", () => {
  assert.match(refund, /const selectPayment = \(payment: RefundablePayment \| null\) =>/);
  assert.match(refund, /onClick=\{\(\) => selectPayment\(payment\)\}/);
  assert.doesNotMatch(refund, /\}, \[selectedId\]\);/);
  assert.match(refund, /Parte \${index \+ 1}/);
});
