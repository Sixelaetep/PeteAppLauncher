// pal-fpl-proxy
// ─────────────────────────────────────────────────────────────
// Supabase Edge Function. Proxies the official Fantasy Premier
// League public API, which has no CORS headers and so can't be
// called directly from a browser. Caches responses in ff_api_cache
// (via the service_role key, bypassing RLS) so we're not hitting
// FPL on every page load, and serves a stale copy — flagged as
// such — if FPL is unreachable rather than failing outright.
//
// Deploy (from your project root, with the Supabase CLI):
//   supabase functions deploy pal-fpl-proxy --no-verify-jwt
// --no-verify-jwt because every route here returns public FPL data
// with no per-user info — there's nothing to authenticate. Instead,
// requests must carry a shared header (see PAL_PROXY_KEY below).
//
// One-time secret, set before first deploy:
//   supabase secrets set PAL_PROXY_KEY=<a random string you pick>
// Then set the SAME value in PAL_CONFIG.FF_PROXY_KEY (pal-shared.js).
// This is a soft deterrent only: anyone who opens the app source can
// read the key, as with any client-side "secret". It stops the function URL being
// scraped cold by something that hasn't seen your app at all — it's
// not real access control, because the data behind it is already
// public on FPL's own site.
//
// v1.11 (31 Dec 2026): logs showed FPL answering this function with HTTP 403 for minutes at a time. (1) A 403 or 429 from FPL is
// not retried, and starts a 3-minute pause (row 'meta:paused' in ff_api_cache): during it a route that has a saved copy is answered from
// it (flagged stale, x-pal-note says why) without calling FPL again, so the function stops hammering FPL while it is refusing us.
// (2) x-pal-force-fresh accepts a copy younger than 45 s for fixtures (live scores), 90 s for entry routes, 5 min for everything else.
// v1.10 (31 Dec 2026): (1) x-pal-force-fresh no longer skips a copy that is under 45 seconds old (every app load and
// every launcher read was forcing a live FPL call, bursts of about 25 at a time, which FPL appears to refuse); live
// scores still refresh at their one-minute rhythm. (2) When FPL fails and the saved copy is sent, the reason is now
// logged and sent in x-pal-note ("upstream: ...") so the cause is visible. Nothing else changes.
//
// v1.9 (security review, 26 Dec 2026): fails closed. If the PAL_PROXY_KEY secret is
// not set the function now answers 503 instead of serving everyone, and the key is
// compared in constant time. Nothing else changes.
//
// v1.8 (FF-047 follow-up): FPL answered the league-table request from
// this function with HTTP 403, so the league route now sends a more browser-like
// request and, only if FPL still answers 403, a second differently-shaped one
// (variant A: Referer/Origin/Sec-Fetch-* and no page_new_entries; variant B: mobile
// User-Agent with page_new_entries=1). Any other status stops at once.
//
// v1.7 (FF-047): new route leagues-classic/:id/standings/:page — one page (50 rows)
// of a classic league's table. League id digits only, 1 to 999,999,999; page 1 to 200.
// PAL_ALLOWED_ENTRY_IDS does NOT apply to this route. Cached 15 minutes.
// v1.6 (FF-046): Access-Control-Expose-Headers for x-pal-cache / x-pal-cache-age-ms / x-pal-note.
//
// v1.5 (Suite WP1.6 part 2): every id in the path must be digits only and in a sane range
// (entry id up to 99,999,999; player id 1 to 2000; gameweek 1 to 38); optional secret
// PAL_ALLOWED_ENTRY_IDS (comma-separated FPL entry ids) restricts the entry routes;
// rejected requests are answered 400 / 403 BEFORE the cache or FPL are touched.
// v1.4: x-pal-force-fresh header skips the cache-freshness check for one request.
// v1.3 (FF-008 follow-up): a 404 on the transfers route is an empty result, not an error.
// v1.2 (FF-008): entry/:id/transfers. v1.1: browser-like headers, one retry, richer errors.
// v1.0 (FF-002): initial build — bootstrap-static, fixtures, entry, entry picks, element-summary.
// ─────────────────────────────────────────────────────────────

import { createClient } from 'npm:@supabase/supabase-js@2';

const FPL_BASE = 'https://fantasy.premierleague.com/api';
const UPSTREAM_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'en-GB,en;q=0.9',
};

async function fetchWithRetry(url: string): Promise<Response> {
  try {
    const res = await fetch(url, { headers: UPSTREAM_HEADERS });
    if (res.ok) return res;
    // v1.11: a refusal (403/429) is not retried; the caller pauses live calls for a few minutes
    if (res.status === 403 || res.status === 429) throw new Error(`FPL returned HTTP ${res.status} (refused, not retried)`);
    // Non-2xx but FPL did respond — one retry in case it's transient
    // (rate limit, brief upstream hiccup), then surface the real status.
    await new Promise((r) => setTimeout(r, 500));
    const retry = await fetch(url, { headers: UPSTREAM_HEADERS });
    if (retry.ok) return retry;
    throw new Error(`FPL returned HTTP ${retry.status} (after retry)`);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('FPL returned HTTP')) throw err;
    // Network-level failure (DNS, timeout, connection refused) rather
    // than an HTTP error response — one retry, then give up with a
    // distinguishable error message.
    await new Promise((r) => setTimeout(r, 500));
    try {
      const retry = await fetch(url, { headers: UPSTREAM_HEADERS });
      if (retry.ok) return retry;
      throw new Error(`FPL returned HTTP ${retry.status} (after network-error retry)`);
    } catch (err2) {
      throw new Error(`Network-level failure reaching FPL (after retry): ${String(err2)}`);
    }
  }
}


// v1.8: league tables only. Not a retry loop: each variant is tried once,
// and only a 403 moves on to the next one.
const LEAGUE_VARIANTS = (id: string, page: string) => [
  {
    name: 'A',
    url: `${FPL_BASE}/leagues-classic/${id}/standings/?page_standings=${page}`,
    headers: {
      ...UPSTREAM_HEADERS,
      'Referer': 'https://fantasy.premierleague.com/leagues',
      'Origin': 'https://fantasy.premierleague.com',
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Dest': 'empty',
    } as Record<string, string>,
  },
  {
    name: 'B',
    url: `${FPL_BASE}/leagues-classic/${id}/standings/?page_standings=${page}&page_new_entries=1`,
    headers: {
      ...UPSTREAM_HEADERS,
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      'Referer': 'https://fantasy.premierleague.com/',
    } as Record<string, string>,
  },
];
async function fetchLeagueStandings(id: string, page: string): Promise<Response> {
  const tried: string[] = [];
  for (const v of LEAGUE_VARIANTS(id, page)) {
    let res: Response;
    try {
      res = await fetch(v.url, { headers: v.headers });
    } catch (err) {
      throw new Error(`Network-level failure reaching FPL for the league table: ${String(err)}`);
    }
    if (res.ok) return res;
    tried.push(`${v.name}=${res.status}`);
    if (res.status !== 403) throw new Error(`FPL returned HTTP ${res.status} for the league table (variant ${v.name})`);
  }
  throw new Error(`FPL returned HTTP 403 for the league table on every request shape tried (${tried.join(', ')})`);
}

// route key -> [upstream path builder, cache TTL in ms]
const SIX_HOURS = 6 * 60 * 60 * 1000;
const FIFTEEN_MIN = 15 * 60 * 1000;
const PAUSE_MS = 3 * 60 * 1000;   // v1.11: after FPL refuses us (403/429), no live calls for this long
function forceMinAge(key: string): number {   // v1.11: a forced read still uses a copy younger than this
  if (key === 'fixtures') return 45 * 1000;
  if (key.startsWith('entry:')) return 90 * 1000;
  return 5 * 60 * 1000;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-pal-key, x-pal-force-fresh',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Expose-Headers': 'x-pal-cache, x-pal-cache-age-ms, x-pal-note',
};

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', ...extraHeaders },
  });
}

// v1.9: constant-time comparison
function sameKey(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  let d = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i++) d |= (ea[i] || 0) ^ (eb[i] || 0);
  return d === 0;
}

// v1.5: id validation. Digits only (no signs, spaces, dots, encoded
// slashes) and within a sane range, so only real FPL ids reach the
// cache key and the upstream URL.
function isId(s: string | undefined, min: number, max: number): boolean {
  if (typeof s !== 'string' || !/^\d{1,9}$/.test(s)) return false;
  const n = Number(s);
  return n >= min && n <= max;
}
const ENTRY_MAX = 99999999;
const PLAYER_MAX = 2000;
const GW_MAX = 38;
const LEAGUE_MAX = 999999999;   // v1.7
const LEAGUE_PAGE_MAX = 200;    // v1.7

// Returns null when the route is fine, otherwise the response to send.
function checkRoute(route: string[], allowedEntries: string[] | null): Response | null {
  if (route[0] === 'entry' && route.length >= 2) {
    if (!isId(route[1], 1, ENTRY_MAX)) return jsonResponse({ error: 'bad entry id' }, 400);
    if (route.length === 4 && route[2] === 'picks' && !isId(route[3], 1, GW_MAX)) {
      return jsonResponse({ error: 'bad gameweek' }, 400);
    }
    if (allowedEntries && !allowedEntries.includes(String(Number(route[1])))) {
      return jsonResponse({ error: 'entry not allowed' }, 403);
    }
  } else if (route[0] === 'element-summary' && route.length === 2) {
    if (!isId(route[1], 1, PLAYER_MAX)) return jsonResponse({ error: 'bad player id' }, 400);
  } else if (route[0] === 'leagues-classic' && (route.length === 3 || route.length === 4)) {
    // v1.7
    if (!isId(route[1], 1, LEAGUE_MAX)) return jsonResponse({ error: 'bad league id' }, 400);
    if (route.length === 4 && !isId(route[3], 1, LEAGUE_PAGE_MAX)) return jsonResponse({ error: 'bad page' }, 400);
  }
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  // Shared-header check (v1.9: fails closed, constant-time).
  const expectedKey = Deno.env.get('PAL_PROXY_KEY');
  if (!expectedKey) return jsonResponse({ error: 'PAL_PROXY_KEY secret is not set on this function' }, 503);
  const gotKey = req.headers.get('x-pal-key') || '';
  if (!sameKey(gotKey, expectedKey)) {
    return jsonResponse({ error: 'unauthorized' }, 401);
  }

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  );

  const url = new URL(req.url);
  // Strip the function's own path prefix so routing below works
  // whether it's invoked as .../pal-fpl-proxy/bootstrap or with any
  // other mount path the Supabase gateway uses.
  const parts = url.pathname.split('/').filter(Boolean);
  const fnIdx = parts.indexOf('pal-fpl-proxy');
  const route = parts.slice(fnIdx + 1); // e.g. ['entry', '2510199', 'picks', '6']

  // v1.5: reject malformed ids and (when configured) other managers
  // before the cache or FPL are touched.
  const allowedRaw = Deno.env.get('PAL_ALLOWED_ENTRY_IDS');
  const allowedEntries = allowedRaw
    ? allowedRaw.split(',').map((x) => x.trim()).filter(Boolean).map((x) => String(Number(x)))
    : null;
  const rejected = checkRoute(route, allowedEntries);
  if (rejected) return rejected;

  let upstreamPath: string | null = null;
  let cacheKey: string | null = null;
  let ttl = SIX_HOURS;

  if (route[0] === 'bootstrap' && route.length === 1) {
    upstreamPath = '/bootstrap-static/';
    cacheKey = 'bootstrap';
    ttl = SIX_HOURS;
  } else if (route[0] === 'fixtures' && route.length === 1) {
    upstreamPath = '/fixtures/';
    cacheKey = 'fixtures';
    ttl = SIX_HOURS;
  } else if (route[0] === 'entry' && route.length === 2) {
    const id = route[1];
    upstreamPath = `/entry/${id}/`;
    cacheKey = `entry:${id}`;
    ttl = FIFTEEN_MIN;
  } else if (route[0] === 'entry' && route.length === 4 && route[2] === 'picks') {
    const [, id, , gw] = route;
    upstreamPath = `/entry/${id}/event/${gw}/picks/`;
    cacheKey = `entry:${id}:picks:${gw}`;
    ttl = FIFTEEN_MIN;
  } else if (route[0] === 'element-summary' && route.length === 2) {
    const id = route[1];
    upstreamPath = `/element-summary/${id}/`;
    cacheKey = `element-summary:${id}`;
    ttl = SIX_HOURS;
  } else if (route[0] === 'leagues-classic' && (route.length === 3 || route.length === 4) && route[2] === 'standings') {
    // v1.7 (FF-047): one page of a classic league table
    const id = String(Number(route[1]));   // normalised so "007" and "7" share one cache row
    const page = route.length === 4 ? String(Number(route[3])) : '1';
    upstreamPath = `/leagues-classic/${id}/standings/?page_standings=${page}&page_new_entries=1`;
    cacheKey = `league:${id}:standings:${page}`;
    ttl = FIFTEEN_MIN;
  } else if (route[0] === 'entry' && route.length === 3 && route[2] === 'transfers') {
    const id = route[1];
    upstreamPath = `/entry/${id}/transfers/`;
    cacheKey = `entry:${id}:transfers`;
    ttl = FIFTEEN_MIN;
  }

  if (!upstreamPath || !cacheKey) {
    return jsonResponse({ error: 'unknown route', route: route.join('/') }, 404);
  }

  // Check cache first — unless the client explicitly asked for a
  // guaranteed-fresh result (an explicit user refresh, not a passive
  // load), in which case skip straight to a live fetch below.
  // v1.10: "fresh" still accepts a copy younger than FORCE_MIN_AGE_MS.
  const forceFresh = req.headers.get('x-pal-force-fresh') === '1';

  const { data: cached } = await supabase
    .from('ff_api_cache')
    .select('payload, fetched_at')
    .eq('route', cacheKey)
    .maybeSingle();

  const ageMs = cached ? Date.now() - new Date(cached.fetched_at).getTime() : Infinity;
  const cacheIsFresh = !!cached && ageMs < (forceFresh ? Math.min(ttl, forceMinAge(cacheKey)) : ttl);
  if (cacheIsFresh) {
    return jsonResponse(cached!.payload, 200, { 'x-pal-cache': 'hit' });
  }

  // v1.11: FPL refused us a moment ago: serve the saved copy without calling again (if there is one).
  if (cached) {
    const { data: pz } = await supabase.from('ff_api_cache').select('payload').eq('route', 'meta:paused').maybeSingle();
    const until = pz && pz.payload && Number((pz.payload as { until?: number }).until);
    if (until && until > Date.now()) {
      return jsonResponse(cached.payload, 200, {
        'x-pal-cache': 'stale',
        'x-pal-cache-age-ms': String(ageMs),
        'x-pal-note': 'upstream: paused after FPL refused us, retrying at ' + new Date(until).toISOString().slice(11, 16) + ' UTC',
      });
    }
  }

  // Cache missing or stale — try FPL live.
  try {
    const upstream = cacheKey.startsWith('league:')
      ? await fetchLeagueStandings(cacheKey.split(':')[1], cacheKey.split(':')[3])   // v1.8
      : await fetchWithRetry(FPL_BASE + upstreamPath);
    const payload = await upstream.json();

    await supabase.from('ff_api_cache').upsert({
      route: cacheKey,
      payload,
      fetched_at: new Date().toISOString(),
    });

    return jsonResponse(payload, 200, { 'x-pal-cache': 'miss' });
  } catch (err) {
    // FPL's entry-level endpoints return a 404 when there's genuinely no data yet — e.g. a
    // manager who hasn't made any transfers this season — rather than an empty array.
    // For the transfers route specifically, treat a 404 as "zero transfers".
    if (cacheKey.endsWith(':transfers') && err instanceof Error && /HTTP 404/.test(err.message)) {
      const emptyPayload: unknown[] = [];
      await supabase.from('ff_api_cache').upsert({
        route: cacheKey, payload: emptyPayload, fetched_at: new Date().toISOString(),
      });
      return jsonResponse(emptyPayload, 200, { 'x-pal-cache': 'miss', 'x-pal-note': 'no-transfers-yet' });
    }

    // v1.10: say why FPL failed (log line and x-pal-note), whether or not there is a saved copy.
    const why = String(err instanceof Error ? err.message : err).replace(/[^\x20-\x7E]/g, ' ').slice(0, 160);
    console.error(`pal-fpl-proxy: ${cacheKey} upstream failed: ${why}`);
    if (/HTTP (403|429)/.test(why)) {   // v1.11: pause live calls
      try { await supabase.from('ff_api_cache').upsert({ route: 'meta:paused', payload: { until: Date.now() + PAUSE_MS }, fetched_at: new Date().toISOString() }); } catch (_e) { /* the pause is best effort */ }
    }

    // FPL unreachable or errored after retry — fall back to whatever's
    // cached, however stale, rather than failing outright.
    if (cached) {
      return jsonResponse(cached.payload, 200, {
        'x-pal-cache': 'stale',
        'x-pal-cache-age-ms': String(Date.now() - new Date(cached.fetched_at).getTime()),
        'x-pal-note': 'upstream: ' + why,
      });
    }
    console.error(`pal-fpl-proxy: ${cacheKey} failed with no cache to fall back on: ${String(err)}`);
    return jsonResponse({ error: 'FPL unreachable and no cache available', detail: String(err), route: cacheKey }, 502);
  }
});
