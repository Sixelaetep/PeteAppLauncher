// pal-youtube-search (MAN-4, 31 Dec 2026): video suggestions for a tune in the Mandolin app.
// The app sends { q: "The Kesh mandolin" }; this function searches YouTube (Data API v3, search.list, embeddable videos only)
// with a key that lives only in the Supabase secret YOUTUBE_API_KEY (never in the repo or the browser) and returns up to 6 results.
// Called with the signed-in user's Supabase token (verify_jwt ON). Google allows about 100 searches a day on the free quota.
const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const KEY = Deno.env.get('YOUTUBE_API_KEY') || '';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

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
  if (!KEY) return json({ error: 'not_configured' }, 500);
  if (!(await userOf(req))) return json({ error: 'unauthorised' }, 401);
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* handled below */ }
  const q = String(b.q || '').trim().slice(0, 120);
  if (!q) return json({ error: 'no_query' }, 400);
  const u = new URL('https://www.googleapis.com/youtube/v3/search');
  u.search = new URLSearchParams({ part: 'snippet', type: 'video', maxResults: '6', videoEmbeddable: 'true', safeSearch: 'moderate', q, key: KEY }).toString();
  const r = await fetch(u);
  const j = await r.json().catch(() => ({})) as { items?: Array<{ id?: { videoId?: string }, snippet?: { title?: string, channelTitle?: string, thumbnails?: { medium?: { url?: string } } } }>, error?: { errors?: Array<{ reason?: string }>, message?: string } };
  if (!r.ok) {
    const reason = j.error?.errors?.[0]?.reason || String(r.status);
    return json({ error: reason === 'quotaExceeded' ? 'quota' : 'youtube_refused', detail: reason }, reason === 'quotaExceeded' ? 429 : 502);
  }
  const items = (j.items || []).filter((i) => i.id?.videoId).map((i) => ({ id: i.id!.videoId, title: i.snippet?.title || '', channel: i.snippet?.channelTitle || '', thumb: i.snippet?.thumbnails?.medium?.url || '' }));
  return json({ items });
});
