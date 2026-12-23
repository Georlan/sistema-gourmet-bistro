import assert from 'node:assert/strict';
import test from 'node:test';
import { isEnrolledOperatorBrowser } from '../src/utils/operatorBrowserPilotEnrollment';

function profile() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
}

test('ordinary links do not enroll the browser', () => {
  const p = profile();
  assert.equal(isEnrolledOperatorBrowser('?go=config_integracoes', p), false);
  assert.equal(p.data.size, 0);
});

test('a single pilot entry enrolls only this profile, then regular links reuse the marker', () => {
  const p = profile();
  assert.equal(isEnrolledOperatorBrowser('?koma_piloto_caixa=1', p), true);
  assert.equal(isEnrolledOperatorBrowser('', p), true);
  assert.equal(isEnrolledOperatorBrowser('', profile()), false);
  assert.deepEqual([...p.data.values()], ['1']);
});

test('ambiguous, invalid or blocked storage do not opt in', () => {
  const p = profile();
  assert.equal(isEnrolledOperatorBrowser('?koma_piloto_caixa=1&koma_piloto_caixa=1', p), false);
  assert.equal(isEnrolledOperatorBrowser('?koma_piloto_caixa=8', p), false);
  assert.equal(isEnrolledOperatorBrowser('?koma_piloto_caixa=1', {getItem: () => null, setItem: () => { throw Error(); }}), false);
});
