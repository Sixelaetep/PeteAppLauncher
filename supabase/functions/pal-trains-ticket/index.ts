// pal-trains-ticket (v1.2, TRAINS-10): saves a train ticket screenshot sent by an iOS Shortcut for the Trains app (POST), and lets the offline Tickets page read them (GET ?list=1 and GET ?id=<ticket id>, same key header, CORS for the site only).
// Secrets: uses the same CURVE_INGEST_KEY and CURVE_USER_ID as the Curve function, or TRAINS_TICKET_KEY / TRAINS_TICKET_USER_ID if set.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. Deployed with verify_jwt off (the key header is the lock).
// POST the image bytes as the body. Headers: x-curve-key, x-ticket-dir (Outward or Return), x-ticket-date (travel date), Content-Type image/jpeg or image/png.
import { parseDir, parseDate, sniff, isExpired, ticketId, londonDay } from './logic.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const KEYS = [Deno.env.get('TRAINS_TICKET_KEY'), Deno.env.get('CURVE_INGEST_KEY')].filter(Boolean) as string[];
const USER = Deno.env.get('TRAINS_TICKET_USER_ID') || Deno.env.get('CURVE_USER_ID') || '';
const BUCKET = 'trains-tickets', T = 'pal_trains', MAX = 8 * 1024 * 1024;
const H = { apikey: SRK, Authorization: `Bearer ${SRK}` };

const CORS = { 'Access-Control-Allow-Origin': 'https://sixelaetep.github.io', 'Access-Control-Allow-Headers': 'x-curve-key, content-type, x-ticket-dir, x-ticket-date', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Vary': 'Origin' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...CORS } });
function safeEq(a: string, b: string) { if (!a || !b || a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
async function rest(path: string, init?: RequestInit) {
  const res = await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { ...H, 'Content-Type': 'application/json', ...(init?.headers || {}) } });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  const t = await res.text(); return t ? JSON.parse(t) : null;   // an upsert answers 201 with an empty body
}
/** remove tickets whose travel date has passed (file and row) */
async function sweep(today: string) {
  const rows = await rest(`${T}?user_id=eq.${USER}&record_key=like.ticket_*&select=id,data`) as { id: string; data: Record<string, unknown> }[];
  const old = rows.filter((r) => r.data && !r.data._deleted && isExpired(String(r.data.travelDate || ''), today));
  if (!old.length) return 0;
  const paths = old.map((r) => String(r.data.path || '')).filter(Boolean);
  if (paths.length) await fetch(`${URL_}/storage/v1/object/${BUCKET}`, { method: 'DELETE', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: paths }) });
  for (const r of old) await rest(`${T}?id=eq.${r.id}`, { method: 'PATCH', body: JSON.stringify({ data: { ...r.data, _deleted: true, updated_at: new Date().toISOString() } }) });
  return old.length;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST' && req.method !== 'GET') return json({ status: 'error', error: 'POST or GET only' }, 405);
  const k = req.headers.get('x-curve-key') || '';
  if (!USER || !KEYS.some((x) => safeEq(k, x))) return json({ status: 'error', error: 'unauthorised' }, 401);
  const now = new Date(), today = londonDay(now);
  if (req.method === 'GET') {   // the offline Tickets page: list what is still valid, or fetch one image
    try {
      const q = new URL(req.url).searchParams, id = q.get('id');
      if (id) {
        if (!/^[A-Za-z0-9_-]+$/.test(id)) return json({ status: 'error', error: 'bad id' }, 400);
        const r = await rest(`${T}?user_id=eq.${USER}&record_key=eq.ticket_${id}&select=data`) as { data: Record<string, unknown> }[];
        const d = r[0]?.data; if (!d || d._deleted || isExpired(String(d.travelDate || ''), today)) return json({ status: 'error', error: 'not found' }, 404);
        const f = await fetch(`${URL_}/storage/v1/object/${BUCKET}/${d.path}`, { headers: H });
        if (!f.ok) return json({ status: 'error', error: 'file missing' }, 404);
        return new Response(f.body, { status: 200, headers: { 'Content-Type': String(d.type || 'image/jpeg'), 'Cache-Control': 'private, no-store', ...CORS } });
      }
      const rows = await rest(`${T}?user_id=eq.${USER}&record_key=like.ticket_*&select=data`) as { data: Record<string, unknown> }[];
      const list = rows.map((r) => r.data).filter((d) => d && !d._deleted && !isExpired(String(d.travelDate || ''), today)).map((d) => ({ id: d.id, dir: d.dir, travelDate: d.travelDate, created: d.created }));
      return json({ status: 'ok', today, tickets: list });
    } catch (e) { console.error('ticket read failed', String(e)); return json({ status: 'error', error: 'read failed' }, 500); }
  }
  const dir = parseDir(req.headers.get('x-ticket-dir'));
  if (!dir) return json({ status: 'error', error: 'x-ticket-dir must be Outward or Return' }, 400);
  const date = parseDate(req.headers.get('x-ticket-date')) || today;
  if (isExpired(date, today)) return json({ status: 'error', error: 'that travel date has already passed' }, 400);
  let bytes: Uint8Array;
  try { bytes = new Uint8Array(await req.arrayBuffer()); } catch { return json({ status: 'error', error: 'no body' }, 400); }
  if (!bytes.length || bytes.length > MAX) return json({ status: 'error', error: 'image missing or over 8 MB' }, 400);
  const kind = sniff(bytes);
  if (!kind) return json({ status: 'error', error: 'not a JPEG, PNG or WebP image (in the Shortcut, Convert Image to JPEG first)' }, 415);
  try {
    const id = ticketId(dir, date, now.getTime()), path = `${USER}/${id}.${kind.ext}`;
    const up = await fetch(`${URL_}/storage/v1/object/${BUCKET}/${path}`, { method: 'POST', headers: { ...H, 'Content-Type': kind.type, 'x-upsert': 'true' }, body: bytes });
    if (!up.ok) { console.error('ticket upload failed', up.status, await up.text()); return json({ status: 'error', error: 'upload failed' }, 500); }
    const iso = now.toISOString();
    await rest(`${T}?on_conflict=user_id,record_key`, { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ user_id: USER, record_key: 'ticket_' + id, data: { id, dir, travelDate: date, path, type: kind.type, size: bytes.length, created: iso, updated_at: iso } }) });
    let removed = 0; try { removed = await sweep(today); } catch (e) { console.error('ticket sweep failed', String(e)); }
    return json({ status: 'saved', id, dir: dir === 'out' ? 'Outward' : 'Return', travelDate: date, bytes: bytes.length, expiredRemoved: removed });
  } catch (e) {
    console.error('ticket save failed', String(e));
    return json({ status: 'error', error: 'save failed' }, 500);
  }
});
