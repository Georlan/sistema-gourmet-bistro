import assert from 'node:assert/strict';
import test from 'node:test';
import { calculatePixFeeCoverage } from '../src/cardapio/pixFeeCoverage';

test('calculatePixFeeCoverage matches founder example of R$ 14,00 with 1.89% PagBank fee', () => {
  const quote = calculatePixFeeCoverage(14, {
    enabled: true,
    policy_mode: 'cover',
    percent_fee: 1.89,
    fixed_fee: 0,
    estimated: true,
  });
  assert.equal(quote.applied, true);
  assert.equal(quote.netAmount, 14);
  assert.equal(quote.grossAmount, 14.27);
  assert.equal(quote.surchargeAmount, 0.27);
  assert.equal(quote.estimatedProviderFee, 0.27);
  assert.equal(quote.estimatedNetReceived, 14);
});

test('calculatePixFeeCoverage keeps original price when policy is absorb or disabled', () => {
  const absorbed = calculatePixFeeCoverage(14, {
    enabled: true,
    policy_mode: 'absorb',
    percent_fee: 1.89,
    fixed_fee: 0,
  });
  assert.equal(absorbed.applied, false);
  assert.equal(absorbed.grossAmount, 14);
  assert.equal(absorbed.surchargeAmount, 0);
  assert.equal(absorbed.estimatedNetReceived, 13.74);

  const disabled = calculatePixFeeCoverage(14, null);
  assert.equal(disabled.applied, false);
  assert.equal(disabled.grossAmount, 14);
});
