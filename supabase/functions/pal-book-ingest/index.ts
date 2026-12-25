// pal-book-ingest: adds books from Amazon (Kindle and physical) and Audible order emails to the Reading Tracker Book List.
// Called by an iOS Shortcut (Mail automation). Secrets: BOOK_INGEST_KEY, and BOOK_USER_ID (falls back to CURVE_USER_ID, same person).
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. See supabase/CHANGELOG.md.
import { parseEmail, pickMatch, findExisting, itemId, buildItem, londonDate, type Cand, type Existing } from './logic.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const SRK = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const KEY = Deno.env.get('BOOK_INGEST_KEY') || '';
const USER = Deno.env.get('BOOK_USER_ID') || Deno.env.get('CURVE_USER_ID') || '';
const T = 'reading_records';
const H = { apikey: SRK, Authorization: `Bearer ${SRK}`, 'Content-Type': 'application/json' };

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
function safeEq(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
async function rest(path: string, init?: RequestInit) {
  const res = await fetch(`${URL_}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init?.headers || {}) } });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.status === 204 ? null : await res.json();
}
const flat = (v: unknown): string => v == null ? '' : typeof v === 'string' ? v : typeof v === 'object' ? Object.values(v as object).map(flat).filter(Boolean).join('\n') : String(v);

async function getJson(u: string): Promise<any> {
  try { const r = await fetch(u, { headers: { 'User-Agent': 'PeteApps-Reading/1.0' }, signal: AbortSignal.timeout(8000) }); return r.ok ? await r.json() : null; } catch { return null; }
}
// Open Library first (what Reading's own Find details does), then Google Books.
async function lookup(base: string, author: string): Promise<Cand[]> {
  const out: Cand[] = [];
  const q = encodeURIComponent(base);
  const ol = await getJson(`https://openlibrary.org/search.json?title=${q}${author ? '&author=' + encodeURIComponent(author) : ''}&limit=8&fields=title,author_name,cover_i,isbn,number_of_pages_median,publisher,first_publish_year`);
  for (const d of ol?.docs || []) {
    const isbn = (d.isbn || []).find((x: string) => /^\d{13}$/.test(x)) || '';
    out.push({ title: d.title || '', authors: d.author_name || [], isbn, pages: d.number_of_pages_median || 0, coverId: d.cover_i || 0, publisher: (d.publisher || [])[0] || '', year: d.first_publish_year ? String(d.first_publish_year) : '', src: 'ol' });
  }
  const gq = encodeURIComponent(`intitle:"${base}"` + (author ? ` inauthor:"${author}"` : ''));
  const gb = await getJson(`https://www.googleapis.com/books/v1/volumes?q=${gq}&maxResults=10&printType=books&country=GB`);
  for (const it of gb?.items || []) {
    const v = it.volumeInfo || {};
    const ids = v.industryIdentifiers || [];
    const cover = (v.imageLinks?.thumbnail || '').replace(/^http:/, 'https:');
    out.push({ title: v.title || '', authors: v.authors || [], isbn: (ids.find((x: any) => x.type === 'ISBN_13') || {}).identifier || '', pages: v.pageCount || 0, coverUrl: cover, publisher: v.publisher || '', year: (v.publishedDate || '').slice(0, 4), src: 'gb' });
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ status: 'error', error: 'POST only' }, 405);
  if (!KEY || !USER || !safeEq(req.headers.get('x-book-key') || '', KEY)) return json({ status: 'error', error: 'unauthorised' }, 401);
  const raw = await req.text();
  let text = raw;
  try { text = flat(JSON.parse(raw)); } catch { /* plain text body */ }
  const now = new Date(), today = londonDate(now);
  const parsed = parseEmail(text, today);
  if (!parsed.length) {
    console.error('book ingest: nothing recognised in email text:', JSON.stringify(text.slice(0, 200)), 'length', text.length);
    return json({ status: 'unrecognised', summary: 'No books found in that email' }, 400);
  }
  try {
    const rows = await rest(`${T}?user_id=eq.${USER}&record_key=like.wishlist_*&select=record_key,data`) as { record_key: string; data: Record<string, any> }[];
    const existing: Existing[] = rows.filter(r => r.data).map(r => ({ id: r.data.id, title: r.data.title || '', author: r.data.author || '', type: r.data.type || 'book', isbn: r.data.isbn || '', deleted: !!r.data._deleted }));
    const results: { title: string; status: string; review?: string; price?: number | null }[] = [];
    for (const p of parsed) {
      const type = p.kind === 'audible' ? 'audiobook' : 'book';
      const id = await itemId(p.orderNo, type, p.base);
      const mine = rows.find(r => r.record_key === `wishlist_${id}`);
      if (mine) { results.push({ title: p.base, status: 'duplicate' }); continue; }    // same order email again, or Pete has since deleted it: never re-added
      const cands = await lookup(p.base, p.authorHint);
      const pick = pickMatch(p, cands);
      if (p.kind === 'physical' && !pick.cand) { results.push({ title: p.base, status: 'skipped', review: 'not a book in Google Books or Open Library' }); continue; }
      const ex = findExisting(existing, pick.sure && pick.cand ? pick.cand.title : p.base, pick.author, type, pick.cand?.isbn || '');
      if (ex.hard) {
        const row = rows.find(r => r.data?.id === ex.hard!.id);
        if (row) {
          const d = { ...row.data, ownership: 'owned', updatedAt: now.toISOString() };
          if (d.price == null && p.price != null) d.price = p.price;
          if (!d.boughtOn) d.boughtOn = p.date;
          if (!d.orderNo) d.orderNo = p.orderNo;
          await rest(`${T}?on_conflict=user_id,record_key`, { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ user_id: USER, record_key: row.record_key, data: d }) });
          results.push({ title: d.title, status: 'updated', price: p.price });
          continue;
        }
      }
      const same = existing.filter(e => !e.deleted && e.type === type).length;
      const note = ex.possible.length ? `May already be in your list as "${ex.possible[0].title}"` : '';
      const item = buildItem(p, pick, id, now, same, note);
      const out = await rest(`${T}?on_conflict=user_id,record_key`, { method: 'POST', headers: { Prefer: 'resolution=ignore-duplicates,return=representation' }, body: JSON.stringify({ user_id: USER, record_key: `wishlist_${id}`, data: item }) }) as unknown[];
      existing.push({ id, title: String(item.title), author: String(item.author), type, isbn: String(item.isbn || '') });
      results.push({ title: String(item.title), status: out.length ? 'added' : 'duplicate', review: (item.importReview as any)?.reason, price: p.price });
    }
    const n = (s: string) => results.filter(r => r.status === s).length;
    const rv = results.filter(r => r.review && r.status === 'added').length;
    const summary = [n('added') ? `${n('added')} added` : '', n('updated') ? `${n('updated')} updated` : '', n('duplicate') ? `${n('duplicate')} already there` : '', n('skipped') ? `${n('skipped')} not books` : '', rv ? `${rv} to check` : ''].filter(Boolean).join(', ');
    return json({ status: 'ok', summary: summary || 'Nothing to do', results });
  } catch (e) {
    console.error('book ingest failed', String(e));
    return json({ status: 'error', error: 'write failed' }, 500);
  }
});
