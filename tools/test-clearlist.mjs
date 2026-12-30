// Tests for the cleared-list parser and matcher: node --experimental-strip-types tools/test-clearlist.mjs
import assert from 'node:assert/strict';
import { parseClearedList, matchCleared, isClearedText, resolveDate } from '../supabase/functions/pal-curve-ingest/clearlist.ts';
let n = 0; const t = (name, f) => { f(); n++; console.log('ok', name); };
const SAMPLE = `Cleared Spending Transactions
Monday 28 Dec
QPARK
Q-Park
-£19.50
Ring Go
RingGo Parking
-£14.70
Cineworld
-£25.98
>
Pasteis Uk Lt - PayPal
-£4.90>
JUST EAT
Just Eat
-£26.41>
Sunday 27 Dec
Amazon
-£0.99 >`;
const today = '2026-12-30';
t('header detected', () => assert.ok(isClearedText(SAMPLE)));
t('year and weekday', () => { assert.equal(resolveDate('Monday', 28, 'Dec', undefined, today), '2026-12-28'); assert.equal(resolveDate('Monday', 28, 'Dec', undefined, '2027-01-02'), '2026-12-28'); assert.equal(resolveDate(undefined, 31, 'Dec', undefined, '2027-01-02'), '2026-12-31'); });
t('parses the sample', () => {
  const { lines } = parseClearedList(SAMPLE, today);
  assert.deepEqual(lines.map(l => [l.date, l.amount, l.name]), [['2026-12-28', 19.5, 'Q-Park'], ['2026-12-28', 14.7, 'RingGo Parking'], ['2026-12-28', 25.98, 'Cineworld'], ['2026-12-28', 4.9, 'Pasteis Uk Lt - PayPal'], ['2026-12-28', 26.41, 'Just Eat'], ['2026-12-27', 0.99, 'Amazon']]);
  assert.deepEqual(lines[1].names, ['Ring Go', 'RingGo Parking']);
});
t('pending is skipped until the next date', () => {
  const { lines, skippedPending } = parseClearedList('Cleared Spending Transactions\nPending\nTesco\n-£3.00\nMonday 28 Dec\nAldi\n-£2.00', today);
  assert.equal(lines.length, 1); assert.equal(skippedPending, 1); assert.equal(lines[0].name, 'Aldi');
});
t('refund and commas', () => { const { lines } = parseClearedList('Monday 28 Dec\nShop\n+£1,200.50', today); assert.equal(lines[0].income, true); assert.equal(lines[0].amount, 1200.5); });
const R = (id, date, label, amount, cleared = false, extra = {}) => ({ mk: '2026-12', id, date, label, amount, type: 'outgoing', cleared, ...extra });
const rows = [R('a', '2026-12-28', 'Q-Park', 19.5), R('b', '2026-12-28', 'RingGo', 14.7), R('c', '2026-12-26', 'Cineworld', 25.98), R('d', '2026-12-28', 'Pasteis', 4.9),
  R('e', '2026-12-28', 'Just Eat', 26.41, true), R('f', '2026-12-27', 'Amazon', 0.99), R('g', '2026-12-27', 'Other', 0.99)];
t('matching', () => {
  const r = matchCleared(parseClearedList(SAMPLE, today).lines, rows);
  const by = n => r.find(x => x.name === n);
  assert.equal(by('Q-Park').result, 'exact'); assert.equal(by('Q-Park').pick.txId, 'a');
  assert.equal(by('Cineworld').pick.txId, 'c');
  assert.equal(by('Just Eat').result, 'already');
  assert.equal(by('Amazon').result, 'exact'); assert.equal(by('Amazon').pick.txId, 'f'); // name fits among two same-amount rows
});
t('same amount, no name fit: review with candidates', () => {
  const r = matchCleared([{ date: '2026-12-27', amount: 0.99, income: false, names: ['Zzz'], name: 'Zzz' }], rows);
  assert.equal(r[0].result, 'review'); assert.equal(r[0].candidates.length, 2);
});
t('unmatched goes to review; sending twice clears nothing new', () => {
  const r = matchCleared([{ date: '2026-12-28', amount: 77, income: false, names: ['Foo'], name: 'Foo' }], rows);
  assert.equal(r[0].result, 'review'); assert.equal(r[0].pick, null);
  const after = rows.map(x => ({ ...x, cleared: true }));
  assert.ok(matchCleared(parseClearedList(SAMPLE, today).lines, after).every(x => x.result === 'already'));
});
t('overlapping photos: the duplicate line is not cleared twice', () => {
  const lines = parseClearedList(SAMPLE + '\nMonday 28 Dec\nQ-Park\n-£19.50', today).lines;
  const r = matchCleared(lines, rows.map(x => x));
  assert.equal(r.filter(x => x.name === 'Q-Park' && x.result === 'exact').length, 1);
  assert.equal(r.filter(x => x.name === 'Q-Park' && x.result === 'already').length, 1);
});
t('outside the date window is not matched', () => assert.equal(matchCleared([{ date: '2026-12-10', amount: 19.5, income: false, names: ['Q-Park'], name: 'Q-Park' }], rows)[0].result, 'review'));
t('cleared lookalike plus a waiting payment: one line goes to review, two lines place both', () => {
  const rs = [R('x', '2026-12-28', 'Amazon', 0.99, true), R('y', '2026-12-28', 'Amazon', 0.99)];
  const one = { date: '2026-12-28', amount: 0.99, income: false, names: ['Amazon'], name: 'Amazon' };
  const r1 = matchCleared([one], rs); assert.equal(r1[0].result, 'review'); assert.equal(r1[0].candidates[0].txId, 'y');
  const two = matchCleared([one, one], rs); assert.deepEqual(two.map(x => x.result), ['already', 'exact']); assert.equal(two[1].pick.txId, 'y');
});
t('a waiting payment with no cleared lookalike clears straight away', () => {
  const rs = [R('x', '2026-12-20', 'Amazon', 0.99, true), R('y', '2026-12-28', 'Amazon', 0.99)];
  const r = matchCleared([{ date: '2026-12-28', amount: 0.99, income: false, names: ['Amazon'], name: 'Amazon' }], rs); assert.equal(r[0].result, 'exact'); assert.equal(r[0].pick.txId, 'y');
});
t('chevron misread, glued or on the same line', () => {
  const txt = 'Cleared Spending Transactions\nMonday 28 Dec\nQ-Park\n-£19.50 >\nRingGo Parking\n-£14.70 )\nCineworld -£25.98 S\nPasteis Uk Lt - PayPal\n-£4.90\u203a\nJust Eat\n-£26.41 \u00bb\nSunday 27 Dec\nAmazon\n-£0.99 >';
  const r = parseClearedList(txt, today); assert.deepEqual(r.lines.map(l => [l.amount, l.name]), [[19.5, 'Q-Park'], [14.7, 'RingGo Parking'], [25.98, 'Cineworld'], [4.9, 'Pasteis Uk Lt - PayPal'], [26.41, 'Just Eat'], [0.99, 'Amazon']]);
});
t('logo text lines before the amount do not break pairing', () => {
  const r = parseClearedList('Monday 28 Dec\nQPARK\nQ-Park\n-£19.50\n>\nJUST EAT\nJust Eat\n-£26.41>', today);
  assert.deepEqual(r.lines.map(l => [l.amount, l.name]), [[19.5, 'Q-Park'], [26.41, 'Just Eat']]);
});
t('an older cleared payment of the same amount at the same shop does not hide a new one', () => {
  const rs = [R('old', '2026-12-22', 'Amazon', 0.99, true), R('n1', '2026-12-27', 'Amazon', 0.99), R('n2', '2026-12-27', 'Amazon', 0.99)];
  const r = matchCleared([{ date: '2026-12-27', amount: 0.99, income: false, names: ['Amazon'], name: 'Amazon' }], rs);
  assert.equal(r[0].result, 'exact'); assert.equal(r[0].pick.txId, 'n1');
});
t('payment received (money in) matches the transfer from Bills', () => {
  const txt = 'Cleared Spending Transactions\nThursday 24 Dec\nPAYMENT RECEIVED -\nTHANKYOU\n+£100.00 \u203a\nAmazon\n-£4.44 >';
  const lines = parseClearedList(txt, today).lines; assert.equal(lines[0].income, true);
  const rs = [{ mk: '2026-12', id: 'xf_1', date: '2026-12-24', label: 'Spend', amount: 100, type: 'transfer', cleared: false }, R('a', '2026-12-24', 'Amazon', 4.44)];
  const r = matchCleared(lines, rs); assert.equal(r.find(x => x.income).result, 'exact'); assert.equal(r.find(x => x.income).pick.txId, 'xf_1'); assert.equal(r.find(x => !x.income).pick.txId, 'a');
  // an outgoing line never picks the transfer
  assert.equal(matchCleared([{ date: '2026-12-24', amount: 100, income: false, names: ['X'], name: 'X' }], rs)[0].result, 'review');
});
t('a lookalike cleared from an earlier list explains the line; one cleared by hand asks', () => {
  const base = [R('x', '2026-12-27', 'Amazon', 0.99, true, { clearedBy: 'bank' }), R('y', '2026-12-27', 'Amazon', 0.99)];
  const one = { date: '2026-12-27', amount: 0.99, income: false, names: ['Amazon'], name: 'Amazon' };
  assert.equal(matchCleared([one], base)[0].result, 'already');
  assert.equal(matchCleared([one, one], base)[1].result, 'exact');
  assert.equal(matchCleared([one], [{ ...base[0], clearedBy: undefined }, base[1]])[0].result, 'review');
});
console.log(n + ' passed');
