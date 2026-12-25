import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseOperationalModel, isPresencialEnabled, allowedPdvTypesFromGlobal } from '../src/domain/operationalOrderTypes';
import { getCashierSidebarGroupsForPlan } from '../src/components/caixa/navigation/cashierNavigation';

test('dark kitchen and salon are the same global modalities, explicitly separated from online', () => {
  assert.deepEqual(chooseOperationalModel([], false), ['delivery','retirada']);
  assert.deepEqual(chooseOperationalModel(['delivery','retirada'], true), ['delivery','retirada','consumo_local']);
  assert.deepEqual(chooseOperationalModel(['delivery','consumo_local'], false), ['delivery']);
  assert.equal(isPresencialEnabled(null), true);
  assert.equal(isPresencialEnabled(['delivery','retirada']), false);
  assert.deepEqual(allowedPdvTypesFromGlobal(['delivery','retirada']), ['delivery','pickup']);
  assert.deepEqual(allowedPdvTypesFromGlobal(['consumo_local']), ['dine_in']);
});
test('dark kitchen hides table configuration even while pending work keeps the salon available', () => {
  const nav = (showSalon:boolean, physical:boolean) => getCashierSidebarGroupsForPlan('premium',undefined,showSalon,physical).flatMap(group=>group.items.flatMap(item=>[item,...(item.children||[])]));
  const noLocal=nav(false,false);
  assert.ok(!noLocal.some(item=>item.id==='config_mesas'||item.id==='vendas_salao'));
  const pending=nav(true,false);
  assert.ok(pending.some(item=>item.id==='vendas_salao'));
  assert.ok(!pending.some(item=>item.id==='config_mesas'));
  assert.ok(pending.some(item=>item.id==='config_atendimento'));
});
