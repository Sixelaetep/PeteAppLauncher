// Tests for pal-alerts logic: node --experimental-strip-types tools/test-alerts.mjs
import assert from 'node:assert/strict';
import { mergeSettings, londonNow, dueDaily, mandolinNeeded, mandolinPayload, toMin, DEFAULTS } from '../supabase/functions/pal-alerts/logic.ts';
let n = 0; const t = (name, f) => { f(); n++; console.log('ok', name); };
t('defaults when nothing saved', () => assert.deepEqual(mergeSettings(null), DEFAULTS));
t('saved values win, bad ones fall back', () => { const s = mergeSettings({ mandolin: { on: false, time: '21:15' }, house: { time: '25:00' }, details: false, cal: { mins: 7 } }); assert.equal(s.mandolin.on, false); assert.equal(s.mandolin.time, '21:15'); assert.equal(s.house.time, '09:00'); assert.equal(s.details, false); assert.equal(s.cal.mins, 15); });
t('London time in winter (GMT)', () => assert.deepEqual(londonNow(new Date('2027-01-02T19:00:30Z')), { date: '2027-01-02', min: 19 * 60 }));
t('London time in summer (BST) and date rollover', () => { assert.deepEqual(londonNow(new Date('2027-06-15T18:05:00Z')), { date: '2027-06-15', min: 19 * 60 + 5 }); assert.deepEqual(londonNow(new Date('2027-06-15T23:30:00Z')), { date: '2027-06-16', min: 30 }); });
t('clocks go forward 28 Mar 2027: 19:00 is 18:00 UTC afterwards', () => { assert.equal(londonNow(new Date('2027-03-27T19:00:00Z')).min, 1140); assert.equal(londonNow(new Date('2027-03-28T18:00:00Z')).min, 1140); assert.equal(londonNow(new Date('2027-03-28T19:00:00Z')).min, 1200); });
t('clocks go back 31 Oct 2027', () => { assert.equal(londonNow(new Date('2027-10-30T18:00:00Z')).min, 1140); assert.equal(londonNow(new Date('2027-10-31T19:00:00Z')).min, 1140); });
t('daily window: on time to 9 minutes late, not before, not after', () => { assert.ok(!dueDaily('19:00', toMin('18:59'))); assert.ok(dueDaily('19:00', toMin('19:00'))); assert.ok(dueDaily('19:00', toMin('19:09'))); assert.ok(!dueDaily('19:00', toMin('19:10'))); });
t('a time late in the evening is due that evening and never the next day', () => { assert.ok(dueDaily('23:55', toMin('23:58'))); assert.ok(!dueDaily('23:55', toMin('00:03'))); });
t('mandolin needed with no record', () => assert.ok(mandolinNeeded(null, [], '2027-01-02')));
t('mandolin not needed when ticked, missed, or minutes logged today', () => { assert.ok(!mandolinNeeded({ state: 'done' }, [], 'd')); assert.ok(!mandolinNeeded({ state: 'missed' }, [], 'd')); assert.ok(!mandolinNeeded(null, [{ date: 'd', minutes: 10 }], 'd')); });
t('mandolin still needed: undone record, other days, deleted or zero sessions', () => assert.ok(mandolinNeeded({ state: '' }, [{ date: 'x', minutes: 30 }, { date: 'd', minutes: 20, _deleted: true }, { date: 'd', minutes: 0 }], 'd')));
t('payload hides detail when asked', () => { assert.equal(mandolinPayload(true).title, 'Practise mandolin'); assert.equal(mandolinPayload(false).title, 'Reminder'); assert.deepEqual(mandolinPayload(true).open, { app: 'mandolin', view: 'practise' }); });
console.log(n + ' passed');
