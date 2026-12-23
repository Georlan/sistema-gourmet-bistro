import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const monitor = readFileSync('src/components/printing/PrintMonitorPanel.tsx', 'utf8');
const app = readFileSync('src/App.tsx', 'utf8');

test('monitor handles multi-transport printing uniformly', () => {
  // Transport badges
  assert.match(monitor, /getTransportBadge/);
  assert.match(monitor, /Bluetooth SPP/);
  assert.match(monitor, /Rede TCP/);
  assert.match(monitor, /CUPS/);
  assert.match(monitor, /Spooler/);

  // Structured endpoints and destinations
  assert.match(monitor, /PrinterEndpointReport/);
  assert.match(monitor, /configuredEndpoints/);
  assert.match(monitor, /configuredDestinations/);
  assert.match(monitor, /Destinos e rotas de impressão/);
  assert.match(monitor, /Rotas ativas/);
  assert.match(monitor, /Object\.entries\(configuredDestinations\)/);

  // Bluetooth SPP continua sob demanda, mas readiness exige presença física atual
  assert.match(monitor, /isPrinterReady/);
  assert.match(monitor, /printer\.connection === 'bluetooth'/);
  assert.match(monitor, /printer\.present === true/);
  assert.match(monitor, /printer\.available/);
  assert.match(monitor, /Impressoras Bluetooth \(SPP\)/);
  assert.match(monitor, /RFCOMM sob demanda/);
  assert.doesNotMatch(monitor, /canTest = \([\s\S]*&& Boolean\(printer\.cups_queue\)[\s\S]*printer\.supportsBluetoothTest\)/);

  // Network printers
  assert.match(monitor, /networkPrinters/);
  assert.match(monitor, /Impressoras de rede \(TCP \/ IP\)/);

  // Physical readiness and on-demand dispatch are intentionally separate.
  assert.match(monitor, /hasReadyPrinter = \(/);
  assert.match(monitor, /hasDispatchablePrinter/);
  assert.match(monitor, /disabled=\{testInProgress \|\| !hasDispatchablePrinter \|\| !localAgentId\}/);
});

test('monitor presents friendly non-technical UX for users and keeps technical details in diagnostics', () => {
  // Canonical user-friendly terminology in primary UI
  assert.match(monitor, /Impressora encontrada/);
  assert.match(monitor, /Pronta para imprimir/);
  assert.match(monitor, /Desconectada/);
  assert.match(monitor, /Imprimir teste/);
  assert.match(monitor, /Impressora principal/);

  // Friendly discrete transport badges
  assert.match(monitor, /getFriendlyTransportBadge/);

  // Diagnostics and support section for technicians
  assert.match(monitor, /Detalhes para o suporte/);
  assert.match(monitor, /Versão do agente/);
  assert.match(monitor, /Diagnóstico da impressora/);
});



test('daily printing status refresh is automatic and websocket-driven', () => {
  assert.match(app, /eventName === "print_monitor_updated"/);
  assert.match(app, /new Event\('koma_print_monitor_refresh'\)/);
  assert.match(monitor, /eventName: 'koma_print_monitor_refresh'/);
  assert.match(monitor, /healthyIntervalMs: 30_000/);
  assert.match(monitor, /30_000/);
  assert.doesNotMatch(monitor, /Status atualizado automaticamente|Atualização automática/);
  assert.doesNotMatch(monitor, />\s*Atualizar status\s*</);
  assert.doesNotMatch(monitor, />\s*Atualizar impressoras\s*</);
  assert.match(monitor, /Preparar conexão USB/);
  assert.match(monitor, /Detalhes para o suporte/);
  assert.doesNotMatch(monitor, /agente online · USB desconectado/);
});


test('monitor shows the physical paper profile without exposing layout internals', () => {
  assert.match(monitor, /paper_width_mm/);
  assert.match(monitor, /Papel em uso:/);
  assert.match(monitor, /Modelo indica/);
  assert.match(monitor, /Largura não identificada/);
  assert.match(monitor, /options\?\.columns/);
});


test('paired bluetooth stays dispatchable without pretending to be connected', () => {
  assert.match(monitor, /const physicallyPresent = Boolean\(/);
  assert.doesNotMatch(monitor, /printer\.present \|\| printer\.paired \|\| printer\.available/);
  assert.match(monitor, /isPrinterDispatchable/);
  assert.match(monitor, /configurada; desconectada agora/);
  assert.match(monitor, /conecta automaticamente na hora de imprimir/);
});


test('prepare printing ignores rapid duplicate launcher triggers in the same tab', () => {
  assert.match(monitor, /startingAgentRef = useRef\(false\)/);
  assert.match(monitor, /if \(startingAgentRef\.current\) return/);
  assert.match(monitor, /startingAgentRef\.current = true/);
  assert.match(monitor, /startingAgentRef\.current = false/);
  assert.match(monitor, /launcher\.href = 'koma-print:\/\/start'/);
});


test('printing monitor isolates hardware by the local agent identity', () => {
  assert.match(monitor, /useLocalPrintAgent/);
  assert.match(readFileSync('src/components/printing/localAgentConnection.ts', 'utf8'), /\/agent\/identity/);
  assert.match(monitor, /localAgentId/);
  assert.match(monitor, /agent\.agent_id === localAgentId/);
  assert.match(monitor, /agent_id: targetAgentId/);
  assert.match(monitor, /if \(localAgentId\) void onTestPrint\(localAgentId\)/);
  assert.doesNotMatch(monitor, /agent_id: agentId \|\| controlAgent\?\.agent_id/);
});


test('printing monitor derives failure state from the latest job of this computer only', () => {
  assert.match(monitor, /const localJobs = useMemo/);
  assert.match(monitor, /job\.agent_id === localAgentId/);
  assert.match(monitor, /jobActivityTimestamp\(right\) - jobActivityTimestamp\(left\)/);
  assert.match(monitor, /const latestJob = localJobs\[0\] \|\| null/);
  assert.match(monitor, /job\.agent_id === localAgentId[\s\S]*job\.status === 'failed'/);
  assert.doesNotMatch(
    monitor,
    /const latestJob = monitorData\?\.queue_jobs\?\.\[0\] \|\| monitorData\?\.jobs\?\.\[0\]/
  );
});
