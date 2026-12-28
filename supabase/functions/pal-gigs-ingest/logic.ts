// pal-gigs-ingest: pure logic (no network), so it can be tested on its own.
// Turns one Apple Calendar event (sent by an iOS Shortcut) into a Gigs booking (`mygig_<id>` row in pal_music).

export const MARKER = '\u{1F39F}'; // 🎟 : only events with this in the title are bookings

export type Kind = 'music' | 'comedy' | 'other';
export interface Booking {
  id: string; src: 'applecal'; name: string; date: string; time: string; venue: string; city: string;
  kind: Kind; gigType: string; booked: true; ticketUrl: string; ticketPrice: string; ticketNote: string;
  updatedAt: string; _deleted: false;
}
export interface Parsed { status: 'ok' | 'ignored' | 'unrecognised'; reason?: string; booking?: Omit<Booking, 'id' | 'updatedAt'>; }

const str = (v: unknown): string => v == null ? '' : typeof v === 'string' ? v : typeof v === 'object' ? Object.values(v as object).map(str).filter(Boolean).join('\n') : String(v);

// Event type from the title and notes. Pete can change it in Gigs afterwards.
export function guessType(text: string): { kind: Kind; gigType: string } {
  const t = text.toLowerCase();
  if (/comedy|comedian|stand[- ]?up|\blive at the apollo\b|\bfringe\b/.test(t)) return { kind: 'comedy', gigType: 'comedy' };
  if (/cinema|\bfilm\b|\bmovie\b|odeon|cineworld|\bvue\b|everyman|curzon|picturehouse|imax|\bgft\b|glasgow film theatre/.test(t)) return { kind: 'other', gigType: 'cinema' };
  if (/theatre|theater|musical|\bplay\b|panto|pantomime|opera|ballet|\bdance\b|royal conservatoire|king'?s theatre|citizens/.test(t)) return { kind: 'other', gigType: 'theatre' };
  if (/concert|\bgig\b|\btour\b|\blive\b|festival|\bband\b|orchestra|sold out show|arena|barrowland|o2 |hydro/.test(t)) return { kind: 'music', gigType: 'music' };
  return { kind: 'other', gigType: 'other' };
}

// "2027-03-12T19:30:00+00:00", "2027-03-12 19:30", "2027-03-12": the London date and time.
export function londonParts(v: string): { date: string; time: string } | null {
  const s = v.trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i);
  if (!m) return null;
  if (!m[4]) return { date: `${m[1]}-${m[2]}-${m[3]}`, time: '' };
  if (!m[6]) return { date: `${m[1]}-${m[2]}-${m[3]}`, time: `${m[4]}:${m[5]}` };
  const d = new Date(s.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (isNaN(d.getTime())) return null;
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const g = (t: string) => f.find(p => p.type === t)!.value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}` };
}

export function londonToday(now = new Date()): string { return londonParts(now.toISOString())!.date; }

const POSTCODE = /^(.*?)\s*[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;
// Apple's location text: first line is the venue; the city is the part before a UK postcode when there is one.
export function splitLocation(loc: string): { venue: string; city: string } {
  const lines = loc.split(/\n/).map(x => x.trim()).filter(Boolean);
  if (!lines.length) return { venue: '', city: '' };
  const parts = lines.join(', ').split(',').map(x => x.trim()).filter(Boolean);
  let city = '';
  for (let i = parts.length - 1; i >= 0; i--) { const m = parts[i].match(POSTCODE); if (m && m[1]) { city = m[1].trim(); break; } }
  const venue = lines[0].includes(',') ? lines[0].split(',')[0].trim() : lines[0];
  return { venue, city };
}

export function parseEvent(raw: Record<string, unknown>): Parsed {
  const title0 = str(raw.title ?? raw.name).trim();
  if (!title0) return { status: 'unrecognised', reason: 'no title' };
  if (!title0.includes(MARKER)) return { status: 'ignored', reason: 'no ticket marker in the title' };
  const name = title0.split(MARKER).join(' ').replace(/[\uFE0E\uFE0F\u200D]/g, '')   // the ticket emoji is often followed by an invisible variation selector
    .replace(/\s+/g, ' ').replace(/^[\s\-–—:|]+|[\s\-–—:|]+$/g, '').trim();
  if (!name) return { status: 'unrecognised', reason: 'empty name' };
  const start = londonParts(str(raw.start ?? raw.startDate ?? raw.date));
  if (!start) return { status: 'unrecognised', reason: 'start date not understood' };
  const allDay = /^(true|yes|1)$/i.test(str(raw.allDay ?? raw.is_all_day ?? ''));
  const notes = str(raw.notes).trim(), loc = splitLocation(str(raw.location));
  const pm = notes.match(/£\s?(\d{1,5}(?:[.,]\d{1,2})?)/);
  const um = (str(raw.url).trim() + '\n' + notes).match(/https:\/\/[^\s<>"')]+/);
  const type = guessType(name + ' ' + notes + ' ' + str(raw.location));
  return { status: 'ok', booking: {
    src: 'applecal', name, date: start.date, time: allDay ? '' : start.time, venue: loc.venue, city: loc.city,
    kind: type.kind, gigType: type.gigType, booked: true, ticketUrl: um ? um[0] : '',
    ticketPrice: pm ? pm[1].replace(',', '.') : '', ticketNote: notes.replace(/https:\/\/[^\s]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 200), _deleted: false } };
}

// Same event sent twice (or on two days running) is one booking: the id comes from the name and the date.
export async function bookingId(name: string, date: string): Promise<string> {
  const norm = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(norm + '|' + date));
  return 'mg_cal_' + [...new Uint8Array(h)].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Is this the same gig as an existing booking? Same day and the same act (one name contains the other).
export function sameGig(a: { name: string; date: string }, b: { name?: unknown; date?: unknown }): boolean {
  const norm = (x: unknown) => String(x ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const x = norm(a.name), y = norm(b.name);
  return a.date === b.date && x.length >= 3 && y.length >= 3 && (x === y || x.includes(y) || y.includes(x));
}
