// pal-health-ingest (v1.0): receives the daily Apple Health Shortcut, keeps the last 30 raw bodies in health_raw while the format settles,
// and saves one private row per day in health_daily (sleep figures per night, steps, weight, resting-ish heart average). Re-sending a day overwrites its figures.
// Secrets: HEALTH_INGEST_KEY (header x-health-key), CURVE_USER_ID (owner; HEALTH_USER_ID wins if set). SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
// Private data: never log values.
import { sleepNights, dayFigures, lines } from './logic.ts';
const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const KEY = Deno.env.get('HEALTH_INGEST_KEY') || '';
const USER = Deno.env.get('HEALTH_USER_ID') || Deno.env.get('CURVE_USER_ID') || '';
const H = { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
function safeEq(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
async function rest(path: string, init?: RequestInit) {
  const res = await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init?.headers || {}) } });
  if (!res.ok) throw new Error(`${res.status}`);
  const t = await res.text();
  return t ? JSON.parse(t) : null; // an insert with return=minimal answers with an empty body
}
async function merge(day: string, patch: Record<string, unknown>) {
  const cur = await rest(`health_daily?user_id=eq.${USER}&day=eq.${day}&select=data`) as { data: Record<string, unknown> }[];
  const data = { ...(cur[0]?.data || {}), ...patch, src: 'shortcut', at: new Date().toISOString() };
  await rest('health_daily?on_conflict=user_id,day', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ user_id: USER, day, data, updated_at: new Date().toISOString() }) });
}
Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ status: 'error', error: 'POST only' }, 405);
  if (!KEY || !USER || !safeEq(req.headers.get('x-health-key') || '', KEY)) return json({ status: 'error', error: 'unauthorised' }, 401);
  let text = ''; let body: Record<string, unknown>;
  try { text = await req.text(); body = JSON.parse(text); } catch { body = { _notJson: text.slice(0, 20000) }; }
  try {
    await rest('health_raw', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ user_id: USER, body }) });
    const old = await rest(`health_raw?user_id=eq.${USER}&select=id&order=id.desc&offset=30&limit=100`) as { id: number }[];
    if (old.length) await rest(`health_raw?id=in.(${old.map(o => o.id).join(',')})`, { method: 'DELETE' });
  } catch (_e) { /* the raw copy is only a checking aid */ }
  try {
    const out: Record<string, unknown> = { status: 'ok', nights: 0, days: 0 };
    const st = lines(body.sleep_start);
    if (st.length) {
      const r = sleepNights(st, lines(body.sleep_end), lines(body.sleep_stage));
      if (!r.ok) return json({ status: 'error', error: r.error }, 400);
      for (const [day, n] of Object.entries(r.nights)) { await merge(day, { sleep: n }); out.nights = (out.nights as number) + 1; }
    }
    const { day, fig } = dayFigures(body);
    if (day && Object.keys(fig).length) { await merge(day, fig); out.days = 1; }
    return json(out);
  } catch (_e) { return json({ status: 'error', error: 'save failed' }, 500); }
});
