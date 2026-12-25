// pal-book-ingest: pure logic (no network), so it can be tested on its own.
// Turns an Amazon (Kindle or physical) or Audible order email into Reading Tracker Book List items.

export type Kind = 'kindle' | 'audible' | 'physical';
export interface Parsed {
  kind: Kind; title: string; base: string; authorHint: string; price: number | null;
  orderNo: string; date: string; truncated: boolean; looksLikeSet: boolean; priceGuessed: boolean;
}
export interface Cand { title: string; authors: string[]; isbn?: string; pages?: number; coverUrl?: string; coverId?: number; publisher?: string; year?: string; src: 'ol' | 'gb'; }

const ORDER_RE = /\b([D\d]\d{2}-\d{7}-\d{7})\b/;
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const SKIP_LINE = /^(order\b|placed on|view or edit order|arriving|ordered|dispatched|out for delivery|delivered|your orders|buy again|thanks|hello|order details|sold by|condition|quantity|title|amount|summary|visit library)/i;

export const norm = (s: string) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
// Same idea as Reading's rtTitleKey: lower case, drop brackets, drop book-number words, drop the leading article, optionally cut at the colon.
export function titleKey(t: string, loose = false): string {
  let s = String(t || '').toLowerCase().replace(/\(.*?\)/g, ' ');
  if (loose) { const c = s.indexOf(':'); if (c >= 6) s = s.slice(0, c); }
  return s.replace(/\b(bk|book)\s*\d+\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^(the|a|an) /, '');
}
const STOP = ' de la le van von der den du da jr sr mr mrs dr and the ';
function authorToks(a: string): string[] { return norm(a).split(' ').filter(x => x.length >= 2 && STOP.indexOf(' ' + x + ' ') < 0); }
export function authorRel(a: string, b: string): 'none' | 'same' | 'diff' {
  const x = authorToks(a), y = authorToks(b);
  if (!x.length || !y.length) { const na = norm(a).replace(/ /g, ''), nb = norm(b).replace(/ /g, ''); return na && na === nb ? 'same' : 'none'; }
  return x.some(t => y.includes(t)) ? 'same' : 'diff';
}

// Price: "£0.99", "£15 97" (Amazon prints the pence small and raised) or "£1597".
export function priceIn(s: string): { v: number; guessed: boolean } | null {
  let m = s.match(/£\s*(\d{1,4})[.,](\d{2})\b/); if (m) return { v: +m[1] + +m[2] / 100, guessed: false };
  m = s.match(/£\s*(\d{1,3})\s+(\d{2})\b/); if (m) return { v: +m[1] + +m[2] / 100, guessed: false };
  m = s.match(/£\s*(\d{3,6})\b/); if (m) { const n = +m[1]; return { v: n / 100, guessed: true }; }
  m = s.match(/£\s*(\d{1,2})\b/); if (m) return { v: +m[1], guessed: true };
  return null;
}

export function cleanTitle(raw: string): { title: string; base: string; authorHint: string; truncated: boolean; looksLikeSet: boolean } {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  let truncated = false;
  if (/(…|\.\.\.)$/.test(t)) { truncated = true; t = t.replace(/(…|\.\.\.)$/, '').trim(); }
  t = t.replace(/\((cover may vary|kindle edition|unabridged|audiobook)\)/ig, '').replace(/\[(kindle edition|audiobook)\]/ig, '').replace(/\s+/g, ' ').trim();
  let authorHint = '';
  // "(Heartbreaking romances from Rebecca Yarros)" at the end names the author.
  const h = t.match(/\(([^()]*?)\bfrom\s+([A-Z][^()]*)\)\s*$/);
  if (h && !truncated) { authorHint = h[2].trim(); t = t.slice(0, h.index).trim(); }
  const looksLikeSet = /\b(boxed set|box set|boxset|trilogy|omnibus|collection|\d+\s*books?|complete series)\b/i.test(t);
  if (truncated) t = t.replace(/\([^()]*$/, '').trim();       // cut-off bracket
  t = t.replace(/\s*\([^()]*\)\s*$/, '').trim();               // trailing "(Series Name)"
  const c = t.indexOf(':');
  const base = (c >= 3 ? t.slice(0, c) : t).trim();
  return { title: t, base, authorHint, truncated, looksLikeSet };
}

function placedDate(lines: string[], today: string): string {
  for (const l of lines) {
    const m = l.match(/placed on\s+(?:\w+,\s*)?([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/i) || l.match(/placed on\s+(?:\w+,\s*)?(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/i);
    if (!m) continue;
    const a = isNaN(+m[1]) ? m[1] : m[2], d = isNaN(+m[1]) ? m[2] : m[1];
    const mi = MONTHS.indexOf(a.toLowerCase());
    if (mi >= 0) return `${m[3]}-${String(mi + 1).padStart(2, '0')}-${String(+d).padStart(2, '0')}`;
  }
  return today;
}

export function parseEmail(text: string, today: string): Parsed[] {
  const lines = String(text || '').replace(/\r/g, '').replace(/\u00a0/g, ' ').split('\n').map(l => l.trim()).filter(Boolean);
  const all = lines.join('\n');
  const out: Parsed[] = [];
  const seen = new Set<string>();
  const push = (p: Parsed) => { const k = p.orderNo + '|' + p.kind + '|' + titleKey(p.base); if (!seen.has(k)) { seen.add(k); out.push(p); } };
  const date = placedDate(lines, today);

  if (lines.some(l => /^author:/i.test(l)) && (/audible/i.test(all) || lines.some(l => /^narrated by:/i.test(l)))) {
    const order = (all.match(/order number:?\s*([D\d]\d{2}-\d{7}-\d{7})/i) || all.match(ORDER_RE) || [])[1] || '';
    const cut = lines.findIndex(l => /^(summary|subtotal)/i.test(l));
    lines.forEach((l, i) => {
      if (!/^author:/i.test(l) || (cut >= 0 && i > cut)) return;
      let j = i - 1;
      while (j >= 0 && (/^[£\d]/.test(lines[j]) || SKIP_LINE.test(lines[j]))) j--;
      if (j < 0) return;
      const author = l.replace(/^author:\s*/i, '').trim();
      const win = lines.slice(Math.max(0, i - 4), Math.min(lines.length, i + 5)).join(' ');
      const pr = priceIn(win);
      const ct = cleanTitle(lines[j]);
      push({ kind: 'audible', title: ct.title, base: ct.base, authorHint: author, price: pr ? Math.round(pr.v * 100) / 100 : null, orderNo: order, date, truncated: ct.truncated, looksLikeSet: ct.looksLikeSet, priceGuessed: !!pr?.guessed });
    });
    return out;
  }

  // Amazon: every item has a "Sold by" line right after its title, then the price. The order number sits above the item.
  lines.forEach((l, i) => {
    if (!/^sold by/i.test(l)) return;
    let j = i - 1;
    while (j >= 0 && SKIP_LINE.test(lines[j])) j--;
    if (j < 0) return;
    let order = '';
    for (let k = i; k >= 0 && !order; k--) { const m = lines[k].match(ORDER_RE); if (m) order = m[1]; }
    if (!order) for (let k = i; k < lines.length && !order; k++) { const m = lines[k].match(ORDER_RE); if (m) order = m[1]; }
    const win = lines.slice(i, Math.min(lines.length, i + 7)).join(' ');
    const stop = win.search(/Item\(s\)|Subtotal|Total before/i);
    const pr = priceIn(stop >= 0 ? win.slice(0, stop) : win);
    const ct = cleanTitle(lines[j]);
    const kind: Kind = /^D/.test(order) ? 'kindle' : 'physical';
    push({ kind, title: ct.title, base: ct.base, authorHint: ct.authorHint, price: pr ? Math.round(pr.v * 100) / 100 : null, orderNo: order, date, truncated: ct.truncated, looksLikeSet: ct.looksLikeSet, priceGuessed: !!pr?.guessed });
  });
  // Kindle fallback: the subject line "Amazon.co.uk order of <title>."
  if (!out.length) {
    const m = all.match(/order of\s+(.+?)\.?\s*$/im);
    const order = (all.match(ORDER_RE) || [])[1] || '';
    if (m && /^D/.test(order)) {
      const ct = cleanTitle(m[1]); const pr = priceIn(all.slice(all.search(/order details/i) >= 0 ? all.search(/order details/i) : 0));
      push({ kind: 'kindle', title: ct.title, base: ct.base, authorHint: ct.authorHint, price: pr ? Math.round(pr.v * 100) / 100 : null, orderNo: order, date, truncated: ct.truncated, looksLikeSet: ct.looksLikeSet, priceGuessed: !!pr?.guessed });
    }
  }
  return out;
}

export interface Pick { cand: Cand | null; author: string; sure: boolean; reason: string; }
// Choose the best database match for one parsed item. sure = one clear match; otherwise the book is added flagged for review.
export function pickMatch(p: Parsed, cands: Cand[]): Pick {
  const key = titleKey(p.base, true);
  let ms = cands.filter(c => titleKey(c.title, true) === key);
  if (!ms.length) return { cand: null, author: p.authorHint, sure: false, reason: 'Not found in Google Books or Open Library' };
  if (p.authorHint) {
    const a = ms.filter(c => c.authors.some(x => authorRel(x, p.authorHint) === 'same'));
    if (!a.length) return { cand: null, author: p.authorHint, sure: false, reason: 'No match with that author' };
    ms = a;
  }
  const names: string[] = [];
  for (const c of ms) { const a = c.authors[0] || ''; if (a && !names.some(n => authorRel(n, a) === 'same')) names.push(a); }
  const best = ms.slice().sort((x, y) => (y.isbn ? 2 : 0) + (y.coverUrl || y.coverId ? 1 : 0) + (y.pages ? 1 : 0) - ((x.isbn ? 2 : 0) + (x.coverUrl || x.coverId ? 1 : 0) + (x.pages ? 1 : 0)))[0];
  const author = p.authorHint || best.authors.join(', ');
  if (names.length > 1) return { cand: best, author, sure: false, reason: 'Several different books share this title, author unconfirmed' };
  return { cand: best, author, sure: true, reason: '' };
}

export interface Existing { id: string; title: string; author: string; type: string; isbn?: string; deleted?: boolean; }
// Mirrors Reading's rtLibraryCheck: hard = the same book, possible = may be the same.
export function findExisting(list: Existing[], title: string, author: string, type: string, isbn: string) {
  let hard: Existing | null = null; const possible: Existing[] = [];
  const sk = titleKey(title, false), lk = titleKey(title, true);
  for (const e of list) {
    if (hard || e.deleted || (e.type || 'book') !== type) continue;
    if (isbn && e.isbn && isbn === e.isbn) { hard = e; continue; }
    if (!sk) continue;
    const rel = authorRel(author, e.author);
    if (titleKey(e.title, false) === sk) { if (rel === 'same') hard = e; else if (rel === 'none') possible.push(e); }
    else if (lk.length > 3 && titleKey(e.title, true) === lk && rel !== 'diff') possible.push(e);
  }
  return { hard, possible: hard ? [] : possible };
}

export async function itemId(orderNo: string, type: string, title: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode([orderNo, type, titleKey(title, true)].join('|'))));
  return 'am' + Array.from(h).slice(0, 8).map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 12);
}

export function buildItem(p: Parsed, pick: Pick, id: string, now: Date, manualOrder: number, possibleNote: string) {
  const type = p.kind === 'audible' ? 'audiobook' : 'book';
  const c = pick.cand;
  const reasons: string[] = [];
  if (!pick.sure) reasons.push(pick.reason);
  if (p.truncated) reasons.push('Title was cut off in the email');
  if (p.looksLikeSet) reasons.push('Looks like a set of several books');
  if (p.priceGuessed) reasons.push('Price format guessed');
  if (p.price == null) reasons.push('No price found');
  if (possibleNote) reasons.push(possibleNote);
  const it: Record<string, unknown> = {
    id, title: c && pick.sure ? c.title : (p.base || p.title),
    author: pick.author || '', genre: '', pages: type === 'book' && c?.pages ? c.pages : 0, type, tags: [], ownership: 'owned',
    updatedAt: now.toISOString(), dateAdded: p.date, readingEntries: [], manualOrder,
    boughtOn: p.date, orderNo: p.orderNo, importSource: p.kind,
  };
  if (p.price != null) it.price = p.price;
  if (c) {
    if (c.isbn) it.isbn = c.isbn;
    if (c.coverId) it.coverId = String(c.coverId); else if (c.coverUrl) it.coverUrl = c.coverUrl;
    if (c.publisher) it.publisher = c.publisher;
    if (c.year) it.publishYear = c.year;
    it.metaSource = c.src;
  }
  if (reasons.length) it.importReview = { reason: reasons.join('. '), at: now.toISOString(), kind: p.kind };
  return it;
}

export function londonDate(now: Date): string {
  const q = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const g = (t: string) => q.find(x => x.type === t)!.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
