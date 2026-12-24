import assert from 'node:assert/strict';
import test from 'node:test';
import {formatShiftDuration} from '../src/components/caixa/shift/formatShiftDuration';
test('idade operacional longa usa dias, nunca horas acumuladas ou zero inventado',()=>{
  assert.equal(formatShiftDuration(1853*60),'77 dias 5h');
  assert.equal(formatShiftDuration(48*60),'2 dias');
  assert.equal(formatShiftDuration(47*60+59),'47h 59min');
  assert.equal(formatShiftDuration(75),'1h 15min');
  assert.equal(formatShiftDuration(0),'0 min');
  for(const invalid of [null,undefined,NaN,-1,Infinity]) assert.equal(formatShiftDuration(invalid),undefined);
});
