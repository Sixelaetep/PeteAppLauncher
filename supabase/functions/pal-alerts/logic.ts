// pal-alerts logic (ALERTS-1): pure functions, no network. Tested by tools/test-alerts.mjs.
export const TZ = 'Europe/London';
export const WINDOW_MIN = 10;   // an alert up to 10 minutes late still goes; older timed alerts are dropped

export interface Settings {
  tz: string; details: boolean;
  mandolin: { on: boolean; time: string };
  fpl: { on: boolean; h24: boolean; h2: boolean };
  house: { on: boolean; time: string };
  daily: { on: boolean; time: string };
  food: { on: boolean; time: string };
  cal: { on: boolean; mins: number };
}
export const DEFAULTS: Settings = {
  tz: TZ, details: true,
  mandolin: { on: true, time: '19:00' },
  fpl: { on: true, h24: true, h2: true },
  house: { on: true, time: '09:00' },
  daily: { on: true, time: '07:30' },
  food: { on: true, time: '08:00' },
  cal: { on: false, mins: 15 },
};
const okTime = (t: unknown) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
// Merge saved settings over the defaults; a bad value falls back to the default.
export function mergeSettings(saved: any): Settings {
  const s: Settings = JSON.parse(JSON.stringify(DEFAULTS));
  if (!saved || typeof saved !== 'object') return s;
  if (typeof saved.details === 'boolean') s.details = saved.details;
  for (const k of ['mandolin', 'house', 'daily', 'food'] as const) {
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
