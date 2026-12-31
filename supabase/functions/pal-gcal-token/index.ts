// pal-gcal-token (PETECAL-27): keeps Google Calendar connected without a tap.
// The browser can only get a one-hour Google token. This function holds Google's long-lived refresh token
// (table pal_google_auth, service role only, never sent to the browser) and hands the app a fresh one-hour token on request.
// Called with the signed-in user's Supabase token (verify_jwt ON). Secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. See supabase/CHANGELOG.md.
const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const CID = Deno.env.get('GOOGLE_CLIENT_ID') || '417857203939-6novvttk4q4bp72e2nk6j21d4f5jbsoi.apps.googleusercontent.com';
const CSECRET = Deno.env.get('GOOGLE_CLIENT_SECRET') || '';
const TABLE = 'pal_google_auth';
const H = { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' };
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
async function getRow(uid: string): Promise<{ refresh_token: string } | null> {
  const r = await fetch(`${URL_}/rest/v1/${TABLE}?user_id=eq.${uid}&select=refresh_token`, { headers: H });
  if (!r.ok) return null;
  const a = await r.json().catch(() => []);
  return Array.isArray(a) && a[0] ? a[0] : null;
}
async function putRow(uid: string, refresh: string, scope: string) {
  await fetch(`${URL_}/rest/v1/${TABLE}?on_conflict=user_id`, {
    method: 'POST', headers: { ...H, Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ user_id: uid, refresh_token: refresh, scope, updated_at: new Date().toISOString() }),
  });
}
async function delRow(uid: string) { await fetch(`${URL_}/rest/v1/${TABLE}?user_id=eq.${uid}`, { method: 'DELETE', headers: H }); }
async function google(params: Record<string, string>) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CID, client_secret: CSECRET, ...params }),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, string | number> };
}
const out = (b: Record<string, string | number>) => json({ access_token: b.access_token, expires_in: Number(b.expires_in) || 3600 });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!CSECRET) return json({ error: 'not_configured' }, 500);
  const uid = await userOf(req);
  if (!uid) return json({ error: 'unauthorised' }, 401);
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* empty body is fine for token/status */ }
  const action = String(b.action || 'token');

  if (action === 'exchange') {
    const code = String(b.code || '');
    if (!code) return json({ error: 'no_code' }, 400);
    const g = await google({ code, grant_type: 'authorization_code', redirect_uri: 'postmessage' });
    if (g.status !== 200 || !g.body.access_token) return json({ error: 'google_refused', detail: String(g.body.error || g.status) }, 400);
    const refresh = String(g.body.refresh_token || '');
    if (!refresh) {
      if (await getRow(uid)) return out(g.body);   // a login is already stored (second device): keep it, just use this token
      // Google only issues a refresh token on a fresh consent. Revoke this grant so the next tap shows the consent screen once.
      await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: String(g.body.access_token) }) });
      return json({ error: 'no_refresh_token', retry: true }, 409);
    }
    await putRow(uid, refresh, String(g.body.scope || ''));
    return out(g.body);
  }

  if (action === 'token') {
    const row = await getRow(uid);
    if (!row) return json({ error: 'reauth' }, 401);
    const g = await google({ refresh_token: row.refresh_token, grant_type: 'refresh_token' });
    if (g.status === 200 && g.body.access_token) return out(g.body);
    if (g.body.error === 'invalid_grant') { await delRow(uid); return json({ error: 'reauth' }, 401); }   // revoked or expired at Google: needs one tap
    return json({ error: 'google_unavailable', detail: String(g.body.error || g.status) }, 502);        // temporary: keep the stored login
  }

  if (action === 'disconnect') {
    const row = await getRow(uid);
    if (row) { await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: row.refresh_token }) }); await delRow(uid); }
    return json({ ok: true });
  }

  if (action === 'status') return json({ linked: !!(await getRow(uid)) });
  return json({ error: 'unknown_action' }, 400);
});
