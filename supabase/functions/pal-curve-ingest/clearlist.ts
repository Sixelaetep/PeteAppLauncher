// pal-curve-ingest v1.4: a list of cleared card payments (text read from bank-app screenshots) is matched to uncleared Spending rows.
// Pure logic, no network. The function saves the result as a `spendclear_*` record; On Budget clears the exact matches itself
// (tagged "Auto-cleared") and shows the rest in a "Check cleared payments" box on Spending.
import { norm } from './nwide.ts';

export const CLEARED_HEADER = /cleared\s+spending\s+transactions/i;
export const isClearedText = (t: string) => CLEARED_HEADER.test(t);

export interface Line { date: string; amount: number; income: boolean; names: string[]; name: string }
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const pad = (n: number) => String(n).padStart(2, '0');
// v1.4.1: the amount may follow its name on the same line, and the chevron after it can be read as any short junk (">", ")", "S", "»").
const AMT = /^(.*?)\s*([+\-−–]?)\s*£\s*([\d,]+\.\d{2})(?!\d)\s*[^\d\s£]{0,3}\s*$/;
const DATEHDR = /^(?:(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?(?:\s+(\d{4}))?$/i;

// "Monday 28 Dec" has no year: take the latest year that does not put it in the future and (when a weekday is given) fits the weekday.
export function resolveDate(dow: string | undefined, day: number, mon: string, year: string | undefined, today: string): string | null {
  const mi = MONTHS.indexOf(mon.slice(0, 3).toLowerCase());
  if (mi < 0 || day < 1 || day > 31) return null;
  const ty = Number(today.slice(0, 4));
  const years = year ? [Number(year)] : [ty, ty - 1, ty - 2];
  for (const y of years) {
    const d = new Date(Date.UTC(y, mi, day));
    if (d.getUTCMonth() !== mi) continue;
    const s = `${y}-${pad(mi + 1)}-${pad(day)}`;
    if (!year && s > today) continue;
    if (dow && DAYS[d.getUTCDay()] !== dow.slice(0, 3).toLowerCase()) continue;
    return s;
  }
  return null;
}

export function parseClearedList(text: string, today: string): { lines: Line[]; skippedPending: number; unread: string[] } {
  const raw = String(text || '').split(/\r?\n/).map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const lines: Line[] = []; let date = '', names: string[] = [], pending = false, skippedPending = 0; const unread: string[] = [];
  for (const l of raw) {
    if (CLEARED_HEADER.test(l)) { pending = false; continue; }
    if (/^(>|›)$/.test(l)) continue;
    if (/^pending\b/i.test(l)) { pending = true; names = []; continue; }
    if (/^cleared\b/i.test(l) && l.length < 20) { pending = false; continue; }
    const rel = l.match(/^(today|yesterday)$/i);
    if (rel) { const t = new Date(today + 'T00:00:00Z'); if (/yesterday/i.test(l)) t.setUTCDate(t.getUTCDate() - 1); date = t.toISOString().slice(0, 10); names = []; pending = false; continue; }
    const a = l.match(AMT);
    if (a) {
      const amount = Math.round(parseFloat(a[3].replace(/,/g, '')) * 100) / 100;
      const lead = a[1].replace(/[\s>›]+$/, '').trim();
      if (lead) names.push(lead);
      if (pending) skippedPending++;
      else if (date && amount > 0 && names.length) lines.push({ date, amount, income: a[2] === '+', names: names.slice(-2), name: names[names.length - 1] });
      else if (!date || !names.length) unread.push(l);
      names = []; continue;
    }
    const d = l.match(DATEHDR);
    if (d && MONTHS.includes(d[3].slice(0, 3).toLowerCase())) { const r = resolveDate(d[1], Number(d[2]), d[3], d[4], today); if (r) { date = r; names = []; pending = false; continue; } }
    names.push(l.replace(/\s*(>|›)$/, '').trim());
  }
  return { lines, skippedPending, unread };
}

export interface Row { mk: string; id: string; date: string; label?: string; amount: number; type?: string; cleared?: boolean; clearedBy?: string; category?: string | null; _deleted?: boolean }
export interface Cand { mk: string; txId: string; label: string; date: string; amount: number }
export interface Result { date: string; amount: number; name: string; income?: boolean; result: 'exact' | 'review' | 'already'; reason: string; pick?: Cand | null; candidates?: Cand[] }

const cents = (n: number) => Math.round(Number(n) * 100);
export const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const WIN_BACK = 7, WIN_FWD = 2;

// Any word of 3+ letters/digits in one name appears in the other, or one name contains the other.
export function nameFits(names: string[], label?: string): boolean {
  const l = norm(label || ''); if (l.length < 2) return false;
  return names.some(n => {
    const nn = norm(n); if (nn.length < 2) return false;
    if (nn.includes(l) || l.includes(nn)) return true;
    const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3);
    const lw = words(label || ''), nw = words(n);
    return lw.some(w => nn.includes(w)) || nw.some(w => l.includes(w));
  });
}

const cand = (r: Row): Cand => ({ mk: r.mk, txId: r.id, label: r.label || '', date: r.date, amount: r.amount });

export function matchCleared(lines: Line[], rows: Row[]): Result[] {
  const live = rows.filter(r => !r._deleted);
  const used = new Set<string>();
  const key = (r: Row) => r.mk + '|' + r.id;
  const out: Result[] = [];
  const gk = (L: Line) => L.date + '|' + cents(L.amount) + '|' + (L.income ? 'i' : 'o');
  const left: Record<string, number> = {}; for (const L of lines) left[gk(L)] = (left[gk(L)] || 0) + 1;
  for (const L of lines.slice().sort((a, b) => a.date.localeCompare(b.date))) {
    const from = addDays(L.date, -WIN_BACK), to = addDays(L.date, WIN_FWD);
    const inWinAny = (r: Row) => r.date >= from && r.date <= to && (L.income ? (r.type === 'income' || r.type === 'transfer') : (r.type || 'outgoing') === 'outgoing'); // v1.4.5: money into the card ("Payment received") matches income rows and the transfer from Bills
    const inWin = (r: Row) => inWinAny(r) && !used.has(key(r));
    const base = { date: L.date, amount: L.amount, name: L.name, income: L.income || undefined };
    // Match what needs clearing first. Only when an already-cleared payment of the same amount sits next to it (so the line could be either)
    // does the line go to review rather than guessing; and a line explained only by a cleared payment is skipped silently.
    const rem = left[gk(L)]--; // lines of this day and amount still to place, including this one
    const clr = live.filter(r => r.cleared !== false && inWin(r) && cents(r.amount) === cents(L.amount) && r.date >= addDays(L.date, -3) && r.date <= addDays(L.date, 1) && (r.date === L.date || nameFits(L.names, r.label)));
    const same = live.filter(r => r.cleared === false && inWin(r) && cents(r.amount) === cents(L.amount));
    const earliest = (xs: Row[]) => xs.slice().sort((a, b) => a.date.localeCompare(b.date))[0];
    if (same.length === 0 && clr.length) { used.add(key(clr[0])); out.push({ ...base, result: 'already', reason: 'already cleared' }); continue; }
    if (same.length && clr.length) {
      if (clr.length >= rem && clr.filter(r => r.clearedBy === 'bank').length >= rem) { used.add(key(clr[0])); out.push({ ...base, result: 'already', reason: 'already cleared from an earlier list' }); continue; }
      if (clr.length >= rem) { out.push({ ...base, result: 'review', reason: 'a payment of this amount is already cleared and another is still waiting, so this could be either', pick: null, candidates: same.slice(0, 4).map(cand) }); continue; }
      used.add(key(clr[0])); out.push({ ...base, result: 'already', reason: 'already cleared' }); continue; // the later lines of this group take the waiting ones
    }
    if (same.length === 1) { used.add(key(same[0])); out.push({ ...base, result: 'exact', reason: 'amount and date match', pick: cand(same[0]) }); continue; }
    if (same.length > 1) {
      const named = same.filter(r => nameFits(L.names, r.label));
      let p: Row | null = null, why = '';
      if (named.length === 1) { p = named[0]; why = 'amount matches and the name fits'; }
      else if (new Set((named.length ? named : same).map(r => norm(r.label || ''))).size === 1) { p = earliest(named.length ? named : same); why = 'oldest of the same payment'; }
      if (p) { used.add(key(p)); out.push({ ...base, result: 'exact', reason: why, pick: cand(p) }); continue; }
      out.push({ ...base, result: 'review', reason: 'more than one payment has this amount', pick: null, candidates: same.slice(0, 4).map(cand) }); continue;
    }
    // Nothing uncleared fits. If the same payment is already cleared (an earlier list, or an overlapping photo), there is nothing to do.
    const done = live.filter(r => r.cleared !== false && inWin(r) && cents(r.amount) === cents(L.amount));
    if (done.length) { used.add(key(done[0])); out.push({ ...base, result: 'already', reason: 'already cleared' }); continue; }
    // The same line twice in one list (overlapping photos) after its payment was just matched: nothing more to do.
    if (live.some(r => used.has(key(r)) && inWinAny(r) && cents(r.amount) === cents(L.amount))) { out.push({ ...base, result: 'already', reason: 'repeated line' }); continue; }
    const near = live.filter(r => r.cleared === false && inWin(r) && nameFits(L.names, r.label));
    out.push({ ...base, result: 'review', reason: near.length ? 'name fits but the amount is different' : 'no uncleared payment with this amount', pick: null, candidates: near.slice(0, 4).map(cand) });
  }
  return out;
}

export async function clearId(text: string, _now?: Date): Promise<string> {
  // v1.4.4: no time window. The id comes from what needs doing, so the same unresolved items sent again never make a second review entry.
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(['sc', text].join('|'))));
  return 'sc' + Array.from(h).slice(0, 7).map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
}

export function buildClearRecord(id: string, results: Result[], now: Date) {
  const iso = now.toISOString();
  const lines = results.filter(r => r.result !== 'already');
  return { record_key: `spendclear_${id}`, data: { id, status: 'pending', lines, created_at: iso, updated_at: iso, _ts: now.getTime() } };
}
