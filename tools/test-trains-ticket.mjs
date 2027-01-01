// node --experimental-strip-types tools/test-trains-ticket.mjs
import { parseDir, parseDate, sniff, isExpired, ticketId } from '../supabase/functions/pal-trains-ticket/logic.ts';
let n = 0, f = 0; const eq = (a, b, m) => { n++; if (JSON.stringify(a) !== JSON.stringify(b)) { f++; console.log('FAIL', m, JSON.stringify(a), '!=', JSON.stringify(b)); } };
eq(parseDir('Outward'), 'out', 'dir outward'); eq(parseDir('return'), 'ret', 'dir return'); eq(parseDir(' OUT '), 'out', 'dir out'); eq(parseDir('Clearing'), null, 'dir other'); eq(parseDir(null), null, 'dir null');
eq(parseDate('2027-01-05'), '2027-01-05', 'iso'); eq(parseDate('05/01/2027'), '2027-01-05', 'uk slash'); eq(parseDate('5 Jan 2027'), '2027-01-05', 'words'); eq(parseDate('2027-01-05 09:00'), '2027-01-05', 'iso+time'); eq(parseDate('31/02/2027'), null, 'bad day'); eq(parseDate(''), null, 'empty');
eq(sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6])).ext, 'png', 'png'); eq(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])).ext, 'jpg', 'jpg'); eq(sniff(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])), null, 'unknown');
eq(isExpired('2027-01-04', '2027-01-05'), true, 'expired'); eq(isExpired('2027-01-05', '2027-01-05'), false, 'today kept');
eq(ticketId('out', '2027-01-05', 1000).startsWith('out_2027-01-05_'), true, 'id');
console.log(n - f + ' of ' + n + ' passed'); process.exit(f ? 1 : 0);
