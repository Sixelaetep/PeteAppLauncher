/* pal-lfc-lineup.js v1.05 (LFC-SUB-3: subHtml exported for pal-match-subs.js); v1.04 (LFC-SUB-2: arrows drawn as SVG, coloured one full size, grey one smaller); v1.03 (LFC-SUB-1: substitution mark = red left arrow off / green right arrow on, with the minute and an injury plaster; cache VER 3); v1.02 (Fantasy v1.140, launcher v12.163: copies saved by 1.00 had no goals or cards and a finished match was never re-read, so the icons were missing; the cache is now versioned); v1.01 (Fantasy v1.136, launcher v12.159: this match's goals, assists, cards and saves per player, .icons(p)); v1.00 (Fantasy v1.135, launcher v12.158): Liverpool's latest team from ESPN's public match feed, in every competition.
   One shared reader for the Fantasy app and the Home football box, so the team is the same on both.
   Source: site.api.espn.com (unofficial, no key, browser reads allowed). Per match it gives the starting eleven, the whole bench (unused substitutes too),
   the formation and who came on. Before a match the team sheet appears about an hour before kick-off, so the team is the confirmed one as soon as ESPN has it.
   Rule: the next match's confirmed team (inside 26 hours) beats the last match's; with neither, the most recent match that has started.
   Cache: localStorage 'pal_lfc_lineup' (about 3 KB, display copy only). Writes nothing else. If ESPN fails the cached copy stays and callers fall back to FPL data.
   API: PalLfcLineup.get(), .refresh(force) -> Promise, .resolve(squad) -> {starters, bench, line, ...} | null, .onChange(fn), .stale()
   squad = [{ id, n (FPL web name), fn (FPL first + second name), t (1 GK, 2 DEF, 3 MID, 4 FWD) }]; matched players carry their id, others id = null. */
(function () {
  'use strict';
  var BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all', TEAM = '364', KEY = 'pal_lfc_lineup', VER = 3;   // v1.02: 2 = copies that carry this match's events; older copies (1.00, no events) are dropped and re-read
  var cache = null, busy = null, listeners = [], lastTry = 0, lastErr = '';

  function load() { if (cache) return cache; try { var o = JSON.parse(localStorage.getItem(KEY) || 'null'); if (o && o.v === VER && o.s && o.s.length) cache = o; } catch (e) {} return cache; }
  function save(o) { cache = o; try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) {} listeners.forEach(function (f) { try { f(o); } catch (e) {} }); }
  function getJson(u) { return fetch(u, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('ESPN ' + r.status); return r.json(); }); }

  function norm(s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function posType(p) {
    p = String(p || '').toUpperCase();
    if (p === 'G' || p === 'GK') return 1;
    if (/^(CD|LB|RB|SW|D|LWB|RWB|CB)/.test(p)) return 2;
    if (/^(F|CF|ST|LF|RF|S)/.test(p) && p !== 'SUB') return 4;
    if (/^(DM|CM|AM|LM|RM|M|LW|RW)/.test(p)) return 3;
    return 0;
  }
  function stateOf(ev) { var c = ev && ev.competitions && ev.competitions[0], t = c && c.status && c.status.type; return (t && t.state) || 'pre'; }
  function scoreOf(ev) {
    var c = ev.competitions && ev.competitions[0], out = { h: null, a: null, home: false, opp: '?' };
    ((c && c.competitors) || []).forEach(function (x) {
      var sc = x.score && typeof x.score === 'object' ? x.score.displayValue : x.score;
      if (String(x.team && x.team.id) === TEAM) { out.home = x.homeAway === 'home'; out.us = sc; } else { out.opp = (x.team && (x.team.shortDisplayName || x.team.displayName)) || '?'; out.them = sc; }
    });
    return out;
  }
  function leagueOf(ev) { var l = ev.league; if (l && typeof l === 'object') return l.abbreviation || l.shortName || l.name || ''; var s = ev.seasonType && ev.seasonType.name; return s ? String(s).replace(/^\d{4}-\d{2}\s+/, '') : ''; }

  // This match's goals (g), own goals (o), assists (a), yellow (y) and red (r) cards, saves (v). null when none.
  function evOf(stats) {
    var m = {}; (stats || []).forEach(function (x) { m[x.name] = Number(x.value) || 0; });
    var e = { g: m.totalGoals || 0, o: m.ownGoals || 0, a: m.goalAssists || 0, y: m.yellowCards || 0, r: m.redCards || 0, v: m.saves || 0 }, any = false;
    Object.keys(e).forEach(function (k) { if (e[k]) any = true; else delete e[k]; });
    return any ? e : null;
  }
  // Icons for one player of the match shown: goals, own goals, assists, cards, saves (keepers), and who went off / came on.
  function icons(p) {
    if (!p) return '';
    var e = p.ev || {}, o = '', rep = function (ch, n) { return n > 3 ? ch + '\u00D7' + n : new Array(n + 1).join(ch); };
    if (e.g) o += rep('\u26BD', e.g);
    if (e.o) o += '\u26BD\u00A0OG';
    if (e.a) o += rep('\uD83C\uDD70\uFE0F', e.a);
    if (e.y) o += '\uD83D\uDFE8';
    if (e.r) o += '\uD83D\uDFE5';
    if (e.v) o += '\uD83E\uDDE4' + e.v;
    return o;
  }
  // v1.03: the substitution mark, as HTML. Coming off: red left arrow, grey right arrow; coming on: grey left arrow, green right arrow; then the minute, and a plaster if it was for an injury.
  function subHtml(p) {
    if (!p || !(p.off || p.on)) return '';
    var on = !!p.on, min = p.sm ? String(p.sm).replace(/[^0-9+\u2032'\u2019]/g, '') : '', grey = '#9aa0a6';
    var tri = function (left, col, px) { return '<svg width="' + px + '" height="' + px + '" viewBox="0 0 10 10" style="vertical-align:-1px;margin:0 1px" aria-hidden="true"><path d="' + (left ? 'M8 1 L8 9 L1.5 5 Z' : 'M2 1 L2 9 L8.5 5 Z') + '" fill="' + col + '"/></svg>'; };
    // v1.04: drawn as SVG so both arrows are the same shape; the coloured one is full size, the grey one smaller.
    return '<span class="lfc-sub" title="' + (on ? 'Came on' : 'Subbed off') + (p.sm ? ' ' + String(p.sm).replace(/[^0-9+\'\u2032]/g, '') : '') + (p.inj ? ' (injury)' : '') + '" style="white-space:nowrap">'
      + (on ? tri(true, grey, 8) + tri(false, '#1e9e4a', 12) : tri(true, '#d93025', 12) + tri(false, grey, 8))
      + (min ? '<span style="font-size:.85em">' + min + '</span>' : '') + (p.inj ? '\uD83E\uDE79' : '') + '</span>';
  }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  // Events (escaped) plus the substitution mark, ready to put in a page.
  function iconsHtml(p) { var t = icons(p); return (t ? esc(t) : '') + (t && (p.off || p.on) ? ' ' : '') + subHtml(p); }
  // The minute a player came on or went off (ESPN's "67'"), or ''.
  function subMin(p) { var m = ''; (p.plays || []).forEach(function (x) { if (x.substitution && x.clock && x.clock.displayValue) m = String(x.clock.displayValue); }); return m; }
  // Players who went off for an injury: ESPN's substitution text reads "X replaces Y because of an injury."
  function hurtOf(sum) {
    var h = {}; ((sum && sum.keyEvents) || []).forEach(function (k) {
      var t = k && k.text || '', m = /replaces (.+?) because of an injury/i.exec(t);
      if (m && k.type && /substitution/i.test(k.type.text || k.type.type || '')) h[norm(m[1])] = 1;
    });
    return h;
  }
  function parseRoster(sum) {
    var hurt = hurtOf(sum);
    var r = ((sum && sum.rosters) || []).filter(function (x) { return x.team && String(x.team.id) === TEAM; })[0];
    if (!r || !Array.isArray(r.roster)) return null;
    var st = [], bn = [];
    r.roster.forEach(function (p) {
      var a = p.athlete || {}, name = a.displayName || a.fullName || a.shortName; if (!name) return;
      var pos = (p.position && p.position.abbreviation) || '', ev = evOf(p.stats);
      var sm = subMin(p), flag = p.subbedOut || p.subbedIn ? (sm || 1) : 0;
      if (p.starter) st.push([name, pos, p.formationPlace || 0, p.subbedOut ? flag : 0, ev, p.subbedOut && hurt[norm(name)] ? 1 : 0]); else bn.push([name, pos, p.subbedIn ? flag : 0, ev]);
    });
    if (st.length !== 11) return null;
    st.sort(function (a, b) { return a[2] - b[2]; });
    bn.sort(function (a, b) { return b[2] - a[2]; });
    return { form: r.formation || '', s: st, b: bn };
  }
  function build(ev, sum, kindOverride) {
    var ro = parseRoster(sum); if (!ro) return null;
    var sc = scoreOf(ev), st = stateOf(ev);
    return { v: VER, at: Date.now(), id: String(ev.id), lg: leagueOf(ev), opp: sc.opp, home: sc.home, date: ev.date, st: st,
      sc: (st !== 'pre' && sc.us != null && sc.them != null) ? (sc.home ? sc.us + '\u2013' + sc.them : sc.them + '\u2013' + sc.us) : '',
      form: ro.form, s: ro.s, b: ro.b };
  }

  function refresh(force) {
    if (busy) return busy;
    var now = Date.now(), c = load();
    var near = c && (c.st === 'in' || (c.st === 'pre' && Date.parse(c.date) - now < 3 * 3600000) || (now - Date.parse(c.date) < 4 * 3600000 && c.st !== 'post'));
    var ttl = near ? 2 * 60000 : 10 * 60000;
    if (!force && now - lastTry < 60000) return Promise.resolve(c);
    if (!force && c && now - c.at < ttl && now - lastTry < ttl) return Promise.resolve(c);
    lastTry = now;
    busy = (async function () {
      try {
        var res = await Promise.all([getJson(BASE + '/teams/' + TEAM + '/schedule'), getJson(BASE + '/teams/' + TEAM).catch(function () { return null; })]);
        var evs = ((res[0] && res[0].events) || []).filter(function (e) { return stateOf(e) !== 'pre'; }).sort(function (a, b) { return Date.parse(a.date) - Date.parse(b.date); });
        var latest = evs[evs.length - 1], nxt = res[1] && res[1].team && res[1].team.nextEvent && res[1].team.nextEvent[0];
        var out = null;
        if (nxt && Date.parse(nxt.date) - now < 26 * 3600000 && Date.parse(nxt.date) > now - 3 * 3600000 && stateOf(nxt) !== 'post') {
          out = build(nxt, await getJson(BASE + '/summary?event=' + nxt.id));
          if (out && !out.sc) { var nsc = scoreOf(nxt); out.opp = nsc.opp; out.home = nsc.home; }
        }
        if (!out && latest) {
          if (c && c.id === String(latest.id) && c.st === 'post' && stateOf(latest) === 'post') { c.at = Date.now(); save(c); out = c; }
          else out = build(latest, await getJson(BASE + '/summary?event=' + latest.id));
        }
        if (out) { lastErr = ''; if (out !== c) save(out); }
        else lastErr = 'no team sheet yet';
        return out || c;
      } catch (e) { lastErr = String(e && e.message || e).slice(0, 80); return c; }
      finally { busy = null; }
    })();
    return busy;
  }

  function resolve(squad) {
    var c = load(); if (!c || !Array.isArray(squad) || !squad.length) return null;
    var used = {}, list = squad.map(function (p) { return { p: p, n: norm(p.n), fn: norm(p.fn), ft: norm(p.fn).split(' ') }; });
    function find(name) {
      var e = norm(name), et = e.split(' '), hit = null;
      var steps = [
        function (x) { return x.fn && x.fn === e; },
        function (x) { return x.n && x.n === e; },
        function (x) { return x.n.length > 2 && (e.slice(-(x.n.length + 1)) === ' ' + x.n); },
        function (x) { return x.ft.length > 1 && et.length > 1 && et.every(function (t) { return x.ft.indexOf(t) >= 0; }); },
        function (x) { return x.n.length > 3 && et.indexOf(x.n) >= 0; },
        function (x) { var xt = x.n.split(' ').filter(Boolean), last = xt[xt.length - 1]; return !!last && last.length > 2 && et[et.length - 1] === last; }
      ];
      for (var i = 0; i < steps.length && !hit; i++) {
        var m = list.filter(function (x) { return !used[x.p.id] && steps[i](x); });
        if (m.length === 1) hit = m[0];
      }
      if (hit) used[hit.p.id] = 1;
      return hit ? hit.p : null;
    }
    function one(r, isBench) {
      var p = find(r[0]), t = posType(r[1]) || (p && p.t) || 3, parts = r[0].split(' ');
      var ev = (isBench ? r[3] : r[4]) || null;
      return p ? { id: p.id, n: p.n, t: p.t || t, on: isBench ? !!r[2] : false, off: isBench ? false : !!r[3], sm: typeof (isBench ? r[2] : r[3]) === 'string' ? (isBench ? r[2] : r[3]) : '', inj: isBench ? 0 : (r[5] || 0), ev: ev, espn: r[0] }
        : { id: null, n: parts.length > 1 ? parts.slice(1).join(' ').slice(0, 16) : r[0].slice(0, 16), t: t, on: isBench ? !!r[2] : false, off: isBench ? false : !!r[3], sm: typeof (isBench ? r[2] : r[3]) === 'string' ? (isBench ? r[2] : r[3]) : '', inj: isBench ? 0 : (r[5] || 0), ev: ev, espn: r[0] };
    }
    var starters = c.s.map(function (r) { return one(r, false); }), bench = c.b.map(function (r) { return one(r, true); });
    var rest = squad.filter(function (p) { return !used[p.id]; });
    var when = new Date(c.date), d = isFinite(when.getTime()) ? when.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
    var vs = (c.home ? 'Liverpool v ' : '') + (c.home ? c.opp : c.opp + ' v Liverpool');
    var line = c.st === 'pre' ? 'Confirmed team for ' + vs + (d ? ', ' + d : '') + (c.lg ? ' \u00B7 ' + c.lg : '')
      : (c.st === 'in' ? 'Live team: ' : 'Team from ') + vs + (c.sc ? ' ' + c.sc : '') + (d ? ', ' + d : '') + (c.lg ? ' \u00B7 ' + c.lg : '');
    return { starters: starters, bench: bench, rest: rest, form: c.form, state: c.st, confirmed: c.st === 'pre', line: line + ' \u00B7 ESPN', at: c.at, matched: starters.concat(bench).filter(function (x) { return x.id != null; }).length };
  }

  window.PalLfcLineup = { get: load, refresh: refresh, resolve: resolve, onChange: function (f) { listeners.push(f); }, error: function () { return lastErr; }, norm: norm, posType: posType, icons: icons, iconsHtml: iconsHtml, subHtml: subHtml };
})();
