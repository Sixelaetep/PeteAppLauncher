// pal-alerts logic (ALERTS-1): pure functions, no network. Tested by tools/test-alerts.mjs.
export const TZ = 'Europe/London';
// Mandolin is Pete's only: its alert is never sent to, or sampled for, anyone else (whatever their settings say). These ids are already in the public repo (shared-table policies).
export const MANDOLIN_USERS = ['d3203136-833d-405b-9a48-13d7045df4fd'];
export const mandolinAllowed = (uid: string) => MANDOLIN_USERS.includes(uid);
// Health reminders are Pete's only too (the Health tab exists only for his login). The alert text carries no figures.
export const healthAllowed = mandolinAllowed;
export const HEALTH_FRESH_MIN = 120;   // skip the reminder if health data arrived in the last 2 hours
export const healthFresh = (lastUpdatedIso: string | null | undefined, at: Date) => !!lastUpdatedIso && at.getTime() - new Date(lastUpdatedIso).getTime() < HEALTH_FRESH_MIN * 60000 && at.getTime() >= new Date(lastUpdatedIso).getTime();
export function healthPayload() { return { title: 'Send your health data', body: 'Tap to open Gym.', tag: 'health', open: { app: 'gym', view: 'health' } }; }
export const WINDOW_MIN = 10;   // an alert up to 10 minutes late still goes; older timed alerts are dropped

export interface Settings {
  tz: string; details: boolean;
  mandolin: { on: boolean; time: string };
  fpl: { on: boolean; h24: boolean; h2: boolean };
  house: { on: boolean; time: string };
  daily: { on: boolean; time: string };
  food: { on: boolean; time: string };
  healthAm: { on: boolean; time: string };
  healthPm: { on: boolean; time: string };
  healthE1: { on: boolean; time: string };
  healthE2: { on: boolean; time: string };
  healthE3: { on: boolean; time: string };
  cal: { on: boolean; mins: number };
}
export const DEFAULTS: Settings = {
  tz: TZ, details: true,
  mandolin: { on: true, time: '19:00' },
  fpl: { on: true, h24: true, h2: true },
  house: { on: true, time: '09:00' },
  daily: { on: true, time: '07:30' },
  food: { on: true, time: '08:00' },
  healthAm: { on: true, time: '08:30' },
  healthPm: { on: true, time: '20:30' },
  healthE1: { on: false, time: '12:30' },
  healthE2: { on: false, time: '16:00' },
  healthE3: { on: false, time: '22:00' },
  cal: { on: false, mins: 15 },
};
const okTime = (t: unknown) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
// Merge saved settings over the defaults; a bad value falls back to the default.
export function mergeSettings(saved: any): Settings {
  const s: Settings = JSON.parse(JSON.stringify(DEFAULTS));
  if (!saved || typeof saved !== 'object') return s;
  if (typeof saved.details === 'boolean') s.details = saved.details;
  for (const k of ['mandolin', 'house', 'daily', 'food', 'healthAm', 'healthPm', 'healthE1', 'healthE2', 'healthE3'] as const) {
    const v = saved[k]; if (!v || typeof v !== 'object') continue;
    if (typeof v.on === 'boolean') s[k].on = v.on;
    if (okTime(v.time)) s[k].time = v.time;
  }
  if (saved.fpl && typeof saved.fpl === 'object') for (const k of ['on', 'h24', 'h2'] as const) if (typeof saved.fpl[k] === 'boolean') s.fpl[k] = saved.fpl[k];
  if (saved.cal && typeof saved.cal === 'object') {
    if (typeof saved.cal.on === 'boolean') s.cal.on = saved.cal.on;
    if ([5, 10, 15, 30, 60].includes(saved.cal.mins)) s.cal.mins = saved.cal.mins;
  }
  return s;
}
// Wall-clock date and minutes in London (clock changes need no other handling).
export function londonNow(d: Date): { date: string; min: number } {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, min: (+g('hour')) * 60 + (+g('minute')) };
}
export const toMin = (t: string) => (+t.slice(0, 2)) * 60 + (+t.slice(3, 5));
// Is a daily alert at `time` due now? (from the time until WINDOW_MIN minutes later, same day)
export function dueDaily(time: string, nowMin: number): boolean { const t = toMin(time); return nowMin >= t && nowMin < t + WINDOW_MIN; }
// Mandolin: still to do today? Mirrors the app: ticked (done) or minutes logged = done; missed = no alert.
export function mandolinNeeded(dayRecord: any, sessions: any[], date: string): boolean {
  const st = dayRecord && (dayRecord.state === 'done' || dayRecord.state === 'missed') ? dayRecord.state : '';
  if (st) return false;
  let mins = 0;
  for (const s of sessions || []) { if (!s || s._deleted || s.date !== date) continue; mins += +s.minutes || 0; }
  return !(mins > 0);
}
export function mandolinPayload(details: boolean) {
  return { title: details ? 'Practise mandolin' : 'Reminder', body: details ? 'Not done yet today. Tap to open Mandolin.' : 'Tap to open.', tag: 'mandolin', open: { app: 'mandolin', view: 'practise' } };
}

// ───────── Release 2 (ALERTS-2): FPL deadlines, House put-backs, Food reminders, daily list ─────────
const clip = (s: unknown, n = 40) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '\u2026' : t; };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
// The instant London's clock shows 00:00 on `date` (tries both offsets, so BST and GMT both work).
export function londonMidnight(date: string): Date {
  const base = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10));
  for (const off of [0, -60, 60]) { const d = new Date(base + off * 60000); const n = londonNow(d); if (n.date === date && n.min === 0) return d; }
  return new Date(base);
}
export function londonHM(d: Date): string { const n = londonNow(d); return `${String(Math.floor(n.min / 60)).padStart(2, '0')}:${String(n.min % 60).padStart(2, '0')}`; }
export function londonDayHM(d: Date): string { const day = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, weekday: 'short' }).format(d); return `${day} ${londonHM(d)}`; }

// FPL: which deadline alerts are due now? events = [{id,name,deadline_time}]. Lead 24 h and/or 2 h; an alert is due from (deadline - lead) for WINDOW_MIN minutes and never once the deadline has passed.
export function fplDue(events: any[], s: Settings['fpl'], at: Date): { ev: any; lead: '24h' | '2h'; deadline: Date }[] {
  const out: { ev: any; lead: '24h' | '2h'; deadline: Date }[] = [];
  if (!s.on) return out;
  for (const ev of events || []) {
    if (!ev || !ev.deadline_time) continue;
    const dl = new Date(ev.deadline_time); if (isNaN(dl.getTime()) || dl.getTime() <= at.getTime()) continue;
    for (const [lead, h, on] of [['24h', 24, s.h24], ['2h', 2, s.h2]] as const) {
      if (!on) continue;
      const from = dl.getTime() - h * 3600000, t = at.getTime();
      if (t >= from && t < from + WINDOW_MIN * 60000) out.push({ ev, lead, deadline: dl });
    }
  }
  return out;
}
export function nextFplEvent(events: any[], at: Date): any | null {
  const f = (events || []).filter((e) => e && e.deadline_time && new Date(e.deadline_time).getTime() > at.getTime()).sort((a, b) => +new Date(a.deadline_time) - +new Date(b.deadline_time));
  return f[0] || null;
}
export function fplPayload(ev: any, lead: '24h' | '2h', details: boolean) {
  const dl = new Date(ev.deadline_time), name = clip(ev.name || 'Gameweek', 30);
  return { title: details ? `FPL deadline in ${lead === '24h' ? '24 hours' : '2 hours'}` : 'Reminder', body: details ? `${name} locks ${londonDayHM(dl)}. Tap to open FPL.` : 'Tap to open.', tag: `fpl-${ev.id}-${lead}`, open: { app: 'fantasy' } };
}

// House: things checked out (item.out) and due back on `date` (due) or before it (late, not older than 60 days).
export function houseDue(items: any[], date: string): { today: any[]; late: any[] } {
  const today: any[] = [], late: any[] = [];
  const min = new Date(Date.parse(date + 'T12:00:00Z') - 60 * 86400000).toISOString().slice(0, 10);
  for (const i of items || []) {
    if (!i || i._deleted || !i.out || !i.out.due) continue;
    if (i.out.due === date) today.push(i); else if (i.out.due < date && i.out.due >= min) late.push(i);
  }
  return { today, late };
}
export function housePayload(list: any[], details: boolean) {
  const n = list.length;
  if (!details) return { title: 'Reminder', body: 'Tap to open.', tag: 'house', open: { app: 'house', view: 'plan' } };
  return { title: n === 1 ? `Put back: ${clip(list[0].name)}` : `${n} things to put back`, body: n === 1 ? `With ${clip(list[0].out.who || 'someone', 30)}. Tap to open House.` : list.slice(0, 3).map((i) => clip(i.name, 24)).join(', ') + (n > 3 ? ` and ${n - 3} more` : ''), tag: 'house', open: { app: 'house', view: 'plan' } };
}

// Food: reminders with a date. Two kinds are stored: a meal's own prep entries with a due date (meal.prep[{id,what,due}], ticked when the id is in meal.prepDone) and
// reminders with no meal (week.reminders[{id,what,due,done}]). Automatic prep/defrost jobs have no stored date and are not included.
export function foodDue(weeks: any[], date: string): { today: string[]; late: string[] } {
  const today: string[] = [], late: string[] = [];
  const min = new Date(Date.parse(date + 'T12:00:00Z') - 21 * 86400000).toISOString().slice(0, 10);
  const add = (due: string, what: string) => { if (!due || !what) return; if (due === date) today.push(clip(what, 50)); else if (due < date && due >= min) late.push(clip(what, 50)); };
  for (const w of weeks || []) {
    if (!w || w._deleted) continue;
    for (const r of Array.isArray(w.reminders) ? w.reminders : []) if (r && !r.done) add(r.due, r.what);
    for (const m of Array.isArray(w.meals) ? w.meals : []) {
      if (!m || m._deleted) continue;
      const done = Array.isArray(m.prepDone) ? m.prepDone : [];
      for (const p of Array.isArray(m.prep) ? m.prep : []) if (p && p.due && !done.includes(p.id)) add(p.due, p.what);
    }
  }
  return { today, late };
}
export function foodPayload(list: string[], details: boolean) {
  const n = list.length;
  if (!details) return { title: 'Reminder', body: 'Tap to open.', tag: 'food', open: { app: 'larder', view: 'today' } };
  return { title: n === 1 ? `Food: ${list[0]}` : `${n} Food reminders today`, body: n === 1 ? 'Tap to open Food.' : list.slice(0, 3).join('; ') + (n > 3 ? `; and ${n - 3} more` : ''), tag: 'food', open: { app: 'larder', view: 'today' } };
}

// Calendar: Google events for one day -> all-day titles and timed {time,title}, skipping cancelled and declined.
export function summariseEvents(items: any[]): { allDay: string[]; timed: { time: string; title: string }[] } {
  const allDay: string[] = [], timed: { time: string; title: string }[] = [];
  for (const e of items || []) {
    if (!e || e.status === 'cancelled') continue;
    const me = Array.isArray(e.attendees) ? e.attendees.find((a: any) => a && a.self) : null;
    if (me && me.responseStatus === 'declined') continue;
    const title = clip(e.summary || '(no title)', 40);
    if (e.start && e.start.date) allDay.push(title);
    else if (e.start && e.start.dateTime) timed.push({ time: londonHM(new Date(e.start.dateTime)), title });
  }
  timed.sort((a, b) => a.time.localeCompare(b.time));
  return { allDay, timed };
}
export function dailyPayload(x: { events: { allDay: string[]; timed: { time: string; title: string }[] } | null; food: { today: string[]; late: string[] }; house: { today: any[]; late: any[] } }, details: boolean) {
  const nEv = x.events ? x.events.allDay.length + x.events.timed.length : 0, nFood = x.food.today.length + x.food.late.length, nHouse = x.house.today.length + x.house.late.length;
  const total = nEv + nFood + nHouse;
  if (!total) return null;
  const open = { app: 'petecal' }, tag = 'daily';
  if (!details) return { title: 'Your day', body: `You have ${plural(total, 'thing', 'things')} today. Tap to open.`, tag, open };
  const parts: string[] = [];
  if (nEv) parts.push(plural(nEv, 'event', 'events'));
  if (nFood) parts.push(plural(nFood, 'reminder', 'reminders'));
  if (nHouse) parts.push(`${nHouse} to put back`);
  const lines: string[] = [];
  if (x.events) {
    if (x.events.allDay.length) lines.push('All day: ' + x.events.allDay.slice(0, 2).join(', '));
    x.events.timed.slice(0, 3).forEach((t) => lines.push(`${t.time} ${t.title}`));
    const shown = Math.min(x.events.allDay.length, 2) + Math.min(x.events.timed.length, 3);
    if (nEv > shown) lines.push(`+${nEv - shown} more`);
  }
  if (x.food.late.length) lines.push(`${x.food.late.length} late reminder${x.food.late.length === 1 ? '' : 's'}`);
  return { title: 'Today: ' + parts.join(', '), body: lines.join('. ') || 'Tap to open.', tag, open };
}
