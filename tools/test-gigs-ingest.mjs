// Tests for the Gigs calendar ingest logic: node --experimental-strip-types tools/test-gigs-ingest.mjs
import assert from 'node:assert/strict';
import { sameGig, parseEvent, londonParts, splitLocation, guessType, bookingId } from '../supabase/functions/pal-gigs-ingest/logic.ts';
let n = 0; const t = async (name, f) => { await f(); n++; console.log('ok', name); };
await t('winter time stays', () => assert.deepEqual(londonParts('2027-03-12T19:30:00+00:00'), { date: '2027-03-12', time: '19:30' }));
await t('summer time converted', () => assert.deepEqual(londonParts('2027-07-10T18:00:00Z'), { date: '2027-07-10', time: '19:00' }));
await t('late night crosses midnight in London', () => assert.deepEqual(londonParts('2027-07-10T23:30:00Z'), { date: '2027-07-11', time: '00:30' }));
await t('no offset is London local', () => assert.deepEqual(londonParts('2027-03-12 19:30'), { date: '2027-03-12', time: '19:30' }));
await t('date only', () => assert.deepEqual(londonParts('2027-03-12'), { date: '2027-03-12', time: '' }));
await t('rubbish date', () => assert.equal(londonParts('12 March'), null));
await t('location with postcode', () => assert.deepEqual(splitLocation('Òran Mór\n731-735 Great Western Rd, Glasgow G12 8QX, Scotland'), { venue: 'Òran Mór', city: 'Glasgow' }));
await t('location just a venue', () => assert.deepEqual(splitLocation('Barrowland Ballroom'), { venue: 'Barrowland Ballroom', city: '' }));
await t('types', () => { assert.equal(guessType('Spencer Jones comedy night').gigType, 'comedy'); assert.equal(guessType('Chicago the musical').gigType, 'theatre'); assert.equal(guessType('Raghu Dixit live').gigType, 'music'); assert.equal(guessType('Dinner').gigType, 'other'); for (const x of ['Dune 3 at Odeon', 'Film night Everyman', 'Cinema: Avatar', 'Vue Silverburn', 'Cineworld Renfrew Street', 'GFT screening', 'Imax']) assert.equal(guessType(x).gigType, 'cinema', x); assert.equal(guessType('Chicago the musical at Cineworld').gigType, 'cinema'); assert.equal(guessType('Chicago the musical').gigType, 'theatre'); assert.equal(guessType('Spencer Jones').gigType, 'other'); });
await t('full event', () => {
  const p = parseEvent({ title: '🎟 Spencer Jones', start: '2027-03-12T19:30:00+00:00', location: 'Oran Mor\nGlasgow G12 8QX', notes: '4 tickets £48.40 https://tickets.example.com/x?id=1', allDay: 'false' });
  assert.equal(p.status, 'ok'); const b = p.booking;
  assert.equal(b.name, 'Spencer Jones'); assert.equal(b.date, '2027-03-12'); assert.equal(b.time, '19:30'); assert.equal(b.ticketPrice, '48.40');
  assert.equal(b.ticketUrl, 'https://tickets.example.com/x?id=1'); assert.equal(b.kind, 'other'); assert.equal(b.venue, 'Oran Mor'); assert.equal(b.city, 'Glasgow');
  assert.equal(b.ticketNote, '4 tickets £48.40');
});
await t('marker at the end and all day', () => { const p = parseEvent({ title: 'Hamilton – 🎟', start: '2027-02-01T00:00:00Z', allDay: 'true' }); assert.equal(p.booking.name, 'Hamilton'); assert.equal(p.booking.time, ''); });
await t('no marker ignored', () => assert.equal(parseEvent({ title: 'Dentist', start: '2027-02-01' }).status, 'ignored'));
await t('missing fields', () => { assert.equal(parseEvent({}).status, 'unrecognised'); assert.equal(parseEvent({ title: '🎟 X' }).status, 'unrecognised'); });
await t('non-https link ignored', () => assert.equal(parseEvent({ title: '🎟 X', start: '2027-02-01', notes: 'http://bad.example' }).booking.ticketUrl, ''));
await t('same event same id; different date differs', async () => { const a = await bookingId('Spencer Jones', '2027-03-12'); assert.equal(a, await bookingId('spencer  jones!', '2027-03-12')); assert.notEqual(a, await bookingId('Spencer Jones', '2027-03-13')); assert.match(a, /^mg_cal_[0-9a-f]{12}$/); });
await t('emoji with variation selector is fully removed', () => { for (const ti of ['🎟️ Spencer Jones', 'Spencer Jones 🎟️', '🎟️Spencer Jones🎟️']) { const b = parseEvent({ title: ti, start: '2027-03-12' }).booking; assert.equal(b.name, 'Spencer Jones'); assert.ok(!/[\uFE0F\uD83C]/.test(b.name)); } });
await t('sameGig: same day and act', () => { assert.ok(sameGig({ name: 'Spencer Jones', date: '2027-03-12' }, { name: 'Spencer Jones', date: '2027-03-12' })); assert.ok(sameGig({ name: 'Chicago', date: '2027-05-14' }, { name: 'Chicago the Musical', date: '2027-05-14' })); assert.ok(!sameGig({ name: 'Spencer Jones', date: '2027-03-12' }, { name: 'Spencer Jones', date: '2027-03-13' })); assert.ok(!sameGig({ name: 'Hamilton', date: '2027-03-12' }, { name: 'Chicago', date: '2027-03-12' })); assert.ok(!sameGig({ name: 'Hamilton', date: '2027-03-12' }, {})); });
console.log(n, 'tests passed');
