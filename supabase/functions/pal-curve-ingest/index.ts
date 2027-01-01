// pal-curve-ingest (v1.6): adds a Curve card payment to On Budget, reconciles Nationwide bills alerts (payments out and money in), and matches cleared-payment lists.
// Called by an iOS Shortcut (Curve notification trigger). Secrets: CURVE_INGEST_KEY, CURVE_USER_ID.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. See supabase/CHANGELOG.md.
import { parseNotification, matchLabel, historyCategory, cycleKeyForDate, londonDate, dedupeId, buildRecord } from './logic.ts';
import { isClearedText, parseClearedList, matchCleared, clearId, buildClearRecord, addDays as addDaysC } from './clearlist.ts';
import { isNationwideText, parseNationwide, dueCandidates, matchPayment, matchId, buildMatchRecord, buildOtherRecord, ignoreKey, isKnownPayer, addDays, WINDOW_BACK } from './nwide.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const KEY = Deno.env.get('CURVE_INGEST_KEY') || '';
const USER = Deno.env.get('CURVE_USER_ID') || '';
const NWIDE_ACCOUNT = Deno.env.get('NWIDE_BILLS_ACCOUNT') || '9500'; // last four digits of the bills account
const T = 'on_budget_entries';
const H = { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' };

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
function safeEq(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
async function rest(path: string, init?: RequestInit) {
  const res = await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init?.headers || {}) } });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.status === 204 ? null : await res.json();
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ status: 'error', error: 'POST only' }, 405);
  if (!KEY || !USER || !safeEq(req.headers.get('x-curve-key') || '', KEY)) return json({ status: 'error', error: 'unauthorised' }, 401);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ status: 'error', error: 'bad json' }, 400); }

  // The Shortcut may send the notification as plain text or as a nested object: flatten every text value.
  const flat = (v: unknown): string => v == null ? '' : typeof v === 'string' ? v : typeof v === 'object' ? Object.values(v as object).map(flat).filter(Boolean).join('\n') : String(v);
  // Nationwide alert ("... on your account ending 9500"): reconcile only, never adds a transaction.
  const all = [flat(b.title), flat(b.subtitle), flat(b.body)].join('\n');
  // v1.4: a list of cleared card payments read from bank screenshots ("Cleared Spending Transactions" on the first line, or source "cleared").
  const everything = flat(b); // whatever key the Shortcut put the text under
  if (b.source === 'cleared' || isClearedText(everything)) return await clearedList(flat(b.body) || flat(b.text) || everything);
  if (b.source === 'nationwide' || isNationwideText(all)) return await nationwide(flat(b.title), flat(b.subtitle), flat(b.body));
  const p = parseNotification(flat(b.title), flat(b.subtitle), flat(b.body));
  if (p.status === 'declined') return json({ status: 'declined' });
  if (p.status !== 'ok') {
    console.error('curve ingest: unrecognised notification text:', JSON.stringify((p.text || '').slice(0, 300)), 'raw keys:', Object.keys(b).join(','));
    return json({ status: 'unrecognised' }, 400);
  }
  if (!p.card) return json({ status: 'ignored', reason: 'card not in rules' });
  if (!p.amount || p.amount <= 0) return json({ status: 'ignored', reason: 'zero amount' });

  try {
    const now = new Date();
    const date = londonDate(now);
    const id = await dedupeId(date, p.amount, p.merchant!, now);
    const labelsRaw = await rest(`${T}?user_id=eq.${USER}&record_key=like.ftlabel_*&select=data`) as { data: { name: string; category: string; _deleted?: boolean } }[];
    let m: { label: string; category: string } = matchLabel(p.merchant!, labelsRaw.map(r => r.data).filter(d => d && !d._deleted));
    // v1.3: no usual category saved for this shop: fall back on how earlier spending with the same label was categorised.
    if (p.card.target === 'spending' && (m as { from?: string }).from === 'none') {
      try {
        const hist = await rest(`${T}?user_id=eq.${USER}&record_key=like.tx_*&order=updated_at.desc&limit=1500&select=data`) as { data: { label?: string; category?: string; type?: string; _deleted?: boolean } }[];
        const h = historyCategory(p.merchant!, hist.map(r => r.data).filter(Boolean));
        if (h) m = h;
      } catch (e) { console.error('curve ingest: history lookup failed', String(e)); }
    }
    let monthKey = '';
    if (p.card.target === 'spending') {
      const s = await rest(`${T}?user_id=eq.${USER}&record_key=eq.__settings__&select=data`) as { data: { payinDay?: number; payinOverrides?: Record<string, string> } }[];
      monthKey = cycleKeyForDate(date, s[0]?.data?.payinDay || 28, s[0]?.data?.payinOverrides);
    }
    const rec = buildRecord(p.card.target, { id, date, amount: p.amount, refund: !!p.refund, label: m.label, category: m.category, monthKey }, now);
    // Insert only if new: a repeat of the same payment, or a row Pete has since edited or deleted, is never overwritten.
    const out = await rest(`${T}?on_conflict=user_id,record_key`, {
      method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: JSON.stringify({ user_id: USER, record_key: rec.record_key, data: rec.data }),
    }) as unknown[];
    return json({ status: out.length ? 'added' : 'duplicate', target: p.card.target, amount: p.amount, label: m.label, category: p.card.target === 'spending' ? m.category : undefined });
  } catch (e) {
    console.error('curve ingest failed', String(e));
    return json({ status: 'error', error: 'write failed' }, 500);
  }
});

// Match a Nationwide payment alert to the bills still due and save it for On Budget (billsmatch_*).
async function nationwide(title: string, subtitle: string, body: string) {
  const n = parseNationwide(title, subtitle, body, NWIDE_ACCOUNT);
  if (n.status === 'unrecognised') { console.error('nationwide ingest: empty alert'); return json({ status: 'unrecognised' }, 400); }
  if (n.status === 'ignored') return json({ status: 'ignored', reason: n.reason });
  try {
    const now = new Date(), date = londonDate(now), since = addDays(date, -(WINDOW_BACK + 60));
    const q = (prefix: string, extra = '') => rest(`${T}?user_id=eq.${USER}&record_key=like.${prefix}*${extra}&select=data&limit=5000`).then((r) => (r as { data: any }[]).map((x) => x.data).filter(Boolean));
    // Rules Pete has taught in the review box ("ignore alerts like this") are skipped before anything is saved.
    const ignores = await q('billsignore_');
    const ik = ignoreKey(n.status === 'ok' ? { payee: n.payee } : { text: n.text });
    if (ignores.some((r: any) => !r._deleted && r.key === ik)) return json({ status: 'ignored', reason: 'taught to ignore' });
    let rec, info: Record<string, unknown>;
    if (n.status === 'other') {
      const id = await matchId(date, 0, n.text || '', now);
      rec = buildOtherRecord(id, date, n, now);
      info = { status: 'review', kind: 'other' };
    } else {
      const [recurring, txs, overrides, aliases, knownPayers] = await Promise.all([
        q('billsrecur_'),
        q('billstx_', `&or=(data->>date.gte.${since},data->>schedDate.gte.${since},data->>cleared.eq.false)`),
        q('billsoverride_'),
        q('billsalias_'),
        n.dir === 'in' ? q('billsin_') : Promise.resolve([]),
      ]);
      const m = matchPayment(n.amount!, n.payee!, dueCandidates(date, recurring, txs, overrides, n.dir || 'out'), aliases);
      const id = await matchId(date, n.amount!, n.payee!, now, n.dir || 'out');
      rec = buildMatchRecord(id, date, { amount: n.amount!, payee: n.payee!, account: n.account, dir: n.dir }, m, now);
      // v1.6: money in from a payer already added before, with no expected income that fits at all, is added as income by the app on its next sync.
      const auto = n.dir === 'in' && m.confidence === 'review' && !m.pick && isKnownPayer(n.payee!, knownPayers);
      if (auto) { rec.data.addAs = 'income'; rec.data.confidence = 'exact'; rec.data.reason = 'known payer, added as income'; }
      info = { status: 'matched', dir: n.dir || 'out', confidence: m.confidence, reason: auto ? 'known payer, added as income' : m.reason, bill: m.pick?.name, amount: n.amount, addAs: auto ? 'income' : undefined };
    }
    // Insert only if new: a repeat alert, or a match On Budget has already handled, is never overwritten.
    const out = await rest(`${T}?on_conflict=user_id,record_key`, {
      method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: JSON.stringify({ user_id: USER, record_key: rec.record_key, data: rec.data }),
    }) as unknown[];
    return json(out.length ? info : { status: 'duplicate' });
  } catch (e) {
    console.error('nationwide ingest failed', String(e));
    return json({ status: 'error', error: 'write failed' }, 500);
  }
}

// v1.4: match a list of cleared payments to uncleared Spending rows and save the result as spendclear_<id> (never edits a row itself).
async function clearedList(text: string) {
  try {
    const now = new Date(), today = londonDate(now);
    const { lines, skippedPending, unread } = parseClearedList(text, today);
    console.log('cleared list: read', lines.length, 'lines, unread', unread.length, JSON.stringify(text.slice(0, 1200)));
    if (!lines.length) { console.error('cleared list: no lines read from', JSON.stringify(text.slice(0, 300))); return json({ status: 'unrecognised', skippedPending }, 400); }
    const from = addDaysC(today, -75);
    const raw = await rest(`${T}?user_id=eq.${USER}&record_key=like.tx_*&order=updated_at.desc&limit=1500&select=data`) as { data: { id: string; monthKey?: string; date: string; label?: string; amount: number; type?: string; cleared?: boolean; clearedBy?: string; category?: string | null; _deleted?: boolean } }[];
    const rows = raw.map(r => r.data).filter(d => d && d.id && d.monthKey && d.date >= from).map(d => ({ ...d, mk: d.monthKey! }));
    const results = matchCleared(lines, rows);
    const count = (k: string) => results.filter(r => r.result === k).length;
    // v1.4.3: the record id comes from what needs doing (not the screenshot text), so a second run that finds something new is never swallowed by an earlier record.
    const todo = results.filter(r => r.result !== 'already').map(r => [r.date, r.amount, r.result, r.pick?.txId || '', (r.candidates || []).map(c => c.txId).join(',')]);
    const rec = buildClearRecord(await clearId(JSON.stringify(todo), now), results, now);
    let saved = false;
    if (rec.data.lines.length) {
      const out = await rest(`${T}?on_conflict=user_id,record_key`, { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
        body: JSON.stringify({ user_id: USER, record_key: rec.record_key, data: rec.data }) }) as unknown[];
      saved = out.length > 0;
    }
    return json({ status: 'ok', read: lines.length, toClear: count('exact'), toCheck: count('review'), alreadyCleared: count('already'), skippedPending, unread, saved, parsed: results.map(r => `${r.date.slice(5)} ${r.name} ${r.amount.toFixed(2)} ${r.result}`) });
  } catch (e) {
    console.error('cleared list failed', String(e));
    return json({ status: 'error', error: 'write failed' }, 500);
  }
}
