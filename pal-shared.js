/**
 * pal-shared.js (bundle 1.9.0, see section 5) — pal-config + pal-sync + pal-utils + pal-contract, concatenated in that order
 * (config sets window.PAL_CONFIG before sync/utils use it). Loaded as
 * <script src="pal-shared.js?v=X.X">. Edit a section in place.
 * Version history and design notes: PeteAppsChangeLog.md -> "pal-shared.js"
 * (the long per-version header notes were moved there verbatim, no code changed).
 */

// SECTION 1 of 4 — originally pal-config.js

/**
 * pal-config v1.2 — single source of app configuration (Supabase anon credentials,
 * pal-fpl-proxy header, TMDB tokens, KNOWN_USERS). History: PeteAppsChangeLog.md.
 */
window.PAL_CONFIG = {

  // ── Supabase credentials ──────────────────────────────────
  // These are your anon (public) keys — safe to use client-side
  // because Row Level Security is enabled on all tables.
  // Only one place to update if you ever rotate the key.
  SB_URL: 'https://gnzxsbbmfwmtkqidxgoj.supabase.co',
  SB_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImduenhzYmJtZndtdGtxaWR4Z29qIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODE3MjE0OTAsImV4cCI6MjA5NzI5NzQ5MH0.Jr-EiAdmpwuj69tJ7zRK22L7I2oiQaO3oWnu1uB915A',

  // ── Fantasy Football Tracker — pal-fpl-proxy shared header ──
  // Must match the PAL_PROXY_KEY secret set on the pal-fpl-proxy
  // Edge Function. Edit this one value here, once — you do NOT
  // need to re-enter it every time a new fantasy-football-tracker.html
  // is delivered.
  FF_PROXY_KEY: 'K9v#R2m!X7p@L4q$T8wZ',

  // ── Film & TV Tracker — TMDB credentials ─────────────────────
  // TMDB_READ_TOKEN (v4 auth, Bearer token) is what film-tv-tracker.html
  // actually sends on every request. TMDB_API_KEY (v3 key) is kept for
  // reference only — not currently used by any app.
  TMDB_API_KEY: 'bab49adcb39449717588da9fedf1b6d2',
  TMDB_READ_TOKEN: 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJiYWI0OWFkY2IzOTQ0OTcxNzU4OGRhOWZlZGYxYjZkMiIsIm5iZiI6MTczNjcwNzUzNS45NTUwMDAyLCJzdWIiOiI2Nzg0MGRjZmM1ZDJlOTZlMjY3YjliMWEiLCJzY29wZXMiOlsiYXBpX3JlYWQiXSwidmVyc2lvbiI6MX0.aCbl2u57im1rRU6M5yhl9Z-wjXGxt6wN3F3WPHFAmuY',

  // ── Known users ───────────────────────────────────────────
  // Maps Supabase Auth user_id → display info.
  // Add or remove users here — no other file needs editing.
  KNOWN_USERS: {
    'd3203136-833d-405b-9a48-13d7045df4fd': {
      name:   'Pete',
      avatar: '👨',
      color:  'var(--accent)',
      key:    'pete',
      isPete: true
    },
    '0e5607ff-7bc8-420e-92c6-fa82b680a0f0': {
      name:   'Lex',
      avatar: '👩',
      color:  'var(--accent4)',
      key:    'lex',
      isPete: false
    }
  }

};

// ══════════════════════════════════════════════════════════════════
// SECTION 2 of 4 — originally pal-sync.js
// ══════════════════════════════════════════════════════════════════

/**
 * pal-sync v1.13 — shared Supabase sync helper. Rows are { user_id, record_key, data, updated_at };
 * never touches an app's own localStorage or data model. Needs window.PAL_CONFIG (SB_URL, SB_KEY).
 * Key behaviours (full per-version history in PeteAppsChangeLog.md -> "pal-sync section"):
 *  - pull() merges last-write-wins with tombstones; merged can contain _deleted:true records,
 *    so apps must filter them at render time.
 *  - upsert() that fails with 401 is queued (persisted) and flushed on the next session arrival.
 *  - fetchTableRows() pages 1,000 rows at a time; opts.shared reads/writes shared tables.
 *  - compactTombstones() is the only sanctioned hard DELETE. storageUsage()/cacheSet() are quota helpers.
 */
window.PalSync = (function () {

  let _token  = null;
  let _userId = null;
  let _listenerAttached = false;
  let _sessionCallbacks  = [];   // fns called with (token, userId) on every PAL_SESSION/PAL_UNLOCKED
  let _retryFlushCallbacks = []; // fns called with ({flushed, stillQueued}) after an auto-flush attempt
  let _retryQueue = [];          // [{ tableName, prefix, id, data }] — queued upsert()s awaiting a fresh session

  // v1.9: the queue survives tab close / iframe eviction by mirroring to
  // localStorage on every change. Entries are plain serialisable objects
  // (tableName + prefix instead of a live table() reference); the flush
  // reconstructs a table() on demand. Shared across the whole origin by
  // design — any app with a live session can flush any app's strays.
  const RETRY_QUEUE_KEY = 'pal_retry_queue_v1';

  function _persistRetryQueue() {
    try {
      if (_retryQueue.length) localStorage.setItem(RETRY_QUEUE_KEY, JSON.stringify(_retryQueue));
      else localStorage.removeItem(RETRY_QUEUE_KEY);
    } catch (e) { /* storage full/unavailable — queue still works in-memory for this page's lifetime */ }
  }

  function _rehydrateRetryQueue() {
    try {
      const raw = localStorage.getItem(RETRY_QUEUE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        _retryQueue = parsed.filter(function (q) {
          return q && typeof q.tableName === 'string' && q.id !== undefined && q.data !== undefined;
        });
      }
    } catch (e) { /* corrupt entry — start clean rather than wedge every app on the origin */ _retryQueue = []; }
  }
  _rehydrateRetryQueue();

  // Every 401 upsert lands here (see table().upsert() below); flushed
  // automatically the next time a session arrives via _onSessionArrived,
  // so ordinary apps never need to call this directly. Re-read the stored
  // queue first so a queue written by another app moments ago isn't
  // clobbered by this app's stale in-memory copy.
  function _queueForRetry(tableName, prefix, id, data, shared) {
    _rehydrateRetryQueue();
    _retryQueue = _retryQueue.filter(function (q) {
      return !(q.tableName === tableName && (q.prefix || '') === (prefix || '') && !!q.shared === !!shared && q.id === id);
    });
    _retryQueue.push({ tableName: tableName, prefix: prefix || '', id: id, data: data, shared: !!shared });
    _persistRetryQueue();
  }

  function retryQueueLength() { return _retryQueue.length; }

  // Re-attempts every queued upsert. Safe to call with an empty queue or
  // no session (no-op). A record that fails again with a 401 is re-queued
  // by upsert()'s own 401 path; any other failure is dropped, same as any
  // other failed upsert (unchanged v1.8 behaviour).
  async function flushRetryQueue() {
    _rehydrateRetryQueue(); // pick up strays queued by other apps on this origin
    if (!_retryQueue.length || !hasSession()) return { flushed: 0, stillQueued: _retryQueue.length };
    const queue = _retryQueue; _retryQueue = [];
    _persistRetryQueue();
    let flushed = 0;
    for (const q of queue) {
      try { await table(q.tableName, { prefix: q.prefix, shared: !!q.shared }).upsert(q.id, q.data); flushed++; }
      catch (e) { /* 401 → upsert() re-queued (and re-persisted) it; other errors dropped as documented */ }
    }
    return { flushed: flushed, stillQueued: _retryQueue.length };
  }

  // Common tail for both session-arrival paths (postMessage and
  // setSession()): fire the app's own onSession callbacks first, then
  // attempt a retry-queue flush and report the outcome to anyone
  // listening via opts.onRetryFlushed. Ordering matters — an app's
  // onSession handler typically does its first pull() before anything
  // else, so the queue gets a real chance to flush against a live
  // session rather than racing it.
  function _onSessionArrived() {
    _sessionCallbacks.forEach(function (fn) { fn(_token, _userId); });
    if (_retryQueue.length) {
      flushRetryQueue().then(function (result) {
        _retryFlushCallbacks.forEach(function (fn) { fn(result); });
      });
    }
  }

  // ── Session (PAL_SESSION / PAL_UNLOCKED, with origin guard) ──────────
  // Call once at startup. onSession fires every time a session arrives
  // (including re-auth after expiry). onNoSession fires once if nothing
  // arrives within noSessionMs (default 3000) — apps use this to show a
  // "not connected" banner, same as every app already does. onRetryFlushed
  // (optional, v1.8) fires after every session arrival that had queued
  // retries to attempt — apps can use it to log/display the outcome.
  function initSession(opts) {
    opts = opts || {};
    if (!_listenerAttached) {
      _listenerAttached = true;
      window.addEventListener('message', function (e) {
        if (e.origin !== window.location.origin) return;
        if (e.data && (e.data.type === 'PAL_SESSION' || e.data.type === 'PAL_UNLOCKED')) {
          _token  = e.data.access_token || null;
          _userId = e.data.user_id || null;
          if (_token && _userId) _onSessionArrived();
        }
      });
    }
    if (opts.onSession) _sessionCallbacks.push(opts.onSession);
    if (opts.onRetryFlushed) _retryFlushCallbacks.push(opts.onRetryFlushed);
    if (opts.onNoSession) {
      setTimeout(function () {
        if (!_token) opts.onNoSession();
      }, opts.noSessionMs || 3000);
    }
  }

  function hasSession() { return !!(_token && _userId); }
  function getUserId()  { return _userId; }

  // Feed in a session obtained outside the PAL_SESSION postMessage flow
  // (e.g. a standalone email/password login). Triggers the same
  // onSession callbacks as a normal PAL_SESSION arrival, so callers that
  // pull-on-first-session don't need a separate code path for this.
  function setSession(token, userId) {
    _token  = token || null;
    _userId = userId || null;
    if (_token && _userId) _onSessionArrived();
  }

  // Plain-English translation of a sync failure's HTTP status, shared
  // across every app so error messages read the same everywhere (v1.8 —
  // lifted out of Gym Tracker's local syncErrorHint(), which was the
  // only app that had one).
  function errorHint(status, message) {
    if (status === 401) return 'session token invalid or expired — reopen the app via the launcher to refresh it';
    if (status === 404) return 'table not found — the matching Supabase table may not have been created yet (check the SQL setup)';
    if (status === 403) return 'access denied — check the RLS policy on this table';
    return message || ('HTTP ' + status);
  }


  // ── Low-level REST wrapper ────────────────────────────────────────
  // extraHeaders (optional, v1.9): merged over the defaults — used by the
  // paginated fetchTableRows() for Range/Prefer. No existing caller passes
  // it, so all prior behaviour is unchanged.
  async function sbFetch(path, method, body, extraHeaders) {
    method = method || 'GET';
    const headers = {
      'apikey':        window.PAL_CONFIG.SB_KEY,
      'Authorization': 'Bearer ' + _token,
      'Content-Type':  'application/json',
      'Prefer':        method === 'PATCH' ? 'return=representation'
                       : method === 'DELETE' ? 'return=minimal' : ''
    };
    if (extraHeaders) Object.keys(extraHeaders).forEach(function (k) { headers[k] = extraHeaders[k]; });
    const opts = { method: method, headers: headers };
    if (body) opts.body = JSON.stringify(body);
    return fetch(window.PAL_CONFIG.SB_URL + '/rest/v1' + path, opts);
  }

  // ── Fetch all rows in a table once ─────────────────────────────────
  // For apps with several record kinds sharing one table (e.g. On
  // Budget's 7 kinds under one table), fetch once and pass the result
  // into each table() instance's pull() as preFetchedRows, instead of
  // each instance doing its own identical full-table GET.
  // v1.9: paginated. PostgREST caps a single response at 1,000 rows by
  // default, and an over-cap fetch doesn't error — it silently truncates,
  // which pull() would then misread as "those records aren't in cloud".
  // Pages are ordered by record_key (stable pagination needs a total
  // order) and the loop is driven by the Content-Range total rather than
  // page size, so it stays correct even if the server's max-rows is ever
  // configured below our requested page size. A table that fits in one
  // page costs exactly one request, same as before.
  // v1.12: opts.shared — see changelog. Default (no opts) is unchanged.
  // v1.15.0 (PERF-002): changed-rows pull. The first read of a table in a page session is the full read below, and its rows are kept in memory. Later
  // reads of the same table ask only for rows with updated_at after the newest one already held (minus a 2-minute overlap) and merge them into the held
  // rows, so a 60-second poll costs one tiny request instead of the whole table. Needs the server-side updated_at trigger (supabase/migrations/002).
  // A full read is forced again after 30 minutes, after tombstone compaction, on any error, for opts.full, and always when the switch is off:
  // localStorage pal_delta_off = '1' or window.PAL_DELTA_PULL === false. Held rows are never written to localStorage.
  const _deltaCache = {};
  const DELTA_FULL_EVERY_MS = 30 * 60000, DELTA_OVERLAP_MS = 2 * 60000;
  function _deltaOn() {
    try { if (window.PAL_DELTA_PULL === false || localStorage.getItem('pal_delta_off') === '1') return false; } catch (e) {}
    return true;
  }
  function _deltaRows(c) { return Object.keys(c.rows).map(function (k) { return c.rows[k]; }); }
  async function fetchTableRows(tableName, opts) {
    if (!hasSession()) return [];
    const shared = !!(opts && opts.shared);
    const ck = tableName + '|' + _userId + '|' + (shared ? 's' : 'u');
    const c = _deltaCache[ck];
    if (_deltaOn() && !(opts && opts.full) && c && c.since && Date.now() - c.fullAt < DELTA_FULL_EVERY_MS) {
      try {
        const since = new Date(Date.parse(c.since) - DELTA_OVERLAP_MS).toISOString();
        const part = await _fetchRowsPaged(tableName, shared, '&updated_at=gt.' + encodeURIComponent(since));
        part.forEach(function (r) {
          const k = (shared ? r.user_id + '|' : '') + r.record_key;
          c.rows[k] = r;
          if (r.updated_at && (!c.since || r.updated_at > c.since)) c.since = r.updated_at;
        });
        return _finishRows(_deltaRows(c), shared);
      } catch (e) { delete _deltaCache[ck]; /* fall through to a full read */ }
    }
    const all = await _fetchRowsPaged(tableName, shared, '');
    if (_deltaOn()) {
      const nc = { rows: {}, since: '', fullAt: Date.now() };
      all.forEach(function (r) { nc.rows[(shared ? r.user_id + '|' : '') + r.record_key] = r; if (r.updated_at && r.updated_at > nc.since) nc.since = r.updated_at; });
      _deltaCache[ck] = nc;
    }
    return _finishRows(all, shared);
  }
  function _finishRows(all, shared) {
    all = all.slice().sort(function (a, b) { return a.record_key < b.record_key ? -1 : a.record_key > b.record_key ? 1 : 0; });
    if (shared) {
      // Two users can each hold a row for the same record_key (e.g. both
      // wrote '__settings__' before sharing was wired up). Keep the newest.
      const byKey = {};
      all.forEach(function (r) {
        const cur = byKey[r.record_key];
        if (!cur || (r.updated_at || '') > (cur.updated_at || '')) byKey[r.record_key] = r;
      });
      all = Object.keys(byKey).sort().map(function (k) { return byKey[k]; });
    }
    return all;
  }
  async function _fetchRowsPaged(tableName, shared, extraFilter) {
    const PAGE = 1000;
    const basePath = shared
      ? '/' + tableName + '?select=user_id,record_key,data,updated_at&order=record_key.asc,user_id.asc' + extraFilter
      : '/' + tableName + '?user_id=eq.' + _userId +
        '&select=record_key,data,updated_at&order=record_key.asc' + extraFilter;
    let all = [];
    for (;;) {
      const res = await sbFetch(basePath, 'GET', null, {
        'Range-Unit': 'items',
        'Range':      all.length + '-' + (all.length + PAGE - 1),
        'Prefer':     'count=exact'
      });
      if (!res.ok) { try { if (window.PalLog && res.status !== 401) window.PalLog.record('sync', 'pull ' + tableName + ': HTTP ' + res.status, ''); } catch (x) {} const err = new Error(res.status + ' ' + (await res.text())); err.status = res.status; throw err; }
      const page = await res.json();
      all = all.concat(page);
      // Content-Range: "0-999/2345" (or "*/0" for an empty table).
      const cr = res.headers.get('Content-Range') || '';
      const total = parseInt(cr.split('/')[1], 10);
      if (isNaN(total) || all.length >= total) break;   // done, or header unavailable — what we have is what one request yields (pre-v1.9 behaviour)
      if (!page.length) {                               // server says more rows exist but returned none — bail loudly rather than loop forever
        const err = new Error('pagination stalled fetching ' + tableName + ' (' + all.length + ' of ' + total + ' rows)');
        err.status = 500; throw err;
      }
    }
    return all;
  }

  // ── Tombstone compaction (v1.10) ─────────────────────────────────
  // Shared WHERE for both functions: this user's rows, tombstoned, and
  // older than the cutoff. olderThanDays defaults to 90 and is clamped
  // to a 30-day floor — below that, a rarely-used device could plausibly
  // still be relying on the tombstone to learn about the delete.
  function _compactFilter(tableName, olderThanDays) {
    const days = Math.max(30, olderThanDays || 90);
    const cutoff = new Date(Date.now() - days*86400000).toISOString();
    return '/' + tableName + '?user_id=eq.' + _userId +
           '&data->>_deleted=eq.true&updated_at=lt.' + encodeURIComponent(cutoff);
  }

  // How many tombstones WOULD be removed — zero-row GET, count from the
  // Content-Range header. Always call this first and show the number.
  async function countCompactableTombstones(tableName, olderThanDays) {
    if (!hasSession()) return { count: 0 };
    const res = await sbFetch(_compactFilter(tableName, olderThanDays) + '&select=record_key', 'GET', null, {
      'Range-Unit': 'items', 'Range': '0-0', 'Prefer': 'count=exact'
    });
    if (!res.ok) { const err = new Error(res.status + ' ' + (await res.text())); err.status = res.status; throw err; }
    const total = parseInt((res.headers.get('Content-Range') || '').split('/')[1], 10);
    return { count: isNaN(total) ? 0 : total };
  }

  // The hard DELETE. Same filter, so it can never touch a live row or a
  // recent tombstone. Returns the server-reported removed count when
  // available (Content-Range with count=exact), else null — callers can
  // re-count to verify.
  async function compactTombstones(tableName, olderThanDays) {
    if (!hasSession()) return { deleted: 0 };
    const res = await sbFetch(_compactFilter(tableName, olderThanDays), 'DELETE', null, {
      'Prefer': 'return=minimal,count=exact'
    });
    if (!res.ok) { const err = new Error(res.status + ' ' + (await res.text())); err.status = res.status; throw err; }
    Object.keys(_deltaCache).forEach(function (k) { if (k.indexOf(tableName + '|') === 0) delete _deltaCache[k]; });   // v1.15.0: rows were removed server-side; read in full next time
    const total = parseInt((res.headers.get('Content-Range') || '').split('/')[1], 10);
    return { deleted: isNaN(total) ? null : total };
  }

  // ── Per-table helper ──────────────────────────────────────────────
  // tableName: the Supabase table (record_key + jsonb data + updated_at,
  // RLS scoped to auth.uid() = user_id — see the reference tables already
  // set up for Claim Tracker / On Budget / Test & Issues / Gym Tracker).
  //
  // opts.prefix (optional): if a table holds more than one record kind
  // under the same table (e.g. Test & Issues' 'app_'/'issue_' prefixes),
  // scope this instance to one kind. record_key becomes prefix + id.
  // Create one table() instance per kind sharing the same tableName.
  function table(tableName, opts) {
    const prefix = (opts && opts.prefix) || '';
    const shared = !!(opts && opts.shared);   // v1.12 — see changelog

    // PATCH first (matches existing row for this user_id + record_key);
    // POST if nothing matched. Throws on failure so callers can log it.
    // id: the record's own id — record_key sent to Supabase is prefix + id.
    // v1.8: a 401 here is now also queued automatically via _queueForRetry,
    // in addition to being thrown as before — existing callers that catch
    // and log the error see identical behaviour; the queue is purely
    // additive and flushes itself on the next session arrival.
    async function upsert(id, data) {
      if (!hasSession()) return;
      const recordKey = prefix + id;
      const row = { user_id: _userId, record_key: recordKey, data: data, updated_at: new Date().toISOString() };
      // Shared: match by record_key only (either user's row) and never
      // send user_id on the PATCH, so ownership of the row is untouched.
      const patchPath = shared
        ? '/' + tableName + '?record_key=eq.' + encodeURIComponent(recordKey)
        : '/' + tableName + '?user_id=eq.' + _userId + '&record_key=eq.' + encodeURIComponent(recordKey);
      const patchBody = shared ? { data: data, updated_at: row.updated_at } : row;
      try {
        const patch = await sbFetch(patchPath, 'PATCH', patchBody);
        if (patch.ok) {
          const body = await patch.json();
          if (Array.isArray(body) && body.length === 0) {
            const post = await sbFetch('/' + tableName, 'POST', row);
            if (!post.ok) { const err = new Error('POST failed: ' + (await post.text())); err.status = post.status; throw err; }
          }
        } else {
          const err = new Error('PATCH failed: ' + (await patch.text())); err.status = patch.status; throw err;
        }
      } catch (err) {
        if (err && err.status === 401) _queueForRetry(tableName, prefix, id, data, shared);
        try { if (window.PalLog && !(err && err.status === 401)) window.PalLog.record('sync', 'push ' + tableName + ': ' + (err && err.status ? 'HTTP ' + err.status : String(err && err.message || err).slice(0, 60)), ''); } catch (x) {}   // 1.13.0: failure noted for the Device check; never changes what the app sees
        throw err;
      }
    }

    // Soft-delete: upsert the same record with _deleted:true baked into
    // its data, rather than a hard DELETE. Keeps the row visible to other
    // devices so their next pull removes it locally too, instead of
    // silently vanishing (the exact bug this library exists to prevent).
    // updatedAtField: name of the timestamp field to stamp on the
    // tombstone (default 'updated_at'). Every camelCase app so far
    // (Test & Issues, Gym Tracker, Fortnight Tracker, Reading Tracker)
    // has worked around this by never calling tombstone() at all —
    // building the dead record manually instead, since the old hardcoded
    // snake_case stamp wouldn't refresh the field their own merge reads.
    // That workaround still works, this just means it's no longer needed.
    async function tombstone(id, currentData, updatedAtField) {
      updatedAtField = updatedAtField || 'updated_at';
      const dead = Object.assign({}, currentData, { _deleted: true });
      dead[updatedAtField] = new Date().toISOString();
      await upsert(id, dead);
    }

    // Bidirectional last-write-wins merge, tombstone-aware, pushes
    // local-only live records up. This is the canonical pattern — same
    // logic regardless of which app or table calls it.
    //
    // localRecords: current array of the app's local records. Each must
    //   have an id field (default 'id') and may have a timestamp field
    //   (default 'updated_at') / _deleted.
    // idField: name of the id field on each record (default 'id').
    // updatedAtField: name of the last-modified timestamp field on each
    //   record (default 'updated_at'). Must match whatever field name
    //   the calling app actually stamps — a mismatch here means every
    //   comparison silently evaluates false and incoming updates never
    //   win, which is exactly what happened before this was configurable.
    // preFetchedRows: optional — if you've already called
    //   PalSync.fetchTableRows(tableName) (e.g. once per pull cycle for
    //   an app with several record kinds sharing one table), pass the
    //   result here to skip this instance's own network fetch.
    //
    // Returns { merged, pushedCount, retriedDeleteCount, rows, skipped }:
    //   merged      — final record array. v1.11: NO LONGER strips every
    //                 _deleted:true record — only ones the cloud has
    //                 independently confirmed (its own row for that id
    //                 also carries _deleted:true) are gone, and those are
    //                 removed earlier in this function, not here. An
    //                 unconfirmed local tombstone stays in merged so the
    //                 calling app's local array keeps remembering the
    //                 deletion across pulls instead of forgetting it
    //                 after one cycle. The app should replace its local
    //                 array with this either way, same as always — but
    //                 must filter !record._deleted at render/calc time
    //                 (the suite-wide documented pattern) since merged
    //                 can now legitimately contain tombstones.
    //   pushedCount — how many local-only (unknown-to-cloud) records were
    //                 pushed to cloud.
    //   retriedDeleteCount — v1.11: how many unconfirmed local tombstones
    //                 (id already exists in cloud, just not yet marked
    //                 deleted there) were re-pushed this pull.
    //   rows        — ALL rows fetched from the table, unfiltered by
    //                 prefix — for callers that keep another record kind
    //                 alongside this one (e.g. Test & Issues' '__meta__',
    //                 or Claim Tracker's '__settings__', neither of
    //                 which carry an id field so this merge ignores them
    //                 automatically either way).
    //   skipped     — true if there's no session; merged === localRecords.
    async function pull(localRecords, idField, updatedAtField, preFetchedRows) {
      idField = idField || 'id';
      updatedAtField = updatedAtField || 'updated_at';
      if (!hasSession()) return { merged: localRecords, pushedCount: 0, retriedDeleteCount: 0, rows: [], skipped: true };

      const allRows = preFetchedRows || await fetchTableRows(tableName, { shared: shared });
      // Scope the merge to this instance's prefix, if any — otherwise a
      // table holding multiple record kinds (each with an id field) would
      // get cross-contaminated (e.g. issues merging into an apps pull).
      const rows = prefix ? allRows.filter(function (r) { return r.record_key.indexOf(prefix) === 0; }) : allRows;

      const localMap = {};
      localRecords.forEach(function (r) { localMap[r[idField]] = r; });

      rows.forEach(function (row) {
        const remote = row.data;
        if (!remote || !remote[idField]) return; // not a record this merge cares about (e.g. a settings/meta row)
        if (remote._deleted) { delete localMap[remote[idField]]; return; } // cloud confirms the delete — drop it here, unconditionally, regardless of local state
        const local = localMap[remote[idField]];
        if (local && local._deleted) return; // local tombstone wins — don't resurrect from an older cloud copy
        if (!local || (remote[updatedAtField] || '') >= (local[updatedAtField] || '')) {
          localMap[remote[idField]] = remote;
        }
      });

      // Derived from each row's own data[idField], not the raw record_key —
      // safe regardless of whether this instance uses a prefix.
      const cloudIds  = new Set(rows.map(function (r) { return r.data && r.data[idField]; }).filter(Boolean));
      // Local-only records not yet in cloud — push them up exactly as
      // they are, INCLUDING a _deleted:true one. A delete made offline
      // still needs to reach the cloud so other devices learn about it;
      // excluding tombstones here would silently strand offline deletes.
      const localOnly = Object.values(localMap).filter(function (r) { return !cloudIds.has(r[idField]); });
      for (const r of localOnly) await upsert(r[idField], r);

      // v1.11: a local tombstone that survived the merge above (meaning
      // the cloud hasn't echoed the delete back yet) but whose id DOES
      // already exist in cloud — so the localOnly push above skipped it,
      // since that only covers ids missing from cloud entirely — gets
      // its own retry here. Without this, a tombstone whose first push
      // failed for any reason was never tried again; it would just sit
      // there until its still-live cloud counterpart eventually won a
      // future merge and resurrected. Best-effort: a failure here is not
      // rethrown, since the record stays in merged (below) and gets
      // another attempt on the next pull regardless.
      const localOnlyIds = new Set(localOnly.map(function (r) { return r[idField]; }));
      let retriedDeleteCount = 0;
      for (const r of Object.values(localMap)) {
        if (r._deleted && cloudIds.has(r[idField]) && !localOnlyIds.has(r[idField])) {
          try { await upsert(r[idField], r); retriedDeleteCount++; } catch (e) { /* best-effort — retried again next pull */ }
        }
      }

      // v1.11: previously filtered out every _deleted:true record here,
      // unconditionally. That was the bug — see the v1.11 changelog entry
      // at the top of this file. Anything still _deleted:true in the map
      // at this point is, by construction, one the cloud has NOT yet
      // echoed back (a cloud-confirmed delete was already removed above,
      // in the rows.forEach loop), so keeping it here is exactly what the
      // calling app needs: without it, an app that rebuilds its local
      // array from `merged` (every app in the suite does) permanently
      // forgets its own delete after just one pull if the first tombstone
      // push failed, and the cloud's still-live copy gets silently
      // re-adopted as legitimate on a later pull.
      const merged = Object.values(localMap);
      return { merged: merged, pushedCount: localOnly.length, retriedDeleteCount: retriedDeleteCount, rows: allRows, skipped: false };
    }

    return { upsert: upsert, tombstone: tombstone, pull: pull };
  }

  // Trims (deletes) a localStorage key if it's grown past maxKB, so the
  // app's own existing pull-from-Supabase boot logic repopulates it
  // fresh — local storage is a cache of Supabase for any app using
  // table()'s upsert/pull properly, never the only copy, so clearing it
  // is safe PROVIDED nothing is still waiting to push up. That's exactly
  // what retryQueueLength() tracks — skips the trim if anything's
  // pending, rather than risk a write that hasn't reached Supabase yet.
  //
  // Only meaningful for apps that actually route writes through
  // table()'s own upsert/retry path — retryQueueLength() reflects
  // nothing about an app with its own separate bespoke sync layer (e.g.
  // GigsAndTrips), so calling this there would be a false sense of
  // safety, not a real one. Call this once per boot, after your own
  // data has already loaded — never before, since deleting the key
  // first would just make the app start from nothing.
  //
  // Returns a result object rather than logging itself, since each app
  // has its own place to report it (syncLog, console, a toast) — this
  // function doesn't assume any of them exist.
  function trimIfLarge(key, maxKB) {
    try {
      if (retryQueueLength() > 0) return { trimmed: false, reason: 'pending-writes', pending: retryQueueLength() };
      const raw = localStorage.getItem(key);
      if (raw == null) return { trimmed: false, reason: 'not-found' };
      const sizeKB = (key.length + raw.length) * 2 / 1024; // UTF-16 bytes
      if (sizeKB <= maxKB) return { trimmed: false, reason: 'under-threshold', sizeKB: sizeKB };
      localStorage.removeItem(key);
      return { trimmed: true, sizeKB: sizeKB };
    } catch (e) {
      return { trimmed: false, reason: 'error', error: e };
    }
  }

  // ── v1.13 (TI-089): storage helpers — see header note ──────────────
  function _isQuotaError(e) {
    return !!e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
                   e.code === 22 || e.code === 1014 || /quota/i.test(String(e.message || '')));
  }

  function storageUsage() {
    try {
      const keys = [];
      let totalKB = 0;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        const v = localStorage.getItem(k) || '';
        const kb = (k.length + v.length) * 2 / 1024; // UTF-16 bytes
        totalKB += kb;
        keys.push({ key: k, kb: kb });
      }
      keys.sort(function (a, b) { return b.kb - a.kb; });
      return { totalKB: totalKB, keys: keys };
    } catch (e) { return null; }
  }

  function cacheSet(key, value, opts) {
    opts = opts || {};
    const kb = (key.length + value.length) * 2 / 1024;
    try {
      if (opts.maxKB && kb > opts.maxKB && opts.cloudSafe && hasSession() && retryQueueLength() === 0) {
        let freedKB = 0;
        const old = localStorage.getItem(key);
        if (old != null) { freedKB = (key.length + old.length) * 2 / 1024; localStorage.removeItem(key); }
        return { stored: false, mode: 'cloud-only', kb: kb, freedKB: freedKB };
      }
    } catch (e) {
      return { stored: false, mode: 'failed', kb: kb, error: e, quota: false };
    }
    try {
      localStorage.setItem(key, value);
      return { stored: true, mode: 'local', kb: kb };
    } catch (e) {
      return { stored: false, mode: 'failed', kb: kb, error: e, quota: _isQuotaError(e) };
    }
  }

  return {
    initSession:      initSession,
    hasSession:       hasSession,
    getUserId:        getUserId,
    setSession:       setSession,
    sbFetch:          sbFetch,
    fetchTableRows:   fetchTableRows,
    countCompactableTombstones: countCompactableTombstones,
    compactTombstones: compactTombstones,
    table:            table,
    errorHint:        errorHint,
    flushRetryQueue:  flushRetryQueue,
    retryQueueLength: retryQueueLength,
    trimIfLarge:      trimIfLarge,
    storageUsage:     storageUsage,   // v1.13 (TI-089)
    cacheSet:         cacheSet        // v1.13 (TI-089)
  };
})();

// ══════════════════════════════════════════════════════════════════
// SECTION 3 of 4 — originally pal-utils.js
// ══════════════════════════════════════════════════════════════════

/**
 * pal-utils.js
 * ─────────────────────────────────────────────────────────────
 * Shared PURE, STATELESS utility functions used across the PAD suite.
 * Loaded via <script src="pal-utils.js?v=X.X"><\/script> — same
 * cache-busting pattern as pal-config.js and pal-sync.js.
 *
 * What belongs here: small helpers with zero cross-app state and no
 * real per-app configuration baked in. Sync logic stays in
 * pal-sync.js, untouched. Anything with genuine per-app config (theme
 * colors, localStorage persistence) stays local to that app — see
 * applyThemeCore() below for how that split works in practice.
 *
 * Origin: extracted from an audit that found the same handful of
 * utility functions reimplemented slightly differently in nearly
 * every app (esc/escHtml ~9 times, applyTheme ~8 times, todayISO/
 * toast/closeModal/uid 4-7 times each). Full audit and per-function
 * decisions are in the PAD-1 release notes for whichever app you're
 * reading this alongside.
 * ─────────────────────────────────────────────────────────────
 */

// ── HTML escaping ───────────────────────────────────────────────
// Canonical version escapes all five HTML-significant characters
// (& < > " ') and guards null/undefined safely. This is a strict
// superset of every existing per-app implementation — nothing that
// was escaped before becomes unescaped by switching to this, some
// things that weren't (mainly single quotes) now additionally are,
// which is harmless (an HTML entity renders back to the same visible
// character). Two real bugs fixed by centralizing on this version:
// fortnight-tracker's escHtml threw a TypeError on null/undefined
// (no guard at all); reading-tracker's esc rendered the literal word
// "undefined" for a null input instead of blank. Both names kept as
// aliases so no app needs its call sites renamed, only its local
// function definition removed.
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function escHtml(s) { return esc(s); }

// ── Today's date, ISO format (YYYY-MM-DD, local time) ────────────
// All prior per-app versions were already functionally identical —
// pure deduplication, no behavior change anywhere.
function todayISO() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// ── Toast notifications ───────────────────────────────────────────
// Assumes a <div id="toast"></div> exists in the page (true of every
// app that had a local toast()/showToast() implementation; Horizon
// has neither the element nor a local function, so it simply never
// calls this). Accepts an optional `type` class for apps that style
// toast variants — currently only fortnight-tracker has .toast.ok /
// .toast.err CSS; passing a type in apps without matching CSS is
// harmless, just an unstyled extra class. Timeout standardized to
// 2800ms (prior per-app values ranged 2200-2800ms, cosmetic drift
// only, no functional significance to the exact number). Both names
// kept as aliases, matching the esc/escHtml split-naming pattern.
let _palToastTimer;
function toast(msg, type) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = 'toast' + (type ? ' ' + type : '') + ' show';
  clearTimeout(_palToastTimer);
  _palToastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}
function showToast(msg, type) { toast(msg, type); }

// ── Theme: shared attribute-setting logic only ────────────────────
// Deliberately NOT a drop-in replacement for every app's applyTheme —
// each app's meta-theme-color pair is real per-app branding config,
// not duplication, and On Budget additionally persists the choice to
// localStorage, which is app-specific state that has no business
// living in a shared file. This function does only the genuinely
// identical part (setting data-theme, and optionally the meta tag's
// content); each app's own applyTheme() becomes a thin wrapper around
// this that supplies its own colors and any extra side effect it
// needs. Call as: applyThemeCore(isDark, {dark:'#hex', light:'#hex'})
// — colors argument is optional; omit it if an app has no meta tag.
function applyThemeCore(isDark, colors) {
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  if (colors) {
    const metaColor = document.getElementById('metaThemeColor');
    if (metaColor) metaColor.setAttribute('content', isDark ? colors.dark : colors.light);
  }
}

// ── Modal close (generic id-based version only) ───────────────────
// Only the true generic version is here, matching Claim Tracker's
// and Gym Tracker's existing closeModal(id) signature exactly.
// GigsAndTrips's and Fortnight Tracker's closeModal() are NOT
// included — despite the shared name, each hardcodes a single
// specific modal id with a zero-argument signature, so they're not
// actually the same function and were deliberately left alone.
function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove('open');
}

// ── Unique ID generator ────────────────────────────────────────────
// Each app now passes its own prefix explicitly at the call site,
// rather than a hidden hardcoded default. This only affects the
// SHAPE of newly-generated IDs going forward — existing persisted
// IDs are untouched and nothing anywhere parses/validates uid()'s
// output format, so this is safe. See each app's release notes for
// the specific prefix preserved at its call sites.
function uid(prefix) {
  return (prefix ? prefix + '_' : '') + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// ══════════════════════════════════════════════════════════════════
// SECTION 4 of 4 — pal-contract v1.1 (v1 added with launcher v11.35; v1.1 3 Nov 2026: optional `until` on attention items)
// ══════════════════════════════════════════════════════════════════

/**
 * PalContract — optional, read-only summary an app publishes for the launcher.
 * One localStorage key per app: 'pal_x_<appId>'. It is a DERIVED CACHE: the app stays the
 * only owner of its data, nothing here is ever read back by the app, and deleting the key
 * loses nothing (the app republishes on its next save). Every field is optional:
 *   { v:1, appId, userId, built, summary:{}, upcoming:[], attention:[], search:[] }
 *   upcoming  [{ id, date:'YYYY-MM-DD', time?, title, sub?, kind?, open? }]            (max 30)
 *   attention [{ id, level:'action'|'soon'|'info', title, sub?, due?, until?, open? }]  (max 10)
 *     until   (v1.1) 'YYYY-MM-DD': the last day the alert still applies. The launcher hides it from the next day on without the app having to run again
 *             (an alert computed at save time otherwise outlives the situation until the app is next opened). Optional; apps that do not send it behave as before.
 *   (search lists are NOT part of this key: since v11.38 they go through PalContract.publishSearch() into IndexedDB 'pal_x_db' so they
 *    cost nothing against the shared 5 MB localStorage quota; rows are { id, t: title, s: detail, k: kind, d: date, open })
 *   open      { view?, id? }  → the launcher sends the app { type:'PAL_OPEN', view, id }
 * v1.2 (pal-shared 1.5.0, Suite Phase 2 Batch A) adds OPTIONAL metadata fields: app (app version), schema (the app's data version), caps
 *   ({ quickAdd:true, ping:true, ... } what the app can do), lib (set automatically: PalShared.VERSION). The payload shape stays v:1, additive.
 * v1.2 also copies each published contract (without the search list) to the user's own row in the cloud table `pal_contracts`
 *   (record_key = appId), debounced, so the launcher can show current data even when this app has not run on the device in front of it.
 *   PalContract.pullCloud() is the launcher's side: it writes a cloud contract into the local pal_x_<app> key only when it is newer than
 *   the local one and belongs to the signed-in user. If the table does not exist yet, both sides quietly do nothing.
 * v1.3 (pal-shared 1.6.0, Suite Phase 3, R33) contract size policy (ContractSizeProposal.md, D18/D20). The limit stays 48 KB (JSON characters x 2 / 1024).
 *   publish(appId, payload, { trim: [...] }) : when the contract is over the limit, up to three trim steps are applied in order and publishing is retried
 *     after each; the first version that fits is stored and carries `trim: <steps used>`. A step is a dot path to delete ('summary.card.wishlist') or a function(o)
 *     that shrinks the contract object in place. No app passes `trim` yet, so this is dormant until one opts in. Returns { stored:true, trimmed:<steps> }.
 *   If nothing fits, the older contract is KEPT and gets `stale: { reason:'too-large', at, kb }` added (or, with no older contract, a small marker with built = 1970 so a
 *     valid cloud copy still wins). The next successful publish writes a fresh contract without it. Returns { stored:false, reason:'too-large', stale:true, kb }.
 *     The launcher shows a Needs attention alert for a stale contract and for one at 80% or more of the limit; the Device check lists it as an ISSUE.
 *   The cloud copy is made from the same (trimmed) contract, so a second device never receives a larger contract than the first; it is never sent when still too large.
 * userId is the publisher's Supabase user id; the launcher ignores a contract whose userId is not
 * the signed-in user and removes all pal_x_* keys on sign-out. publish() never throws, and does
 * nothing without a user id, so an app calling it keeps working if this section is absent
 * (callers guard with `if (window.PalContract)`).
 */
window.PalContract = (function () {
  var PREFIX = 'pal_x_';
  var CAPS = { upcoming: 30, attention: 10, search: 400 };
  var MAX_KB = 48;
  function clip(v, n) { v = v == null ? '' : String(v); return v.length > n ? v.slice(0, n - 1) + '…' : v; }
  function cleanOpen(o) {
    if (!o || typeof o !== 'object') return undefined;
    var r = {}; if (o.view) r.view = clip(o.view, 40); if (o.id) r.id = clip(o.id, 120);
    return (r.view || r.id) ? r : undefined;
  }
  function cleanList(list, cap, fields) {
    if (!Array.isArray(list)) return undefined;
    return list.slice(0, cap).map(function (it) {
      var o = {};
      Object.keys(fields).forEach(function (k) {
        if (it[k] == null || it[k] === '') return;
        o[k] = fields[k] === 'open' ? cleanOpen(it[k]) : clip(it[k], fields[k]);
        if (o[k] === undefined) delete o[k];
      });
      return o;
    });
  }
  function cleanCaps(c) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return undefined;
    var r = {}, n = 0;
    Object.keys(c).forEach(function (k) { if (n < 12 && /^[A-Za-z][A-Za-z0-9_]{0,23}$/.test(k)) { r[k] = !!c[k]; n++; } });
    return n ? r : undefined;
  }
  // ── Cloud copy (v1.2) ─────────────────────────────────────────────────────
  // Table pal_contracts has the same shape as every other PalSync table (user_id, record_key, data, updated_at), so PalSync does the work.
  // Debounced per app (saves are frequent); an unchanged contract is not re-sent for 10 minutes. 'built' is ignored when comparing.
  var CLOUD_TABLE = 'pal_contracts', CLOUD_DELAY = 4000, CLOUD_GAP = 600000;
  var cloud = { enabled: true, pushed: 0, skipped: 0, lastPushAt: 0, lastError: '', disabled: '' };
  var _pend = {}, _tm = {}, _sig = {}, _at = {};
  function sigOf(c) { var x = {}; Object.keys(c).forEach(function (k) { if (k !== 'built') x[k] = c[k]; }); return JSON.stringify(x); }
  function scheduleCloud(appId, c) {
    if (!cloud.enabled || !(window.PalSync && window.PalSync.hasSession && window.PalSync.hasSession())) return;
    var copy = {}; Object.keys(c).forEach(function (k) { if (k !== 'search') copy[k] = c[k]; });
    if (JSON.stringify(copy).length * 2 / 1024 > MAX_KB) return;
    _pend[appId] = copy;
    if (_tm[appId]) clearTimeout(_tm[appId]);
    _tm[appId] = setTimeout(function () { flushCloud(appId); }, CLOUD_DELAY);
  }
  function flushCloud(appId) {
    _tm[appId] = null;
    var c = _pend[appId]; delete _pend[appId];
    if (!c || !cloud.enabled) return;
    var s = sigOf(c);
    if (_sig[appId] === s && Date.now() - (_at[appId] || 0) < CLOUD_GAP) { cloud.skipped++; return; }
    function ok() { _sig[appId] = s; _at[appId] = Date.now(); cloud.pushed++; cloud.lastPushAt = Date.now(); cloud.lastError = ''; }
    function fail(err) {
      cloud.lastError = clip(err && err.message || String(err), 160);
      if ((err && err.status === 404) || /42P01|PGRST205|does not exist|schema cache/i.test(cloud.lastError)) { cloud.enabled = false; cloud.disabled = 'table missing'; }
    }
    try { Promise.resolve(window.PalSync.table(CLOUD_TABLE).upsert(appId, c)).then(ok, fail); } catch (e) { fail(e); }
  }
  try {   // leaving the page: send whatever is waiting now rather than losing it
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') Object.keys(_pend).forEach(function (a) { if (_tm[a]) clearTimeout(_tm[a]); flushCloud(a); });
    });
  } catch (e) {}
  // Launcher side: copy newer cloud contracts into the local pal_x_<app> keys. Never overwrites a newer local one; ignores anything that is
  // not v:1, not for this app id, not owned by the signed-in user, not in opts.apps (when given) or too large. Resolves with a status object.
  var cloudPull = { at: 0, ok: null, rows: 0, applied: [], kept: 0, rejected: 0, retired: 0, rejectedList: [], error: '' };   // 1.14.0: retired + rejectedList
  function pullCloud(opts) {
    opts = opts || {};
    var res = { at: Date.now(), ok: false, rows: 0, applied: [], kept: 0, rejected: 0, retired: 0, rejectedList: [], error: '' };
    function rej(id, why) { res.rejected++; if (res.rejectedList.length < 10) res.rejectedList.push({ id: String(id).slice(0, 24), why: why }); }   // 1.14.0: say which row and why
    function done() { cloudPull = res; return res; }
    if (!(window.PalSync && window.PalSync.hasSession && window.PalSync.hasSession())) { res.error = 'no session'; return Promise.resolve(done()); }
    var uid = window.PalSync.getUserId();
    var allow = Array.isArray(opts.apps) ? opts.apps : null, retired = Array.isArray(opts.retired) ? opts.retired : null;   // 1.14.0: opts.retired
    return Promise.resolve(window.PalSync.fetchTableRows(CLOUD_TABLE)).then(function (rows) {
      res.rows = rows.length;
      if (retired) retired.forEach(function (rid) { if (/^[A-Za-z0-9_-]{1,24}$/.test(rid)) { try { localStorage.removeItem(PREFIX + rid); } catch (e) {} } });   // 1.14.0: leftover local copies of retired apps go whether or not a cloud row exists
      rows.forEach(function (r) {
        var id = r && r.record_key, c = r && r.data;
        if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,24}$/.test(id)) { rej(id, 'bad row key'); return; }
        if (retired && retired.indexOf(id) >= 0) { res.retired++; return; }   // 1.14.0: a retired app's row is skipped quietly and its local copy removed
        if (!c || typeof c !== 'object') { rej(id, 'no data'); return; }
        if (c.v !== 1) { rej(id, 'v is not 1'); return; }
        if (c.appId !== id) { rej(id, 'appId does not match the row key'); return; }
        if (c.userId !== uid) { rej(id, 'belongs to another user'); return; }
        if (allow && allow.indexOf(id) < 0) { rej(id, 'not an app the launcher reads'); return; }
        var cb = Date.parse(c.built); if (isNaN(cb)) { rej(id, 'no valid built time'); return; }
        var loc = read(id), lb = loc && loc.userId === uid ? Date.parse(loc.built) : 0;
        if (lb && lb >= cb) { res.kept++; return; }
        var json = JSON.stringify(c);
        if (json.length * 2 / 1024 > MAX_KB) { rej(id, 'over the size limit'); return; }
        var w; try { w = window.PalSync.cacheSet ? window.PalSync.cacheSet(PREFIX + id, json) : (localStorage.setItem(PREFIX + id, json), { stored: true }); } catch (e) { w = null; }
        if (w && w.stored) res.applied.push(id); else rej(id, 'could not be stored');
      });
      res.ok = true; return done();
    }).catch(function (e) {
      res.error = (e && e.status === 404) ? 'table missing' : clip(e && e.message || String(e), 160);
      return done();
    });
  }
  function kbOf(json) { return json.length * 2 / 1024; }
  // v1.3: delete the value at a dot path ('summary.card.wishlist'); a missing path is ignored.
  function dropPath(o, path) {
    var p = String(path).split('.'), cur = o;
    for (var i = 0; i < p.length - 1; i++) { cur = cur && cur[p[i]]; if (!cur || typeof cur !== 'object') return; }
    if (cur && /^[A-Za-z0-9_]+$/.test(p[p.length - 1])) delete cur[p[p.length - 1]];
  }
  // v1.3: the refused publish leaves the older contract in place; this adds a small `stale` note to it (or writes a marker when there is none).
  function markStale(appId, userId, kb) {
    try {
      var cur = read(appId), m;
      if (cur && cur.userId === userId) m = cur;
      else m = { v: 1, appId: appId, userId: userId, built: new Date(0).toISOString() };
      m.stale = { reason: 'too-large', at: new Date().toISOString(), kb: kb };
      try { if (window.PalLog) window.PalLog.record('contract', appId + ' summary over the size limit (' + kb + ' KB), older copy kept', ''); } catch (x) {}   // 1.13.0
      var j = JSON.stringify(m);
      if (window.PalSync && window.PalSync.cacheSet) window.PalSync.cacheSet(PREFIX + appId, j); else localStorage.setItem(PREFIX + appId, j);
    } catch (e) {}
  }
  function publish(appId, payload, opts) {
    try {
      var userId = (opts && opts.userId) || (window.PalSync && window.PalSync.getUserId && window.PalSync.getUserId());
      if (!appId || !userId) return { stored: false, reason: 'no-user' };
      payload = payload || {};
      var o = { v: 1, appId: appId, userId: userId, built: new Date().toISOString() };
      if (payload.summary && typeof payload.summary === 'object') o.summary = payload.summary;
      var up = cleanList(payload.upcoming, CAPS.upcoming, { id: 120, date: 10, time: 5, title: 120, sub: 160, kind: 24, open: 'open' });
      var at = cleanList(payload.attention, CAPS.attention, { id: 120, level: 8, title: 120, sub: 160, due: 10, until: 10, open: 'open' });
      var se = cleanList(payload.search, CAPS.search, { id: 120, t: 120, s: 120, k: 24, d: 10, open: 'open' });
      if (up) o.upcoming = up; if (at) o.attention = at; if (se) o.search = se;
      // v1.2: optional metadata (all additive)
      if (payload.app) o.app = clip(payload.app, 24);
      else { try { var ai = window.PalShared && window.PalShared.app && window.PalShared.app.get(); if (ai && ai.version) o.app = clip(ai.version, 24); } catch (x) {} }   // 1.10.0: the registered app version when the app passes none
      if (payload.schema != null && payload.schema !== '') o.schema = clip(payload.schema, 24);
      var cp = cleanCaps(payload.caps); if (cp) o.caps = cp;
      try { if (window.PalShared && window.PalShared.VERSION) o.lib = String(window.PalShared.VERSION).slice(0, 12); } catch (x) {}
      var json = JSON.stringify(o);
      if (kbOf(json) > MAX_KB && o.search) {   // trim the (reserved) search list first
        while (o.search.length && kbOf(JSON.stringify(o)) > MAX_KB) o.search.length = Math.floor(o.search.length / 2);
        o.trimmed = true;
        json = JSON.stringify(o);
      }
      var steps = opts && Array.isArray(opts.trim) ? opts.trim.slice(0, 3) : [], used = 0;   // v1.3: the app's own trim ladder
      if (steps.length && kbOf(json) > MAX_KB && o.summary) { try { o.summary = JSON.parse(JSON.stringify(o.summary)); } catch (x) {} }   // trim a copy: the summary object belongs to the app and must never be edited in place
      for (var i = 0; i < steps.length && kbOf(json) > MAX_KB; i++) {
        try { if (typeof steps[i] === 'function') steps[i](o); else dropPath(o, steps[i]); } catch (x) {}
        used = i + 1; o.trim = used; json = JSON.stringify(o);
      }
      if (kbOf(json) > MAX_KB) {   // nothing fits: keep the older contract and mark it, never show old data as current
        var kbNow = Math.round(kbOf(json));
        markStale(appId, userId, kbNow);
        try { console.warn('PalContract: ' + appId + ' is ' + kbNow + ' KB, over the ' + MAX_KB + ' KB limit; the older copy is kept and marked stale.'); } catch (x) {}
        return { stored: false, reason: 'too-large', stale: true, kb: kbNow };
      }
      try { scheduleCloud(appId, o); } catch (x) {}   // v1.2: cloud copy, never blocks or throws (v1.3: made from the trimmed contract)
      var res = window.PalSync && window.PalSync.cacheSet ? window.PalSync.cacheSet(PREFIX + appId, json) : null;
      if (!res) { localStorage.setItem(PREFIX + appId, json); res = { stored: true, mode: 'local' }; }
      if (used && res && typeof res === 'object') res.trimmed = used;
      return res;
    } catch (e) { return { stored: false, reason: 'error' }; }
  }
  // ── Universal Search index (v11.38) ──────────────────────────────────────────────────────────────────────────────
  // One IndexedDB record per app { appId, v, userId, built, total, rows }. Derived cache like the rest of PalContract: only the launcher's
  // search reads it, the app never does, and clearAll() (sign-out) empties it. Writes are debounced per app (saves can be frequent) and every
  // failure is swallowed: no IndexedDB (private mode, old browser) simply means no results from that app.
  var DB = 'pal_x_db', STORE = 'search', SEARCH_MAX = 3000, _timers = {};
  function db() {
    return new Promise(function (res, rej) {
      try {
        var r = indexedDB.open(DB, 1);
        r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: 'appId' }); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
        r.onblocked = function () { rej(new Error('blocked')); };
      } catch (e) { rej(e); }
    });
  }
  function publishSearch(appId, rows, total, opts) {
    try {
      if (!appId || !Array.isArray(rows)) return;
      var userId = (opts && opts.userId) || (window.PalSync && window.PalSync.getUserId && window.PalSync.getUserId());
      if (!userId) return;
      clearTimeout(_timers[appId]);
      _timers[appId] = setTimeout(function () {
        try {
          var clean = cleanList(rows, SEARCH_MAX, { id: 120, t: 120, s: 160, k: 24, d: 10, open: 'open' }).filter(function (r) { return r.t; });
          var rec = { appId: appId, v: 1, userId: userId, built: new Date().toISOString(), total: Math.max(total || 0, clean.length), rows: clean };
          db().then(function (d) {
            var tx = d.transaction(STORE, 'readwrite'); tx.objectStore(STORE).put(rec);
            tx.oncomplete = function () { d.close(); }; tx.onerror = function () { d.close(); };
          }).catch(function () {});
        } catch (e) {}
      }, (opts && opts.delay != null) ? opts.delay : 1200);
    } catch (e) {}
  }
  // Resolves { appId: { rows, total, built } } for records published by this user only. Never rejects.
  function readSearchAll(userId) {
    return db().then(function (d) {
      return new Promise(function (res) {
        var out = {}, tx = d.transaction(STORE, 'readonly'), rq = tx.objectStore(STORE).getAll();
        rq.onsuccess = function () {
          (rq.result || []).forEach(function (r) { if (r && r.v === 1 && r.userId === userId && Array.isArray(r.rows)) out[r.appId] = { rows: r.rows, total: r.total || r.rows.length, built: r.built }; });
          d.close(); res(out);
        };
        rq.onerror = function () { d.close(); res({}); };
      });
    }).catch(function () { return {}; });
  }
  function clearSearch() {
    try { db().then(function (d) { var tx = d.transaction(STORE, 'readwrite'); tx.objectStore(STORE).clear(); tx.oncomplete = function () { d.close(); }; tx.onerror = function () { d.close(); }; }).catch(function () {}); } catch (e) {}
  }
  function read(appId) {
    try { var o = JSON.parse(localStorage.getItem(PREFIX + appId) || 'null'); return (o && o.v === 1 && o.appId === appId) ? o : null; }
    catch (e) { return null; }
  }
  function clearAll() {
    try {
      var del = [];
      for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf(PREFIX) === 0) del.push(k); }
      del.forEach(function (k) { localStorage.removeItem(k); });
      clearSearch();   // v11.38
      Object.keys(_tm).forEach(function (a) { if (_tm[a]) clearTimeout(_tm[a]); }); _pend = {}; _tm = {};   // v1.2: nothing waiting for the cloud outlives the user
      return del.length;
    } catch (e) { return 0; }
  }
  // v11.38: Cmd/Ctrl+K pressed while an app (inside the launcher) has the focus is handed to the launcher, which opens Universal Search.
  // Only acts when embedded; a standalone app is untouched. Harmless if the launcher does not know the message.
  try {
    if (window.parent && window.parent !== window) {
      window.addEventListener('keydown', function (e) {
        if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && String(e.key).toLowerCase() === 'k') {
          e.preventDefault();
          try { window.parent.postMessage({ type: 'PAL_SEARCH' }, window.location.origin); } catch (x) {}
        }
      });
    }
  } catch (e) {}
  return { publish: publish, read: read, clearAll: clearAll, publishSearch: publishSearch, readSearchAll: readSearchAll, clearSearch: clearSearch, PREFIX: PREFIX, VERSION: 1,
           pullCloud: pullCloud, cloudStatus: function () { return { push: cloud, pull: cloudPull }; } };   // v1.2 (pal-shared 1.5.0)
})();

// ═════════════════════════════════════════════════════════════════�
// PalBridge (bundle 1.5.0, Suite Phase 2 Batch A): one message envelope between the launcher and an app frame. ADDITIVE and OPT-IN: no app
// calls it yet, and the existing per-app messages (OB_ACTION, GYM_ACTION, RT_ACTION, CT_ACTION and their replies) are untouched.
//   App side:      PalBridge.listen('GYM', { quickAddWater: function (msg) { ...return a value or a Promise... } }, { app: '2.144' })
//   Launcher side: bridgeCall(frame, 'GYM', 'quickAddWater', { ml: 250 })   (defined in index.html)
// Protocol (same origin only; both sides check event.origin):
//   launcher -> app  { type: '<PFX>_ACTION', action, reqId, ...payload }
//   action 'ping'    -> app replies { type: '<PFX>_PONG', reqId, ready: true, app, lib }   (the shape the four existing handshakes already use)
//   any other action -> app replies { type: '<PFX>_RESULT', reqId, action, ok: true|false, result | error }
// An action with no handler replies ok:false, error:'unknown action', so the launcher never waits for a timeout to find that out.
// ═════════════════════════════════════════════════════════════════�
window.PalBridge = (function () {
  var VERSION = 1;
  function listen(prefix, handlers, info) {
    if (!/^[A-Z][A-Z0-9]{1,5}$/.test(String(prefix))) return false;
    handlers = handlers || {}; info = info || {};
    window.addEventListener('message', function (ev) {
      try {
        if (ev.origin !== window.location.origin) return;
        var d = ev.data;
        if (!d || d.type !== prefix + '_ACTION' || !ev.source) return;
        var reply = function (m) { try { ev.source.postMessage(m, window.location.origin); } catch (x) {} };
        if (d.action === 'ping') {
          var ai = null; try { ai = window.PalShared && window.PalShared.app && window.PalShared.app.get(); } catch (x) {}   // 1.10.0: additive appVersion
          reply({ type: prefix + '_PONG', reqId: d.reqId, ready: true, app: info.app || '', lib: (window.PalShared && window.PalShared.VERSION) || '', appVersion: (ai && ai.version) || '' });
          return;
        }
        var h = handlers[d.action];
        if (typeof h !== 'function') { reply({ type: prefix + '_RESULT', reqId: d.reqId, action: d.action, ok: false, error: 'unknown action' }); return; }
        Promise.resolve().then(function () { return h(d); }).then(
          function (r) { reply({ type: prefix + '_RESULT', reqId: d.reqId, action: d.action, ok: true, result: r === undefined ? null : r }); },
          function (e) { reply({ type: prefix + '_RESULT', reqId: d.reqId, action: d.action, ok: false, error: String(e && e.message || e).slice(0, 200) }); }
        );
      } catch (e) {}
    });
    return true;
  }
  return { listen: listen, VERSION: VERSION };
})();

// ══════════════════════════════════════════════════════════════════
// SECTION 4d of 5 — PalRestore + PalUI (bundle 1.8.1, 5 Nov 2026, Suite Phase 3, R34/R35). Restore 1.1 / UI 1.1: preview matches PalSync.pull (cloud tombstones stay deleted, data-field stamps only), opts.rows, opts.tombstoneByStamp, PalUI.guardRestore / finishRestore. Apps opt in.
// ══════════════════════════════════════════════════════════════════
/**
 * PalSync.restorePreview(tableName, backupRecords, opts)  (decision D11, design in Phase2Close.md 2.4). Read only: it fetches this user's cloud rows
 *   and says what restoring `backupRecords` would do, record by record. Never writes. Resolves { ok:true, ... } or { ok:false, error } (no session,
 *   offline, table error), so the caller can fall back to a plain confirmation.
 *   opts: idField 'id' | updatedAtField 'updated_at' (the same two names pull() takes) | prefix '' | shared false (as table()) |
 *         authoritative false (true = the app's restore re-stamps its records so the backup wins; Gym and Reading) | label fn(record) -> name | maxNames 5
 *   Groups (counts, first names, and ids for the later report):
 *     return     in the backup but not in the cloud, or deleted in the cloud before the backup's time (or always when authoritative)
 *     replace    in both, different, and the backup is newer (or authoritative)
 *     keep       in both, different, and the cloud is newer or the same age: the cloud copy stays
 *     deleted    deleted in the cloud after the backup's time: stays deleted
 *     onlyCloud  in the cloud (not deleted) but not in the backup: added since, a restore never removes these
 *     unchanged  identical apart from the timestamp
 *   Ties go to the cloud, matching pull() (last write wins, the cloud copy on equal stamps).
 * PalSync.restoreReport(tableName, backupRecords, preview, opts)  after the restore AND the next completed sync: fetches again and says how many of the
 *   records predicted to return / be replaced are now in the cloud as the backup had them. { ok, returned, returnedOf, replaced, replacedOf, notReturned[], notReplaced[] }.
 * PalUI (small, self-contained, styled from the page's own colours and font so each app keeps its identity):
 *   confirm({ title, message, rows:[{label,value,names?}], okLabel, cancelLabel, danger, hideCancel }) -> Promise<boolean>   (Esc, backdrop or Cancel = false)
 *   notice({ title, message, rows, okLabel }) -> Promise<true>
 *   prompt({ title, message, input:{value,placeholder,multiline}, okLabel, cancelLabel }) -> Promise<string|null>   (1.11.0)
 *   choose({ title, message, choices:[{label,value,danger}], cancelLabel }) -> Promise<value|null>   (1.11.0)
 *   toast(message, { ms, action:{label,onClick} })       one at a time, role=status
 *   restoreSummary(counts, noun) -> "Restoring will bring back 4 items, replace 2, and keep 11 added since."
 *   confirmRestore({ app, preview, noun, extra }) -> Promise<boolean>     the warning before a restore; with an { ok:false } preview it says the cloud could not be checked
 *   showRestoreReport({ app, report, noun }) -> Promise<true>             the message after
 * Sheet, loading and error components are deliberately not here yet: no app needs them, and unused abstraction is what the programme avoids.
 */
(function () {
  if (!window.PalSync) return;
  function canon(v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canon(v[k]); }).join(',') + '}';
  }
  function bare(o, upF) {
    var c = {}; Object.keys(o || {}).forEach(function (k) { if (k !== upF && k !== 'updated_at' && k !== 'updatedAt') c[k] = o[k]; });
    return c;
  }
  function stampOf(rec, upF) { var v = rec && rec[upF]; return v ? String(v) : ''; }   // data field only, as PalSync.table().pull compares (1.8.0: no row.updated_at fallback)
  function opt(o) {
    o = o || {};
    return { idF: o.idField || 'id', upF: o.updatedAtField || 'updated_at', prefix: o.prefix || '', shared: !!o.shared, auth: !!o.authoritative,
      tombByStamp: !!o.tombstoneByStamp, rows: Array.isArray(o.rows) ? o.rows : null,
      max: o.maxNames > 0 ? o.maxNames : 5, label: typeof o.label === 'function' ? o.label : function (r) { return r.title || r.name || r.label || r.id; } };
  }
  function lbl(o, r) { try { var s = o.label(r); return String(s == null ? r[o.idF] : s).slice(0, 60); } catch (e) { return String(r[o.idF]); } }
  function cloudMap(rows, o) {
    var m = {};
    rows.forEach(function (row) {
      if (o.prefix && String(row.record_key).indexOf(o.prefix) !== 0) return;
      var d = row.data; if (!d || d[o.idF] == null || d[o.idF] === '') return;
      m[String(d[o.idF])] = { data: d, row: row };
    });
    return m;
  }
  function fetchCloud(tableName, o) {
    if (o.rows) return Promise.resolve({ ok: true, rows: o.rows });   // caller already holds the rows (1.8.0)
    return Promise.resolve(window.PalSync.fetchTableRows(tableName, { shared: o.shared })).then(function (rows) { return { ok: true, rows: rows }; },
      function (e) { return { ok: false, error: String(e && e.message || e).slice(0, 160) }; });
  }
  function restorePreview(tableName, backup, opts) {
    var o = opt(opts);
    if (!o.rows && (!window.PalSync.hasSession || !window.PalSync.hasSession())) return Promise.resolve({ ok: false, error: 'no session' });   // 1.8.1: rows supplied by the caller need no PalSync session (Gigs & Trips)
    if (!Array.isArray(backup)) return Promise.resolve({ ok: false, error: 'no backup records' });
    return fetchCloud(tableName, o).then(function (f) {
      if (!f.ok) return f;
      var cloud = cloudMap(f.rows, o), seen = {};
      var G = { return: [], replace: [], keep: [], deleted: [], onlyCloud: [], unchanged: [] }, N = { return: [], replace: [], keep: [], deleted: [], onlyCloud: [], unchanged: [] };
      function add(g, id, name) { G[g].push(id); if (N[g].length < o.max) N[g].push(name); }
      var skipped = 0;
      backup.forEach(function (b) {
        if (!b || b[o.idF] == null || b[o.idF] === '' || b._deleted) { skipped++; return; }
        var id = String(b[o.idF]), c = cloud[id], bs = stampOf(b, o.upF), name = lbl(o, b);
        seen[id] = 1;
        if (!c) { add('return', id, name); return; }
        var cs = stampOf(c.data, o.upF);
        // 1.8.0: PalSync.pull() drops a record the cloud has deleted unconditionally, so it stays deleted. Gigs & Trips compares stamps instead (tombstoneByStamp).
        if (c.data._deleted) { if (o.tombByStamp && (o.auth || bs > cs)) add('return', id, name); else add('deleted', id, name); return; }
        if (canon(bare(b, o.upF)) === canon(bare(c.data, o.upF))) { add('unchanged', id, name); return; }
        if (o.auth || bs > cs) add('replace', id, name); else add('keep', id, name);
      });
      Object.keys(cloud).forEach(function (id) { if (!seen[id] && !cloud[id].data._deleted) add('onlyCloud', id, lbl(o, cloud[id].data)); });
      var counts = {}; Object.keys(G).forEach(function (g) { counts[g] = G[g].length; });
      return { ok: true, table: tableName, at: new Date().toISOString(), total: backup.length, skipped: skipped, authoritative: o.auth, counts: counts, names: N, ids: G };
    });
  }
  function restoreReport(tableName, backup, preview, opts) {
    var o = opt(opts);
    if (!preview || !preview.ok) return Promise.resolve({ ok: false, error: 'no preview' });
    return fetchCloud(tableName, o).then(function (f) {
      if (!f.ok) return f;
      var cloud = cloudMap(f.rows, o), by = {};
      (backup || []).forEach(function (b) { if (b && b[o.idF] != null) by[String(b[o.idF])] = b; });
      function now(id) { var b = by[id], c = cloud[id]; return !!(b && c && !c.data._deleted && canon(bare(b, o.upF)) === canon(bare(c.data, o.upF))); }
      var r = { ok: true, returned: 0, returnedOf: preview.ids.return.length, replaced: 0, replacedOf: preview.ids.replace.length, notReturned: [], notReplaced: [] };
      preview.ids.return.forEach(function (id) { if (now(id)) r.returned++; else if (r.notReturned.length < o.max) r.notReturned.push(lbl(o, by[id] || { id: id })); });
      preview.ids.replace.forEach(function (id) { if (now(id)) r.replaced++; else if (r.notReplaced.length < o.max) r.notReplaced.push(lbl(o, by[id] || { id: id })); });
      return r;
    });
  }
  window.PalSync.restorePreview = restorePreview;
  window.PalSync.restoreReport = restoreReport;

  // ── PalUI ──────────────────────────────────────────────────────────────────
  var queue = Promise.resolve(), toastEl = null, toastTm = 0;
  function rgb(s) { var m = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]+([\d.]+))?/.exec(s || ''); return m ? [+m[1], +m[2], +m[3], m[4] == null ? 1 : +m[4]] : null; }
  function theme() {
    var cs = null, bg = null, el = document.body || document.documentElement;
    try { cs = getComputedStyle(el); bg = rgb(cs.backgroundColor); if (!bg || bg[3] === 0) bg = rgb(getComputedStyle(document.documentElement).backgroundColor); } catch (e) {}
    var dark = false; try { dark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) {}
    if (!bg || bg[3] === 0) bg = dark ? [24, 24, 28, 1] : [255, 255, 255, 1];
    var fg = (cs && rgb(cs.color)) || (bg[0] + bg[1] + bg[2] < 380 ? [240, 240, 240, 1] : [20, 20, 20, 1]);
    var c = function (a, al) { return 'rgba(' + a[0] + ',' + a[1] + ',' + a[2] + ',' + (al == null ? 1 : al) + ')'; };
    return { bg: c(bg), fg: c(fg), line: c(fg, .28), soft: c(fg, .08), muted: c(fg, .7), font: (cs && cs.fontFamily) || 'system-ui,sans-serif' };
  }
  function mk(tag, css, text) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; }
  function dialog(o, single) {
    return new Promise(function (resolve) {
      var t = theme(), prev = document.activeElement, id = 'palui' + Date.now();
      var wrap = mk('div', 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;font-family:' + t.font);
      var box = mk('div', 'background:' + t.bg + ';color:' + t.fg + ';border:1px solid ' + t.line + ';border-radius:14px;width:100%;max-width:420px;max-height:85vh;overflow:auto;padding:18px 18px 14px;box-sizing:border-box;box-shadow:0 12px 40px rgba(0,0,0,.45);font-size:16px;line-height:1.45');
      box.setAttribute('role', single || o.hideCancel ? 'alertdialog' : 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', id + 't');
      var h = mk('div', 'font-size:18px;font-weight:600;margin:0 0 8px', o.title || 'Are you sure?'); h.id = id + 't'; box.appendChild(h);
      if (o.message) { var p = mk('div', 'margin:0 0 10px;color:' + t.muted, o.message); p.id = id + 'm'; box.setAttribute('aria-describedby', id + 'm'); box.appendChild(p); }
      (o.rows || []).forEach(function (r) {
        var row = mk('div', 'border-top:1px solid ' + t.line + ';padding:8px 0');
        var top = mk('div', 'display:flex;justify-content:space-between;gap:12px');
        top.appendChild(mk('span', '', r.label)); top.appendChild(mk('span', 'font-weight:600', String(r.value)));
        row.appendChild(top);
        if (r.names && r.names.length) row.appendChild(mk('div', 'font-size:13px;color:' + t.muted + ';margin-top:2px', r.names.join(', ')));
        box.appendChild(row);
      });
      var inp = null, cancelVal = (o.input || o.choices) ? null : false;   // 1.11.0: prompt() and choose() share this dialog; Cancel / Esc / backdrop give null there
      if (o.input) {
        inp = mk(o.input.multiline ? 'textarea' : 'input', 'width:100%;box-sizing:border-box;min-height:44px;margin:2px 0 0;padding:8px 10px;border-radius:10px;border:1px solid ' + t.line + ';background:' + t.soft + ';color:' + t.fg + ';font:16px ' + t.font);
        if (o.input.multiline) inp.rows = 4; else inp.type = 'text';
        inp.value = o.input.value == null ? '' : String(o.input.value);
        if (o.input.placeholder) inp.placeholder = o.input.placeholder;
        inp.setAttribute('aria-labelledby', id + 't'); box.appendChild(inp);
      }
      var bar = mk('div', 'display:flex;gap:10px;margin-top:14px;flex-wrap:wrap');
      function done(v) { document.removeEventListener('keydown', onKey, true); wrap.remove(); try { prev && prev.focus && prev.focus(); } catch (e) {} resolve(v); }
      function btn(label, kind, v) {
        var b = mk('button', 'flex:1;min-width:110px;min-height:44px;border-radius:10px;font:600 16px ' + t.font + ';cursor:pointer;padding:8px 14px;' +
          (kind === 'danger' ? 'background:#c62828;color:#fff;border:1px solid #c62828' : kind === 'primary' ? 'background:' + t.fg + ';color:' + t.bg + ';border:1px solid ' + t.fg : 'background:transparent;color:' + t.fg + ';border:1px solid ' + t.line), label);
        b.type = 'button'; b.addEventListener('click', function () { done(typeof v === 'function' ? v() : v); }); return b;
      }
      var cancel = (single || o.hideCancel) ? null : btn(o.cancelLabel || 'Cancel', 'plain', cancelVal);
      var ok = null;
      if (o.choices && o.choices.length) {
        bar.style.flexDirection = 'column';
        o.choices.forEach(function (c, i) { var cb = btn(c.label, c.danger ? 'danger' : (i === 0 ? 'primary' : 'plain'), c.value); cb.style.flex = 'none'; cb.style.width = '100%'; bar.appendChild(cb); if (!ok) ok = cb; });
        if (cancel) { cancel.style.flex = 'none'; cancel.style.width = '100%'; bar.appendChild(cancel); }
      } else {
        ok = btn(o.okLabel || 'OK', o.danger ? 'danger' : 'primary', inp ? function () { return inp.value; } : true);
        if (cancel) bar.appendChild(cancel); bar.appendChild(ok);
      }
      box.appendChild(bar); wrap.appendChild(box);
      wrap.addEventListener('mousedown', function (e) { if (e.target === wrap && cancel) done(cancelVal); });
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(cancel ? cancelVal : true); return; }
        if (e.key === 'Enter' && inp && !o.input.multiline) { e.preventDefault(); e.stopPropagation(); done(inp.value); return; }
        if (e.key === 'Tab') {
          var f = [].slice.call(box.querySelectorAll('button,input,textarea')); if (!f.length) return;
          var i = f.indexOf(document.activeElement);
          if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
        }
      }
      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(wrap);
      if (inp) { inp.focus(); try { inp.select(); } catch (e) {} } else (o.danger && cancel ? cancel : ok).focus();
    });
  }
  function enqueue(fn) { var p = queue.then(fn, fn); queue = p.then(function () {}, function () {}); return p; }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }
  function restoreSummary(c, noun) {
    noun = noun || 'item'; c = c || {};
    var a = [];
    if (c.return) a.push('bring back ' + plural(c.return, noun));
    if (c.replace) a.push('replace ' + c.replace);
    if (c.keep) a.push('keep ' + c.keep + ' that changed since');
    if (c.deleted) a.push('leave ' + c.deleted + ' deleted since');
    if (c.onlyCloud) a.push('keep ' + c.onlyCloud + ' added since');
    if (!a.length) return 'Restoring will not change anything.';
    var last = a.pop();
    return 'Restoring will ' + (a.length ? a.join(', ') + ', and ' : '') + last + '.';
  }
  function previewRows(p, noun) {
    var c = p.counts, n = p.names, rows = [];
    function add(g, label) { if (c[g]) rows.push({ label: label, value: c[g], names: n[g] }); }
    add('return', 'Will come back'); add('replace', 'Will be replaced by the backup'); add('keep', 'Kept as they are now (newer)');
    add('deleted', 'Stay deleted'); add('onlyCloud', 'Added since the backup, kept'); add('unchanged', 'Already the same');
    return rows;
  }
  window.PalUI = {
    VERSION: 2,
    confirm: function (o) { return enqueue(function () { return dialog(o || {}, false); }); },
    // 1.11.0 (B3 / SUITE-05): prompt({ title, message, input:{ value, placeholder, multiline }, okLabel, cancelLabel }) -> Promise<string|null>   (Cancel, Esc or backdrop = null; Enter submits a single-line box)
    prompt: function (o) { o = Object.assign({}, o || {}); o.input = o.input || {}; return enqueue(function () { return dialog(o, false); }); },
    // choose({ title, message, choices:[{ label, value, danger? }], cancelLabel }) -> Promise<value|null>: several named actions instead of typing a word
    choose: function (o) { return enqueue(function () { return dialog(o || {}, false); }); },
    notice: function (o) { return enqueue(function () { return dialog(o || {}, true); }); },
    toast: function (message, o) {
      o = o || {};
      try {
        var t = theme(); if (toastEl) toastEl.remove(); clearTimeout(toastTm);
        var el = mk('div', 'position:fixed;left:50%;bottom:calc(20px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:2147483001;max-width:min(92vw,420px);background:' + t.fg + ';color:' + t.bg + ';border-radius:10px;padding:10px 14px;font:500 15px/1.4 ' + t.font + ';display:flex;gap:12px;align-items:center;box-shadow:0 6px 24px rgba(0,0,0,.35)');
        el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
        el.appendChild(mk('span', '', message));
        if (o.action && o.action.label) { var b = mk('button', 'background:none;border:0;color:inherit;text-decoration:underline;font:600 15px ' + t.font + ';min-height:32px;cursor:pointer;padding:0 4px', o.action.label); b.type = 'button'; b.addEventListener('click', function () { el.remove(); toastEl = null; try { o.action.onClick && o.action.onClick(); } catch (e) {} }); el.appendChild(b); }
        document.body.appendChild(el); toastEl = el;
        toastTm = setTimeout(function () { if (toastEl === el) { el.remove(); toastEl = null; } }, o.ms || 3500);
      } catch (e) {}
    },
    restoreSummary: restoreSummary,
    confirmRestore: function (o) {
      o = o || {}; var p = o.preview;
      if (!p || !p.ok) return window.PalUI.confirm({ title: 'Restore ' + (o.app || 'this backup') + '?', message: "Couldn't check the cloud copy" + (p && p.error ? ' (' + p.error + ')' : '') + ", so there's no preview of what will change. The restore will run as usual." + (o.extra ? ' ' + o.extra : ''), okLabel: 'Restore', cancelLabel: 'Cancel' });
      return window.PalUI.confirm({ title: 'Restore ' + (o.app || 'this backup') + '?', message: restoreSummary(p.counts, o.noun) + (p.authoritative ? ' This restore replaces the cloud copy of those.' : ' The cloud copy stays in charge where it is newer.') + (o.extra ? ' ' + o.extra : ''), rows: previewRows(p, o.noun), okLabel: 'Restore', cancelLabel: 'Cancel', danger: !!(p.counts.replace || p.counts.return) });
    },
    // 1.8.0 — one call an app makes BEFORE it changes anything. collections: [{table, records, opts}] (opts as restorePreview). Resolves {proceed, preview}.
    guardRestore: function (o) {
      o = o || {}; var cols = o.collections || [];
      var hasS = o.signedIn !== undefined ? !!o.signedIn : (window.PalSync && window.PalSync.hasSession && window.PalSync.hasSession());   // 1.8.1: o.signedIn lets an app with its own session say so
      if (!hasS) return window.PalUI.confirm({ title: 'Restore ' + (o.app || 'this backup') + '?', message: "You're not signed in, so the cloud copy can't be compared. The restore runs on this device" + (o.localOnly ? '.' : ' and syncs the next time you sign in.') + (o.extra ? ' ' + o.extra : ''), okLabel: 'Restore', cancelLabel: 'Cancel' }).then(function (ok) { return { proceed: !!ok, preview: null }; });
      return Promise.all(cols.map(function (c) { return window.PalSync.restorePreview(c.table, c.records, c.opts); })).then(function (ps) {
        var agg = { ok: false, counts: { return: 0, replace: 0, keep: 0, deleted: 0, onlyCloud: 0, unchanged: 0 }, names: { return: [], replace: [], keep: [], deleted: [], onlyCloud: [], unchanged: [] }, authoritative: false, unchecked: 0, error: '' };
        ps.forEach(function (p) {
          if (!p || !p.ok) { agg.unchecked++; if (p && p.error && !agg.error) agg.error = p.error; return; }
          agg.ok = true; if (p.authoritative) agg.authoritative = true;
          Object.keys(agg.counts).forEach(function (k) { agg.counts[k] += p.counts[k] || 0; (p.names[k] || []).forEach(function (n) { if (agg.names[k].length < 5) agg.names[k].push(n); }); });
        });
        var extra = (o.extra || '') + (agg.ok && agg.unchecked ? ' (' + agg.unchecked + ' part' + (agg.unchecked > 1 ? 's' : '') + ' of the cloud copy could not be checked.)' : '');
        return window.PalUI.confirmRestore({ app: o.app, noun: o.noun, preview: agg, extra: extra.trim() }).then(function (ok) { return { proceed: !!ok, preview: agg }; });
      }, function () { return window.PalUI.confirmRestore({ app: o.app, preview: { ok: false, error: 'check failed' } }).then(function (ok) { return { proceed: !!ok, preview: null }; }); });
    },
    // 1.8.0 — one call AFTER the restore ran. Describes what the preview expected; it does not re-read the cloud.
    finishRestore: function (o) {
      o = o || {}; var p = o.preview, c = p && p.ok ? p.counts : null;
      var noun = o.noun || 'records', lines = [];
      if (!c) return window.PalUI.notice({ title: 'Restore finished', message: (o.summary ? o.summary + ' ' : '') + "The cloud copy wasn't compared, so it will be reconciled by the next sync.", okLabel: 'OK' });
      if (c.return) lines.push({ label: 'Back from the backup', value: c.return });
      if (c.replace) lines.push({ label: p.authoritative ? 'Replaced in the cloud' : 'Replaced by the backup', value: c.replace });
      if (c.keep) lines.push({ label: 'Cloud copy newer, kept', value: c.keep, names: p.names.keep });
      if (c.deleted) lines.push({ label: 'Deleted elsewhere, stay deleted', value: c.deleted, names: p.names.deleted });
      if (c.onlyCloud) lines.push({ label: 'Only in the cloud, kept', value: c.onlyCloud });
      return window.PalUI.notice({ title: 'Restore finished', message: (o.summary ? o.summary + ' ' : '') + (lines.length ? (p.authoritative ? 'The backup is now the cloud copy of ' + noun + '.' : 'The next sync keeps the newer cloud copy where there is one.') : 'Nothing needed to change.'), rows: lines, okLabel: 'OK' });
    },
    showRestoreReport: function (o) {
      o = o || {}; var r = o.report;
      if (!r || !r.ok) return window.PalUI.notice({ title: 'Restore finished', message: "Couldn't check the cloud copy afterwards. Open the app on another device to see the result.", okLabel: 'OK' });
      var rows = [];
      if (r.returnedOf) rows.push({ label: 'Came back', value: r.returned + ' of ' + r.returnedOf, names: r.notReturned.length ? ['not back: ' + r.notReturned.join(', ')] : null });
      if (r.replacedOf) rows.push({ label: 'Replaced by the backup', value: r.replaced + ' of ' + r.replacedOf, names: r.notReplaced.length ? ['kept as before: ' + r.notReplaced.join(', ')] : null });
      var all = r.returned === r.returnedOf && r.replaced === r.replacedOf;
      return window.PalUI.notice({ title: 'Restore finished', message: rows.length ? (all ? 'Everything in the backup is now in the cloud copy.' : 'Some records stayed as they were because the cloud copy was newer or deleted.') : 'Nothing needed to change.', rows: rows, okLabel: 'OK' });
    }
  };
})();


// ── PalUI.dataSheet (bundle 1.9.0, R39 / SB-2): ONE Sync & Backup sheet for every app ──────────────────────────────────────
// The app calls PalUI.dataSheet.mount(cfg) once at start-up. The sheet is built hidden and kept in the page, so the element ids an
// app's own code writes to (status rows, log box, file input) always exist. The app's own extras (storage figures, import tools,
// danger zone, ...) are MOVED into named slots by reference, so their ids and handlers keep working. Same layout and wording in
// every app; bottom sheet on phones, centred window on desktop. It stores nothing and changes no data.
//   cfg.ids      { status, session, user, log }   ids the sheet creates for the three status values and the log box
//   cfg.fileId   id of the hidden file input (restore); cfg.accept
//   cfg.onPull / onPush / onExport / onFile(event) / onOpen() / onClose()
//   cfg.extraButtons  [{label, onClick}]  extra buttons beside Download backup (for example Copy to clipboard)
//   cfg.hintId   id of a small line under the backup buttons (for example "Last backup ...")
//   cfg.slots    { top, afterSync, afterBackup, bottom } each an element or an id
//   cfg.exportLabel / cfg.restoreLabel / cfg.pullLabel / cfg.pushLabel  optional wording overrides (default is the same everywhere)
//   cfg.hidePush / cfg.hideLog  for an app with no push or no sync log (HTML Vault)
(function () {
  if (!window.PalUI || window.PalUI.dataSheet) return;
  var mountedCfg = null, root = null, panel = null, prevFocus = null, openState = false, aboutBox = null;
  function fillAbout() {   // 1.10.0: About line, read from PalShared.app each time the sheet opens (parts such as Music register late)
    if (!aboutBox) return;
    var lines = [], ai = null; try { ai = window.PalShared && window.PalShared.app && window.PalShared.app.get(); } catch (e) {}
    if (ai) { lines.push(['About', ai.name + ' v' + ai.version]); ai.parts.forEach(function (p) { lines.push(['', p.name + ' v' + p.version]); }); }
    var lib = ''; try { lib = window.PalShared && window.PalShared.VERSION || ''; } catch (e) {}
    if (lib) lines.push([ai ? '' : 'About', 'Library ' + lib]);
    aboutBox.textContent = '';
    lines.forEach(function (l) { var d = document.createElement('div'); d.textContent = (l[0] ? l[0] + ': ' : '') + l[1]; aboutBox.appendChild(d); });
  }
  function el(tag, css, text) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; }
  function rgbOf(c) { var m = /rgba?\(([^)]+)\)/.exec(c || ''); if (!m) return null; var a = m[1].split(',').map(function (x) { return parseFloat(x); }); return a; }
  function palette() {
    var el0 = document.body || document.documentElement, cs = null, bg = null, fg = null;
    try { cs = getComputedStyle(el0); bg = rgbOf(cs.backgroundColor); if (!bg || bg.length > 3 && bg[3] === 0) bg = rgbOf(getComputedStyle(document.documentElement).backgroundColor); fg = rgbOf(cs.color); } catch (e) {}
    var dark = false; try { dark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) {}
    if (!bg || (bg.length > 3 && bg[3] === 0)) bg = dark ? [24, 24, 28] : [255, 255, 255];
    if (!fg) fg = (bg[0] + bg[1] + bg[2] < 380) ? [240, 240, 240] : [20, 20, 20];
    var c = function (a, al) { return 'rgba(' + a[0] + ',' + a[1] + ',' + a[2] + ',' + (al == null ? 1 : al) + ')'; };
    return { bg: c(bg), fg: c(fg), line: c(fg, .22), soft: c(fg, .07), muted: c(fg, .68), font: (cs && cs.fontFamily) || 'system-ui,sans-serif' };
  }
  function byRef(x) { return !x ? null : (typeof x === 'string' ? document.getElementById(x) : x); }
  function label(t, text) { return el('div', 'font:600 12px ' + t.font + ';letter-spacing:.04em;text-transform:uppercase;color:' + t.muted + ';margin:18px 0 6px', text); }
  function btn(t, text, primary, fn) {
    var b = el('button', 'flex:1 1 150px;min-height:44px;border-radius:10px;font:600 15px ' + t.font + ';cursor:pointer;padding:8px 12px;' +
      (primary ? 'background:' + t.fg + ';color:' + t.bg + ';border:1px solid ' + t.fg : 'background:transparent;color:' + t.fg + ';border:1px solid ' + t.line), text);
    b.type = 'button'; b.addEventListener('click', function () { try { fn && fn(); } catch (e) { try { console.error(e); } catch (x) {} } }); return b;
  }
  function row(t, name, id) {
    var r = el('div', 'display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-top:1px solid ' + t.line + ';font:15px ' + t.font);
    r.appendChild(el('span', 'color:' + t.muted, name));
    var v = el('span', 'font-weight:600;text-align:right;word-break:break-word', '—'); if (id) v.id = id; r.appendChild(v); return r;
  }
  function build(cfg) {
    var t = palette(); cfg = cfg || {}; var ids = cfg.ids || {};
    root = el('div', 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2000;background:rgba(0,0,0,.55);display:none;box-sizing:border-box;font-family:' + t.font);
    root.setAttribute('data-pal-datasheet', '1');
    if (!document.getElementById('pal-datasheet-css')) { var st = el('style'); st.id = 'pal-datasheet-css'; st.textContent = '[data-pal-datasheet] .log-entry{padding:1px 0}[data-pal-datasheet] .log-entry.err,[data-pal-datasheet] .log-entry.error{color:#c62828}[data-pal-datasheet] .log-entry.ok,[data-pal-datasheet] .log-entry.success{color:#2e7d32}[data-pal-datasheet] .log-entry.warn{color:#b26a00}[data-pal-datasheet] button:focus-visible{outline:2px solid currentColor;outline-offset:2px}[data-pal-datasheet] .pal-ds-label{font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;opacity:.7;margin:18px 0 6px}[data-pal-datasheet] .pal-ds-rows{border-bottom:1px solid rgba(128,128,128,.35)}[data-pal-datasheet] .pal-ds-row{display:flex;justify-content:space-between;gap:12px;padding:7px 0;border-top:1px solid rgba(128,128,128,.35);font-size:15px}[data-pal-datasheet] .pal-ds-row>span:first-child{opacity:.72}[data-pal-datasheet] .pal-ds-row>span:last-child{font-weight:600;text-align:right;word-break:break-word}[data-pal-datasheet] .pal-ds-note{font-size:13px;line-height:1.5;opacity:.75;margin:6px 0}[data-pal-datasheet] .pal-ds-btns{display:flex;gap:10px;flex-wrap:wrap;margin:8px 0}[data-pal-datasheet] .pal-ds-btn{flex:1 1 150px;min-height:44px;border-radius:10px;font:600 15px inherit;font-family:inherit;padding:8px 12px;cursor:pointer;background:transparent;color:inherit;border:1px solid rgba(128,128,128,.5)}[data-pal-datasheet] .pal-ds-btn.danger{color:#c62828;border-color:#c62828}[data-pal-datasheet] .pal-ds-extra input[type=file]{font-size:14px;max-width:100%}'; document.head.appendChild(st); }
    panel = el('div', 'background:' + t.bg + ';color:' + t.fg + ';border:1px solid ' + t.line + ';box-sizing:border-box;width:100%;max-width:520px;max-height:90vh;overflow:auto;-webkit-overflow-scrolling:touch;padding:16px 18px calc(18px + env(safe-area-inset-bottom,0px));box-shadow:0 12px 40px rgba(0,0,0,.35)');
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', 'Sync and backup'); panel.setAttribute('data-pal-datasheet-panel', '1');
    var head = el('div', 'display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 4px');
    head.appendChild(el('div', 'font:600 18px ' + t.font, '💾 Sync & Backup'));
    var x = el('button', 'min-width:44px;min-height:44px;border-radius:10px;background:transparent;color:' + t.fg + ';border:1px solid ' + t.line + ';font:600 16px ' + t.font + ';cursor:pointer', '✕');
    x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.addEventListener('click', close); head.appendChild(x); panel.appendChild(head);
    var slots = {}; ['top', 'afterSync', 'afterBackup', 'bottom'].forEach(function (k) { slots[k] = el('div', ''); slots[k].className = 'pal-ds-extra'; slots[k].setAttribute('data-slot', k); });
    panel.appendChild(slots.top);
    panel.appendChild(label(t, 'Cloud sync'));
    var rows = el('div', 'border-bottom:1px solid ' + t.line);
    rows.appendChild(row(t, 'Status', ids.status)); rows.appendChild(row(t, 'Session', ids.session)); rows.appendChild(row(t, 'User', ids.user)); panel.appendChild(rows);
    var pp = el('div', 'display:flex;gap:10px;flex-wrap:wrap;margin-top:10px');
    pp.appendChild(btn(t, cfg.pullLabel || '↓ Pull from cloud', false, cfg.onPull)); if (!cfg.hidePush) pp.appendChild(btn(t, cfg.pushLabel || '↑ Push to cloud', false, cfg.onPush)); panel.appendChild(pp);
    if (!cfg.hideLog) {
      panel.appendChild(label(t, 'Sync log'));
      var log = el('div', 'background:' + t.soft + ';border-radius:8px;padding:8px 10px;font:12px/1.6 ui-monospace,Menlo,Consolas,monospace;max-height:150px;overflow:auto;white-space:pre-wrap;word-break:break-word');
      if (ids.log) log.id = ids.log; log.textContent = 'No sync activity yet'; panel.appendChild(log);
    }
    panel.appendChild(slots.afterSync);
    panel.appendChild(label(t, 'Backup'));
    var bb = el('div', 'display:flex;gap:10px;flex-wrap:wrap');
    bb.appendChild(btn(t, cfg.exportLabel || '↓ Download backup', true, cfg.onExport));
    (cfg.extraButtons || []).forEach(function (b) { bb.appendChild(btn(t, b.label, false, b.onClick)); });
    var fi = el('input'); fi.type = 'file'; fi.accept = cfg.accept || '.json,application/json'; fi.style.cssText = 'display:none'; if (cfg.fileId) fi.id = cfg.fileId;
    fi.addEventListener('change', function (e) { try { cfg.onFile && cfg.onFile(e); } catch (er) { try { console.error(er); } catch (x2) {} } });
    bb.appendChild(btn(t, cfg.restoreLabel || '↑ Restore from backup', false, function () { fi.value = ''; fi.click(); }));
    panel.appendChild(bb); panel.appendChild(fi);
    if (cfg.hintId) { var h = el('div', 'font:13px ' + t.font + ';color:' + t.muted + ';margin-top:8px'); h.id = cfg.hintId; panel.appendChild(h); }
    panel.appendChild(slots.afterBackup);
    panel.appendChild(slots.bottom);
    aboutBox = el('div', 'margin-top:18px;border-top:1px solid ' + t.line + ';padding-top:10px;font:13px/1.6 ' + t.font + ';color:' + t.muted);
    aboutBox.setAttribute('data-pal-about', '1'); panel.appendChild(aboutBox); fillAbout();   // 1.10.0 (SUITE-19)
    panel.appendChild(el('div', 'font:12px/1.5 ' + t.font + ';color:' + t.muted + ';margin-top:18px', 'Cloud sync works when this app is opened through Pete’s Apps (it needs the launcher login). Opened on its own it runs on this device only, so download a backup regularly.'));
    var s = cfg.slots || {};
    Object.keys(slots).forEach(function (k) { var n = byRef(s[k]); if (n) { n.style.display = ''; slots[k].appendChild(n); } });
    root.appendChild(panel);
    root.addEventListener('mousedown', function (e) { if (e.target === root) close(); });
    document.body.appendChild(root);
    layout();
  }
  function layout() {
    if (!root) return;
    var phone = false; try { phone = window.innerWidth < 640; } catch (e) {}
    root.style.alignItems = phone ? 'flex-end' : 'center'; root.style.justifyContent = 'center'; root.style.padding = phone ? '0' : '16px';
    panel.style.borderRadius = phone ? '16px 16px 0 0' : '14px'; panel.style.maxHeight = phone ? '92vh' : '88vh';
  }
  function onKey(e) {
    if (!openState) return;
    if (e.key === 'Escape') {
      // leave Escape to a confirm / notice dialog that is actually on screen (hidden dialogs kept in the page do not count)
      var others = document.querySelectorAll('[role=alertdialog],[role=dialog][aria-modal]:not([data-pal-datasheet-panel])');
      for (var i = 0; i < others.length; i++) { var o = others[i]; if (o.getClientRects().length && getComputedStyle(o).visibility !== 'hidden') return; }
      e.preventDefault(); close();
    }
  }
  function open() {
    if (!root) return false;
    try { if (mountedCfg && mountedCfg.onOpen) mountedCfg.onOpen(); } catch (e) { try { console.error(e); } catch (x) {} }
    try { fillAbout(); } catch (e) {}
    prevFocus = document.activeElement; layout(); root.style.display = 'flex'; openState = true;
    try { panel.scrollTop = 0; panel.setAttribute('tabindex', '-1'); panel.style.outline = 'none'; panel.focus(); } catch (e) {}
    return true;
  }
  function close() {
    if (!root || !openState) return; root.style.display = 'none'; openState = false;
    try { if (mountedCfg && mountedCfg.onClose) mountedCfg.onClose(); } catch (e) {}
    try { prevFocus && prevFocus.focus && prevFocus.focus(); } catch (e) {}
  }
  function mount(cfg) {
    if (root) return api;
    mountedCfg = cfg || {};
    var go = function () { if (!root) build(mountedCfg); };
    if (document.body) go(); else document.addEventListener('DOMContentLoaded', go);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', layout);
    return api;
  }
  // PalUI.pill.dock(target, opts) — R39 / SB-1: one position for the sync pill on a desktop screen (top right, same size in every app).
  // Below opts.minWidth (default 1100, where these apps put their pill in the top bar already) it does nothing, so phones and tablets are
  // untouched. Skipped when the page carries an "embedded" class (an app shown inside another app). Stores nothing, changes no data.
  function dockPill(target, o) {
    o = o || {}; var min = o.minWidth || 1100, st = ['position', 'top', 'right', 'left', 'bottom', 'width', 'min-width', 'height', 'margin', 'padding', 'border-radius', 'font-size', 'white-space', 'z-index', 'display', 'transform', 'align-items', 'justify-content', 'gap'];
    function node() { return typeof target === 'string' ? document.querySelector(target) : target; }
    function apply() {
      var e = node(); if (!e) return;
      var skip = false; try { var c = document.documentElement.classList; skip = c.contains('embedded') || c.contains('is-embedded'); } catch (x) {}
      var on = window.innerWidth >= min && !skip;
      if (!on) { st.forEach(function (k) { e.style.removeProperty(k); }); return; }
      var v = { position: 'fixed', top: (o.top == null ? 6 : o.top) + 'px', right: (o.right == null ? 16 : o.right) + 'px', left: 'auto', bottom: 'auto', width: 'auto', 'min-width': '0', height: '28px', margin: '0', padding: '0 12px', 'border-radius': '999px', 'font-size': '12px', 'white-space': 'nowrap', 'z-index': '900', display: 'inline-flex', transform: 'none', 'align-items': 'center', 'justify-content': 'center', gap: '6px' };
      Object.keys(v).forEach(function (k) { e.style.setProperty(k, v[k], 'important'); });
    }
    apply(); window.addEventListener('resize', apply);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
    return apply;
  }
  window.PalUI.pill = { dock: dockPill, VERSION: 1 };
  var api = { mount: mount, open: open, close: close, isOpen: function () { return openState; }, isMounted: function () { return !!root; }, VERSION: 1 };
  window.PalUI.dataSheet = api;
})();

// ══════════════════════════════════════════════════════════════════
// SECTION 5 of 5 — PalShared: bundle identity, date helpers, failed-write handler (bundle 1.4.0, 4 Nov 2026, Suite WP1.2 / WP1.4)
// ══════════════════════════════════════════════════════════════════

/**
 * PalShared — identifies this file and holds small shared helpers. Additive: nothing above is changed.
 *   VERSION   bundle version of pal-shared.js (semver). patch = comment/fix with no API change, minor = new function, major = removed/changed function.
 *             1.0.0 localISO. 1.1.0 safeSet, writeFailure, fmtDate, fmtDateTime, parseDate. 1.2.0 ukDateInputs. 1.3.0 ukDateInputs gains a calendar button. 1.3.1 calendar button fixes. 1.4.0 (this release) calendar button reworked: a transparent native date input over the icon.
 *             1.5.0 (Suite Phase 2 Batch A) PalContract 1.2: optional app / schema / caps fields and an automatic lib field, a debounced cloud copy in the pal_contracts table, PalContract.pullCloud() for the launcher; new PalBridge 1.0 (listen). Nothing existing changes; no app uses PalBridge yet.
 *             1.6.0 (Suite Phase 3, R33) PalContract 1.3: optional trim ladder (opts.trim), a `stale` marker when a contract cannot be stored, and the cloud copy made from the trimmed contract. Additive; an app that passes nothing behaves as before except that a refused publish now marks the kept contract stale.
 *             1.14.0 (CONTRACT-08) PalContract.pullCloud: new opts.retired (ids skipped quietly, local pal_x_<id> removed, counted as `retired`, not `rejected`) and a rejectedList (id + reason, up to 10) in the status. Additive.
 *             1.13.0 (CONTRACT-07) new section 7, PalLog: a small error log (last 50 entries, 14 days, one key) fed by window error / unhandled rejection handlers and by three library failure points (sync push, sync pull, contract too large). Additive; no existing function changed. The Device check and the launcher read it.
 *             1.11.0 (Suite B3, R43, SUITE-05) PalUI.prompt and PalUI.choose (additive; confirm, notice, toast and the restore dialogs unchanged): a text box and a set of named buttons in the same self-styled dialog, so apps can drop the browser's own prompt() and typed-word choices. PalUI.VERSION 2.
 *             1.10.0 (Suite B2a, R41, SUITE-18 / SUITE-19) new PalShared.app (register / addPart / get / label): an app states its version once. PalContract.publish fills `app` from it when the app passes none; the PalBridge ping reply gains `appVersion`; PalUI.dataSheet gains an About block (app, parts, library). Additive; no existing function changed, and an app that does not register behaves as before (the About block then shows only the library).
 *             1.9.0 (Suite Phase 3, R39) new PalUI.dataSheet (one Sync & Backup sheet for the apps) and PalUI.pill.dock (sync pill top right on desktop). Additive; no existing function changed.
 *             1.8.1 (Suite Phase 3, R35.1) guardRestore accepts signedIn (apps with their own session); restorePreview needs no PalSync session when rows are supplied. Fix for R35-T5 (Gigs & Trips said 'not signed in').
 *             1.8.0 (Suite Phase 3, R35) restore 1.1 / ui 1.1: restorePreview now agrees with PalSync.pull (cloud-deleted records stay deleted; stamps from the data field only; opts.tombstoneByStamp for Gigs); opts.rows; PalUI.guardRestore and PalUI.finishRestore used by five apps.
 *             1.7.0 (Suite Phase 3, R34) new section 4d: PalSync.restorePreview / restoreReport (read-only restore preview and report, D11) and PalUI (confirm, notice, toast, restore dialogs). Additive; no app calls them yet.
 *   SECTIONS  versions of the four sections as they stood when VERSION was set (for the launcher's future mismatch report).
 *   localISO(d)   the LOCAL calendar date of Date d (default now) as 'YYYY-MM-DD'; '' for an invalid Date. Use this instead of
 *                 d.toISOString().slice(0, 10), which is the UTC date and a day early for local-midnight dates in British Summer Time.
 *   safeSet(key, value, label)   localStorage.setItem that never throws. Returns true when stored, false when the browser refused
 *                 (storage full or blocked). On failure it tells the user once (a red bar, at most once every 30 seconds) and records
 *                 the failure in PalShared.lastWriteFailure. The caller carries on, so the rest of its save still runs.
 *   writeFailure(label, err)     the reporting half of safeSet, for apps that already have their own try/catch.
 *   fmtDate(v)    UK display date 'dd/mm/yy' (Suite decision D10). v is 'YYYY-MM-DD', a longer ISO timestamp, or a Date. Timestamps and
 *                 Dates are shown in the viewer's local time. '' when invalid.
 *   fmtDateTime(v) 'dd/mm/yy hh:mm' (24 hour, local time). '' when invalid.
 *   parseDate(str) typed date -> 'YYYY-MM-DD'. Accepts d/m/yy, d/m/yyyy (separators / . - or space) and ISO. A two-digit year means 20yy.
 *                 Returns '' when it is not a real calendar date. Stored dates stay ISO; only display and typing are UK.
 */
window.PalShared = (function () {
  function pad2(n) { return String(n).padStart(2, '0'); }
  function localISO(d) {
    d = d || new Date();
    if (!(d instanceof Date) || isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function toDate(v) {
    if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
    if (typeof v === 'number') { var n = new Date(v); return isNaN(n.getTime()) ? null : n; }
    var s = String(v == null ? '' : v).trim();
    if (!s) return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (m) { var d0 = new Date(+m[1], +m[2] - 1, +m[3]); return (d0.getFullYear() === +m[1] && d0.getMonth() === +m[2] - 1 && d0.getDate() === +m[3]) ? d0 : null; }
    var d1 = new Date(s);
    return isNaN(d1.getTime()) ? null : d1;
  }
  function fmtDate(v) {
    var d = toDate(v);
    return d ? pad2(d.getDate()) + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getFullYear() % 100) : '';
  }
  function fmtDateTime(v) {
    var d = toDate(v);
    return d ? fmtDate(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) : '';
  }
  function parseDate(str) {
    var s = String(str == null ? '' : str).trim();
    if (!s) return '';
    var y, mo, da, m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
    if (m) { y = +m[1]; mo = +m[2]; da = +m[3]; }
    else {
      m = /^(\d{1,2})[\/.\-\s](\d{1,2})[\/.\-\s](\d{2}|\d{4})$/.exec(s);
      if (!m) return '';
      da = +m[1]; mo = +m[2]; y = +m[3];
      if (m[3].length === 2) y += 2000;
    }
    var d = new Date(y, mo - 1, da);
    if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) return '';
    return y + '-' + pad2(mo) + '-' + pad2(da);
  }

  var lastWarn = 0;
  var api = { lastWriteFailure: null, writeFailures: 0 };
  function showBar(text) {
    try {
      if (!document.body) return;
      var el = document.getElementById('pal-write-warn');
      if (!el) {
        el = document.createElement('div');
        el.id = 'pal-write-warn';
        el.setAttribute('role', 'alert');
        el.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:2147483647;background:#b3261e;color:#fff;font:600 13px/1.4 -apple-system,system-ui,sans-serif;padding:10px 14px;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.35)';
        el.onclick = function () { el.style.display = 'none'; };
        document.body.appendChild(el);
      }
      el.textContent = text;
      el.style.display = 'block';
      setTimeout(function () { try { el.style.display = 'none'; } catch (e) {} }, 12000);
    } catch (e) {}
  }
  function writeFailure(label, err) {
    api.writeFailures++;
    api.lastWriteFailure = { label: label || '', at: new Date().toISOString(), error: String((err && (err.name || err.message)) || err || '') };
    var now = Date.now();
    if (now - lastWarn < 30000) return;
    lastWarn = now;
    showBar('Could not save your latest change on this device (storage is full or blocked). Take a backup now - changes may be lost if you close the app. Tap to dismiss.');
  }
  function safeSet(key, value, label) {
    try { localStorage.setItem(key, value); return true; }
    catch (e) { writeFailure(label || key, e); return false; }
  }

  // ukDateInputs(): shows every <input type="date"> as a dd/mm/yy text box on every device. The native picker follows the
  // device region (not the page language), so it cannot be forced to UK order from the page. The element keeps its id and its
  // .value contract: reading .value returns ISO 'YYYY-MM-DD' (or '' while incomplete/invalid); setting .value takes ISO.
  // Typing 041126 gives 04/11/26. Safe to call more than once; also covers inputs added later (modals).
  var ukOn = false;
  function ukEnhance(el) {
    if (!el || el.__ukd || el.tagName !== 'INPUT' || String(el.type).toLowerCase() !== 'date') return;
    el.__ukd = 1;
    var raw = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    var start = raw.get.call(el);
    el.type = 'text';
    el.setAttribute('inputmode', 'numeric');
    el.setAttribute('placeholder', 'dd/mm/yy');
    el.setAttribute('autocomplete', 'off');
    el.maxLength = 10;
    function norm(t) {
      t = String(t == null ? '' : t).trim();
      var m = /^(\d{2})(\d{2})(\d{2}|\d{4})$/.exec(t);
      return m ? m[1] + '/' + m[2] + '/' + m[3] : t;
    }
    Object.defineProperty(el, 'value', {
      configurable: true,
      get: function () { return parseDate(norm(raw.get.call(el))); },
      set: function (v) { var p = parseDate(norm(v)); raw.set.call(el, p ? fmtDate(p) : ''); mark(); }
    });
    function mark() {
      var t = raw.get.call(el).trim();
      var bad = t && !parseDate(norm(t));
      el.style.outline = bad ? '2px solid #d33' : '';
      el.title = bad ? 'Enter a date like 27/11/26' : '';
    }
    el.addEventListener('input', function (e) {
      var t = raw.get.call(el);
      if (e && e.inputType && e.inputType.indexOf('delete') === 0) { mark(); return; }
      if (/^\d{2}$/.test(t) || /^\d{2}\/\d{2}$/.test(t)) raw.set.call(el, t + '/');
      mark();
    });
    el.addEventListener('blur', function () {
      var p = parseDate(norm(raw.get.call(el)));
      if (p) raw.set.call(el, fmtDate(p));
      mark();
    });
    el.value = start;
    ukCalendar(el, raw);
  }
  // Calendar button: the icon is a background image inside the right edge of the box, and a transparent NATIVE date input
  // sits exactly over it, so a tap or click lands on a real date control and the device opens its own picker (script-opened
  // pickers on hidden elements are refused by iOS Safari and others). The overlay is positioned from the box's real rectangle
  // and re-checked on resize/scroll/touch and every 150 ms, so layout changes do not leave it behind.
  var ukIcon = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 24 24' fill='none' stroke='%23888' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='5' width='18' height='16' rx='2'/%3E%3Cpath d='M16 3v4M8 3v4M3 10h18'/%3E%3C/svg%3E\")";
  var ukPairs = [], ukTimer = 0, ukStyled = false;
  var ukIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function ukPlace() {
    for (var i = ukPairs.length - 1; i >= 0; i--) {
      var el = ukPairs[i].el, ov = ukPairs[i].ov;
      if (!el.isConnected) { if (ov.parentNode) ov.parentNode.removeChild(ov); ukPairs.splice(i, 1); continue; }
      var r = el.getBoundingClientRect();
      if (!r.width || !r.height || el.disabled || el.readOnly) { ov.style.display = 'none'; continue; }
      ov.style.display = 'block';
      var w = 42, h = r.height, want = r.right - w;
      if (!ov.__w || ov.__w !== w || ov.__h !== h) { ov.style.width = w + 'px'; ov.style.height = h + 'px'; ov.__w = w; ov.__h = h; }
      var o = ov.getBoundingClientRect();
      var dx = want - o.left, dy = r.top - o.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        ov.style.left = ((parseFloat(ov.style.left) || 0) + dx) + 'px';
        ov.style.top = ((parseFloat(ov.style.top) || 0) + dy) + 'px';
      }
    }
  }
  function ukCalendar(el, raw) {
    var st = el.style;
    // important: some app stylesheets set padding/background with !important (e.g. Gym's session date box)
    st.setProperty('padding-right', '40px', 'important');
    st.setProperty('background-image', ukIcon, 'important');
    st.setProperty('background-repeat', 'no-repeat', 'important');
    st.setProperty('background-position', 'right 10px center', 'important');
    st.setProperty('background-size', '20px 20px', 'important');
    try {
      var mw = parseFloat(getComputedStyle(el).maxWidth);
      if (mw && mw < 150) st.setProperty('max-width', '150px', 'important');
    } catch (x) {}
    if (!ukStyled && document.head) {
      ukStyled = true;
      var css = document.createElement('style');
      css.textContent = 'input.pal-ukd-pick{position:absolute;opacity:0;margin:0;padding:0;border:0;min-width:0;min-height:0;box-sizing:border-box;max-width:none;z-index:5;cursor:pointer;background:transparent;font-size:16px;-webkit-appearance:none}' +
        'input.pal-ukd-pick::-webkit-calendar-picker-indicator{position:absolute;left:0;top:0;width:100%;height:100%;margin:0;padding:0;cursor:pointer}';
      document.head.appendChild(css);
    }
    var ov = document.createElement('input');
    ov.__ukd = 1; ov.type = 'date'; ov.className = 'pal-ukd-pick';
    ov.tabIndex = -1; ov.setAttribute('aria-label', 'Pick date from calendar');
    ov.style.left = '0px'; ov.style.top = '0px';
    function sync() { ov.value = el.value || localISO(new Date()); }
    ['pointerdown', 'touchstart', 'mousedown', 'focus'].forEach(function (t) { ov.addEventListener(t, sync, { passive: true }); });
    ov.addEventListener('click', function () {
      sync();
      if (!ukIOS) { try { ov.showPicker(); } catch (x) {} }
    });
    ov.addEventListener('change', function () {
      if (!ov.value) return;
      el.value = ov.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    if (el.parentNode) el.parentNode.insertBefore(ov, el.nextSibling);
    ukPairs.push({ el: el, ov: ov });
    ukPlace();
    if (!ukTimer) {
      ukTimer = setInterval(ukPlace, 150);
      window.addEventListener('resize', ukPlace);
      window.addEventListener('scroll', ukPlace, true);
      document.addEventListener('touchstart', ukPlace, { capture: true, passive: true });
      document.addEventListener('focusin', ukPlace, true);
    }
  }
  function ukScan(root) {
    try {
      var list = (root || document).querySelectorAll ? (root || document).querySelectorAll('input[type="date"]') : [];
      for (var i = 0; i < list.length; i++) ukEnhance(list[i]);
      if (root && root.tagName === 'INPUT') ukEnhance(root);
    } catch (e) {}
  }
  function ukDateInputs() {
    if (ukOn) { ukScan(document); return; }
    ukOn = true;
    try {
      ukScan(document);
      document.addEventListener('DOMContentLoaded', function () { ukScan(document); });
      new MutationObserver(function (muts) {
        for (var i = 0; i < muts.length; i++) {
          var a = muts[i].addedNodes;
          for (var j = 0; j < a.length; j++) if (a[j].nodeType === 1) ukScan(a[j]);
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }

  // ── PalShared.app (bundle 1.10.0, R41 / SUITE-18): the ONE place an app states its own version ──────────────────────────────
  // An app calls PalShared.app.register({ id, name, version, parts? }) once, from its single VERSION constant. Everything else reads it:
  // the contract's `app` field (when the app passes none), the PalBridge ping reply (appVersion), the About lines in the Sync & Backup
  // sheet, and the launcher's Versions list in the Device check. A sub app (for example the Music module inside Gigs & Trips) calls
  // PalShared.app.addPart({ id, name, version }) when it loads. Stores nothing, changes no data.
  var _appInfo = null;
  function clipS(v, n) { return String(v == null ? '' : v).slice(0, n); }
  function cleanPart(p) {
    if (!p || !p.id || p.version == null || p.version === '') return null;
    return { id: clipS(p.id, 24), name: clipS(p.name || p.id, 40), version: clipS(String(p.version).replace(/^v/i, ''), 24) };
  }
  function appRegister(info) {
    if (!info || !info.id || info.version == null || info.version === '') return false;
    var parts = []; (Array.isArray(info.parts) ? info.parts : []).slice(0, 6).forEach(function (p) { var c = cleanPart(p); if (c) parts.push(c); });
    _appInfo = { id: clipS(info.id, 24), name: clipS(info.name || info.id, 40), version: clipS(String(info.version).replace(/^v/i, ''), 24), parts: parts };
    try { if (window.PalXmas && window.PalXmas.start) window.PalXmas.start(_appInfo.id); } catch (e) {}   // 1.12.0: Xmas overlay picks the app's look from its id
    return true;
  }
  function appAddPart(p) {
    var c = cleanPart(p); if (!c || !_appInfo) return false;
    var done = false; _appInfo.parts = _appInfo.parts.map(function (x) { if (x.id === c.id) { done = true; return c; } return x; });
    if (!done && _appInfo.parts.length < 6) _appInfo.parts.push(c);
    return true;
  }
  function appGet() { return _appInfo ? { id: _appInfo.id, name: _appInfo.name, version: _appInfo.version, parts: _appInfo.parts.map(function (x) { return { id: x.id, name: x.name, version: x.version }; }) } : null; }
  function appLabel() { return _appInfo ? _appInfo.name + ' v' + _appInfo.version : ''; }

  /* 1.17.0 (SUITE-CONSIST, Pete 26 Dec 2026): one small stylesheet every page gets, for what no app was doing consistently. Presentation only; nothing here touches data.
     - a visible keyboard focus ring on buttons, links and anything with a tabindex (apps that already style :focus-visible win by being more specific or later)
     - prefers-reduced-motion: animations and transitions shortened to nothing
     - .pal-fab: the one floating + button (Gym's look: 52 px, square corners as in Gym's skin, icon only on a phone, just above the tab pill, hidden on desktop where the rail has the add button). Apps set --fab-bg and --fab-tx.
     - --pal-* tokens (radius, spacing, minimum text) for apps to use in future skins; defining them changes nothing by itself */
  (function suiteStyle() {
    try {
      if (document.getElementById('palSuiteStyle')) return;
      var css = ':root{--pal-r-card:14px;--pal-r-pill:999px;--pal-r-input:10px;--pal-sp-1:4px;--pal-sp-2:8px;--pal-sp-3:12px;--pal-sp-4:16px;--pal-fs-min:11px;--pal-tap:44px}' +
        'button:focus-visible,a:focus-visible,summary:focus-visible,[role="button"]:focus-visible,[tabindex]:not([tabindex="-1"]):focus-visible{outline:2px solid var(--acc,var(--accent,#4cc9ff));outline-offset:2px}' +
        '.pal-fab{position:fixed;right:max(16px,calc(50vw - 268px));bottom:calc(94px + env(safe-area-inset-bottom,0px));z-index:155;display:flex;align-items:center;gap:8px;height:52px;padding:0 20px 0 16px;border:0;border-radius:var(--fab-r,4px);background:var(--fab-bg,#cbf55c);color:var(--fab-tx,#17151c);font:800 15px/1 inherit;font-family:inherit;box-shadow:var(--fab-sh,0 6px 24px rgba(0,0,0,.35));cursor:pointer;-webkit-tap-highlight-color:transparent}' +
        '.pal-fab:active{transform:scale(.97)}.pal-fab[hidden]{display:none}.pal-fab svg{width:22px;height:22px;stroke:currentColor;fill:none;stroke-width:2.4;stroke-linecap:round;flex:none}' +
        '@media (max-width:599px){.pal-fab{width:52px;padding:0;justify-content:center}.pal-fab .fab-tx{display:none}}@media (min-width:1100px){.pal-fab{display:none}}@media print{.pal-fab{display:none!important}}' +
        '@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}';
      var st = document.createElement('style'); st.id = 'palSuiteStyle'; st.textContent = css;
      (document.head || document.documentElement).appendChild(st);
    } catch (e) {}
  })();

  api.VERSION = '1.18.0';
  api.SECTIONS = { config: '1.2', sync: '1.13', utils: 'unversioned', contract: '1.4', bridge: '1.1', restore: '1.1', ui: '1.3', app: '1.0', xmas: '1.1', log: '1.0' };
  api.app = { register: appRegister, addPart: appAddPart, get: appGet, label: appLabel, VERSION: 1 };
  api.localISO = localISO; api.safeSet = safeSet; api.writeFailure = writeFailure;
  api.fmtDate = fmtDate; api.fmtDateTime = fmtDateTime; api.parseDate = parseDate; api.ukDateInputs = ukDateInputs;
  return api;
})();

// SECTION 6 of 6 — PalXmas 1.0.0 (Xmas mode: one system-wide switch, a dated season, a decoration overlay per app)
/**
 * PalXmas 1.0.0 — system-wide Xmas mode. Presentation only: no app data, storage key of an app, sync, backup or contract is touched.
 * - One setting for the whole suite, saved on this device (localStorage 'pal_xmas_cfg'): mode (auto | on | off), season start and end (month + day,
 *   repeats every year; default 1 Dec to 5 Jan), falling snow on/off. The launcher's "Xmas mode" sheet (PalXmas.openSettings) edits it.
 * - Every page that loads this library follows it: html.pal-xmas and body.xmas are set while Xmas mode is on (the Reading Tracker's bookcase
 *   decorations key off body.xmas), and an overlay is drawn: a string of twinkling lights across the top with one hanging ornament that belongs
 *   to the app, a Santa hat on the app's logo, and falling snow with a few motifs that belong to the app. Everything is pointer-events:none.
 * - Light and dark: the page's own background decides (not just data-theme, because apps differ in which theme is their default), re-checked
 *   when the theme changes, so lights, snow and wire are drawn for the theme that is showing.
 * - Pages nested inside an app (?embedded=...) set the classes but draw nothing; the outer app's overlay already covers them.
 * - Respects prefers-reduced-motion (no snow, no twinkle) and the browser's data-saver flag (no snow).
 */
(function () {
  'use strict';
  if (window.PalXmas) return;

  var VERSION = '1.1.0', KEY = 'pal_xmas_cfg';
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var MONL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var DIM = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  var DEF = { mode: 'auto', s: [12, 1], e: [1, 5], snow: true };

  /* ── per-app looks: lights, hanging ornament, hat host, drifting motifs ── */
  var APPS = {
    launcher: { bulbs: ['#ff4d5a', '#ffd23f', '#3ddc6b', '#4cc9ff'], icon: 'tree', hat: ['.nl-mark'], motifs: ['🎁', '⭐', '🎄'],
              gate: function () { var h = document.getElementById('home-screen'); return !h || h.classList.contains('visible'); } },   // snow only on Home: an open app draws its own
    reading:  { bulbs: ['#f2c14e', '#ff4d5a', '#3ddc6b', '#ffffff'], icon: 'book', hat: ['.rt-logo'], motifs: ['📖', '🔖', '📚'] },
    gym:      { bulbs: ['#ff7a45', '#ffd23f', '#3ddc6b', '#ff4d5a'], icon: 'dumbbell', hat: ['.logo .icon', '.logo'], motifs: ['🏋️', '🍬', '⛄'] },
    budget:   { bulbs: ['#cbf55c', '#ffd23f', '#ff4d5a', '#4cc9ff'], icon: 'coin', hat: ['.logo-icon', '.logo'], motifs: ['🪙', '💷', '🎁'] },
    gigs:     { bulbs: ['#ff6b9a', '#ffd23f', '#4cc9ff', '#a58bff'], icon: 'note', hat: ['.hdr-title'], hx: 12, motifs: ['🎸', '🎵', '🎤'] },
    fantasy:  { bulbs: ['#37c97e', '#ffd23f', '#ff4d5a', '#4cc9ff'], icon: 'ball', hat: ['.nav-logo', '.nav-title'], motifs: ['⚽', '🥅', '🏆'] },
    screen:   { bulbs: ['#8b7cff', '#ffd23f', '#ff4d5a', '#4cc9ff'], icon: 'clap', hat: ['.chrome h1 .logo', '.chrome h1'], motifs: ['🍿', '🎬', '⭐'] },
    fortnight:{ bulbs: ['#4fd8cb', '#ffd23f', '#ff4d5a', '#f2a93b'], icon: 'wrench', hat: ['.logo-mark', '.logo'], motifs: ['🧰', '🔧', '⏰'] },
    claims:   { bulbs: ['#ff8a6b', '#ffd23f', '#3ddc6b', '#4cc9ff'], icon: 'parcel', hat: ['.logo .pound', '.logo'], motifs: ['📦', '✉️', '🧾'] },
    _:        { bulbs: ['#ff4d5a', '#ffd23f', '#3ddc6b', '#4cc9ff'], icon: 'tree', hat: [], motifs: ['🎁', '⭐'] }
  };
  /* Hanging ornaments, drawn in a 14 x 14 box. Fixed colours with a thin dark edge so they read on cream and on near-black. */
  var ICONS = {
    tree: '<path d="M7 1.2l4.4 5H9.1l3 3.8H8.4l.3 2.4H5.3l.3-2.4H1.9l3-3.8H2.6z" fill="#2e9d57" stroke="#14532d" stroke-width=".6"/><circle cx="7" cy="1.3" r="1.3" fill="#ffd23f"/>',
    book: '<rect x="2" y="1" width="10" height="12" rx="1.3" fill="#c8323c" stroke="#6e1119" stroke-width=".6"/><rect x="3.8" y="3" width="6.4" height="2.4" rx=".4" fill="#fff6e0"/><rect x="2" y="1" width="2" height="12" fill="#8f1f29"/>',
    dumbbell: '<rect x=".6" y="3.6" width="2.6" height="6.8" rx="1" fill="#d92b3a" stroke="#6e1119" stroke-width=".5"/><rect x="10.8" y="3.6" width="2.6" height="6.8" rx="1" fill="#d92b3a" stroke="#6e1119" stroke-width=".5"/><rect x="3" y="6" width="8" height="2" fill="#cfd3d8" stroke="#555" stroke-width=".4"/><rect x="2.4" y="4.6" width="1.4" height="4.8" fill="#8f1f29"/><rect x="10.2" y="4.6" width="1.4" height="4.8" fill="#8f1f29"/>',
    coin: '<circle cx="7" cy="7" r="6.2" fill="#f2c14e" stroke="#9a6d06" stroke-width=".8"/><circle cx="7" cy="7" r="4.6" fill="none" stroke="#c9961a" stroke-width=".6"/><text x="7" y="10.2" font-size="8.6" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="700" fill="#7a5600">£</text>',
    note: '<ellipse cx="4" cy="11" rx="2.5" ry="1.9" fill="#ff6b9a" stroke="#9c2150" stroke-width=".5"/><ellipse cx="11" cy="9.6" rx="2.5" ry="1.9" fill="#ff6b9a" stroke="#9c2150" stroke-width=".5"/><path d="M6.3 11V2.8L13.2 1.3v8.3" stroke="#d93a78" stroke-width="1.4" fill="none"/>',
    ball: '<circle cx="7" cy="7" r="6.2" fill="#fff" stroke="#222" stroke-width=".8"/><path d="M7 3.6l2.5 1.8-.95 2.9H5.45L4.5 5.4z" fill="#222"/><path d="M7 3.6V1.2M9.5 5.4l2.3-.8M8.55 8.3l1.5 2M5.45 8.3l-1.5 2M4.5 5.4l-2.3-.8" stroke="#222" stroke-width=".6"/>',
    clap: '<rect x="1" y="5.2" width="12" height="7.8" rx="1" fill="#2a2a33" stroke="#000" stroke-width=".5"/><path d="M1 2.6l11.2-1.6.7 3.4L1.7 6z" fill="#fff" stroke="#2a2a33" stroke-width=".6"/><path d="M3.6 2.3l1.7 3.4M7 1.8l1.7 3.4M10.2 1.4l1.4 3" stroke="#2a2a33" stroke-width="1"/>',
    wrench: '<path d="M9.6 .9a3.6 3.6 0 0 0-3.1 5.2L1.4 11.2a1.5 1.5 0 0 0 2.1 2.1l5.1-5.1a3.6 3.6 0 0 0 4.8-3.5l-2.4 2.2-1.8-1.7 2.2-2.4A3.6 3.6 0 0 0 9.6.9z" fill="#4fd8cb" stroke="#0e6f66" stroke-width=".7"/>',
    parcel: '<rect x="1.4" y="4.4" width="11.2" height="8.8" rx="1" fill="#ff8a6b" stroke="#a8401f" stroke-width=".6"/><rect x="6" y="4.4" width="2" height="8.8" fill="#fff"/><path d="M7 4.4C4.4 .4 1.8 3 7 4.4 12.2 3 9.6.4 7 4.4z" fill="#fff" stroke="#a8401f" stroke-width=".5"/>'
  };
  var HAT_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 24"><path d="M3.5 19.5C5 6 12 1.5 20.5 2.6c-.6 6.4 2.2 11.2 5 16.9z" fill="#d92b3a" stroke="#7d1220" stroke-width="1"/><path d="M8 15c3-1 6-1.2 9.5-.4" stroke="#f26a77" stroke-width="1.2" fill="none" stroke-linecap="round" opacity=".7"/><rect x="1.2" y="17" width="25.6" height="6" rx="3" fill="#fff" stroke="#c9c2b4" stroke-width=".8"/><circle cx="21.5" cy="3.2" r="3.1" fill="#fff" stroke="#c9c2b4" stroke-width=".8"/></svg>';

  /* ── small helpers ── */
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function okMD(a) { return Array.isArray(a) && a.length === 2 && a[0] >= 1 && a[0] <= 12 && a[1] >= 1 && a[1] <= DIM[(a[0] | 0) - 1] && a[0] === (a[0] | 0) && a[1] === (a[1] | 0); }
  function fmtMD(a) { return a[1] + ' ' + MON[a[0] - 1]; }
  function reduced() { try { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } }
  function saveData() { try { return !!(navigator.connection && navigator.connection.saveData); } catch (e) { return false; } }
  function nested() { try { return /[?&]embedded=/.test(location.search); } catch (e) { return false; } }
  function dayKey(now) { return now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate(); }

  /* ── configuration ── */
  function config() {
    var o = null; try { o = JSON.parse(lsGet(KEY) || 'null'); } catch (e) { o = null; }
    var c = { mode: DEF.mode, s: DEF.s.slice(), e: DEF.e.slice(), snow: DEF.snow };
    if (o && typeof o === 'object') {
      if (o.mode === 'on' || o.mode === 'off' || o.mode === 'auto') c.mode = o.mode;
      if (okMD(o.s)) c.s = [o.s[0], o.s[1]];
      if (okMD(o.e)) c.e = [o.e[0], o.e[1]];
      if (o.snow === false) c.snow = false;
    }
    return c;
  }
  function inSeason(now, c) {
    var m = (now.getMonth() + 1) * 100 + now.getDate(), s = c.s[0] * 100 + c.s[1], e = c.e[0] * 100 + c.e[1];
    return s <= e ? (m >= s && m <= e) : (m >= s || m <= e);   // a season that runs over New Year (1 Dec to 5 Jan) wraps
  }
  function active(now) {
    var c = config();
    if (c.mode === 'on') return true;
    if (c.mode === 'off') return false;
    return inSeason(now || new Date(), c);
  }
  function daysToXmas(now) {
    now = now || new Date();
    return Math.round((Date.UTC(now.getFullYear(), 11, 25) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
  }
  /* What the launcher shows while Xmas mode is on. Always correct for the date, never negative. */
  function countdown(now) {
    now = now || new Date();
    var c = config(), m = now.getMonth() + 1, d = now.getDate(), n = daysToXmas(now);
    var sub = c.mode === 'on' ? 'Xmas mode is always on' : c.mode === 'auto' ? 'Xmas mode until ' + fmtMD(c.e) : '';
    if (m === 1) return { days: null, icon: '🎆', text: 'Happy New Year!', sub: sub };
    if (m === 12 && d > 25) return { days: null, icon: d === 31 ? '🎆' : '🎁', text: d === 26 ? 'Boxing Day' : d === 31 ? 'New Year’s Eve' : 'Merry Christmas', sub: sub };
    if (n === 0) return { days: 0, icon: '🎅', text: 'Merry Christmas!', sub: sub };
    if (n === 1) return { days: 1, icon: '🎄', text: 'Christmas Eve · 1 sleep to go', sub: sub };
    return { days: n, icon: '🎄', text: n + ' sleeps to Christmas', sub: sub };
  }
  function summary() {
    var c = config();
    if (c.mode === 'on') return 'Always on';
    if (c.mode === 'off') return 'Off';
    return 'Automatic · ' + fmtMD(c.s) + ' – ' + fmtMD(c.e);
  }

  /* ── state ── */
  var S = { app: null, on: false, dark: true, sig: '', lights: null, cv: null, cx: null, hat: null, parts: [], sprites: {}, running: false, raf: 0, tmr: 0, w: 0, h: 0, dpr: 1, last: 0, styled: false, mo: null, hatTmr: 0, midTmr: 0, started: false };
  var listeners = [];
  function theme() { return APPS[S.app] || APPS._; }

  function isDark() {
    function lum(cs) {
      var m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+%?))?/.exec(cs || '');
      if (!m) return null;
      if (m[4] !== undefined && parseFloat(m[4]) < (m[4].indexOf('%') > 0 ? 50 : 0.5)) return null;
      return (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) / 255;
    }
    var l = null;
    try { if (document.body) l = lum(getComputedStyle(document.body).backgroundColor); } catch (e) {}
    if (l == null) { try { l = lum(getComputedStyle(document.documentElement).backgroundColor); } catch (e) {} }
    if (l == null) {
      var at = document.documentElement.getAttribute('data-theme');
      if (at) return at !== 'light';
      try { return !(window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches); } catch (e) { return true; }
    }
    return l < 0.5;
  }

  /* ── CSS ── */
  var CSS = [
    '.pxm-layer{position:fixed;left:0;right:0;pointer-events:none;-webkit-user-select:none;user-select:none}',
    '#pxmLights{top:env(safe-area-inset-top,0px);height:16px;overflow:hidden;z-index:9000}',
    '#pxmLights i{position:absolute;left:0;right:0;top:0;bottom:0;background-repeat:repeat-x;background-position:0 0;background-size:209px 16px}',
    '#pxmLights i.e{animation:pxmA 1.7s ease-in-out infinite alternate}',
    '#pxmLights i.o{animation:pxmA 1.7s ease-in-out infinite alternate-reverse}',
    '@keyframes pxmA{from{opacity:.18}to{opacity:1}}',
    '#pxmSnow{top:0;bottom:0;z-index:85}',
    '.pxm-hat{position:absolute;display:block;pointer-events:none;z-index:3;transform:rotate(-14deg);transform-origin:70% 90%;background-repeat:no-repeat;background-position:center;background-size:contain}',
    '@media (prefers-reduced-motion:reduce){#pxmLights i.e,#pxmLights i.o{animation:none;opacity:1}}',
    '@media print{#pxmLights,#pxmSnow,.pxm-hat{display:none!important}}'
  ].join('\n');
  function ensureStyle() {
    if (S.styled || !document.head) return;
    var st = document.createElement('style'); st.id = 'pxmStyle'; st.textContent = CSS; document.head.appendChild(st); S.styled = true;
  }

  /* ── lights: one repeating 288 x 32 tile, three layers (wire + dim bulbs + ornament, even bulbs, odd bulbs) ── */
  function bulbXY(i) { var k = Math.floor(i / 3), x = k * 48 + [10, 24, 38][i % 3], t = (x - k * 48) / 48; return [x, 1.5 + 25 * t * (1 - t)]; }
  function tile(kind, th, dark) {
    var out = '<svg xmlns="http://www.w3.org/2000/svg" width="288" height="22" viewBox="0 0 288 22">', i, p, col, bright, iconAt = 10;   // bulb 10 is the middle of arc 4: the ornament hangs there
    if (kind === 'base') {
      var d = 'M0 1.5'; for (i = 0; i < 6; i++) d += 'Q' + (i * 48 + 24) + ' 14 ' + (i * 48 + 48) + ' 1.5';
      out += '<path d="' + d + '" fill="none" stroke="' + (dark ? '#3f8f56' : '#2a6a3c') + '" stroke-width="1.6" stroke-linecap="round"/>';
    }
    for (i = 0; i < 18; i++) {
      p = bulbXY(i); col = th.bulbs[i % th.bulbs.length];
      if (i === iconAt) {
        if (kind === 'base') out += '<path d="M' + p[0] + ' ' + p[1] + 'V' + (p[1] + 1.6) + '" stroke="' + (dark ? '#9a9a9a' : '#555') + '" stroke-width=".8"/><g transform="translate(' + (p[0] - 5.5) + ' ' + (p[1] + 1.4) + ') scale(.79)">' + (ICONS[th.icon] || ICONS.tree) + '</g>';
        continue;
      }
      bright = (kind === 'e' && i % 2 === 0) || (kind === 'o' && i % 2 === 1);
      if (kind !== 'base' && !bright) continue;
      out += '<rect x="' + (p[0] - 1.4) + '" y="' + (p[1] - .8) + '" width="2.8" height="3" rx=".6" fill="' + (dark ? '#1c2b21' : '#183423') + '"/>';
      if (bright) out += '<circle cx="' + p[0] + '" cy="' + (p[1] + 4.4) + '" r="' + (dark ? 6.4 : 5.2) + '" fill="' + col + '" opacity="' + (dark ? '.3' : '.22') + '"/>';
      out += '<ellipse cx="' + p[0] + '" cy="' + (p[1] + 4.4) + '" rx="2.3" ry="3.1" fill="' + col + '"' + (bright ? '' : ' opacity=".38"') + ' stroke="rgba(0,0,0,' + (dark ? '.35' : '.45') + ')" stroke-width=".5"/>';
      if (bright) out += '<ellipse cx="' + (p[0] - .7) + '" cy="' + (p[1] + 3.3) + '" rx=".7" ry="1" fill="#fff" opacity=".6"/>';
    }
    return 'url("data:image/svg+xml,' + encodeURIComponent(out + '</svg>') + '")';
  }
  function paintLights() {
    if (!S.lights) return;
    var th = theme(), kids = S.lights.children;
    kids[0].style.backgroundImage = tile('base', th, S.dark);
    kids[1].style.backgroundImage = tile('e', th, S.dark);
    kids[2].style.backgroundImage = tile('o', th, S.dark);
  }
  function buildLights() {
    if (S.lights && S.lights.isConnected) return;
    var el = document.createElement('div'); el.id = 'pxmLights'; el.className = 'pxm-layer'; el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<i class="b"></i><i class="e"></i><i class="o"></i>';
    document.body.appendChild(el); S.lights = el; paintLights();
  }

  /* ── Santa hat on the app's logo ── */
  function hatURL() { return 'url("data:image/svg+xml,' + encodeURIComponent(HAT_SVG) + '")'; }
  function removeHat() {
    var h = S.hat; S.hat = null;
    if (!h) return;
    var host = h.parentNode;
    try { h.remove(); } catch (e) {}
    try { if (host && host.getAttribute && host.getAttribute('data-pxm-rel')) { host.style.position = ''; host.removeAttribute('data-pxm-rel'); } } catch (e) {}
  }
  function placeHat() {
    var th = theme(), sels = th.hat || [], host = null, i, el;
    for (i = 0; i < sels.length; i++) { try { el = document.querySelector(sels[i]); } catch (e) { el = null; } if (el && el.offsetWidth > 0 && el.offsetHeight > 0) { host = el; break; } }
    if (!host) { removeHat(); return; }
    if (S.hat && S.hat.parentNode === host && S.hat.isConnected) return;
    removeHat();
    var cs = getComputedStyle(host);
    if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') return;   // would be clipped; better none than half a hat
    if (cs.position === 'static') { host.style.position = 'relative'; host.setAttribute('data-pxm-rel', '1'); }
    var w = host.offsetWidth, small = w <= 56, hs = small ? Math.round(Math.max(14, w * 0.8)) : 20;
    var rt = host.getBoundingClientRect().top, left = small ? -Math.round(hs * 0.3) : (th.hx || 2), top = -Math.min(Math.round(hs * 0.6), Math.max(0, Math.round(rt)));   // never poke out of the top of the screen
    var h = document.createElement('i'); h.className = 'pxm-hat'; h.setAttribute('aria-hidden', 'true');
    h.style.cssText = 'width:' + hs + 'px;height:' + Math.round(hs * 0.86) + 'px;left:' + left + 'px;top:' + top + 'px;background-image:' + hatURL();
    host.appendChild(h); S.hat = h;
  }

  /* ── snow and motifs ── */
  function sprite(glyph, dpr) {
    var key = glyph + '@' + dpr;
    if (S.sprites[key]) return S.sprites[key];
    var c = document.createElement('canvas'), px = Math.round(26 * dpr); c.width = c.height = px;
    var x = c.getContext('2d'); x.textAlign = 'center'; x.textBaseline = 'middle';
    x.font = Math.round(19 * dpr) + 'px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
    x.fillText(glyph, px / 2, px / 2 + dpr);
    return (S.sprites[key] = c);
  }
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function seed() {
    var n = Math.max(26, Math.min(78, Math.round(S.w * S.h / 20000))), mot = theme().motifs || [], nm = Math.min(6, Math.max(2, Math.round(n / 12))), i, p;
    S.parts = [];
    for (i = 0; i < n; i++) {
      p = { x: rnd(0, S.w), y: rnd(-S.h, S.h), r: rnd(1.3, 3.5), ph: rnd(0, 6.28), ps: rnd(0.008, 0.024), amp: rnd(6, 22), m: null, rot: 0, vr: 0 };
      p.vy = 0.22 + p.r * 0.2 + rnd(0, 0.25);
      if (i < nm && mot.length) { p.m = mot[i % mot.length]; p.vy = rnd(0.35, 0.7); p.rot = rnd(0, 6.28); p.vr = rnd(-0.012, 0.012); p.size = rnd(0.7, 1.05); p.amp = rnd(12, 30); }
      S.parts.push(p);
    }
  }
  function sizeCanvas() {
    if (!S.cv) return;
    S.dpr = Math.min(window.devicePixelRatio || 1, 2);
    S.w = window.innerWidth || document.documentElement.clientWidth; S.h = window.innerHeight || document.documentElement.clientHeight;
    S.cv.width = Math.round(S.w * S.dpr); S.cv.height = Math.round(S.h * S.dpr);
    S.cv.style.width = S.w + 'px'; S.cv.style.height = S.h + 'px';
  }
  function frame(ts) {
    S.raf = 0; S.tmr = 0;
    if (!S.cv || !S.on) { S.running = false; return; }
    if (document.hidden) { S.running = false; return; }
    var th = theme();
    if (th.gate) { var g = false; try { g = !!th.gate(); } catch (e) { g = true; } if (!g) { S.cv.style.visibility = 'hidden'; S.tmr = setTimeout(function () { frame(performance.now()); }, 500); return; } }
    S.cv.style.visibility = 'visible';
    var dt = Math.min(48, ts - (S.last || ts)) / 16.67; S.last = ts;
    var cx = S.cx, d = S.dpr, dark = S.dark, i, p, x;
    cx.setTransform(1, 0, 0, 1, 0, 0); cx.clearRect(0, 0, S.cv.width, S.cv.height); cx.setTransform(d, 0, 0, d, 0, 0);
    cx.lineWidth = 0.9;
    for (i = 0; i < S.parts.length; i++) {
      p = S.parts[i];
      p.y += p.vy * dt; p.ph += p.ps * dt; p.rot += p.vr * dt;
      if (p.y > S.h + 24) { p.y = -24; p.x = rnd(0, S.w); }
      x = p.x + Math.sin(p.ph) * p.amp;
      if (p.m) {
        cx.save(); cx.translate(x, p.y); cx.rotate(p.rot); cx.globalAlpha = dark ? 0.95 : 0.9;
        var sc = (p.size || 1), sp = sprite(p.m, d); cx.drawImage(sp, -13 * sc, -13 * sc, 26 * sc, 26 * sc); cx.restore();
      } else {
        cx.beginPath(); cx.arc(x, p.y, p.r, 0, 6.2832);
        if (dark) { cx.fillStyle = 'rgba(255,255,255,' + (0.5 + p.r * 0.13).toFixed(2) + ')'; cx.fill(); }
        else { cx.fillStyle = 'rgba(255,255,255,.96)'; cx.fill(); cx.strokeStyle = 'rgba(78,120,170,.6)'; cx.stroke(); }
      }
    }
    S.raf = requestAnimationFrame(frame);
  }
  function snowGo() {
    if (!S.cv || S.running) return;
    S.running = true; S.last = 0; S.raf = requestAnimationFrame(frame);
  }
  function snowStart() {
    if (S.cv || nested() || !document.body) return;   // a page nested in an app is covered by the outer app's snow
    return;   // v1.16.0 (PERF-004, Pete 19 Dec): falling snow removed (it was about 99% of the idle CPU cost); lights, hats, countdown and decorations stay. Kept as a stub so the rest of this module is unchanged.
    var cv = document.createElement('canvas'); cv.id = 'pxmSnow'; cv.className = 'pxm-layer'; cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv); S.cv = cv; S.cx = cv.getContext('2d');
    if (!S.cx) { cv.remove(); S.cv = null; return; }
    sizeCanvas(); seed(); snowGo();
  }
  function snowStop() {
    if (S.raf) cancelAnimationFrame(S.raf); if (S.tmr) clearTimeout(S.tmr);
    S.raf = 0; S.tmr = 0; S.running = false;
    if (S.cv) { try { S.cv.remove(); } catch (e) {} }
    S.cv = null; S.cx = null; S.parts = [];
  }

  /* ── build / tear down the overlay ── */
  function overlayOn() {
    if (!document.body || nested()) return;
    ensureStyle(); buildLights(); placeHat(); snowStart();
    if (!S.hatTmr) S.hatTmr = setInterval(function () { if (S.on) placeHat(); }, 1500);   // a header that redraws itself loses the hat; put it back
  }
  function overlayOff() {
    snowStop(); removeHat();
    if (S.lights) { try { S.lights.remove(); } catch (e) {} S.lights = null; }
    if (S.hatTmr) { clearInterval(S.hatTmr); S.hatTmr = 0; }
  }
  function classes() {
    try {
      document.documentElement.classList.toggle('pal-xmas', S.on);
      if (document.body) document.body.classList.toggle('xmas', S.on);
      document.documentElement.setAttribute('data-pxm-theme', S.dark ? 'dark' : 'light');
    } catch (e) {}
  }
  function redetect() {
    var d = isDark();
    if (d === S.dark) return;
    S.dark = d; classes(); if (S.on) paintLights();
  }
  function sync() {
    var c = config(), a = active(), now = new Date(), sig = (a ? 1 : 0) + '|' + JSON.stringify(c) + '|' + dayKey(now), changed = S.sig !== '' && sig !== S.sig, snowWas = !!S.cv;   // the first run is not a change: listeners read the state themselves
    S.sig = sig; S.on = a; S.dark = isDark();
    classes();
    if (a) {
      overlayOn();
      if (!c.snow && S.cv) snowStop();                 // snow switched off in the sheet
      if (c.snow && !snowWas && !S.cv) snowStart();    // ...or back on
    } else overlayOff();
    if (a && S.lights) paintLights();
    if (changed) listeners.slice().forEach(function (f) { try { f({ active: a, config: c }); } catch (e) {} });
  }
  function scheduleMidnight() {
    clearTimeout(S.midTmr);
    var n = new Date(), next = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 5);
    S.midTmr = setTimeout(function () { sync(); scheduleMidnight(); }, Math.max(5000, next - n));
  }
  function start(appId) {
    if (appId) S.app = String(appId);
    if (S.started) { if (S.on) { paintLights(); placeHat(); if (S.cv) seed(); } return; }
    S.started = true;
    var go = function () {
      sync(); scheduleMidnight();
      try {
        var mo = new MutationObserver(function () { clearTimeout(S.moT); S.moT = setTimeout(redetect, 80); });
        mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
        if (document.body) mo.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
        S.mo = mo;
      } catch (e) {}
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  }

  /* ── settings ── */
  function broadcast() {
    try {
      var fr = document.getElementsByTagName('iframe'), i;
      for (i = 0; i < fr.length; i++) { try { fr[i].contentWindow.postMessage({ type: 'PAL_XMAS' }, location.origin); } catch (e) {} }
    } catch (e) {}
  }
  function setConfig(patch) {
    var c = config(), k;
    patch = patch || {};
    if (patch.mode === 'on' || patch.mode === 'off' || patch.mode === 'auto') c.mode = patch.mode;
    if (okMD(patch.s)) c.s = [patch.s[0], patch.s[1]];
    if (okMD(patch.e)) c.e = [patch.e[0], patch.e[1]];
    if (typeof patch.snow === 'boolean') c.snow = patch.snow;
    lsSet(KEY, JSON.stringify(c));
    sync(); broadcast();
    return c;
  }
  function openSettings() {
    var old = document.getElementById('pxmSet'); if (old) old.remove();
    var prevFocus = document.activeElement;
    function el(tag, css, text) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; }
    var FONT = 'font-family:var(--f,system-ui,sans-serif);';
    var wrap = el('div', 'position:fixed;inset:0;z-index:30000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:12px;' + FONT);
    wrap.id = 'pxmSet'; wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true'); wrap.setAttribute('aria-label', 'Xmas mode');
    var box = el('div', 'background:var(--surface,#1b1a22);color:var(--ink,#f5f2ea);border:1px solid var(--sep,#444);border-radius:20px;width:100%;max-width:420px;max-height:92vh;overflow:auto;padding:18px 18px calc(16px + env(safe-area-inset-bottom,0px));box-sizing:border-box');
    var head = el('div', 'display:flex;align-items:center;gap:10px;margin-bottom:4px');
    head.appendChild(el('span', 'font-size:24px', '🎄'));
    head.appendChild(el('b', 'flex:1;font:700 17px var(--fd,var(--f,system-ui))', 'Xmas mode'));
    var x = el('button', 'min-width:44px;min-height:44px;background:none;border:0;border-radius:10px;color:var(--ink3,#999);font:600 18px var(--f,system-ui);cursor:pointer', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Close');
    head.appendChild(x); box.appendChild(head);
    var status = el('div', 'font:500 13px/1.45 var(--f,system-ui);color:var(--ink2,#c9c6bd);margin:0 0 12px;padding:10px 12px;border-radius:12px;background:var(--surface2,rgba(127,127,127,.14))');
    status.setAttribute('aria-live', 'polite'); box.appendChild(status);

    function lbl(t) { return el('div', 'font:700 11px var(--f,system-ui);letter-spacing:.08em;text-transform:uppercase;color:var(--ink3,#999);margin:14px 0 6px', t); }
    box.appendChild(lbl('When'));
    var modes = [['auto', 'Automatic', 'On between the dates below, every year'], ['on', 'Always on', 'Decorations stay up'], ['off', 'Off', 'No decorations anywhere']], radios = {};
    modes.forEach(function (m) {
      var row = el('label', 'display:flex;align-items:center;gap:12px;min-height:48px;padding:6px 8px;border-radius:12px;cursor:pointer');
      var r = document.createElement('input'); r.type = 'radio'; r.name = 'pxmMode'; r.value = m[0]; r.style.cssText = 'width:20px;height:20px;margin:0;flex:none;accent-color:#d92b3a';
      var t = el('span', 'display:flex;flex-direction:column;flex:1;min-width:0'); t.appendChild(el('b', 'font:600 14px var(--f,system-ui)', m[1])); t.appendChild(el('small', 'font:400 12px var(--f,system-ui);color:var(--ink3,#999)', m[2]));
      row.appendChild(r); row.appendChild(t); box.appendChild(row); radios[m[0]] = r;
      r.addEventListener('change', function () { if (r.checked) { setConfig({ mode: m[0] }); refresh(); } });
    });

    var datesLbl = lbl('Automatic dates'); box.appendChild(datesLbl);
    var SEL = 'min-height:44px;border-radius:10px;border:1px solid var(--sep,#555);background:var(--surface2,#26252e);color:var(--ink,#f5f2ea);font:500 15px var(--f,system-ui);padding:0 8px;box-sizing:border-box';
    function mdPicker(label, key) {
      var row = el('div', 'display:flex;align-items:center;gap:8px;margin-bottom:8px');
      row.appendChild(el('span', 'width:56px;font:600 13px var(--f,system-ui);color:var(--ink2,#c9c6bd)', label));
      var dsel = el('select', SEL + ';width:72px'), msel = el('select', SEL + ';flex:1;min-width:0');
      dsel.setAttribute('aria-label', label + ' day'); msel.setAttribute('aria-label', label + ' month');
      MONL.forEach(function (n, i) { var o = document.createElement('option'); o.value = i + 1; o.textContent = n; msel.appendChild(o); });
      function fillDays(sel) {
        var max = DIM[(+msel.value) - 1]; dsel.textContent = '';
        for (var d = 1; d <= max; d++) { var o = document.createElement('option'); o.value = d; o.textContent = d; dsel.appendChild(o); }
        dsel.value = String(Math.min(sel, max));
      }
      function load() { var c = config(); msel.value = String(c[key][0]); fillDays(c[key][1]); }
      function save() { var p = {}; p[key] = [+msel.value, +dsel.value]; setConfig(p); refresh(); }
      msel.addEventListener('change', function () { fillDays(+dsel.value || 1); save(); });
      dsel.addEventListener('change', save);
      row.appendChild(dsel); row.appendChild(msel); box.appendChild(row);
      return { load: load, row: row, sels: [dsel, msel] };
    }
    var ps = mdPicker('Starts', 's'), pe = mdPicker('Ends', 'e');
    var hint = el('div', 'font:400 12px/1.45 var(--f,system-ui);color:var(--ink3,#999);margin:2px 0 4px', 'Christmas Day (25 Dec) is what the countdown counts down to. Dates repeat every year; a season that crosses New Year (1 Dec to 5 Jan) works.');
    box.appendChild(hint);

    box.appendChild(lbl('Effects'));

    var bar = el('div', 'display:flex;gap:8px;margin-top:16px');
    function btn(t, primary, fn) {
      var b = el('button', 'flex:1;min-height:46px;border-radius:12px;border:1px solid var(--sep,#555);font:700 14px var(--f,system-ui);cursor:pointer;' + (primary ? 'background:#d92b3a;color:#fff;border-color:transparent' : 'background:transparent;color:inherit'), t);
      b.type = 'button'; b.addEventListener('click', fn); return b;
    }
    var reset = btn('Reset dates', false, function () { setConfig({ s: DEF.s, e: DEF.e }); refresh(); });
    var done = btn('Done', true, close);
    bar.appendChild(reset); bar.appendChild(done); box.appendChild(bar);
    box.appendChild(el('div', 'font:400 11.5px/1.4 var(--f,system-ui);color:var(--ink3,#999);margin-top:10px;text-align:center', 'Saved on this device and applied to every app straight away.'));

    function refresh() {
      var c = config(), a = active(), cd = countdown();
      radios[c.mode].checked = true;
      var dis = c.mode !== 'auto';
      [ps, pe].forEach(function (p) { p.sels.forEach(function (s) { s.disabled = dis; }); p.row.style.opacity = dis ? '.45' : '1'; });
      status.textContent = (a ? 'On now. ' + cd.icon + ' ' + cd.text + '.' : 'Off now.' + (c.mode === 'auto' ? ' Switches on ' + fmtMD(c.s) + '.' : ''));
    }
    ps.load(); pe.load(); refresh();
    function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }
    function close() {
      document.removeEventListener('keydown', onKey, true); wrap.remove();
      try { if (prevFocus && prevFocus.focus) prevFocus.focus(); } catch (e) {}
    }
    document.addEventListener('keydown', onKey, true);
    x.addEventListener('click', close);
    wrap.addEventListener('mousedown', function (e) { if (e.target === wrap) close(); });
    wrap.appendChild(box); document.body.appendChild(wrap);
    try { radios[config().mode].focus(); } catch (e) {}
  }

  /* ── listeners ── */
  try {
    window.addEventListener('storage', function (e) { if (!e || e.key === null || e.key === KEY) sync(); });
    window.addEventListener('message', function (e) {
      if (!e || e.origin !== location.origin || !e.data) return;
      if (e.data.type === 'PAL_XMAS') sync();
      else if (e.data.type === 'PAL_THEME') { setTimeout(redetect, 60); setTimeout(redetect, 400); }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      sync(); redetect();
      if (S.on && S.cv && !S.running) snowGo();
    });
    window.addEventListener('load', function () { setTimeout(redetect, 120); });   // stylesheets and fonts have settled
    window.addEventListener('resize', function () { if (S.cv) { sizeCanvas(); var n = S.parts.length; if (n < 20) seed(); } });
  } catch (e) {}

  window.PalXmas = {
    VERSION: VERSION, start: start, active: function () { return active(); }, config: config, setConfig: setConfig,
    resetDates: function () { return setConfig({ s: DEF.s, e: DEF.e }); },
    countdown: countdown, daysToXmas: daysToXmas, summary: summary, openSettings: openSettings, isDark: isDark,
    onChange: function (fn) { if (typeof fn !== 'function') return function () {}; listeners.push(fn); return function () { listeners = listeners.filter(function (f) { return f !== fn; }); }; },
    _inSeason: function (d, c) { return inSeason(d, c || config()); }, _apps: APPS
  };
  start(null);   // classes and overlay follow the setting on every page that loads the library; the app id arrives later through PalShared.app.register
})();

// SECTION 7 of 7 — PalLog 1.0.0 (CONTRACT-07): a small error log. Diagnostic only: it never changes what an app does.
/**
 * PalLog 1.0.0 — records uncaught errors and unhandled promise rejections (every page that loads this library) and a few failures the library
 * itself sees (sync push / pull errors, a contract over its size limit). Stored on this device only, in one key (pal_errlog_v1): at most 50 entries,
 * nothing older than 14 days, the same message from the same app folded into one entry with a count. Message text is clipped to 160 characters; no
 * record contents are stored. Resource-load errors, "ResizeObserver loop" and a bare "Script error." are ignored. Every call is wrapped so the log can
 * never throw into the page; if storage refuses a write the entry is dropped.
 *   record(kind, message, source)   kind: 'error' | 'promise' | 'sync' | 'contract' | any short word. Returns true when the entry was kept.
 *   list()      newest first: [{ t (ms), app, k (kind), m (message), s (source), n (times seen) }]
 *   newCount()  entries seen again since the log was last marked seen, as a number of occurrences
 *   newest()    the newest entry or null
 *   markSeen()  the Device check calls this after it has shown the log
 *   clear()     empties the log
 */
(function () {
  'use strict';
  if (window.PalLog) return;
  var KEY = 'pal_errlog_v1', SEEN = 'pal_errlog_seen', MAX = 50, MAXAGE = 14 * 86400000, VERSION = '1.0.0';
  function clip(s, n) { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '\u2026' : s; }
  function appId() {
    try { var a = window.PalShared && window.PalShared.app && window.PalShared.app.get(); if (a && a.id) return a.id; } catch (e) {}
    try { return (location.pathname.split('/').pop() || 'index').replace(/\.html?$/i, '') || 'index'; } catch (e) {}
    return '?';
  }
  function read() {
    try { var o = JSON.parse(localStorage.getItem(KEY) || 'null'); if (o && o.v === 1 && Array.isArray(o.items)) return o; } catch (e) {}
    return { v: 1, items: [] };
  }
  function write(o) {
    try { localStorage.setItem(KEY, JSON.stringify(o)); return true; } catch (e) {}
    try { o.items = o.items.slice(-10); localStorage.setItem(KEY, JSON.stringify(o)); return true; } catch (e) {}
    return false;
  }
  function record(kind, msg, src) {
    try {
      var m = clip(msg, 160);
      if (!m || /ResizeObserver loop/i.test(m) || /^Script error\.?$/i.test(m)) return false;
      if (navigator.onLine === false && /failed to fetch|load failed|network ?error/i.test(m)) return false;   // being offline is not an error worth logging
      var now = Date.now(), app = appId(), k = clip(kind || 'error', 12), o = read(), cut = now - MAXAGE, hit = null;
      o.items = o.items.filter(function (i) { return i && i.t > cut; });
      for (var j = o.items.length - 1; j >= 0 && j >= o.items.length - 15; j--) { var i = o.items[j]; if (i.app === app && i.k === k && i.m === m) { hit = i; break; } }
      if (hit) { hit.n = (hit.n || 1) + 1; hit.t = now; o.items.sort(function (a, b) { return a.t - b.t; }); }
      else { o.items.push({ t: now, app: app, k: k, m: m, s: clip(src, 80), n: 1 }); if (o.items.length > MAX) o.items = o.items.slice(-MAX); }
      return write(o);
    } catch (e) { return false; }
  }
  function list() { try { return read().items.slice().sort(function (a, b) { return b.t - a.t; }); } catch (e) { return []; } }
  function seenAt() { try { return Number(localStorage.getItem(SEEN)) || 0; } catch (e) { return 0; } }
  function newCount() { try { var s = seenAt(), n = 0; read().items.forEach(function (i) { if (i.t > s) n += (i.n || 1); }); return n; } catch (e) { return 0; } }
  function newest() { var l = list(); return l.length ? l[0] : null; }
  function markSeen() { try { localStorage.setItem(SEEN, String(Date.now())); } catch (e) {} }
  function clear() { try { localStorage.removeItem(KEY); localStorage.removeItem(SEEN); } catch (e) {} }
  try {
    window.addEventListener('error', function (e) {
      try {
        if (!e || (e.target && e.target !== window)) return;   // a failed image or script load, not a script error
        var f = String(e.filename || '').split('/').pop().split('?')[0];
        record('error', e.message || (e.error && e.error.message), f ? f + ':' + (e.lineno || 0) : '');
      } catch (x) {}
    });
    window.addEventListener('unhandledrejection', function (e) {
      try { var r = e && e.reason; record('promise', r && r.message ? r.message : r, ''); } catch (x) {}
    });
  } catch (e) {}
  window.PalLog = { VERSION: VERSION, record: record, list: list, newCount: newCount, newest: newest, markSeen: markSeen, clear: clear };
})();
