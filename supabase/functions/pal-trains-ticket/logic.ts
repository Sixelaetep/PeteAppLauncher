// pal-trains-ticket helpers (TRAINS-9, 1 Jan 2027). Pure functions, tested by tools/test-trains-ticket.mjs.
export function parseDir(s: string | null): 'out' | 'ret' | null {
  const t = String(s || '').trim().toLowerCase();
  if (/^(out|outward|outbound|o|there|going)\b/.test(t)) return 'out';
  if (/^(ret|return|inbound|r|back|home)\b/.test(t)) return 'ret';
  return null;
}
/** accepts 2027-01-05, 05/01/2027, 5 Jan 2027, 05-01-2027; returns YYYY-MM-DD or null */
export function parseDate(s: string | null): string | null {
  const t = String(s || '').trim(); if (!t) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return ok(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/.exec(t);
  if (m) return ok(+m[3] < 100 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  const mon = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  m = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})/.exec(t);
  if (m) { const i = mon.indexOf(m[2].toLowerCase()); if (i >= 0) return ok(+m[3], i + 1, +m[1]); }
  return null;
}
function ok(y: number, mo: number, d: number): string | null {
  if (y < 2020 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d)); if (dt.getUTCMonth() !== mo - 1) return null;
  return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}
/** what the bytes really are, whatever the header says */
export function sniff(b: Uint8Array): { ext: string; type: string } | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: 'png', type: 'image/png' };
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: 'jpg', type: 'image/jpeg' };
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { ext: 'webp', type: 'image/webp' };
  return null;
}
export function isExpired(travelDate: string, today: string): boolean { return !!travelDate && travelDate < today; }
export function ticketId(dir: string, date: string, now: number): string { return dir + '_' + date + '_' + now.toString(36); }
export function londonDay(d: Date): string {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)!.value; return g('year') + '-' + g('month') + '-' + g('day');
}
