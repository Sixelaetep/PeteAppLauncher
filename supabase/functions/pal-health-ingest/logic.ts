// pal-health-ingest logic (HEALTH-1). Pure functions, no network. Private data: never log values.
// The Shortcut sends dates as text like "30 Dec 2026 at 00:09" (device time) and lists as lines of text.
const MON: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

/** "30 Dec 2026 at 00:09" (also "2026-12-30 00:09", "2026-12-30T00:09:00") -> { day:'YYYY-MM-DD', min: minutes since 1970 on the device clock (zone ignored; only differences are used) } or null */
export function parseStamp(s: string): { day: string; min: number; hm: number } | null {
  const t = (s || '').trim();
  let y: number, mo: number, d: number, h = 0, mi = 0, m: RegExpMatchArray | null;
  if ((m = t.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})(?:\s+(?:at\s+)?(\d{1,2}):(\d{2}))?/))) { d = +m[1]; mo = MON[m[2].toLowerCase()]; y = +m[3]; h = +(m[4] || 0); mi = +(m[5] || 0); if (mo === undefined) return null; }
  else if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/))) { y = +m[1]; mo = +m[2] - 1; d = +m[3]; h = +(m[4] || 0); mi = +(m[5] || 0); }
  else return null;
  const ms = Date.UTC(y, mo, d, h, mi);
  const day = new Date(ms).toISOString().slice(0, 10);
  return { day, min: Math.round(ms / 60000), hm: h * 60 + mi };
}
export const lines = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' ? v.split(/\r?\n/) : v == null ? [] : [String(v)]).map(x => x.trim()).filter(Boolean);
export const num = (v: unknown): number | null => { const n = parseFloat(String(v ?? '').replace(/,/g, '').trim()); return isFinite(n) ? n : null; };
const hhmm = (min: number) => { const m = ((min % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };

export type Sample = { start: number; end: number; stage: string };
/** Night for wake-day D = samples starting between D-1 18:00 and D 18:00. */
export function nightKey(startMin: number): string {
  const ms = (startMin + 6 * 60) * 60000; // 18:00 -> next day 00:00
  return new Date(ms).toISOString().slice(0, 10);
}
export function sleepNights(starts: string[], ends: string[], stages: string[]): { ok: boolean; error?: string; nights: Record<string, Record<string, unknown>> } {
  if (starts.length !== ends.length || starts.length !== stages.length) return { ok: false, error: 'sleep lists differ in length', nights: {} };
  const by: Record<string, Sample[]> = {};
  for (let i = 0; i < starts.length; i++) {
    const a = parseStamp(starts[i]), b = parseStamp(ends[i]);
    if (!a || !b || b.min < a.min) return { ok: false, error: 'unreadable sleep time', nights: {} };
    (by[nightKey(a.min)] ||= []).push({ start: a.min, end: b.min, stage: stages[i].toLowerCase() });
  }
  const nights: Record<string, Record<string, unknown>> = {};
  for (const [day, arr] of Object.entries(by)) {
    arr.sort((x, y) => x.start - y.start);
    const sum = (f: (s: Sample) => boolean) => arr.filter(f).reduce((t, s) => t + (s.end - s.start), 0);
    const asleepStage = (s: Sample) => /core|deep|rem|asleep|unspecified/.test(s.stage) && !/awake|in bed/.test(s.stage);
    const asleep = sum(asleepStage);
    if (asleep < 30) continue; // too little to call a night (naps, a watch left on)
    let gaps = 0, wakes = 0;
    for (let i = 1; i < arr.length; i++) if (arr[i].start > arr[i - 1].end) gaps += arr[i].start - arr[i - 1].end;
    let prevAwake = false;
    for (const s of arr) { const aw = /awake/.test(s.stage); if (aw && !prevAwake && s !== arr[0]) wakes++; prevAwake = aw; }
    const first = arr[0], last = arr.reduce((m, s) => (s.end > m ? s.end : m), 0);
    nights[day] = {
      asleepMin: asleep, deepMin: sum(s => /deep/.test(s.stage)), remMin: sum(s => /rem/.test(s.stage)),
      coreMin: sum(s => /core/.test(s.stage)), awakeMin: sum(s => /awake/.test(s.stage)) + gaps, awakenings: wakes,
      bed: hhmm(first.start), wake: hhmm(last), bedStartMin: first.start % 1440, spanMin: last - first.start,
    };
  }
  return { ok: true, nights };
}
/** Other day figures from a send that carries a date. Empty or non-numeric values are ignored. */
export function dayFigures(b: Record<string, unknown>): { day: string | null; fig: Record<string, number> } {
  const p = parseStamp(String(b.date ?? ''));
  const fig: Record<string, number> = {};
  const steps = num(b.steps), w = num(b.weight), hr = num(b.heart_rate ?? b.x_heart_rate);
  if (steps !== null && steps >= 0) fig.steps = Math.round(steps);
  if (w !== null && w > 20 && w < 400) fig.weightKg = Math.round(w * 100) / 100;
  if (hr !== null && hr > 20 && hr < 250) fig.hrAvg = Math.round(hr * 10) / 10;
  const rhr = num(b.resting_heart_rate), ex = num(b.exercise_min);
  if (rhr !== null && rhr > 30 && rhr < 150) fig.restingHr = Math.round(rhr * 10) / 10;
  if (ex !== null && ex >= 0 && ex <= 1440) fig.exerciseMin = Math.round(ex);
  return { day: p ? p.day : null, fig };
}
