// pal-gigs-ingest: adds a ticketed Apple Calendar event to Gigs as a booking.
// Called by an iOS Shortcut (daily, new events with 🎟 in the title). Secrets: GIGS_INGEST_KEY, and GIGS_USER_ID (else CURVE_USER_ID).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. See supabase/CHANGELOG.md.
import { parseEvent, bookingId, londonToday, sameGig } from './logic.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const KEY = Deno.env.get('GIGS_INGEST_KEY') || '';
const USER = Deno.env.get('GIGS_USER_ID') || Deno.env.get('CURVE_USER_ID') || '';
const T = 'pal_music';
const H = { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' };

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
function safeEq(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ status: 'error', error: 'POST only' }, 405);
  if (!KEY || !USER || !safeEq(req.headers.get('x-gigs-key') || '', KEY)) return json({ status: 'error', error: 'unauthorised' }, 401);
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return json({ status: 'error', error: 'bad json' }, 400); }
  // One event per call, or {events:[...]} for several.
  const list = (Array.isArray(b.events) ? b.events : [b]).slice(0, 50) as Record<string, unknown>[];
  const today = londonToday(), results: Record<string, unknown>[] = [];
  for (const ev of list) {
    const p = parseEvent(ev || {});
    if (p.status !== 'ok') { results.push({ status: p.status, reason: p.reason }); continue; }
    const bk = p.booking!;
    if (bk.date < today) { results.push({ status: 'ignored', reason: 'in the past', name: bk.name, date: bk.date }); continue; }
    try {
      // Already in Gigs (imported from PeteCal, added by hand, deleted by Pete, or sent before)? Same day and act: leave it alone.
      const ex = await fetch(`${URL_}/rest/v1/${T}?user_id=eq.${USER}&record_key=like.mygig_*&data->>date=eq.${bk.date}&select=data&limit=200`, { headers: H });
      if (!ex.ok) throw new Error(`${ex.status} ${await ex.text()}`);
      if ((await ex.json() as { data: { name?: string; date?: string } }[]).some((r) => sameGig(bk, r.data || {}))) { results.push({ status: 'duplicate', name: bk.name, date: bk.date }); continue; }
      const id = await bookingId(bk.name, bk.date);
      const data = { ...bk, id, updatedAt: new Date().toISOString() };
      // Insert only if new: a repeat, a booking Pete has edited in Gigs, or one he deleted (the row stays, marked deleted) is never overwritten.
      const res = await fetch(`${URL_}/rest/v1/${T}?on_conflict=user_id,record_key`, {
        method: 'POST', headers: { ...H, Prefer: 'resolution=ignore-duplicates,return=representation' },
        body: JSON.stringify({ user_id: USER, record_key: 'mygig_' + id, data }),
      });
      if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
      const out = await res.json() as unknown[];
      results.push({ status: out.length ? 'added' : 'duplicate', name: bk.name, date: bk.date, time: bk.time, kind: bk.gigType, venue: bk.venue, price: bk.ticketPrice || undefined });
    } catch (e) {
      console.error('gigs ingest failed', String(e));
      return json({ status: 'error', error: 'write failed' }, 500);
    }
  }
  return json(list.length === 1 && !Array.isArray(b.events) ? results[0] : { status: 'ok', results });
});
