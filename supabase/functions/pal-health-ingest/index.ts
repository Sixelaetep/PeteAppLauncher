// pal-health-ingest (v0.2, capture stage): receives the daily Apple Health Shortcut and keeps the raw body in health_raw (last 30) so the format can be checked.
// Secrets: HEALTH_INGEST_KEY (header x-health-key), CURVE_USER_ID (owner). SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
// Private data: never log values; the body is stored only in health_raw.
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
Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ status: 'error', error: 'POST only' }, 405);
  if (!KEY || !USER || !safeEq(req.headers.get('x-health-key') || '', KEY)) return json({ status: 'error', error: 'unauthorised' }, 401);
  let text = ''; let body: unknown;
  try { text = await req.text(); body = JSON.parse(text); } catch { body = { _notJson: text.slice(0, 20000) }; }
  try {
    await rest('health_raw', { method: 'POST', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ user_id: USER, body }) });
    const old = await rest(`health_raw?user_id=eq.${USER}&select=id&order=id.desc&offset=30&limit=100`) as { id: number }[];
    if (old.length) await rest(`health_raw?id=in.(${old.map(o => o.id).join(',')})`, { method: 'DELETE' });
    return json({ status: 'stored', bytes: text.length });
  } catch (_e) { return json({ status: 'error', error: 'save failed' }, 500); }
});
