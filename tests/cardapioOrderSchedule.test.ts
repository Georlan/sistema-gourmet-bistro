import assert from 'node:assert/strict';
import test from 'node:test';
import { publicScheduleTimeZone, scheduleInputLimits, validateScheduledTime } from '../src/cardapio/orderSchedule';

const zone = 'America/Fortaleza';
const now = Date.parse('2026-12-23T02:31:45Z');

test('scheduling requires a valid time zone from an enabled store', () => {
  assert.equal(publicScheduleTimeZone({enabled: true, time_zone: zone}), zone);
  assert.equal(publicScheduleTimeZone({enabled: false, time_zone: zone}), null);
  assert.equal(publicScheduleTimeZone({enabled: true}), null);
  assert.equal(publicScheduleTimeZone({enabled: true, time_zone: 'Invalid/Zone'}), null);
});

test('local scheduling bounds round inward across midnight in the operating time zone', () => {
  const limits = scheduleInputLimits(zone, now);
  assert.deepEqual(limits, { min: '2026-12-23T00:02', max: '2026-12-29T23:31' });
  assert.ok('error' in validateScheduledTime('2026-12-23T00:01', zone, now));
  assert.ok('error' in validateScheduledTime('2026-12-29T23:32', zone, now));
  assert.deepEqual(validateScheduledTime(limits.min, zone, now), { iso: '2026-12-23T03:02:00.000Z' });
  assert.deepEqual(validateScheduledTime(limits.max, zone, now), { iso: '2026-12-30T02:31:00.000Z' });
  assert.ok('error' in validateScheduledTime(limits.min, zone, now + 16_000));
});

test('the same time uses the restaurant clock across regions and rejects missing local dates', () => {
  const local = '2026-12-23T10:00';
  assert.deepEqual(validateScheduledTime(local, zone, now), { iso: '2026-12-23T13:00:00.000Z' });
  assert.deepEqual(validateScheduledTime(local, 'America/Manaus', now), { iso: '2026-12-23T14:00:00.000Z' });
  assert.ok('error' in validateScheduledTime('', zone, now));
  assert.ok('error' in validateScheduledTime('2026-03-08T02:30', 'America/New_York', Date.parse('2026-03-07T00:00Z')));
});
