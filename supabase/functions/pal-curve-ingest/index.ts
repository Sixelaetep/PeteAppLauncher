// pal-curve-ingest: adds a Curve card payment to On Budget.
// Called by an iOS Shortcut (Curve notification trigger). Secrets: CURVE_INGEST_KEY, CURVE_USER_ID.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. See supabase/CHANGELOG.md.
import { parseNotification, matchLabel, cycleKeyForDate, londonDate, dedupeId, buildRecord } from './logic.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const KEY = Deno.env.get('CURVE_INGEST_KEY') || '';
const USER = Deno.env.get('CURVE_USER_ID') || '';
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
    const m = matchLabel(p.merchant!, labelsRaw.map(r => r.data).filter(d => d && !d._deleted));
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
