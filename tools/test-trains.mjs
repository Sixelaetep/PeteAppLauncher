// Tests for the pal-trains answer shaping: node --experimental-strip-types tools/test-trains.mjs
import assert from 'node:assert/strict';
import { normalise, lateBy, cleanCrs } from '../supabase/functions/pal-trains/logic.ts';
let n = 0; const t = (name, f) => { f(); n++; console.log('ok', name); };
const board = { trainServices: [
  { std: '17:42', etd: 'On time', platform: '1', destination: [{ locationName: 'Airdrie', via: 'via Queen St LL', crs: 'AIR' }], operator: 'ScotRail', serviceID: 'A1', subsequentCallingPoints: [{ callingPoint: [{ crs: 'PTK', st: '17:45', et: 'On time' }, { crs: 'GQL', st: '17:58', et: 'On time' }] }] },
  { std: '17:57', etd: '18:02', platform: '1', destination: [{ locationName: 'Airdrie' }], operator: 'ScotRail', serviceID: 'A2', delayReason: 'A late running earlier train', subsequentCallingPoints: [{ callingPoint: [{ crs: 'GQL', st: '18:13', et: '18:18' }] }] },
  { std: '18:12', etd: 'Cancelled', platform: null, isCancelled: true, cancelReason: 'A fault with the signalling', destination: [{ locationName: 'Airdrie' }], serviceID: 'A3', subsequentCallingPoints: [{ callingPoint: [{ crs: 'GQL', st: '18:28', et: 'Cancelled' }] }] },
  { std: '18:27', etd: 'Delayed', platform: '2', destination: [{ locationName: 'Airdrie' }], serviceID: 'A4', subsequentCallingPoints: [{ callingPoint: [{ crs: 'GQL', st: '18:43', et: 'No report' }] }] }
] };
const s = normalise(board, 'gql');
t('four services', () => assert.equal(s.length, 4));
t('on time with arrival and via', () => { assert.equal(s[0].exp, 'On time'); assert.equal(s[0].late, 0); assert.equal(s[0].dest, 'Airdrie via Queen St LL'); assert.deepEqual(s[0].arr, { sched: '17:58', exp: '17:58' }); assert.equal(s[0].plat, '1'); });
t('late train has expected times and reason', () => { assert.equal(s[1].exp, '18:02'); assert.equal(s[1].late, 5); assert.deepEqual(s[1].arr, { sched: '18:13', exp: '18:18' }); assert.match(s[1].reason, /late running/); });
t('cancelled has no arrival and a reason', () => { assert.equal(s[2].cancelled, true); assert.equal(s[2].exp, 'Cancelled'); assert.equal(s[2].arr, null); assert.equal(s[2].plat, ''); assert.match(s[2].reason, /signalling/); });
t('Delayed with no time keeps scheduled times', () => { assert.equal(s[3].exp, 'On time'); assert.deepEqual(s[3].arr, { sched: '18:43', exp: '18:43' }); });
t('destination not calling at the station gives no arrival', () => assert.equal(normalise(board, 'ZZZ')[0].arr, null));
t('lateBy across midnight', () => { assert.equal(lateBy('23:58', '00:03'), 5); assert.equal(lateBy('10:00', '09:59'), 0); });
t('empty and odd boards', () => { assert.deepEqual(normalise(null, 'GQL'), []); assert.deepEqual(normalise({}, 'GQL'), []); assert.deepEqual(normalise({ trainServices: [{ std: '' }] }, 'GQL'), []); });
t('station codes', () => { assert.equal(cleanCrs(' hyn '), 'HYN'); assert.equal(cleanCrs('HYND'), ''); assert.equal(cleanCrs('12A'), ''); assert.equal(cleanCrs(undefined), ''); });
t('calling points list', () => { assert.equal(s[0].calls.length, 2); assert.deepEqual(s[0].calls[1], { n: '', crs: 'GQL', st: '17:58', exp: '17:58', cancelled: false }); assert.equal(s[1].calls[0].exp, '18:18'); assert.equal(s[2].calls[0].cancelled, true); assert.equal(s[2].calls[0].exp, 'Cancelled'); });
console.log(n + ' tests passed');
