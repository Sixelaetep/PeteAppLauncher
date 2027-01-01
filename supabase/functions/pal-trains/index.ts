// pal-trains (TRAINS-1, 1 Jan 2027): live departures for the Trains app.
// The app sends { from: "HYN", to: "GCL", rows: 8 }; this function asks the Rail Delivery Group Live Departure Board (raildata.org.uk,
// free for individuals) for the next trains from `from` that call at `to`, with the arrival time at `to`, and returns a small list.
// The key lives only in the Supabase secret RAIL_DATA_KEY (never in the repo or the browser). Optional secret RAIL_DATA_BASE overrides the API address
// if the provider moves it. Without the key it answers { error: "not_configured" } and the app shows marked TEST DATA instead.
// Called with the signed-in user's Supabase token (verify_jwt ON). The window starts 30 minutes in the past so trains that have just left can still be pinned and tracked. Answers are kept for 20 seconds so several devices share one upstream call.
import { normalise, cleanCrs } from './logic.ts';
const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const KEY = Deno.env.get('RAIL_DATA_KEY') || '';
const BASE = (Deno.env.get('RAIL_DATA_BASE') || 'https://api1.raildata.org.uk/1010-live-departure-board-dep1_2/LDBWS/api/20220120').replace(/\/$/, '');
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const cache = new Map<string, { at: number; body: unknown }>();

async function userOf(req: Request): Promise<string | null> {
  const auth = req.headers.get('authorization') || '';
  if (!auth.toLowerCase().startsWith('bearer ')) return null;
  const r = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: SRK, Authorization: auth } });
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  return u && typeof u.id === 'string' ? u.id : null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!(await userOf(req))) return json({ error: 'unauthorised' }, 401);
  if (!KEY) return json({ error: 'not_configured' }, 503);
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* handled below */ }
  const from = cleanCrs(b.from), to = cleanCrs(b.to), rows = Math.min(10, Math.max(1, Math.round(Number(b.rows) || 8)));
  if (!from || !to) return json({ error: 'bad_station' }, 400);
  const ck = `${from}>${to}>${rows}`, hit = cache.get(ck);
  if (hit && Date.now() - hit.at < 20000) return json(hit.body);
  const u = new URL(`${BASE}/GetDepBoardWithDetails/${from}`);
  u.search = new URLSearchParams({ numRows: String(rows), filterCrs: to, filterType: 'to', timeOffset: '-30', timeWindow: '150' }).toString();
  let r: Response;
  try { r = await fetch(u, { headers: { 'x-apikey': KEY, Accept: 'application/json' } }); } catch { return json({ error: 'upstream_unreachable' }, 502); }
  if (!r.ok) { console.log('pal-trains upstream status', r.status); return json({ error: 'upstream', status: r.status }, 502); }
  const j = await r.json().catch(() => null);
  if (!j) return json({ error: 'upstream_bad_json' }, 502);
  const body = { source: 'live', generated: String(j.generatedAt || new Date().toISOString()), from, to, services: normalise(j, to) };
  cache.set(ck, { at: Date.now(), body });
  return json(body);
});
