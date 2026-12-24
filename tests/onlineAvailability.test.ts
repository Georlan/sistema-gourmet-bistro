import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AVAILABILITY_LABELS,
  AVAILABILITY_TOKENS_BY_STATUS,
  deriveOnlineAvailability,
  isPauseActive,
  isScheduleOpenNow,
  nextOpeningToday,
} from '../src/domain/onlineAvailability';

// Quarta-feira, 2026-12-23 às 14:00 (horário local)
const WED_14_00 = new Date(2026, 11, 23, 14, 0, 0);
// Quarta-feira, 2026-12-23 às 00:30 (horário local, após meia-noite de terça)
const WED_00_30 = new Date(2026, 11, 23, 0, 30, 0);
// Domingo, 2026-12-27 às 14:00 (horário local)
const SUN_14_00 = new Date(2026, 11, 27, 14, 0, 0);

test('prioridade explícita: bloqueada por assinatura vence pausada, fechada por horário e aberta', () => {
  const state = deriveOnlineAvailability({
    subscriptionBlocked: true,
    paused: true,
    pauseReason: 'Cozinha lotada',
    scheduleOpen: false,
    statusOverride: 'Forçado Fechado',
    now: WED_14_00,
  });

  assert.equal(state.status, 'bloqueada_assinatura');
  assert.equal(state.label, 'Bloqueada por assinatura');
  assert.equal(state.tone, 'danger');
  assert.equal(state.acceptingOrders, false);
  assert.deepEqual(state.tokens, AVAILABILITY_TOKENS_BY_STATUS.bloqueada_assinatura);
});

test('prioridade explícita: pausada vence fechada por horário e aberta', () => {
  const state = deriveOnlineAvailability({
    subscriptionBlocked: false,
    paused: true,
    pauseReason: 'Cozinha lotada',
    pauseUntil: new Date(WED_14_00.getTime() + 30 * 60_000).toISOString(),
    scheduleOpen: false,
    statusOverride: 'Forçado Fechado',
    now: WED_14_00,
  });

  assert.equal(state.status, 'pausada');
  assert.equal(state.label, 'Pausada');
  assert.equal(state.tone, 'warning');
  assert.equal(state.acceptingOrders, false);
  assert.equal(state.pauseReason, 'Cozinha lotada');
  assert.match(state.detail, /Cozinha lotada/);
  assert.deepEqual(state.tokens, AVAILABILITY_TOKENS_BY_STATUS.pausada);
});

test('pausa expirada cai para o próximo nível de prioridade (fechada por horário ou aberta)', () => {
  const expiredUntil = new Date(WED_14_00.getTime() - 60_000).toISOString();

  assert.equal(isPauseActive(true, expiredUntil, WED_14_00), false);

  const closedByHours = deriveOnlineAvailability({
    paused: true,
    pauseUntil: expiredUntil,
    horariosFuncionamento: [{ days: 'Segunda a Sexta', hours: '18:00 - 23:00' }],
    now: WED_14_00,
  });
  assert.equal(closedByHours.status, 'fechada_horario');
  assert.equal(closedByHours.label, 'Fechada por horário');

  const openNow = deriveOnlineAvailability({
    paused: true,
    pauseUntil: expiredUntil,
    horariosFuncionamento: [{ days: 'Segunda a Sexta', hours: '11:00 - 23:00' }],
    now: WED_14_00,
  });
  assert.equal(openNow.status, 'aberta');
  assert.equal(openNow.label, 'Aberta');
});

test('prioridade explícita: fechada por horário vence aberta (por grade, override ou origem)', () => {
  const bySchedule = deriveOnlineAvailability({
    subscriptionBlocked: false,
    paused: false,
    horariosFuncionamento: [{ days: 'Segunda a Sexta', hours: '18:00 - 23:00' }],
    now: WED_14_00,
  });
  assert.equal(bySchedule.status, 'fechada_horario');
  assert.equal(bySchedule.label, 'Fechada por horário');
  assert.equal(bySchedule.tone, 'neutral');
  assert.equal(bySchedule.acceptingOrders, false);

  const byOverride = deriveOnlineAvailability({
    paused: false,
    statusOverride: 'Forçado Fechado',
    horariosFuncionamento: [{ days: 'Todos os dias', hours: '00:00 - 23:59' }],
    now: WED_14_00,
  });
  assert.equal(byOverride.status, 'fechada_horario');

  const byOrigin = deriveOnlineAvailability({
    paused: false,
    origemDisponibilidade: 'schedule',
    now: WED_14_00,
  });
  assert.equal(byOrigin.status, 'fechada_horario');
});

test('aberta quando não bloqueada, não pausada e dentro do horário (ou sem grade interpretável)', () => {
  const withinSchedule = deriveOnlineAvailability({
    subscriptionBlocked: false,
    paused: false,
    horariosFuncionamento: [{ days: 'Segunda a Sexta', hours: '11:00 - 22:00' }],
    now: WED_14_00,
  });
  assert.equal(withinSchedule.status, 'aberta');
  assert.equal(withinSchedule.label, 'Aberta');
  assert.equal(withinSchedule.tone, 'success');
  assert.equal(withinSchedule.acceptingOrders, true);

  const withoutSchedule = deriveOnlineAvailability({
    subscriptionBlocked: false,
    paused: false,
    horariosFuncionamento: [],
    now: WED_14_00,
  });
  assert.equal(withoutSchedule.status, 'aberta');
});

test('política autoritativa da API (aceitandoPedidos / cash_open / cash_closed) prevalece sobre grade informativa', () => {
  const cashOpenOutsideHours = deriveOnlineAvailability({
    paused: false,
    aceitandoPedidos: true,
    origemDisponibilidade: 'cash_open',
    horariosFuncionamento: [{ days: 'Segunda a Sexta', hours: '18:00 - 23:00' }],
    now: WED_14_00,
  });
  assert.equal(cashOpenOutsideHours.status, 'aberta');

  const cashClosedDuringHours = deriveOnlineAvailability({
    paused: false,
    aceitandoPedidos: false,
    origemDisponibilidade: 'cash_closed',
    horariosFuncionamento: [{ days: 'Segunda a Sexta', hours: '11:00 - 22:00' }],
    now: WED_14_00,
  });
  assert.equal(cashClosedDuringHours.status, 'fechada_horario');
  assert.match(cashClosedDuringHours.detail, /abertura do caixa/i);
});

test('isScheduleOpenNow avalia faixas de dias, virada de meia-noite, formato objeto e JSON string', () => {
  // Dentro do intervalo normal
  assert.equal(
    isScheduleOpenNow([{ days: 'Segunda a Sexta', hours: '11:00 - 15:00' }], WED_14_00),
    true,
  );
  // Domingo fora de Segunda a Sexta
  assert.equal(
    isScheduleOpenNow([{ days: 'Segunda a Sexta', hours: '11:00 - 22:00' }], SUN_14_00),
    false,
  );
  // Intervalo que atravessa meia-noite (terça 18:00 - 01:00 continua aberto quarta 00:30)
  assert.equal(
    isScheduleOpenNow([{ days: 'Terça-feira', hours: '18:00 - 01:00' }], WED_00_30),
    true,
  );
  // Formato dicionário (legado da API)
  assert.equal(
    isScheduleOpenNow({ segunda_a_sexta: '10:00 - 20:00' }, WED_14_00),
    true,
  );
  // JSON stringificado
  assert.equal(
    isScheduleOpenNow(JSON.stringify([{ days: 'Todos os dias', hours: '18:00 - 23:00' }]), WED_14_00),
    false,
  );
  // 24h e Fechado
  assert.equal(
    isScheduleOpenNow([{ days: 'Todos os dias', hours: '24h' }], WED_00_30),
    true,
  );
  assert.equal(
    isScheduleOpenNow([{ days: 'Todos os dias', hours: 'Fechado' }], WED_14_00),
    false,
  );
  // Agenda vazia ou não interpretável retorna null
  assert.equal(isScheduleOpenNow([], WED_14_00), null);
  assert.equal(isScheduleOpenNow(null, WED_14_00), null);
});

test('todos os estados usam tokens --koma-* e rótulos canônicos distintos', () => {
  const statuses = ['bloqueada_assinatura', 'pausada', 'fechada_horario', 'aberta'] as const;
  const labels = new Set<string>();
  for (const status of statuses) {
    const label = AVAILABILITY_LABELS[status];
    assert.ok(label.length > 0);
    labels.add(label);
    const tokens = AVAILABILITY_TOKENS_BY_STATUS[status];
    for (const value of Object.values(tokens)) {
      assert.match(value, /^var\(--koma-/);
    }
  }
  assert.equal(labels.size, 4);
});

test('próxima abertura respeita o corte da loja, intervalos e dias sem agenda', () => {
  const hours = {'Segunda a sexta': '11:00 - 14:00, 18:30 - 22:00'};
  assert.equal(nextOpeningToday(hours, '2026-12-23T10:00:00-03:00'), '11:00');
  assert.equal(nextOpeningToday(hours, '2026-12-23T15:00:00-03:00'), '18:30');
  assert.equal(nextOpeningToday(hours, '2026-12-27T10:00:00-03:00'), null);
  assert.equal(nextOpeningToday(hours), null);
});
