// pal-alerts (ALERTS-1, 2 Jan 2027): phone alerts by web push to the launcher on the iPhone Home Screen.
// Actions: run (every minute, from pg_cron; header x-alerts-key), vapid and test (signed-in user's token). verify_jwt is OFF because the scheduler has no user token;
// run checks the key held in pal_alerts_private, the other actions check the token themselves.
// Tables: pal_alerts (settings, sub_<id>, sent_<key>), pal_alerts_private (push keys, cron_key; server only). Push keys are made here on first use.
// v1.1 (2 Jan 2027): test can send the real Mandolin alert on request (kind 'mandolin'). Release 1 sends the Mandolin reminder only. Reads pal_mandolin (never writes it). See supabase/CHANGELOG.md.
import webpush from 'npm:web-push@3.6.7';
import { dueDaily, londonNow, mandolinNeeded, mandolinPayload, mergeSettings } from './logic.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const H = { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const SUBJECT = 'https://sixelaetep.github.io/PeteAppLauncher/';   // the push "subject": the site address, no personal detail

async function rest(path: string, init: RequestInit = {}) { return await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } }); }
async function rows(path: string): Promise<any[]> { const r = await rest(path); if (!r.ok) return []; const a = await r.json().catch(() => []); return Array.isArray(a) ? a : []; }
async function priv(key: string): Promise<string | null> { const a = await rows(`pal_alerts_private?key=eq.${key}&select=value`); return a[0] ? a[0].value : null; }
async function userOf(req: Request): Promise<string | null> {
  const auth = req.headers.get('authorization') || '';
  if (!auth.toLowerCase().startsWith('bearer ')) return null;
  const r = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: SRK, Authorization: auth } });
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  return u && typeof u.id === 'string' ? u.id : null;
}
async function vapid(): Promise<{ publicKey: string; privateKey: string }> {
  let pub = await priv('vapid_public'), pr = await priv('vapid_private');
  if (!pub || !pr) {
    const k = webpush.generateVAPIDKeys();
    await rest('pal_alerts_private?on_conflict=key', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' }, body: JSON.stringify([{ key: 'vapid_public', value: k.publicKey }, { key: 'vapid_private', value: k.privateKey }]) });
    pub = await priv('vapid_public'); pr = await priv('vapid_private');   // re-read: if two calls raced, both use the stored pair
  }
  return { publicKey: pub!, privateKey: pr! };
}
let ready = false;
async function init() { if (ready) return; const v = await vapid(); webpush.setVapidDetails(SUBJECT, v.publicKey, v.privateKey); ready = true; }

// Send to every device of one user. A device Apple reports gone (404/410) is removed. Returns how many devices accepted it.
async function sendTo(uid: string, payload: unknown): Promise<{ sent: number; subs: number }> {
  await init();
  const subs = await rows(`pal_alerts?user_id=eq.${uid}&record_key=like.sub_*&select=record_key,data`);
  let sent = 0;
  for (const s of subs) {
    const d = s.data || {};
    if (!d.endpoint || !d.keys) continue;
    try { await webpush.sendNotification({ endpoint: d.endpoint, keys: d.keys }, JSON.stringify(payload), { TTL: 3600, urgency: 'normal' }); sent++; }
    catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await rest(`pal_alerts?user_id=eq.${uid}&record_key=eq.${encodeURIComponent(s.record_key)}`, { method: 'DELETE' });
      else console.log('push failed', code, String((e as Error).message || e).slice(0, 120));
    }
  }
  return { sent, subs: subs.length };
}
// Claim an alert before sending so overlapping runs never send twice. true = this run owns it.
async function claim(uid: string, key: string): Promise<boolean> {
  const r = await rest('pal_alerts?on_conflict=user_id,record_key', { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify({ user_id: uid, record_key: key, data: { at: new Date().toISOString() } }) });
  if (!r.ok) return false;
  const a = await r.json().catch(() => []);
  return Array.isArray(a) && a.length > 0;
}
async function unclaim(uid: string, key: string) { await rest(`pal_alerts?user_id=eq.${uid}&record_key=eq.${encodeURIComponent(key)}`, { method: 'DELETE' }); }

async function run(dry: boolean, at: Date) {
  const subRows = await rows('pal_alerts?record_key=like.sub_*&select=user_id');
  const users = [...new Set(subRows.map((r) => r.user_id as string))];
  const plan: unknown[] = [];
  const now = londonNow(at);
  for (const uid of users) {
    const sr = await rows(`pal_alerts?user_id=eq.${uid}&record_key=eq.settings&select=data`);
    const s = mergeSettings(sr[0] && sr[0].data);
    // Mandolin practice
    if (s.mandolin.on && dueDaily(s.mandolin.time, now.min)) {
      const day = (await rows(`pal_mandolin?user_id=eq.${uid}&record_key=eq.day_${now.date}&select=data`))[0];
      const sess = (await rows(`pal_mandolin?user_id=eq.${uid}&record_key=like.sess_*&data-%3E%3Edate=eq.${now.date}&select=data`)).map((x) => x.data);
      if (mandolinNeeded(day && day.data, sess, now.date)) {
        const key = `sent_mandolin_${now.date}`, payload = mandolinPayload(s.details);
        if (dry) plan.push({ uid: uid.slice(0, 8), kind: 'mandolin', key, payload });
        else if (await claim(uid, key)) { const r = await sendTo(uid, payload); if (r.sent === 0) await unclaim(uid, key); plan.push({ uid: uid.slice(0, 8), kind: 'mandolin', key, ...r }); }
      }
    }
  }
  if (!dry) {   // tidy: sent markers older than 8 days
    const old = new Date(Date.now() - 8 * 86400000).toISOString();
    await rest(`pal_alerts?record_key=like.sent_*&updated_at=lt.${old}`, { method: 'DELETE' });
  }
  return { at: at.toISOString(), london: now, users: users.length, plan };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* empty body */ }
  const action = String(b.action || '');
  try {
    if (action === 'run') {
      const key = req.headers.get('x-alerts-key') || '', want = await priv('cron_key');
      if (!want || key !== want) return json({ error: 'unauthorised' }, 401);
      const at = b.now ? new Date(String(b.now)) : new Date();   // "now" is only for dry runs (testing)
      const dry = b.dry === true;
      if (!dry && b.now) return json({ error: 'now needs dry' }, 400);
      return json(await run(dry, at));
    }
    const uid = await userOf(req);
    if (!uid) return json({ error: 'unauthorised' }, 401);
    if (action === 'vapid') return json({ publicKey: (await vapid()).publicKey });
    if (action === 'test') {
      let payload: unknown = { title: 'Alerts are on', body: 'This is a test alert from Pete Apps.', tag: 'test', open: null };
      if (b.kind === 'mandolin') {   // v1.1: send the real Mandolin alert now, whatever today's state (to test the look and the tap)
        const sr = await rows(`pal_alerts?user_id=eq.${uid}&record_key=eq.settings&select=data`);
        payload = mandolinPayload(mergeSettings(sr[0] && sr[0].data).details);
      }
      return json(await sendTo(uid, payload));
    }
    return json({ error: 'unknown_action' }, 400);
  } catch (e) { console.log('pal-alerts error', String((e as Error).message || e)); return json({ error: 'failed' }, 500); }
});
