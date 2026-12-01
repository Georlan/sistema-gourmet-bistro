import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const caixaSource = readFileSync(new URL("../src/components/CaixaPanel.tsx", import.meta.url), "utf8");
const alertsSource = readFileSync(new URL("../src/components/caixa/realtime/useCashierAlerts.ts", import.meta.url), "utf8");

test("1. banner amarelo de pedido aguardando aceite não é mais renderizado", () => {
  assert.doesNotMatch(caixaSource, /PEDIDO AGUARDANDO ACEITE/);
  assert.doesNotMatch(caixaSource, /O alerta sonoro continua até todos serem aceitos ou recusados/);
  assert.doesNotMatch(caixaSource, /bg-amber-300 px-5 py-3/);
  // Garante que o indicador legítimo do Kanban permanece
  assert.match(caixaSource, /orders: pendingAcceptanceOrders/);
});

// Behavioral tests mount the real hook with fake audio and deterministic
// timers in e2e/cashier-audio-lifecycle.spec.ts, rather than simulating a second hook.
test("digital alert keeps a bounded peak and the interval is owned by the pending queue", () => {
  assert.ok(alertsSource.includes("window.setInterval(() => playOrderAlert('delivery_pending'), 4000)"));
  assert.ok(alertsSource.includes("return () => window.clearInterval(timer)"));
  const peak = Math.max(...Array.from(alertsSource.matchAll(/vol: ([0-9.]+)/g), match => Number(match[1])));
  assert.ok(peak >= 0.65 && peak <= 0.75);
});
