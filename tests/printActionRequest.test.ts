import assert from 'node:assert/strict';
import test from 'node:test';
import { createPrintActionRequests } from '../src/utils/printActionRequest';

test('keeps one key across uncertain response and allocates a new key after a definitive result', () => {
  let counter = 0;
  const requests = createPrintActionRequests(() => String(++counter));
  const first = requests.begin('pedido A')!;
  assert.equal(first.key, '1');
  assert.equal(requests.begin('pedido A'), null);
  assert.equal(requests.isUnconfirmed('pedido A'), false);

  first.finish(false);
  assert.equal(requests.isUnconfirmed('pedido A'), true);
  const replay = requests.begin('pedido A')!;
  assert.equal(replay.key, first.key);
  replay.finish(true);
  assert.equal(requests.isUnconfirmed('pedido A'), false);
  assert.equal(requests.begin('pedido A')?.key, '2');
});

test('does not block independently intended documents or mix uncertain scope across tenants', () => {
  let counter = 0;
  const requests = createPrintActionRequests(() => String(++counter));
  const first = requests.begin('tenant-A#pedido-A')!;
  const second = requests.begin('tenant-A#pedido-B')!;
  assert.notEqual(first.key, second.key);

  first.finish(false);
  const otherTenant = requests.begin('tenant-B#pedido-A')!;
  assert.notEqual(otherTenant.key, first.key);
  assert.equal(requests.begin('tenant-A#pedido-A')?.key, first.key);
  assert.equal(requests.begin('tenant-A#pedido-B'), null);
});
