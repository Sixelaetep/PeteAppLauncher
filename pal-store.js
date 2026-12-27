/* pal-store.js 1.3.0 (STORAGE-6, 27 Dec 2026: a confirmed write removes the localStorage copy only if it still equals the confirmed value (a caller that writes localStorage first then never loses a newer save), unless setItem was given {drop:true}). 1.2.0 (STORAGE-5, 27 Dec 2026: setItem options {now:true} (write at once, no 250 ms wait); onWriteFail hook when neither the database nor localStorage accepts a write). 1.1.0 (STORAGE-4, 27 Dec 2026: setItem option {keep:true} keeps the localStorage copy as a second copy, getBoth(key) reads both; 1.0.0 STORAGE-3, 27 Dec 2026) - a larger home for data that is rebuildable.
 *
 * Why: every app on this site shares one localStorage allowance (about 5 MB). IndexedDB has far more room. This module keeps strings in IndexedDB and a copy
 * in memory, with the same three calls as localStorage (getItem / setItem / removeItem) so a caller changes one word.
 *
 * Rules (so nothing can be lost by moving):
 *  - Only for data that can be rebuilt (caches, logs). Synced app data moves later and only with its own checks.
 *  - Values are strings, as in localStorage.
 *  - getItem(key): memory first, then a legacy localStorage copy that has not moved yet. Before the database has opened it can only see that legacy copy, so
 *    callers that need the stored value at start-up also call onReady().
 *  - setItem(key, value): memory now; the database write follows (batched, 250 ms). Once the write is confirmed the old localStorage copy is removed, which
 *    is what frees the space. If the database is unavailable or the write fails, the value is written to localStorage instead (the old behaviour), so a save is
 *    never dropped silently.
 *  - adopt(keys): moves existing localStorage copies into the database: written, read back and compared, and only then removed from localStorage. A copy that
 *    fails any step stays where it was.
 *  - Rolling back an app to a version that reads localStorage only costs a cache miss, because every user of this module rebuilds its data.
 *  - Private browsing or a blocked database: the module reports idb:false and everything behaves as plain localStorage.
 */
(function () {
  'use strict';
  if (window.PalStore) return;
  var DB = 'pal_store', ST = 'kv', mem = {}, ready = false, idb = null, idbOK = true, waiters = [], queue = {}, timer = null, flushing = false;
  var api = { VERSION: '1.3.0', idb: true };

  function ls() { try { return window.localStorage; } catch (e) { return null; } }
  function done() { if (ready) return; ready = true; var w = waiters; waiters = []; w.forEach(function (f) { try { f(); } catch (e) {} }); if (Object.keys(queue).length) schedule(); }
  function fail() { idbOK = false; api.idb = false; idb = null; done(); }

  function open() {
    var req;
    try { req = window.indexedDB.open(DB, 1); } catch (e) { return fail(); }
    if (!req) return fail();
    req.onupgradeneeded = function () { try { req.result.createObjectStore(ST); } catch (e) {} };
    req.onerror = req.onblocked = function () { fail(); };
    req.onsuccess = function () {
      idb = req.result;
      idb.onclose = function () { idb = null; idbOK = false; api.idb = false; };
      try {
        var tx = idb.transaction(ST, 'readonly'), cur = tx.objectStore(ST).openCursor();
        cur.onsuccess = function () {
          var c = cur.result;
          if (c) { if (!(c.key in queue)) mem[c.key] = c.value; c.continue(); }   // a value set before the database opened wins
        };
        tx.oncomplete = function () { done(); };
        tx.onerror = tx.onabort = function () { fail(); };
      } catch (e) { fail(); }
    };
  }

  function legacySet(k, v) {
    var ok = false; try { var s = ls(); if (s) { s.setItem(k, v); ok = true; } } catch (e) { ok = false; }
    if (!ok) { try { if (typeof api.onWriteFail === 'function') api.onWriteFail(k); } catch (e) {} }   // neither place took it: the caller can warn
    return ok;
  }
  function flush() {
    timer = null;
    if (!ready || !idbOK || !idb) {   // database not usable: keep the old behaviour so nothing is lost
      Object.keys(queue).forEach(function (k) { var q = queue[k]; delete queue[k]; if (q.del) { try { ls() && ls().removeItem(k); } catch (e) {} } else if (!q.keep) legacySet(k, q.v); });
      return;
    }
    var batch = queue; queue = {};
    var keys = Object.keys(batch);
    if (!keys.length) return;
    try {
      var tx = idb.transaction(ST, 'readwrite'), os = tx.objectStore(ST);
      keys.forEach(function (k) { if (batch[k].del) os.delete(k); else os.put(batch[k].v, k); });
      tx.oncomplete = function () {
        keys.forEach(function (k) {   // confirmed: the old copy can go (unless the caller keeps a second copy, or a newer value has been saved there since)
          if (batch[k].del || batch[k].keep) return;
          try { var s2 = ls(); if (s2 && (batch[k].drop || s2.getItem(k) === batch[k].v)) s2.removeItem(k); } catch (e) {}
        });
      };
      tx.onerror = tx.onabort = function () {
        keys.forEach(function (k) { if (batch[k].del) { try { ls() && ls().removeItem(k); } catch (e) {} } else if (!batch[k].keep) legacySet(k, batch[k].v); });
      };
    } catch (e) {
      keys.forEach(function (k) { if (batch[k].del) { try { ls() && ls().removeItem(k); } catch (x) {} } else if (!batch[k].keep) legacySet(k, batch[k].v); });
    }
  }
  function schedule() { if (!timer) timer = setTimeout(flush, 250); }

  api.onReady = function (f) { if (ready) { try { f(); } catch (e) {} } else waiters.push(f); };
  api.isReady = function () { return ready; };
  api.getItem = function (k) {
    if (k in mem) return mem[k];
    try { var s = ls(), v = s ? s.getItem(k) : null; return v === undefined ? null : v; } catch (e) { return null; }
  };
  // opts.keep: also leave the value in localStorage (the caller writes it there itself); the store then holds a second copy and nothing is removed.
  // opts.drop: remove the localStorage copy once confirmed even if it differs (for moving an older copy across).
  // opts.now: start the database write at once instead of after 250 ms. Without keep, the localStorage copy (an older one from before the move) is removed once the write is confirmed.
  api.setItem = function (k, v, opts) {
    v = String(v); mem[k] = v;
    if (!ready || idbOK) { queue[k] = { v: v, keep: !!(opts && opts.keep), drop: !!(opts && opts.drop) }; if (opts && opts.now && ready && idbOK) { if (timer) { clearTimeout(timer); timer = null; } flush(); } else schedule(); } else if (!(opts && opts.keep)) legacySet(k, v);
  };
  // Both copies as stored: { store: the database copy (or null), legacy: the localStorage copy (or null) }. For callers that keep two copies and take the newer.
  api.getBoth = function (k) {
    var l = null; try { var s = ls(); l = s ? s.getItem(k) : null; } catch (e) {}
    return { store: (k in mem) ? mem[k] : null, legacy: l };
  };
  api.removeItem = function (k) {
    delete mem[k];
    if (!ready || idbOK) { queue[k] = { del: 1 }; schedule(); }
    try { ls() && ls().removeItem(k); } catch (e) {}
  };
  // Move existing localStorage copies into the database. Safe to call on every start: a key already moved is skipped.
  api.adopt = function (keys) {
    api.onReady(function () {
      if (!idbOK || !idb) return;
      (keys || []).forEach(function (k) {
        var s = ls(), v; try { v = s ? s.getItem(k) : null; } catch (e) { v = null; }
        if (v == null || k in queue) return;
        if (k in mem) { try { s.removeItem(k); } catch (e) {} return; }   // already held in the database copy: the legacy one is stale
        try {
          var tx = idb.transaction(ST, 'readwrite'); tx.objectStore(ST).put(v, k);
          tx.oncomplete = function () {
            try {
              var t2 = idb.transaction(ST, 'readonly'), g = t2.objectStore(ST).get(k);
              g.onsuccess = function () { if (g.result === v) { mem[k] = v; try { s.removeItem(k); } catch (e) {} } };   // verified, then removed
            } catch (e) {}
          };
        } catch (e) {}
      });
    });
  };
  // Read-only numbers for the launcher's storage report.
  api.stats = function () { var n = 0, c = 0; Object.keys(mem).forEach(function (k) { c++; n += (k.length + String(mem[k]).length) * 2; }); return { idb: idbOK, keys: c, kb: n / 1024 }; };

  window.addEventListener('pagehide', function () { if (timer) { clearTimeout(timer); flush(); } });
  document.addEventListener('visibilitychange', function () { if (document.hidden && timer) { clearTimeout(timer); flush(); } });
  window.PalStore = api;
  open();
})();
