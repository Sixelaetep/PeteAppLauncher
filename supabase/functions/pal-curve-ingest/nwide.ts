// pal-curve-ingest: Nationwide "payment from your account" alerts (pure logic, no network).
// A Nationwide alert NEVER adds a transaction. It is matched against the bills that are still due
// (unpaid recurring occurrences and uncleared planned rows) and saved as a `billsmatch_*` record.
// On Budget marks exact matches paid itself and shows the rest in a review box.

export interface NParsed { status: 'ok' | 'other' | 'ignored' | 'unrecognised'; dir?: 'in' | 'out'; reason?: string; amount?: number; payee?: string; account?: string; text?: string }

export const norm = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const cents = (n: number) => Math.round(Number(n) * 100);

// Nationwide alerts say "... on your account ending 9500"; Curve notifications never do.
export function isNationwideText(text: string): boolean { return /account\s+ending\s+\d{4}/i.test(text); }

// Every Nationwide alert is kept for review unless Pete has taught the app to ignore it:
//   ok    = a spend from the bills account (matched against due bills)
//   other = any other kind of alert (balance, money in, a failed payment ...): shown in the review box as text
export function parseNationwide(title = '', subtitle = '', body = '', billsAccount = '9500'): NParsed {
  const text = [title, subtitle, body].map(x => String(x ?? '').trim()).filter(Boolean).join('\n').replace(/\s+/g, ' ').replace(/\/\s+/g, '/').trim();
  if (!text) return { status: 'unrecognised', text };
  const acc = text.match(/account\s+ending\s+(\d{4})/i);
  if (acc && acc[1] !== billsAccount) return { status: 'ignored', reason: 'other account', account: acc[1], text };
  const m = text.match(/£\s*([\d,]+(?:\.\d{1,2})?)\s+has been spent\s+(?:with|at|to)\s+(.+?)\s+on your account ending/i);
  if (m && acc) {
    const amount = Math.round(parseFloat(m[1].replace(/,/g, '')) * 100) / 100;
    const payee = m[2].trim();
    if (isFinite(amount) && amount > 0 && payee) return { status: 'ok', amount, payee, account: acc[1], text };
  }
  // v1.2: Direct Debit / standing order wording: "Payment from your account £444.83 has been paid to TOYOTA FIN SERV by Direct Debit from your account ending 9500"
  const d = text.match(/£\s*([\d,]+(?:\.\d{1,2})?)\s+has been paid\s+to\s+(.+?)(?:\s+by\s+[a-z ]{3,30}?)?\s+from your account\s+ending/i);
  if (d && acc) {
    const amount = Math.round(parseFloat(d[1].replace(/,/g, '')) * 100) / 100;
    const payee = d[2].trim();
    if (isFinite(amount) && amount > 0 && payee) return { status: 'ok', amount, payee, account: acc[1], text };
  }
  // v1.5: money coming in: "Payment into your account PETER SHELLARD & Alexis S has just paid £502.00 into your account ending 9500"
  const inc = text.match(/(?:payment into your account\s+)?(.+?)\s+has just paid\s+£\s*([\d,]+(?:\.\d{1,2})?)\s+into your account/i);
  if (inc && acc) {
    const amount = Math.round(parseFloat(inc[2].replace(/,/g, '')) * 100) / 100;
    const payee = inc[1].trim();
    if (isFinite(amount) && amount > 0 && payee) return { status: 'ok', dir: 'in', amount, payee, account: acc[1], text };
  }
  return { status: 'other', reason: 'other alert', account: acc ? acc[1] : '', text };
}

// Key for a taught "ignore" rule: the payee for a spend, otherwise the alert text with amounts and numbers removed.
export function ignoreKey(p: { payee?: string; text?: string }): string {
  if (p.payee) return 'p' + norm(p.payee).slice(0, 60);
  return 't' + norm(String(p.text || '').replace(/£\s*[\d,.]+/g, '').replace(/\d+/g, '')).slice(0, 80);
}

// ── dates (UTC arithmetic on YYYY-MM-DD strings, so no time-zone drift) ──
const toD = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const toS = (d: Date) => d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
export const addDays = (s: string, n: number) => { const d = toD(s); d.setUTCDate(d.getUTCDate() + n); return toS(d); };
const dim = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

export interface Recur { id: string; name: string; type: string; amount: number; frequency: string; interval?: number; anchorDate: string; weekendShift?: string; active?: boolean; _deleted?: boolean; xfer?: boolean }
export interface Tx { id: string; recurringId?: string; schedDate?: string; date?: string; name?: string; type?: string; amount?: number; cleared?: boolean; skipped?: boolean; _deleted?: boolean; xfer?: boolean; source?: string; auto?: string }
export interface Ov { recurringId: string; schedDate: string; amount?: number; name?: string; date?: string; _deleted?: boolean }
export interface Alias { payee: string; recurringId: string; _deleted?: boolean }
export interface Cand { kind: 'recurring' | 'adhoc'; recurringId?: string; schedDate?: string; txId?: string; name: string; amount: number; date: string }

// Mirrors On Budget's genOccurrences (v3.151): raw (unshifted) dates in [from, to].
export function genOccurrences(it: Recur, from: string, to: string): string[] {
  const out: string[] = [];
  const anchor = toD(it.anchorDate), a = it.anchorDate;
  if (it.frequency === 'weekly' || it.frequency === 'custom') {
    const step = (it.frequency === 'weekly' ? 1 : Math.max(1, parseInt(String(it.interval), 10) || 1)) * 7;
    let cur = toD(a);
    if (toS(cur) < from) { const diff = Math.round((toD(from).getTime() - cur.getTime()) / 86400000); cur.setUTCDate(cur.getUTCDate() + Math.floor(diff / step) * step); }
    while (toS(cur) <= to) { const s = toS(cur); if (s >= a && s >= from) out.push(s); cur.setUTCDate(cur.getUTCDate() + step); }
  } else if (it.frequency === 'monthly') {
    const day = anchor.getUTCDate();
    const ref = toD(a > from ? a : from);
    let y = ref.getUTCFullYear(), m = ref.getUTCMonth();
    for (;;) {
      const s = toS(new Date(Date.UTC(y, m, Math.min(day, dim(y, m)))));
      if (s > to && toS(new Date(Date.UTC(y, m, 1))) > to) break;
      if (s >= a && s >= from && s <= to) out.push(s);
      m++; if (m > 11) { m = 0; y++; }
    }
  } else if (it.frequency === 'yearly') {
    const mo = anchor.getUTCMonth(), day = anchor.getUTCDate();
    let y = (a > from ? toD(a) : toD(from)).getUTCFullYear();
    for (;;) {
      const s = toS(new Date(Date.UTC(y, mo, Math.min(day, dim(y, mo)))));
      if (s > to) break;
      if (s >= a && s >= from) out.push(s);
      y++;
    }
  }
  return out;
}

export function shiftWeekend(s: string, mode?: string): string {
  const d = toD(s), dow = d.getUTCDay();
  if (mode === 'before') { if (dow === 6) d.setUTCDate(d.getUTCDate() - 1); if (dow === 0) d.setUTCDate(d.getUTCDate() - 2); }
  else if (mode === 'after') { if (dow === 6) d.setUTCDate(d.getUTCDate() + 2); if (dow === 0) d.setUTCDate(d.getUTCDate() + 1); }
  return toS(d);
}

export const WINDOW_BACK = 60, WINDOW_FWD = 5;

// Everything still due that a payment could settle: unpaid recurring occurrences and uncleared planned rows.
// v1.5: dir 'out' (default) leaves income out, dir 'in' keeps only income. Transfers (e.g. the tied card pay-off) are always left out; those are only ever matched by hand.
export function dueCandidates(today: string, recurring: Recur[], txs: Tx[], overrides: Ov[], dir: 'in' | 'out' = 'out'): Cand[] {
  const wantIncome = dir === 'in';
  const from = addDays(today, -WINDOW_BACK), to = addDays(today, WINDOW_FWD + 7), out: Cand[] = [];
  const live = txs.filter(t => !t._deleted);
  for (const it of recurring) {
    if (it._deleted || it.active === false || (it.type === 'income') !== wantIncome || it.xfer) continue;
    for (const raw of genOccurrences(it, from, to)) {
      if (live.some(t => t.recurringId === it.id && t.schedDate === raw)) continue;
      const ov = overrides.find(o => !o._deleted && o.recurringId === it.id && o.schedDate === raw);
      const date = ov?.date || shiftWeekend(raw, it.weekendShift);
      if (date < from || date > addDays(today, WINDOW_FWD)) continue;
      out.push({ kind: 'recurring', recurringId: it.id, schedDate: raw, name: ov?.name || it.name, amount: ov && ov.amount != null ? Number(ov.amount) : Number(it.amount), date });
    }
  }
  for (const t of live) {
    if (t.cleared !== false || (t.type === 'income') !== wantIncome || t.xfer || t.recurringId) continue;
    const date = t.date || '';
    if (date < from || date > addDays(today, WINDOW_FWD)) continue;
    out.push({ kind: 'adhoc', txId: t.id, name: t.name || 'Planned', amount: Number(t.amount), date });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

const STOP = new Set(['car', 'ins', 'ltd', 'the', 'and', 'gas', 'pay', 'off', 'bb', 'sim', 'life', 'elec', 'bill', 'bills', 'com']);
export function nameHit(payee: string, name: string): boolean {
  const p = norm(payee);
  return String(name).toLowerCase().split(/[^a-z0-9]+/).some(w => w.length >= 3 && !STOP.has(w) && p.includes(w));
}

export interface MatchResult { confidence: 'exact' | 'review'; reason: string; pick: Cand | null; candidates: Cand[] }

export function matchPayment(amount: number, payee: string, cands: Cand[], aliases: Alias[]): MatchResult {
  const key = norm(payee);
  const same = cands.filter(c => cents(c.amount) === cents(amount));
  const alias = aliases.find(a => !a._deleted && norm(a.payee) === key);
  const earliest = (xs: Cand[]) => xs.slice().sort((a, b) => a.date.localeCompare(b.date))[0];
  if (alias) {
    const ac = cands.filter(c => c.recurringId === alias.recurringId);
    const ax = ac.filter(c => cents(c.amount) === cents(amount));
    if (ax.length) return { confidence: 'exact', reason: 'remembered payee', pick: earliest(ax), candidates: ax };
    if (ac.length) return { confidence: 'review', reason: 'remembered payee, but the amount is different', pick: earliest(ac), candidates: ac };
  }
  if (same.length === 1) return { confidence: 'exact', reason: 'amount and date match', pick: same[0], candidates: same };
  if (same.length > 1) {
    const named = same.filter(c => nameHit(payee, c.name));
    if (named.length === 1) return { confidence: 'exact', reason: 'amount matches and the name fits', pick: named[0], candidates: named };
    if (new Set(same.map(c => c.recurringId || c.txId)).size === 1) return { confidence: 'exact', reason: 'oldest due occurrence', pick: earliest(same), candidates: same };
    return { confidence: 'review', reason: 'more than one bill has this amount', pick: earliest(named.length ? named : same), candidates: same };
  }
  const named = cands.filter(c => nameHit(payee, c.name));
  if (named.length) return { confidence: 'review', reason: 'name fits but the amount is different', pick: earliest(named), candidates: named };
  return { confidence: 'review', reason: 'no due bill matches', pick: null, candidates: [] };
}

export async function matchId(date: string, amount: number, payee: string, now: Date, dir: 'in' | 'out' = 'out'): Promise<string> {
  const bucket = Math.floor(now.getTime() / 600000); // same alert within 10 minutes = same record
  const data = new TextEncoder().encode((dir === 'in' ? ['nw', 'in', date, cents(amount), norm(payee), bucket] : ['nw', date, cents(amount), norm(payee), bucket]).join('|'));
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', data));
  return 'nm' + Array.from(h).slice(0, 7).map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
}

export function buildMatchRecord(id: string, date: string, p: { amount: number; payee: string; account?: string; dir?: 'in' | 'out' }, m: MatchResult, now: Date) {
  const iso = now.toISOString();
  return {
    record_key: `billsmatch_${id}`,
    data: { id, status: 'pending', confidence: m.confidence, reason: m.reason, ...(p.dir === 'in' ? { dir: 'in' } : {}), date, amount: p.amount, payee: p.payee, account: p.account || '', ignoreKey: ignoreKey({ payee: p.payee }),
            pick: m.pick, candidates: m.candidates.slice(0, 6), created_at: iso, updated_at: iso, _ts: now.getTime() },
  };
}

export function buildOtherRecord(id: string, date: string, p: NParsed, now: Date) {
  const iso = now.toISOString();
  return {
    record_key: `billsmatch_${id}`,
    data: { id, status: 'pending', confidence: 'review', kind: 'other', reason: 'not a bill payment, tell me what to do with alerts like this', date, text: String(p.text || '').slice(0, 400),
            ignoreKey: ignoreKey({ text: p.text }), pick: null, candidates: [], created_at: iso, updated_at: iso, _ts: now.getTime() },
  };
}

// v1.6: a payer whose income Pete has added before (billsin_* records: { id, payee }) is added automatically next time when no expected income matches.
export function isKnownPayer(payee: string, known: { id?: string; payee?: string; _deleted?: boolean }[]): boolean {
  const k = norm(payee); if (!k) return false;
  return known.some(r => r && !r._deleted && (norm(r.id || '') === k || norm(r.payee || '') === k));
}
