/* pal-lfc-cards.js v1.00 (LFC-CARDS-2, 1 Jan 2027): yellow and red cards for Liverpool's players in every competition, for the Home LFC tab.
   Source: site.api.espn.com (unofficial, no key, browser reads allowed): Liverpool's schedule in all competitions, then each finished match's summary
   (per-player yellowCards / redCards). A finished match never changes, so it is read once and kept. Display copy only; writes one localStorage key.
   Cache: localStorage 'pal_lfc_cards' = { v, at, ev: { matchId: { c: 'PL', d: 'YYYY-MM-DD', p: { 'Player Name': [yellows, reds] } } } } (only players with a card are stored).
   API: PalLfcCards.refresh(force) -> Promise, .forSquad(squad) -> { playerId: { PL: [y, r], LC: [y, r], ... } }, .onChange(fn), .ready(), .version
   squad = [{ id, n (FPL web name), fn (first + second name) }]. Competitions: PL, LC (League Cup), FA (FA Cup), UCL, UEL, UECL; friendlies are ignored. */
(function () {
  'use strict';
  if (window.PalLfcCards) return;
  var BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all', TEAM = '364', KEY = 'pal_lfc_cards', VER = 1;
  var COMPS = { 'eng.1': 'PL', 'eng.league_cup': 'LC', 'eng.fa': 'FA', 'uefa.champions': 'UCL', 'uefa.europa': 'UEL', 'uefa.europa.conf': 'UECL' };
  var cache = null, busy = null, lastTry = 0, listeners = [];

  function load() { if (cache) return cache; try { var o = JSON.parse(localStorage.getItem(KEY) || 'null'); if (o && o.v === VER && o.ev) cache = o; } catch (e) {} if (!cache) cache = { v: VER, at: 0, ev: {} }; return cache; }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(cache)); } catch (e) {} listeners.forEach(function (f) { try { f(cache); } catch (e) {} }); }
  function getJson(u) { return fetch(u, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('ESPN ' + r.status); return r.json(); }); }
  function norm(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function compOf(ev) { var s = (ev.league && ev.league.slug) || (ev.season && ev.season.slug) || ''; return COMPS[s] || ''; }
  function done(ev) { var c = ev.competitions && ev.competitions[0], t = c && c.status && c.status.type; return !!(t && (t.completed || t.state === 'post')); }

  function parse(sum) {
    var r = ((sum && sum.rosters) || []).filter(function (x) { return x.team && String(x.team.id) === TEAM; })[0], out = {};
    if (!r || !Array.isArray(r.roster)) return null;
    r.roster.forEach(function (p) {
      var a = p.athlete || {}, name = a.displayName || a.fullName; if (!name) return;
      var y = 0, rd = 0; (p.stats || []).forEach(function (x) { if (x.name === 'yellowCards') y = Number(x.value) || 0; else if (x.name === 'redCards') rd = Number(x.value) || 0; });
      if (y || rd) out[name] = [y, rd];
    });
    return out;
  }

  function refresh(force) {
    if (busy) return busy;
    var c = load(), now = Date.now();
    if (!force && now - lastTry < 20 * 60000) return Promise.resolve(c);
    lastTry = now;
    busy = (async function () {
      try {
        var sch = await getJson(BASE + '/teams/' + TEAM + '/schedule'), evs = ((sch && sch.events) || []).filter(function (e) { return done(e) && compOf(e) && !c.ev[e.id]; }), changed = false;
        for (var i = 0; i < evs.length; i += 4) {
          await Promise.all(evs.slice(i, i + 4).map(async function (e) {
            try { var p = parse(await getJson(BASE + '/summary?event=' + e.id)); if (p) { c.ev[e.id] = { c: compOf(e), d: String(e.date || '').slice(0, 10), p: p }; changed = true; } } catch (x) {}
          }));
        }
        c.at = Date.now(); if (changed || !c.saved) { c.saved = 1; save(); }
      } catch (e) { /* ESPN unreachable: the saved copy stays */ }
      busy = null; return c;
    })();
    return busy;
  }

  function forSquad(squad) {
    var c = load(), tot = {}, list = (squad || []).map(function (p) { return { p: p, n: norm(p.n), fn: norm(p.fn), ft: norm(p.fn).split(' ') }; });
    function find(name) {
      var e = norm(name), et = e.split(' ');
      var tests = [
        function (x) { return x.fn && x.fn === e; },
        function (x) { return x.n && x.n === e; },
        function (x) { return x.n.length > 2 && e.slice(-(x.n.length + 1)) === ' ' + x.n; },
        function (x) { return x.ft.length > 1 && et.length > 1 && et.every(function (t) { return x.ft.indexOf(t) >= 0; }); },
        function (x) { return x.n.length > 3 && et.indexOf(x.n) >= 0; }
      ];
      for (var i = 0; i < tests.length; i++) { var m = list.filter(tests[i]); if (m.length === 1) return m[0].p; }
      return null;
    }
    Object.keys(c.ev).forEach(function (id) {
      var m = c.ev[id]; Object.keys(m.p).forEach(function (nm) {
        var p = find(nm); if (!p) return; var t = tot[p.id] || (tot[p.id] = {}), a = t[m.c] || (t[m.c] = [0, 0]); a[0] += m.p[nm][0]; a[1] += m.p[nm][1];
      });
    });
    return tot;
  }

  window.PalLfcCards = { refresh: refresh, forSquad: forSquad, onChange: function (f) { listeners.push(f); }, ready: function () { return Object.keys(load().ev).length > 0; }, version: '1.00' };
})();
