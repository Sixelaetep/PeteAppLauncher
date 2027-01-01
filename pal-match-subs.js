/* pal-match-subs.js v1.00 (LFC-SUB-3, Fantasy v1.151, launcher v12.173): who was substituted off or on in any Premier League match, read from ESPN's public match feed
   (site.api.espn.com, no key), so the Home FPL tab and the FPL app can mark the players in your squad the same way as the Liverpool team.
   Only reads matches that have started. Finished matches are read once and kept; live ones every 2 minutes.
   Cache: localStorage 'pal_match_subs' (display copy only, a few KB, the newest 24 matches). Writes nothing else.
   API: PalMatchSubs.refresh(dates?) -> Promise (dates = ['YYYY-MM-DD', ...], default today and the two days before), .get(webName, teamShort) -> {off,on,sm,inj} | null,
        .html(webName, teamShort) -> substitution mark as HTML ('' when none), .onChange(fn). Uses PalLfcLineup.subHtml for the drawing. */
(function () {
  'use strict';
  var KEY = 'pal_match_subs', VER = 1, BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer', store = null, busy = null, lastTry = 0, listeners = [], live = false;

  function norm(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function load() { if (store) return store; try { var o = JSON.parse(localStorage.getItem(KEY) || 'null'); if (o && o.v === VER && o.m) store = o; } catch (e) {} if (!store) store = { v: VER, m: {} }; return store; }
  function save() {
    var ids = Object.keys(store.m).sort(function (a, b) { return store.m[b].at - store.m[a].at; });
    ids.slice(24).forEach(function (i) { delete store.m[i]; });
    try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) {}
    listeners.forEach(function (f) { try { f(store); } catch (e) {} });
  }
  function getJson(u) { return fetch(u, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('ESPN ' + r.status); return r.json(); }); }
  function minute(p) { var m = ''; (p.plays || []).forEach(function (x) { if (x.substitution && x.clock && x.clock.displayValue) m = String(x.clock.displayValue); }); return m; }
  function hurtOf(sum) {
    var h = {}; ((sum && sum.keyEvents) || []).forEach(function (k) {
      var m = /replaces (.+?) because of an injury/i.exec((k && k.text) || '');
      if (m && k.type && /substitution/i.test(k.type.text || k.type.type || '')) h[norm(m[1])] = 1;
    });
    return h;
  }
  // One row per player who went off or came on: [normalised name, team abbreviation, 'off' | 'on', minute, injury 0|1]
  function parse(sum) {
    var rows = [], hurt = hurtOf(sum);
    ((sum && sum.rosters) || []).forEach(function (r) {
      var ab = String((r.team && (r.team.abbreviation || r.team.shortDisplayName)) || '').toUpperCase();
      (r.roster || []).forEach(function (p) {
        var a = p.athlete || {}, nm = a.displayName || a.fullName || a.shortName; if (!nm || !(p.subbedOut || p.subbedIn)) return;
        rows.push([norm(nm), ab, p.subbedOut ? 'off' : 'on', minute(p) || 1, p.subbedOut && hurt[norm(nm)] ? 1 : 0]);
      });
    });
    return rows;
  }
  function ymd(d) { return d.replace(/-/g, ''); }
  function refresh(dates) {
    if (busy) return busy;
    var now = Date.now(); if (now - lastTry < 45000) return Promise.resolve(load());
    lastTry = now;
    if (!Array.isArray(dates) || !dates.length) { dates = []; for (var i = 0; i < 3; i++) dates.push(new Date(now - i * 86400000).toISOString().slice(0, 10)); }
    busy = (async function () {
      try {
        var st = load(), changed = false; live = false;
        for (var d = 0; d < dates.length && d < 10; d++) {
          var sb; try { sb = await getJson(BASE + '/eng.1/scoreboard?dates=' + ymd(dates[d])); } catch (e) { continue; }
          var evs = (sb && sb.events) || [];
          for (var k = 0; k < evs.length; k++) {
            var ev = evs[k], c = ev.competitions && ev.competitions[0], state = c && c.status && c.status.type && c.status.type.state, id = String(ev.id);
            if (state !== 'in' && state !== 'post') continue;
            if (state === 'in') live = true;
            var have = st.m[id];
            if (have && have.st === 'post') continue;
            if (have && state === 'in' && now - have.at < 110000) continue;
            try { var sum = await getJson(BASE + '/all/summary?event=' + id); st.m[id] = { at: now, st: state, r: parse(sum) }; changed = true; } catch (e) {}
          }
        }
        if (changed) save();
      } catch (e) {} finally { busy = null; }
      return load();
    })();
    return busy;
  }
  function get(name, tm) {
    var st = load(), n = norm(name), t = String(tm || '').toUpperCase(); if (!n) return null;
    var nt = n.split(' '), hit = [];
    Object.keys(st.m).forEach(function (id) {
      st.m[id].r.forEach(function (r) {
        var full = r[0], ok = full === n || full.slice(-(n.length + 1)) === ' ' + n || (nt.length > 1 && nt.every(function (x) { return full.split(' ').indexOf(x) >= 0; })) || (nt.length === 1 && full.split(' ').indexOf(n) >= 0);
        if (ok) hit.push(r);
      });
    });
    if (!hit.length) return null;
    var same = hit.filter(function (r) { return r[1] === t; });
    var use = same.length ? same : (hit.length === 1 ? hit : null);   // another club with the same surname and no team match: say nothing rather than guess
    if (!use) return null;
    var r = use[use.length - 1], on = r[2] === 'on';
    return { on: on, off: !on, sm: typeof r[3] === 'string' ? r[3] : '', inj: r[4] || 0 };
  }
  function html(name, tm) {
    var p = get(name, tm); if (!p) return '';
    try { return window.PalLfcLineup && window.PalLfcLineup.subHtml ? window.PalLfcLineup.subHtml(p) : ''; } catch (e) { return ''; }
  }
  window.PalMatchSubs = { refresh: refresh, get: get, html: html, onChange: function (f) { listeners.push(f); }, isLive: function () { return live; } };
})();
