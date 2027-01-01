/* pal-espn-scores.js v1.00 (ESPN-SCORES, launcher v12.181, Fantasy v1.157): live Premier League scores from ESPN's public match feed (site.api.espn.com, no key),
   used ONLY as a backup when FPL is not answering. FPL (through pal-fpl-proxy) stays the source of points, prices, deadlines and player stats.
   API: PalEspnScores.patch(fixtures, teams, lateMs) -> Promise<{fx, n}>; fixtures = FPL /fixtures array, teams = FPL bootstrap teams [{id, short_name, name}].
        Returns a COPY of the fixtures in which every match that ESPN says has started or finished gets FPL's own score fields (team_h_score, team_a_score,
        started, finished, finished_provisional, minutes) from ESPN; n = how many matches were changed. Player stats (goals, cards) are left as FPL sent them.
        .useFor(stale, ageMs) -> true when the FPL copy is old enough to back up (stale flag and older than 2 minutes).
   Reads ESPN's scoreboard for today and yesterday (UTC), kept 45 s. Writes nothing. Any failure returns the fixtures unchanged. */
(function () {
  'use strict';
  var BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard?dates=', cache = null, cacheAt = 0, busy = null;
  // FPL short name -> a word ESPN's club name must contain (after lower-casing)
  var KEY = { ARS: 'arsenal', AVL: 'aston villa', BOU: 'bournemouth', BRE: 'brentford', BHA: 'brighton', BUR: 'burnley', CHE: 'chelsea', CRY: 'crystal palace', EVE: 'everton',
    FUL: 'fulham', LEE: 'leeds', LIV: 'liverpool', MCI: 'manchester city', MUN: 'manchester united', NEW: 'newcastle', NFO: 'nottingham', SUN: 'sunderland', TOT: 'tottenham',
    WHU: 'west ham', WOL: 'wolverhampton', IPS: 'ipswich', LEI: 'leicester', SOU: 'southampton', COV: 'coventry', HUL: 'hull' };
  function ymd(t) { return new Date(t).toISOString().slice(0, 10).replace(/-/g, ''); }
  function getJson(u) { return fetch(u, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('ESPN ' + r.status); return r.json(); }); }
  function events() {
    var now = Date.now();
    if (cache && now - cacheAt < 45000) return Promise.resolve(cache);
    if (busy) return busy;
    busy = Promise.all([getJson(BASE + ymd(now)).catch(function () { return null; }), getJson(BASE + ymd(now - 86400000)).catch(function () { return null; })]).then(function (r) {
      var out = [], ok = false;
      r.forEach(function (d) { if (d && d.events) { ok = true; d.events.forEach(function (e) { out.push(e); }); } });
      if (ok) { cache = out; cacheAt = Date.now(); }
      busy = null; return ok ? out : (cache || []);
    }, function () { busy = null; return cache || []; });
    return busy;
  }
  function clubOf(t, teams) { var x = teams[t]; if (!x) return ''; return (KEY[x.short_name] || String(x.name || '').toLowerCase()); }
  function minutesOf(st) {
    var n = st && st.type && st.type.name;
    if (n === 'STATUS_HALFTIME') return 45;
    var m = /^(\d+)/.exec((st && st.displayClock) || ''); return m ? Math.min(parseInt(m[1], 10), 120) : 0;
  }
  function useFor(stale, ageMs) { return !!stale && (Number(ageMs) || 0) > 120000; }
  function patch(fixtures, teamList) {
    if (!Array.isArray(fixtures) || !fixtures.length) return Promise.resolve({ fx: fixtures, n: 0 });
    var teams = {}; (teamList || []).forEach(function (t) { teams[t.id] = t; });
    return events().then(function (evs) {
      var n = 0, now = Date.now(), info = evs.map(function (e) {
        var c = e.competitions && e.competitions[0]; if (!c) return null;
        var st = c.status || e.status || {}, state = st.type && st.type.state; if (state !== 'in' && state !== 'post') return null;
        var h = null, a = null; (c.competitors || []).forEach(function (t) { var nm = String((t.team && t.team.displayName) || '').toLowerCase(); if (t.homeAway === 'home') h = { nm: nm, s: t.score }; else a = { nm: nm, s: t.score }; });
        return h && a ? { h: h, a: a, state: state, mn: minutesOf(st), k: Date.parse(e.date) } : null;
      }).filter(Boolean);
      if (!info.length) return { fx: fixtures, n: 0 };
      var fx = fixtures.map(function (f) {
        var k = Date.parse(f.kickoff_time); if (!isFinite(k) || Math.abs(k - now) > 2 * 86400000) return f;
        var hk = clubOf(f.team_h, teams), ak = clubOf(f.team_a, teams); if (!hk || !ak) return f;
        var hit = info.filter(function (i) { return i.h.nm.indexOf(hk) >= 0 && i.a.nm.indexOf(ak) >= 0 && Math.abs(i.k - k) < 86400000; })[0];
        if (!hit) return f;
        var hs = parseInt(hit.h.s, 10), as = parseInt(hit.a.s, 10); if (!isFinite(hs) || !isFinite(as)) return f;
        var post = hit.state === 'post';
        if (f.finished && f.team_h_score === hs && f.team_a_score === as) return f;   // FPL is already right and final
        var g = {}; for (var p in f) g[p] = f[p];
        g.team_h_score = hs; g.team_a_score = as; g.started = true; g.finished = post; g.finished_provisional = post; g.minutes = post ? 90 : hit.mn; g._espn = 1; n++;
        return g;
      });
      return { fx: fx, n: n };
    }, function () { return { fx: fixtures, n: 0 }; });
  }
  window.PalEspnScores = { patch: patch, useFor: useFor, VERSION: '1.00' };
})();
