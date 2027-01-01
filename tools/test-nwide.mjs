// Tests for the Nationwide matching logic: node --experimental-strip-types tools/test-nwide.mjs
import assert from 'node:assert/strict';
import { isKnownPayer, ignoreKey, parseNationwide, dueCandidates, matchPayment, isNationwideText, genOccurrences, shiftWeekend } from '../supabase/functions/pal-curve-ingest/nwide.ts';
let n = 0; const t = (name, f) => { f(); n++; console.log('ok', name); };
const R = (id, name, amount, anchor, extra = {}) => ({ id, name, type: 'outgoing', amount, frequency: 'monthly', anchorDate: anchor, ...extra });
const recurring = [R('a', 'Apple One', 24.95, '2026-07-26'), R('g', 'Google', 1.79, '2026-07-21'), R('e', 'EON - Elec & Gas', 161.69, '2026-08-01'),
  R('x1', 'Playstation', 7.99, '2026-12-24'), R('x2', 'Other thing', 7.99, '2026-12-24'), R('cc', 'NWide CC Pay Off', 750, '2026-10-28', { xfer: true }),
  { ...R('inc', 'Pay', 3650, '2026-07-28'), type: 'income' }];
const today = '2026-12-26';
const txsOf = (list) => list;
t('parses the screenshot', () => {
  const p = parseNationwide('Payment from your acc...', '', '£24.95 has been spent with APPLE.COM/\nBILL on your account ending 9500');
  assert.equal(p.status, 'ok'); assert.equal(p.amount, 24.95); assert.equal(p.payee, 'APPLE.COM/BILL');
});
t('other account ignored', () => assert.equal(parseNationwide('', '', '£5.00 has been spent with X on your account ending 1234').status, 'ignored'));
t('other alert types go to review', () => {
  const p = parseNationwide('Balance alert', '', 'Your balance is below £50.00 on your account ending 9500');
  assert.equal(p.status, 'other'); assert.ok(p.text.includes('balance'));
  assert.equal(parseNationwide('', '', '£5.00 has been paid into your account ending 9500').status, 'other');
  assert.equal(parseNationwide('', '', 'Welcome to our new app').status, 'other');
});
t('ignore key: payee, and text without amounts', () => {
  assert.equal(ignoreKey({ payee: 'COSTA 123' }), 'pcosta123');
  assert.equal(ignoreKey({ text: 'Your balance is below £50.00' }), ignoreKey({ text: 'Your balance is below £75.50' }));
});
t('curve text is not nationwide', () => assert.equal(isNationwideText('£14.40 - Marks & Spencer\nNWide CC'), false));
t('due candidates skip income, transfer, resolved', () => {
  const c = dueCandidates(today, recurring, [{ id: 't1', recurringId: 'a', schedDate: '2026-12-26', cleared: true }], []);
  assert.ok(!c.some(x => x.recurringId === 'cc' || x.recurringId === 'inc'));
  assert.ok(!c.some(x => x.recurringId === 'a' && x.schedDate === '2026-12-26'));
});
t('exact: Apple One', () => {
  const m = matchPayment(24.95, 'APPLE.COM/BILL', dueCandidates(today, recurring, [{ id: 'p', recurringId: 'a', schedDate: '2026-11-26', cleared: true }], []), []);
  assert.equal(m.confidence, 'exact'); assert.equal(m.pick.recurringId, 'a'); assert.equal(m.pick.schedDate, '2026-12-26');
});
t('same amount, two bills -> review', () => {
  const m = matchPayment(7.99, 'SONY', dueCandidates(today, recurring, [], []), []);
  assert.equal(m.confidence, 'review'); assert.equal(m.candidates.length, 2);
});
t('same amount, name decides', () => {
  const m = matchPayment(7.99, 'PLAYSTATION NETWORK', dueCandidates(today, recurring, [], []), []);
  assert.equal(m.confidence, 'exact'); assert.equal(m.pick.recurringId, 'x1');
});
t('amount differs, name fits -> review with suggestion', () => {
  const m = matchPayment(172.5, 'E.ON NEXT ELEC', dueCandidates('2026-12-02', recurring, [], []), []);
  assert.equal(m.confidence, 'review'); assert.equal(m.pick?.recurringId, 'e');
});
t('nothing matches -> review, no pick', () => {
  const m = matchPayment(3.33, 'COSTA', dueCandidates(today, recurring, [], []), []);
  assert.equal(m.confidence, 'review'); assert.equal(m.pick, null);
});
t('remembered payee is exact even when amount rule would tie', () => {
  const m = matchPayment(7.99, 'SONY', dueCandidates(today, recurring, [], []), [{ payee: 'SONY', recurringId: 'x2' }]);
  assert.equal(m.confidence, 'exact'); assert.equal(m.pick.recurringId, 'x2');
});
t('remembered payee with different amount -> review', () => {
  const m = matchPayment(9.99, 'SONY', dueCandidates(today, recurring, [], []), [{ payee: 'SONY', recurringId: 'x2' }]);
  assert.equal(m.confidence, 'review'); assert.equal(m.pick.recurringId, 'x2');
});
t('uncleared Curve adhoc row is a candidate', () => {
  const tx = [{ id: 'cv1', type: 'outgoing', amount: 18.5, cleared: false, date: '2026-12-25', name: 'Shell', source: 'adhoc', auto: 'curve' }];
  const m = matchPayment(18.5, 'SHELL', dueCandidates(today, recurring, tx, []), []);
  assert.equal(m.confidence, 'exact'); assert.equal(m.pick.kind, 'adhoc'); assert.equal(m.pick.txId, 'cv1');
});
t('already cleared row is not matched twice', () => {
  const tx = [{ id: 'cv1', type: 'outgoing', amount: 18.5, cleared: true, date: '2026-12-25', name: 'Shell', source: 'adhoc' }];
  const m = matchPayment(18.5, 'SHELL', dueCandidates(today, recurring, tx, []), []);
  assert.equal(m.confidence, 'review'); assert.equal(m.pick, null);
});
t('override amount and weekend shift respected', () => {
  const ov = [{ recurringId: 'e', schedDate: '2026-12-01', amount: 172.5 }];
  const m = matchPayment(172.5, 'EON', dueCandidates('2026-12-03', recurring, [], ov), []);
  assert.equal(m.confidence, 'exact'); assert.equal(shiftWeekend('2026-12-26', 'after'), '2026-12-28');
});
t('overdue unresolved occurrence still matches; oldest first', () => {
  const m = matchPayment(1.79, 'GOOGLE', dueCandidates(today, recurring, [{ id: 'z', recurringId: 'g', schedDate: '2026-12-21', cleared: true }], []), []);
  assert.equal(m.confidence, 'exact'); assert.equal(m.pick.schedDate, '2026-11-21');
});
t('weekly and yearly generation', () => {
  assert.deepEqual(genOccurrences({ frequency: 'weekly', anchorDate: '2026-12-01' }, '2026-12-14', '2026-12-31'), ['2026-12-15', '2026-12-22', '2026-12-29']);
  assert.deepEqual(genOccurrences({ frequency: 'yearly', anchorDate: '2025-11-17' }, '2026-01-01', '2027-12-31'), ['2026-11-17', '2027-11-17']);
  assert.deepEqual(genOccurrences({ frequency: 'monthly', anchorDate: '2026-01-31' }, '2026-02-01', '2026-03-31'), ['2026-02-28', '2026-03-31']);
});
t('v1.2 Direct Debit wording is a payment and matches exactly', () => {
  const p = parseNationwide('Payment from your account', '', '£444.83 has been paid to TOYOTA FIN SERV by Direct Debit from your account ending 9500');
  assert.equal(p.status, 'ok'); assert.equal(p.amount, 444.83); assert.equal(p.payee, 'TOYOTA FIN SERV');
  const p2 = parseNationwide('', '', 'Payment from your account £32.00 has been paid to EE LIMITED by Direct Debit from your account ending 9500');
  assert.equal(p2.status, 'ok'); assert.equal(p2.payee, 'EE LIMITED');
  const rec = [R('t', 'Toyota Finance', 444.83, '2026-07-28', { weekendShift: 'after' }), R('ee', 'EE Pete/Lex Sim', 32, '2026-07-29', { weekendShift: 'after' }), R('bb', 'EE BB', 43.99, '2026-07-18', { weekendShift: 'after' })];
  const c = dueCandidates('2026-12-29', rec, [], []);
  assert.equal(matchPayment(p.amount, p.payee, c, []).confidence, 'exact');
  const m2 = matchPayment(p2.amount, p2.payee, c, []); assert.equal(m2.confidence, 'exact'); assert.equal(m2.pick.name, 'EE Pete/Lex Sim');
  assert.equal(parseNationwide('', '', 'Payment from your account £5.00 has been returned to X on your account ending 9500').status, 'other');
});
t('v1.5 money in is read as income', () => {
  const p = parseNationwide('Payment into your account', '', 'PETER SHELLARD & Alexis S has just paid £502.00 into your account ending 9500');
  assert.equal(p.status, 'ok'); assert.equal(p.dir, 'in'); assert.equal(p.amount, 502); assert.equal(p.payee, 'PETER SHELLARD & Alexis S');
  const q = parseNationwide('', '', 'Payment into your account PETER SHELLARD & Alexis S has just paid £1,502.50 into your account ending 9500');
  assert.equal(q.dir, 'in'); assert.equal(q.amount, 1502.5); assert.equal(q.payee, 'PETER SHELLARD & Alexis S');
  assert.equal(parseNationwide('', '', 'X has just paid £5.00 into your account ending 1234').status, 'ignored');
});
t('v1.5 income candidates: income only, spend excludes income', () => {
  const inc = dueCandidates('2026-12-30', recurring, [], [], 'in');
  assert.ok(inc.length && inc.every(c => c.recurringId === 'inc'));
  assert.ok(!dueCandidates('2026-12-30', recurring, [], []).some(c => c.recurringId === 'inc'));
  const adhoc = dueCandidates('2027-01-01', [], [{ id: 'i1', type: 'income', cleared: false, date: '2027-01-01', name: 'Refund', amount: 502 }, { id: 'o1', type: 'outgoing', cleared: false, date: '2027-01-01', name: 'Bill', amount: 502 }], [], 'in');
  assert.deepEqual(adhoc.map(c => c.txId), ['i1']);
});
t('v1.5 income matches expected pay exactly, else review', () => {
  const c = dueCandidates('2027-01-01', [], [{ id: 'i1', type: 'income', cleared: false, date: '2027-01-01', name: 'Refund', amount: 502 }], [], 'in');
  assert.equal(matchPayment(502, 'PETER SHELLARD & Alexis S', c, []).confidence, 'exact');
  assert.equal(matchPayment(500, 'PETER SHELLARD & Alexis S', c, []).confidence, 'review');
  assert.equal(matchPayment(502, 'X', [], []).pick, null);
});
t('v1.6 known payer', () => {
  const known = [{ id: 'petershellardalexiss', payee: 'PETER SHELLARD & Alexis S' }];
  assert.equal(isKnownPayer('PETER SHELLARD & Alexis S', known), true);
  assert.equal(isKnownPayer('peter shellard & alexis s', known), true);
  assert.equal(isKnownPayer('SOMEONE ELSE', known), false);
  assert.equal(isKnownPayer('PETER SHELLARD & Alexis S', [{ ...known[0], _deleted: true }]), false);
  assert.equal(isKnownPayer('', known), false);
});
console.log(n + ' tests passed');
