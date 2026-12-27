import assert from 'node:assert/strict';
import test from 'node:test';
import {
  confirmationDuration, money, receiptEvents, receiptsQuery, receiptStatus, type Receipt, type ReceiptDetail,
} from '../src/components/caixa/payments/pixReceiptsClient';

const receipt: Receipt = {
  id: 'i1', order_number: 71, comanda_id: 'c1', amount: '45.90', provider: 'mercado_pago',
  created_at: '2026-10-01T23:55:00-03:00', status: 'approved', confirmed_at: '2026-10-02T00:05:00-03:00',
  external_ref: null, refunded_amount: '4.59',
  refunds: [{ amount: '4.59', confirmed_at: '2026-10-03T02:10:00Z' }],
};

test('A exportação Pix mantém o recorte do histórico e remove apenas a paginação', () => {
  const filters = {
    period: 'custom' as const, start: '2026-10-01', end: '2026-10-02',
    provider: 'pagbank', status: 'approved', order_number: '71', page: 3,
  };
  const list = new URLSearchParams(receiptsQuery(filters));
  assert.equal(list.get('page'), '3');
  assert.equal(list.get('page_size'), '20');
  list.delete('page');
  list.delete('page_size');
  assert.equal(receiptsQuery(filters, true), list.toString());
  assert.equal(list.get('order_number'), '71');
  assert.equal(list.get('provider'), 'pagbank');
  assert.equal(list.get('status'), 'approved');
  assert.equal(list.get('start'), '2026-10-01');
  assert.equal(list.get('end'), '2026-10-02');
  assert.equal(receiptsQuery({ ...filters, period: 'shift' }).includes('start='), false);
});

test('O detalhe separa estornos parciais e integrais e preserva as datas dos eventos', () => {
  assert.equal(receiptStatus(receipt), 'Estorno parcial');
  const last = { amount: '41.31', confirmed_at: '2026-10-05T15:00:00Z' };
  const refunded = { ...receipt, refunded_amount: '45.90', refunds: [last, ...receipt.refunds] };
  assert.equal(receiptStatus(refunded), 'Estornada');
  assert.deepEqual(receiptEvents(refunded).map(e => [e.at, e.amount]), [
    [receipt.created_at, '45.90'], [receipt.confirmed_at, '45.90'],
    [receipt.refunds[0].confirmed_at, '4.59'], [last.confirmed_at, '41.31'],
  ]);
});

test('Cancelamento e aprovação sem confirmação aplicada não geram eventos financeiros', () => {
  const pending = { ...receipt, confirmed_at: null, refunded_amount: '0.00', refunds: [] };
  assert.equal(receiptStatus(pending), 'Aprovada · conferir');
  const cancelled = { ...pending, status: 'cancelled' as const };
  assert.equal(receiptStatus(cancelled), 'Cancelada');
  assert.deepEqual(receiptEvents(cancelled).map(e => e.title), ['Cobrança criada']);
  assert.equal(receiptEvents({ ...receipt, provider: 'direct_pix' })[1].title, 'Confirmação manual');
});

test('Apenas o zero comprovado aparece como R$ 0,00', () => {
  for (const missing of [undefined, null, '', ' ', 'abc']) assert.equal(money(missing), '—');
  assert.match(money('0.00'), /R\$\s0,00/);
  assert.match(money('45.90'), /R\$\s45,90/);
});

test('Consulta pelo pedido usa somente o ID solicitado, mesmo com um número antigo em tela', () => {
  for (const csv of [true, false]) {
    const query = new URLSearchParams(receiptsQuery({
      period: 'today', page: 1, comanda_id: 'c1', order_number: '99',
    }, csv));
    assert.equal(query.get('comanda_id'), 'c1');
    assert.equal(query.has('order_number'), false);
  }
});

test('Duração de confirmação respeita datas completas e recusa eventos invertidos ou ausentes', () => {
  assert.equal(confirmationDuration(receipt), '10 min');
  assert.equal(confirmationDuration({ ...receipt, confirmed_at: '2026-10-02T03:58:12Z' }), '1 h 3 min 12 s');
  assert.equal(confirmationDuration({ ...receipt, confirmed_at: null }), null);
  assert.equal(confirmationDuration({ ...receipt, confirmed_at: '2026-09-30T11:01Z' }), null);
  assert.equal(confirmationDuration({ ...receipt, confirmed_at: 'inválido' }), null);
});

test('Privacidade substitui inclusive as tarifas e o valor zero por máscara sem moeda', () => {
  for (const amount of ['0.00', '1.42', '1000000.99']) assert.equal(money(amount, true), '••••');
});

test('Linha do tempo usa apenas datas documentadas e preserva quem tomou cada decisão', () => {
  const detail: ReceiptDetail = {
    ...receipt, timezone: 'America/Fortaleza', items: [], customer: null, terminal_at: null, reason: null, external_id: null,
    refunds: [{ ...receipt.refunds[0], actor: 'Gerente' }],
    events: [{ at: '2026-10-02T00:01:00-03:00', label: 'Consulta ao provedor', actor: 'Caixa' }],
  };
  assert.deepEqual(receiptEvents(detail, detail).map(e => [e.title, e.actor]), [
    ['Cobrança criada', undefined], ['Consulta ao provedor', 'Caixa'],
    ['Pagamento confirmado', undefined], ['Estorno confirmado', 'Gerente'],
  ]);
  const cancelled = { ...detail, status: 'cancelled' as const, confirmed_at: null, refunds: [], events: [] };
  assert.equal(receiptEvents(cancelled, cancelled).length, 1);
  assert.equal(receiptEvents(cancelled, { ...cancelled, terminal_at: '2026-10-02T04:02:03Z' })[1].title,
    'Cancelada · encerramento no KÔMA');
});
