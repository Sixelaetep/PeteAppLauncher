// pal-alerts (ALERTS-1, 2 Jan 2027): phone alerts by web push to the launcher on the iPhone Home Screen.
// Actions: run (every minute, from pg_cron; header x-alerts-key), vapid and test (signed-in user's token). verify_jwt is OFF because the scheduler has no user token;
// run checks the key held in pal_alerts_private, the other actions check the token themselves.
// Tables: pal_alerts (settings, sub_<id>, sent_<key>), pal_alerts_private (push keys, cron_key; server only). Push keys are made here on first use.
// v1.6 (2 Jan 2027): three optional extra health-data reminder times (healthE1-3, off by default).
// v1.5 (2 Jan 2027): morning and evening "Send your health data" reminders (Pete only, no figures in the text, skipped if health_daily changed in the last 2 hours; reads health_daily.updated_at only).
// v1.4 (2 Jan 2027): a sample with nothing due (House, Food, daily list) sends a clearly marked Example alert, so delivery can be tested on empty data.
// v1.3 (2 Jan 2027): the Mandolin alert and its sample are Pete only (mandolinAllowed in logic.ts); the other alerts are per person: each person's own subscription, settings and (for the daily list) own Google login.
// v1.2 (ALERTS-2, 2 Jan 2027): also FPL deadlines (ff_api_cache bootstrap), House put-backs (pal_house), Food reminders (pal_larder), and a daily list with today's Google Calendar events (server-held login in pal_google_auth). Everything is read only. test accepts kind fpl, house, food, daily.
// v1.1 (2 Jan 2027): test can send the real Mandolin alert on request (kind 'mandolin'). Release 1 sends the Mandolin reminder only. Reads pal_mandolin (never writes it). See supabase/CHANGELOG.md.
import webpush from 'npm:web-push@3.6.7';
import { healthAllowed, healthFresh, healthPayload, mandolinAllowed, dailyPayload, dueDaily, foodDue, foodPayload, fplDue, fplPayload, houseDue, housePayload, londonMidnight, londonNow, mandolinNeeded, mandolinPayload, mergeSettings, nextFplEvent, summariseEvents } from './logic.ts';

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

const GCID = Deno.env.get('GOOGLE_CLIENT_ID') || '417857203939-6novvttk4q4bp72e2nk6j21d4f5jbsoi.apps.googleusercontent.com';
const GSECRET = Deno.env.get('GOOGLE_CLIENT_SECRET') || '';
const addDaysIso = (date: string, n: number) => new Date(Date.parse(date + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
async function fplEvents(): Promise<any[]> { const a = await rows('ff_api_cache?route=eq.bootstrap&select=events:payload-%3Eevents'); return a[0] && Array.isArray(a[0].events) ? a[0].events : []; }
async function houseItems(): Promise<any[]> { return (await rows('pal_house?record_key=like.item_*&select=data')).map((r) => r.data); }
async function foodWeeks(date: string): Promise<any[]> { return (await rows(`pal_larder?record_key=gte.week_${addDaysIso(date, -28)}&record_key=lte.week_${addDaysIso(date, 7)}&select=data`)).map((r) => r.data); }
// Today's events from the user's main Google calendar using the login the server holds. null = not reachable (not linked, revoked or Google down): the daily list then leaves calendar out.
async function googleToday(uid: string, date: string): Promise<{ allDay: string[]; timed: { time: string; title: string }[] } | null> {
  try {
    if (!GSECRET) return null;
    const row = (await rows(`pal_google_auth?user_id=eq.${uid}&select=refresh_token`))[0];
    if (!row) return null;
    const tr = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: GCID, client_secret: GSECRET, refresh_token: row.refresh_token, grant_type: 'refresh_token' }) });
    const tj = await tr.json().catch(() => ({}));
    if (!tr.ok || !tj.access_token) return null;
    const q = new URLSearchParams({ timeMin: londonMidnight(date).toISOString(), timeMax: londonMidnight(addDaysIso(date, 1)).toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '50', fields: 'items(summary,status,start,attendees(self,responseStatus))' });
    const er = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events?${q}`, { headers: { Authorization: `Bearer ${tj.access_token}` } });
    if (!er.ok) return null;
    const ej = await er.json().catch(() => null);
    return ej ? summariseEvents(ej.items || []) : null;
  } catch { return null; }
}
async function dailyFor(uid: string, date: string, details: boolean) {
  const [events, weeks, items] = await Promise.all([googleToday(uid, date), foodWeeks(date), houseItems()]);
  return dailyPayload({ events, food: foodDue(weeks, date), house: houseDue(items, date) }, details);
}
// "Send a sample now": the real content from live data, ignoring the time and the sent markers. { payload } or { note } when there is nothing to show.
async function sample(uid: string, kind: string): Promise<{ payload?: unknown; note?: string }> {
  const sr = await rows(`pal_alerts?user_id=eq.${uid}&record_key=eq.settings&select=data`);
  const s = mergeSettings(sr[0] && sr[0].data), now = londonNow(new Date()), at = new Date();
  if (kind === 'mandolin') return mandolinAllowed(uid) ? { payload: mandolinPayload(s.details) } : { note: 'Not available.' };
  if (kind === 'healthAm' || kind === 'healthPm' || kind === 'healthE1' || kind === 'healthE2' || kind === 'healthE3') return healthAllowed(uid) ? { payload: healthPayload() } : { note: 'Not available.' };
  if (kind === 'fpl') { const ev = nextFplEvent(await fplEvents(), at); return ev ? { payload: fplPayload(ev, '2h', s.details) } : { note: 'No upcoming deadline found.' }; }
  if (kind === 'house') { const h = houseDue(await houseItems(), now.date), l = h.today.concat(h.late); return l.length ? { payload: housePayload(l, s.details) } : { payload: { title: 'Example: put back the drill', body: 'Nothing is due back, so this is an example. Tap to open House.', tag: 'house', open: { app: 'house', view: 'plan' } } }; }
  if (kind === 'food') { const f = foodDue(await foodWeeks(now.date), now.date), l = f.today.concat(f.late); return l.length ? { payload: foodPayload(l, s.details) } : { payload: { title: 'Example: Food reminder', body: 'No reminders are due, so this is an example. Tap to open Food.', tag: 'food', open: { app: 'larder', view: 'today' } } }; }
  if (kind === 'daily') { const p = await dailyFor(uid, now.date, s.details); return p ? { payload: p } : { payload: { title: 'Example: Today', body: 'Nothing on today, so this is an example. Tap to open.', tag: 'daily', open: { app: 'petecal' } } }; }
  return { note: 'Unknown sample.' };
}

async function run(dry: boolean, at: Date) {
  const subRows = await rows('pal_alerts?record_key=like.sub_*&select=user_id');
  const users = [...new Set(subRows.map((r) => r.user_id as string))];
  const plan: unknown[] = [];
  const now = londonNow(at);
  for (const uid of users) {
    const sr = await rows(`pal_alerts?user_id=eq.${uid}&record_key=eq.settings&select=data`);
    const s = mergeSettings(sr[0] && sr[0].data);
    // Mandolin practice
    if (mandolinAllowed(uid) && s.mandolin.on && dueDaily(s.mandolin.time, now.min)) {
      const day = (await rows(`pal_mandolin?user_id=eq.${uid}&record_key=eq.day_${now.date}&select=data`))[0];
      const sess = (await rows(`pal_mandolin?user_id=eq.${uid}&record_key=like.sess_*&data-%3E%3Edate=eq.${now.date}&select=data`)).map((x) => x.data);
      if (mandolinNeeded(day && day.data, sess, now.date)) {
        const key = `sent_mandolin_${now.date}`, payload = mandolinPayload(s.details);
        if (dry) plan.push({ uid: uid.slice(0, 8), kind: 'mandolin', key, payload });
        else if (await claim(uid, key)) { const r = await sendTo(uid, payload); if (r.sent === 0) await unclaim(uid, key); plan.push({ uid: uid.slice(0, 8), kind: 'mandolin', key, ...r }); }
      }
    }
    // Health reminders (Pete only): a nudge to run the Shortcut; skipped if data arrived in the last 2 hours
    if (healthAllowed(uid)) for (const [k, c] of [['am', s.healthAm], ['pm', s.healthPm], ['e1', s.healthE1], ['e2', s.healthE2], ['e3', s.healthE3]] as const) {
      if (!c.on || !dueDaily(c.time, now.min)) continue;
      const last = (await rows(`health_daily?user_id=eq.${uid}&select=updated_at&order=updated_at.desc&limit=1`))[0];
      if (last && healthFresh(last.updated_at, at)) continue;
      const key = `sent_health_${k}_${now.date}`, payload = healthPayload();
      if (dry) plan.push({ uid: uid.slice(0, 8), kind: 'health', key, payload });
      else if (await claim(uid, key)) { const r = await sendTo(uid, payload); if (r.sent === 0) await unclaim(uid, key); plan.push({ uid: uid.slice(0, 8), kind: 'health', key, ...r }); }
    }
    // FPL deadlines (24 h / 2 h before; a moved deadline is a new key, so it alerts at its new time only)
    if (s.fpl.on) {
      for (const d of fplDue(await fplEvents(), s.fpl, at)) {
        const key = `sent_fpl_${d.ev.id}_${d.lead}_${d.deadline.getTime()}`, payload = fplPayload(d.ev, d.lead, s.details);
        if (dry) plan.push({ uid: uid.slice(0, 8), kind: 'fpl', key, payload });
        else if (await claim(uid, key)) { const r = await sendTo(uid, payload); if (r.sent === 0) await unclaim(uid, key); plan.push({ uid: uid.slice(0, 8), kind: 'fpl', key, ...r }); }
      }
    }
    // House put-backs due today
    if (s.house.on && dueDaily(s.house.time, now.min)) {
      const h = houseDue(await houseItems(), now.date);
      if (h.today.length) {
        const key = `sent_house_${now.date}`, payload = housePayload(h.today, s.details);
        if (dry) plan.push({ uid: uid.slice(0, 8), kind: 'house', key, payload });
        else if (await claim(uid, key)) { const r = await sendTo(uid, payload); if (r.sent === 0) await unclaim(uid, key); plan.push({ uid: uid.slice(0, 8), kind: 'house', key, ...r }); }
      }
    }
    // Food reminders due today
    if (s.food.on && dueDaily(s.food.time, now.min)) {
      const f = foodDue(await foodWeeks(now.date), now.date);
      if (f.today.length) {
        const key = `sent_food_${now.date}`, payload = foodPayload(f.today, s.details);
        if (dry) plan.push({ uid: uid.slice(0, 8), kind: 'food', key, payload });
        else if (await claim(uid, key)) { const r = await sendTo(uid, payload); if (r.sent === 0) await unclaim(uid, key); plan.push({ uid: uid.slice(0, 8), kind: 'food', key, ...r }); }
      }
    }
    // Daily list
    if (s.daily.on && dueDaily(s.daily.time, now.min)) {
      const payload = await dailyFor(uid, now.date, s.details), key = `sent_daily_${now.date}`;
      if (payload) {
        if (dry) plan.push({ uid: uid.slice(0, 8), kind: 'daily', key, payload });
        else if (await claim(uid, key)) { const r = await sendTo(uid, payload); if (r.sent === 0) await unclaim(uid, key); plan.push({ uid: uid.slice(0, 8), kind: 'daily', key, ...r }); }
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
      if (typeof b.kind === 'string' && b.kind) {   // a sample of the real alert from live data, whatever the time or state
        const x = await sample(uid, b.kind);
        if (!x.payload) return json({ sent: 0, subs: 0, note: x.note || 'Nothing to send.' });
        payload = x.payload;
      }
      return json(await sendTo(uid, payload));
    }
    return json({ error: 'unknown_action' }, 400);
  } catch (e) { console.log('pal-alerts error', String((e as Error).message || e)); return json({ error: 'failed' }, 500); }
});
