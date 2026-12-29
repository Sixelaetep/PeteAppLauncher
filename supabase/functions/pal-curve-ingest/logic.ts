// pal-curve-ingest: pure logic (no network), so it can be tested on its own.
// Turns one Curve app notification into an On Budget record.

export type Target = 'spending' | 'bills';
export interface CardRule { name: string; match: RegExp; target: Target; }

// Card rules (Pete, 24 Dec 2026). Any card not listed here is ignored.
export const CARD_RULES: CardRule[] = [
  { name: 'NWide CC',    match: /n\s*wide\s*cc/i,    target: 'spending' },
  { name: 'NWide Bills', match: /n\s*wide\s*bills/i, target: 'bills' },
];

// Merchant names as Curve shows them -> the name in On Budget's merchant memory (ftlabel_*).
export const ALIASES: Record<string, string> = {
  'marks&spencer': 'm&s',
  'marksandspencer': 'm&s',
  'm&ssimplyfood': 'm&s',
};

export interface Parsed {
  status: 'ok' | 'declined' | 'unrecognised';
  amount?: number; merchant?: string; refund?: boolean; card?: CardRule | null; text?: string;
}

export function parseNotification(title = '', subtitle = '', body = ''): Parsed {
  const text = [title, subtitle, body].map(x => String(x ?? '').trim()).filter(Boolean).join('\n');
  if (/declin|rejected|unsuccessful|not approved|\bfailed\b/i.test(text)) return { status: 'declined', text };
  // Curve app form: "£14.40 - Marks & Spencer" on one line, card name on another.
  const m = text.match(/([+−-]?)\s*£\s*([\d,]+(?:\.\d{1,2})?)\s*[-–—:]\s*([^\n]+)/);
  if (!m) return { status: 'unrecognised', text };
  const amount = Math.round(parseFloat(m[2].replace(/,/g, '')) * 100) / 100;
  const merchant = m[3].trim();
  if (!isFinite(amount) || !merchant) return { status: 'unrecognised', text };
  const refund = m[1] === '+' || /refund/i.test(text);
  const card = CARD_RULES.find(c => c.match.test(text)) || null;
  return { status: 'ok', amount, merchant, refund, card, text };
}

export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9&]/g, '');

// Longest matching ftlabel name wins; unmatched merchants keep Curve's wording and go to Other.
// v1.3: a label with no usual category no longer blocks the lookup, and a saved name that is a longer form of the
// merchant ("tescoextra" for "tesco") also matches (both sides at least 4 characters).
export function matchLabel(merchant: string, labels: { name: string; category: string }[]) {
  let n = norm(merchant);
  for (const k of Object.keys(ALIASES)) if (n.startsWith(k)) n = norm(ALIASES[k]) + n.slice(k.length);
  const ok = (l: { category: string }) => ['weekly', 'travel', 'other'].includes(l.category);
  let best: { name: string; category: string } | null = null;
  for (const l of labels) {
    const ln = norm(l.name || '');
    if (ln.length < 3 || ln === 'test') continue;
    const hit = n === ln || n.startsWith(ln) || n.includes(ln) || (n.length >= 4 && ln.length >= 4 && ln.includes(n));
    if (hit && ok(l) && (!best || ln.length > norm(best.name).length)) best = l;
  }
  if (best) return { label: best.name, category: best.category, from: 'label' as const };
  return { label: merchant, category: 'other', from: 'none' as const };
}

// v1.3: when no shop in the list has a usual category for this merchant, use how Pete has categorised it before:
// the most common category among his earlier spending rows for the same shop (at least 2 rows, and at least 60% agree).
// rows = the `data` of earlier tx_ records. Returns null when there is no clear answer.
export function historyCategory(merchant: string, rows: { label?: string | null; category?: string | null; type?: string; _deleted?: boolean }[]) {
  let n = norm(merchant);
  for (const k of Object.keys(ALIASES)) if (n.startsWith(k)) n = norm(ALIASES[k]) + n.slice(k.length);
  if (n.length < 3) return null;
  const counts: Record<string, number> = {}; const names: Record<string, number> = {};
  let total = 0;
  for (const r of rows) {
    if (!r || r._deleted || r.type === 'income' || !r.label || !['weekly', 'travel', 'other'].includes(r.category || '')) continue;
    const ln = norm(r.label);
    if (ln.length < 3 || !(ln === n || n.startsWith(ln) || n.includes(ln))) continue;
    counts[r.category!] = (counts[r.category!] || 0) + 1; total++;
    names[r.label] = (names[r.label] || 0) + 1;
  }
  if (total < 2) return null;
  const top = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  if (counts[top] / total < 0.6) return null;
  const label = Object.keys(names).sort((a, b) => names[b] - names[a])[0];
  return { label, category: top };
}

// Mirrors On Budget's payinDate / cycleKeyForDate (v3.150): the pay cycle is keyed by the month of the pay-in date on or before the date.
function pad(n: number) { return String(n).padStart(2, '0'); }
function payinDate(y: number, m: number, day: number, ovs?: Record<string, string>, baseDay?: number): Date {
  if (ovs && day === baseDay) {
    const nm = new Date(Date.UTC(y, m, 1));
    const ov = ovs[nm.getUTCFullYear() + '-' + pad(nm.getUTCMonth() + 1)];
    if (ov && /^\d{4}-\d{2}-\d{2}$/.test(ov)) { const q = ov.split('-'); return new Date(Date.UTC(+q[0], +q[1] - 1, +q[2])); }
  }
  const d = new Date(Date.UTC(y, m, day));
  const dow = d.getUTCDay();
  if (dow === 6) d.setUTCDate(d.getUTCDate() - 1);
  if (dow === 0) d.setUTCDate(d.getUTCDate() - 2);
  return d;
}
export function cycleKeyForDate(iso: string, payinDay: number, overrides?: Record<string, string>): string {
  const [y, mo, da] = iso.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1, da));
  const thisP = payinDate(y, mo - 1, payinDay, overrides, payinDay);
  const key = (p: Date) => p.getUTCFullYear() + '-' + pad(p.getUTCMonth() + 1);
  if (thisP <= d) return key(thisP);
  const pm = mo - 1 === 0 ? 11 : mo - 2;
  const py = mo - 1 === 0 ? y - 1 : y;
  return key(payinDate(py, pm, payinDay, overrides, payinDay));
}

export function londonDate(now: Date): string {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const g = (t: string) => p.find(x => x.type === t)!.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}

export async function dedupeId(date: string, amount: number, merchant: string, now: Date): Promise<string> {
  const bucket = Math.floor(now.getTime() / 300000); // same payment within 5 minutes = same row
  const data = new TextEncoder().encode([date, Math.round(amount * 100), norm(merchant), bucket].join('|'));
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', data));
  return 'cv' + Array.from(h).slice(0, 7).map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
}

export function buildRecord(target: Target, p: { id: string; date: string; amount: number; refund: boolean; label: string; category: string; monthKey: string }, now: Date) {
  const iso = now.toISOString();
  if (target === 'spending') {
    return {
      record_key: `tx_${p.monthKey}_${p.id}`,
      data: { id: p.id, _ts: now.getTime(), date: p.date, type: p.refund ? 'income' : 'outgoing', amount: p.amount, cleared: false,
              category: p.refund ? null : p.category, monthKey: p.monthKey, label: p.label, updated_at: iso, auto: 'curve' },
    };
  }
  return {
    record_key: `billstx_${p.id}`,
    data: { id: p.id, date: p.date, name: p.label, type: p.refund ? 'income' : 'outgoing', amount: p.amount, source: 'adhoc', cleared: false,
            _ts: now.getTime(), updated_at: iso, auto: 'curve' },
  };
}
