import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const panel = readFileSync(
  new URL('../src/super-admin/SuperAdminPanel.tsx', import.meta.url),
  'utf8',
);
const operationsHub = readFileSync(
  new URL('../src/super-admin/SuperAdminOperationsHub.tsx', import.meta.url),
  'utf8',
);
const moreHub = readFileSync(
  new URL('../src/super-admin/SuperAdminMoreHub.tsx', import.meta.url),
  'utf8',
);
const clientsHub = readFileSync(
  new URL('../src/super-admin/SuperAdminClientsHub.tsx', import.meta.url),
  'utf8',
);
const commercialHub = readFileSync(
  new URL('../src/super-admin/SuperAdminCommercialHub.tsx', import.meta.url),
  'utf8',
);
const platformHub = readFileSync(
  new URL('../src/super-admin/SuperAdminPlatformHub.tsx', import.meta.url),
  'utf8',
);
const tenantsTab = readFileSync(
  new URL('../src/super-admin/SuperAdminTenantsTab.tsx', import.meta.url),
  'utf8',
);
const restaurant360 = readFileSync(
  new URL('../src/super-admin/SuperAdminRestaurant360.tsx', import.meta.url),
  'utf8',
);

test('Super Admin organiza a navegação principal nas 5 áreas operacionais + Configurações secundária', () => {
  assert.match(panel, /label: "Hoje"/);
  assert.match(panel, /label: "Restaurantes"/);
  assert.match(panel, /label: "Comercial"/);
  assert.match(panel, /label: "Financeiro"/);
  assert.match(panel, /label: "Operação"/);
  assert.match(panel, /Configurações/);
  assert.match(operationsHub, /<SuperAdminDevicesTab/);
  assert.match(operationsHub, /<SuperAdminIncidentCenterTab/);
  assert.match(panel, /<SuperAdminCommercialHub/);
  assert.match(moreHub, /<SuperAdminReportsTab/);
  assert.match(moreHub, /<SuperAdminPlatformHub/);
  assert.match(moreHub, /Diagnóstico técnico/);
  assert.doesNotMatch(panel, /data-testid="header-build-sha"/);
});

test('Restaurantes e Comercial preservam fluxos reais e a ficha Restaurante 360', () => {
  assert.match(clientsHub, /<SuperAdminSignupsTab/);
  assert.match(clientsHub, /<SuperAdminContractsTab/);
  assert.match(clientsHub, /<SuperAdminTenantsTab/);
  assert.match(commercialHub, /<SuperAdminLeadsTab/);
  assert.match(commercialHub, /<SuperAdminSignupsTab/);
  assert.match(commercialHub, /<SuperAdminContractsTab/);
  assert.match(commercialHub, /<SuperAdminTrialsTab/);
  assert.doesNotMatch(clientsHub, /const restaurantTools/);
  assert.match(tenantsTab, /Abrir 360°/);
  assert.match(tenantsTab, /<SuperAdminRestaurant360/);
  assert.match(restaurant360, /Resumo/);
  assert.match(restaurant360, /Implantação/);
  assert.match(restaurant360, /Plano & benefícios/);
  assert.match(restaurant360, /Equipe/);
  assert.match(restaurant360, /Pagamentos/);
  assert.match(restaurant360, /Dispositivos/);
  assert.match(restaurant360, /Operação/);
  assert.match(restaurant360, /Histórico/);
});

test('Plataforma reúne saúde, integrações, operadores RBAC e auditoria preservando fontes reais', () => {
  assert.match(platformHub, /Saúde/);
  assert.match(platformHub, /Integrações/);
  assert.match(platformHub, /Operadores & RBAC/);
  assert.match(platformHub, /Auditoria/);
  assert.match(platformHub, /<SuperAdminOperationsTab/);
  assert.match(platformHub, /<SuperAdminSettingsTab/);
  assert.match(platformHub, /<SuperAdminAuditTab/);
});

test('Rodapé deixa de fixar versão estática do produto', () => {
  assert.match(panel, /runtimeHealth\?\.version \|\| "versão não informada"/);
  assert.doesNotMatch(panel, />v3\.5</);
});
