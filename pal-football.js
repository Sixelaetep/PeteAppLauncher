/* pal-football.js v1.16 (LFC-CARDS-2: Cards panel on the LFC tab, all competitions, PL ban tracking); v1.15 (FPL-NEXT: once the gameweek is done the FPL pitch shows the coming gameweek's opponents, not the finished scores); v1.14 (PITCH-MATCH-2: each player's name, flags, match chip, icons and points sit in one plate box as in the FPL app; captain badge top right); v1.13 (PITCH-MATCH: the Home pitch and bench laid out as the FPL app's); v1.12 (LFC-CARDS: season cards and a one-yellow-from-a-ban chip on the LFC team); v1.11 (LFC-SUB-3: your squad's substituted-off / on marks on the FPL tab); v1.10 (launcher v12.166: the timeline key uses dots, not words); v1.09 (launcher v12.165: LFC fixtures & table shows every competition and a tappable season timeline, from summary.lfc.mt); v1.08 (launcher v12.164: the FPL-not-responding note only while a match is live or has kicked off); v1.07 (launcher v12.162: 'FPL not responding' only when the saved copy is over 10 minutes old); v1.06 (launcher v12.161: a tap on the LFC tabs opens the FPL app on its Liverpool tab, LFC fixtures & table on Matches); v1.05 (launcher v12.160: the LFC team shows match icons only, season numbers dropped when the line-up comes from ESPN); v1.04 (launcher v12.159: this match's goals, assists, cards, saves and subs as icons on the LFC team; the 'FPL not responding' note shows the real age of the saved copy); v1.03 (launcher v12.158: the LFC tab team is the latest line-up from ESPN with the source shown at the top, injured and other squad players on the left); v1.02 (launcher v12.154: club badges from the Premier League badge set (resources.premierleague.com, hidden if they cannot load), the team shown beside players in FPL fixtures, the Liverpool crest on the LFC tabs); v1.01 (launcher v12.153; v1.00 was launcher v12.152, FOOTBALL-1, Pete 31 Dec 2026). v1.01: a tap anywhere in the box (not the tabs) opens the FPL app.
   The Home football box: one box, four tabs: FPL (pitch, bench, injured list), FPL fixtures, LFC (team, injured list), LFC fixtures and league table.
   Display only. Reads: the Fantasy app's launcher contract (PalContract 'fantasy': summary.current / locked / lfc, via the launcher's pxFfExt, pxFfCardSquad,
   pxFfLfc), the launcher's own FPL feed (pxFeedRead) and the fixtures read (FFX / ffxLoad from pal-fpl-proxy). Writes nothing except the chosen tab
   (localStorage pal_fb_tab). Needs the launcher globals above; draws nothing if they are missing. Live scores, goals and cards come from the fixtures read
   (every minute while a match is on); points come from the Fantasy app's last write. */
(function () {
  'use strict';
  var TABS = [['fpl', 'FPL'], ['fx', 'FPL fixtures'], ['lfc', 'LFC'], ['lt', 'LFC fixtures & table']];
  var S = { tab: 'fpl', html: '', busy: false, timer: null, el: null };
  try { var t0 = localStorage.getItem('pal_fb_tab'); if (t0 && TABS.some(function (x) { return x[0] === t0; })) S.tab = t0; } catch (e) {}

  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hex(v, f) { return /^#[0-9a-f]{6}$/i.test(v || '') ? v : f; }
  function lum(c) { var m = /^#(..)(..)(..)$/.exec(c), f = function (v) { v = parseInt(v, 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(m[1]) + 0.7152 * f(m[2]) + 0.0722 * f(m[3]) > 0.4 ? '#111111' : '#FFFFFF'; }
  function num(n) { return Number(n).toLocaleString('en-GB'); }
  function ffx() { return (typeof FFX !== 'undefined') ? FFX : null; }
  function badge(short, h) {   // club badge: Liverpool uses the local crest; others the Premier League badge by FPL club code; nothing if unknown
    h = h || 18; var X = ffx(), c = X && X.codes && X.codes[short];
    var src = short === 'LIV' ? 'icons/lfc-crest.svg' : (c ? 'https://resources.premierleague.com/premierleague/badges/50/t' + c + '.png' : '');
    return src ? '<img class="fb-bd" alt="" loading="lazy" style="height:' + h + 'px" src="' + src + '" onerror="this.style.display=\'none\'">' : '';
  }
  function ext() { try { return typeof pxFfExt === 'function' ? pxFfExt() : null; } catch (e) { return null; } }

  /* ---------- styles ---------- */
  function css() {
    if (document.getElementById('fbStyle')) return;
    var s = document.createElement('style'); s.id = 'fbStyle';
    s.textContent = [
      '.fb{cursor:pointer;grid-area:grid;container-type:inline-size;background:var(--surface);border-radius:16px;box-shadow:var(--shadow);overflow:hidden}',
      '.fb-tabs{display:flex;gap:2px;padding:8px 10px;border-bottom:1px solid var(--sep);overflow-x:auto}',
      '.fb-tabs button{border:0;background:none;color:var(--ink2);font:500 13px var(--f);padding:7px 12px;border-radius:9px;white-space:nowrap;cursor:pointer}',
      '.fb-tabs button.on{background:color-mix(in srgb,#1F9D55 14%,transparent);color:#117a3f;font-weight:650}',
      '.fb-tabs button.lfc.on{background:color-mix(in srgb,#C8102E 13%,transparent);color:#C8102E}',
      '.fb-body{display:flex;flex-direction:column-reverse;gap:12px;padding:12px}',
      '@container (min-width:640px){.fb-body{display:grid;grid-template-columns:220px minmax(0,1fr);align-items:start}}',
      '.fb-two{flex-direction:column}@container (min-width:640px){.fb-two{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}','.fb-side{font-size:12px;min-width:0}.fb-main{min-width:0}',
      '.fb-sum{background:var(--surface2,transparent);border:1px solid var(--sep);border-radius:12px;padding:9px 11px;margin-bottom:10px}',
      '.fb-sum b{font:650 18px/1.2 var(--f);color:var(--ink)}.fb-sum small{display:block;color:var(--ink3);font-size:11.5px}.fb-sum .lg{display:flex;justify-content:space-between;gap:8px;padding:3px 0;border-top:1px solid var(--sep);margin-top:4px;font-size:12.5px}',
      '.fb-sum .up{color:var(--ok)}.fb-sum .dn{color:var(--bad)}',
      '.fb-inj h4{margin:0 0 4px;font:650 12px var(--f);color:var(--ink2)}.fb-inj .r{padding:5px 0;border-top:1px solid var(--sep)}.fb-inj .r b{font-weight:650;color:var(--ink)}',
      '.fb-tag{display:inline-block;margin-left:4px;border-radius:8px;padding:0 6px;font-size:10.5px;color:#fff;background:#E5483D}.fb-tag.doubt{background:#D9941A}',
      '.fb-inj small{display:block;color:var(--ink3);font-size:11.5px;line-height:1.35}',
      '.fb-cap{display:flex;justify-content:space-between;font:600 12px var(--f);color:var(--ink2);margin:0 0 6px}.fb-cap>span:first-child{min-width:0;flex:1;padding-right:8px}',
      '.fb-oth{display:flex;flex-wrap:wrap;gap:4px 10px;font:500 11px var(--f)}.fb-oth span{white-space:nowrap}.fb-oth b{font-weight:700}',
      '.fb-asof{font:500 10.5px var(--f);color:var(--ink3);margin:4px 0}.fb-asof.warn{color:var(--am)}',
      '.fb-pitch{--pitch:#2F7A4F;--pitch2:#35865A;--chalk:rgba(255,255,255,.55);position:relative;overflow:hidden;border-radius:22px;border:1px solid var(--sep);padding:20px 4px 14px;display:flex;flex-direction:column;justify-content:space-between;gap:12px;min-height:340px;background:repeating-linear-gradient(180deg,var(--pitch) 0,var(--pitch) 12.5%,var(--pitch2) 12.5%,var(--pitch2) 25%)}',
      '.fb-pitch:before{content:"";position:absolute;inset:10px;border:1.6px solid var(--chalk);border-radius:6px;pointer-events:none}',
      '.fb-pitch .pl-box{position:absolute;top:10px;left:27%;right:27%;height:15%;border:1.6px solid var(--chalk);pointer-events:none}.fb-pitch .pl-six{position:absolute;top:10px;left:40%;right:40%;height:6%;border:1.6px solid var(--chalk);pointer-events:none}',
      '.fb-pitch .pl-arc{position:absolute;bottom:10px;left:50%;width:20%;max-width:90px;aspect-ratio:2/1;transform:translateX(-50%);border:1.6px solid var(--chalk);border-bottom:none;border-radius:200px 200px 0 0;pointer-events:none}',
      '.fb-pitch .fb-row{position:relative;z-index:1}@media (min-width:1100px){.fb-pitch{min-height:520px;padding-top:28px}}',
      '.fb-pitch.red{--pitch:#A3182D;--pitch2:#B01C33}',
      '.fb-pbench{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:12px}.fb-pbench.s3{grid-template-columns:repeat(3,minmax(0,1fr))}.fb-pb{background:var(--surface);border:1px dashed var(--border);border-radius:16px;padding:8px 2px;display:flex;flex-direction:column;align-items:center;gap:2px;min-width:0}.fb-pbt{font:700 11px var(--f);color:var(--ink3);letter-spacing:.04em}.fb-pb .fb-p{max-width:none;color:var(--ink)}.fb-pb .fb-pq{background:transparent;box-shadow:none}',
      '.fb-row{display:flex;justify-content:space-around;align-items:flex-start;position:relative}',
      '.fb-p{flex:1 1 0;min-width:0;max-width:92px;display:flex;flex-direction:column;align-items:center;text-align:center;color:#fff}',
      '.fb-sw{position:relative;line-height:0}.fb-sh{width:40px;height:37px;display:block}.fb-sh .b{stroke:rgba(0,0,0,.3);stroke-width:1.2}.fb-sh .c{fill:none;stroke-width:1.6}.fb-sh text{font:800 11px var(--f);text-anchor:middle}',
      '.fb-ptl{font:700 11px var(--f);color:var(--ink3);white-space:nowrap}.fb-ptl.neg{color:#c0261b}',
      '.fb-cb{position:absolute;top:-5px;right:-7px;width:17px;height:17px;border-radius:50%;background:#4CC97E;color:#04210F;font:800 10px/17px var(--f);text-align:center;border:1.5px solid var(--surface)}',
      '.fb-fl{position:absolute;left:-8px;bottom:-2px;width:15px;height:15px;border-radius:50%;color:#fff;font:700 11px/15px var(--f);text-align:center;background:#E5483D}.fb-fl.doubt{background:#D9941A}',
      '.fb-pq{display:flex;flex-direction:column;align-items:center;gap:2px;margin-top:4px;background:var(--surface);color:var(--ink);border-radius:9px;padding:3px 5px 4px;max-width:100%;min-width:56px;box-sizing:border-box;box-shadow:0 1px 0 rgba(0,0,0,.25);line-height:1.25}',
      '.fb-n{font:700 12px/1.25 var(--f);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}',
      '.fb-a{margin-top:2px;padding:0 5px;border-radius:7px;font:600 9.5px/14px var(--f);background:rgba(255,106,94,.3);color:#fff}.fb-a.doubt{background:rgba(255,190,70,.35)}',
      '.fb-m{margin-top:2px;max-width:100%;padding:0 4px;border-radius:5px;background:rgba(0,0,0,.28);font:600 9.5px/14px var(--f);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.fb-m.live{background:rgba(255,106,94,.35);color:#FFE27A}.fb-m.good{color:#A8F5C4}.fb-m.bad{color:#FFC1BA}',
      '.fb-ev{display:block;min-height:13px;font-size:11px;line-height:13px}',
      '.fb-o{display:flex;gap:2px;justify-content:center;margin-top:2px}.fb-o i{font:700 9px/12px var(--f);font-style:normal;border-radius:4px;padding:0 3px;color:#fff;background:#999}',
      '.fb-o i.d1{background:#37C97E}.fb-o i.d2{background:#5BAE5B}.fb-o i.d3{background:#9AA0A6}.fb-o i.d4{background:#E08A3C}.fb-o i.d5{background:#D8453B}',
      '.fb-bench{margin-top:10px;background:rgba(0,0,0,.22);border-radius:10px;padding:8px 2px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px}.fb-bench.s3{grid-template-columns:repeat(3,minmax(0,1fr))}',
      '.fb-bench .fb-p{max-width:none}.fb-bl{grid-column:1/-1;text-align:center;font:600 10px var(--f);color:rgba(255,255,255,.75);margin-bottom:2px}',
      '.fb-bd{width:auto;vertical-align:middle;margin:0 4px}.fb-fx .h .fb-bd{margin:0 0 0 4px}.fb-tabs .fb-bd{margin:0 4px 0 0;vertical-align:-3px}.fb-pl{display:block}.fb-note{font:400 12px/1.45 var(--f);color:var(--ink3);padding:6px 2px}',
      '.fb-cc{display:inline-block;margin-right:8px;white-space:nowrap}.fb-cc i{font-style:normal;color:var(--ink3);font-weight:600}.fb-tag.ok{background:var(--surface2);color:var(--ink2)}',
      '.fb-legend{font-size:10.5px;color:var(--ink3);margin-top:6px;line-height:1.5}',
      '.fb-tl{display:flex;align-items:flex-start;gap:8px;margin:2px 0}.fb-tlb{flex:0 0 38px;font:700 10px var(--f);letter-spacing:.04em;color:var(--ink2);padding-top:6px}.fb-tld{display:flex;flex-wrap:wrap;min-width:0}',
      '.fb-dot{width:22px;height:22px;padding:0;border:0;background:none;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}.fb-dot:before{content:"";width:10px;height:10px;border-radius:50%;box-sizing:border-box;background:var(--ink3)}',
      '.fb-dot.W:before{background:var(--accent2,#3E8B63)}.fb-dot.D:before{background:var(--accent5,#B07A22)}.fb-dot.L:before{background:var(--accent3,#C6453A)}.fb-dot.F:before{background:transparent;border:1.5px solid var(--ink3)}.fb-dot.N:before{width:14px;height:14px;background:#fff;border:3px solid #C8102E}',
      '.fb-fxd{font:700 11px var(--f);letter-spacing:.03em;text-transform:uppercase;color:var(--ink2);margin:10px 0 4px}',
      '.fb-fx{display:grid;grid-template-columns:minmax(0,1fr) 64px minmax(0,1fr) 38px;gap:8px;align-items:center;padding:6px 0;border-top:1px solid var(--sep);font-size:13px}',
      '.fb-fxd+.fb-fx{border-top:0}.fb-fx .h{text-align:right;font-weight:600}.fb-fx .a{font-weight:600}.fb-fx .s{text-align:center;font-weight:700}.fb-fx .k{text-align:center;color:var(--ink2);font-weight:500}.fb-fx .st{text-align:right;font-size:11px;color:var(--ink3)}',
      '.fb-fx.live .s,.fb-fx.live .st{color:#E5483A;font-weight:700}.fb-fx.lfc .h,.fb-fx.lfc .a{color:#C8102E}',
      '.fb-fx .pl{grid-column:1/-1;text-align:center;font-size:11px;line-height:1.5;color:var(--ink2)}.fb-fx .pl i{color:var(--ink3)}',
      '.fb-lt{width:100%;border-collapse:collapse;font-size:12.5px}.fb-lt th,.fb-lt td{padding:4px 5px;text-align:center;border-bottom:1px solid var(--sep)}.fb-lt th{color:var(--ink3);font-weight:600;font-size:11px}',
      '.fb-lt td:nth-child(2),.fb-lt th:nth-child(2){text-align:left}.fb-lt tr.me{background:color-mix(in srgb,#C8102E 11%,transparent);font-weight:700}',
      '@media (max-width:599px){.fb-p{max-width:60px}.fb-sh{width:28px;height:26px}.fb-n{font-size:10px}.fb-m{font-size:9px}.fb-fx{grid-template-columns:minmax(0,1fr) 52px minmax(0,1fr) 30px;gap:5px}}'
    ].join('\n');
    document.head.appendChild(s);
  }

  /* ---------- live overlay from the fixtures read ---------- */
  var FXMAP = null, FXAT = 0;
  function fxById(id) {
    var X = ffx(); if (!X || !X.fx) return null;
    if (!FXMAP || FXAT !== X.at) { FXMAP = {}; X.fx.forEach(function (f) { FXMAP[f.id] = f; }); FXAT = X.at; }
    return FXMAP[id] || null;
  }
  function fxState(f) { return (f.finished || f.finished_provisional) ? 2 : (f.started ? 1 : 0); }
  function matchOf(p) {   // the player's club match: the fixtures read first, else what the app wrote
    var m = p.m; if (!m || m.f == null) return null;
    var f = fxById(m.f);
    if (f) { var st = fxState(f); return { n: m.n, h: m.h, s: m.h ? f.team_h_score : f.team_a_score, o: m.h ? f.team_a_score : f.team_h_score, st: st, mn: f.minutes || 0, k: f.kickoff_time || m.k }; }
    return m;
  }
  function evOf(p) {   // goals, assists, yellow, red for this player in his match
    var m = p.m, f = m && m.f != null ? fxById(m.f) : null, g = Number(p.gl) || 0, a = 0, y = p.cd && p.cd[0] || 0, r = p.cd && p.cd[1] || 0;
    if (f && Array.isArray(f.stats)) {
      g = a = y = r = 0;
      f.stats.forEach(function (st) {
        var arr = (st.h || []).concat(st.a || []), k = st.identifier;
        arr.forEach(function (x) { if (x && x.element === p.id && x.value) { if (k === 'goals_scored') g += x.value; else if (k === 'assists') a += x.value; else if (k === 'yellow_cards') y += x.value; else if (k === 'red_cards') r += x.value; } });
      });
    }
    return { g: g, a: a, y: y, r: r };
  }
  function subMark(p) { try { var h = window.PalMatchSubs ? window.PalMatchSubs.html(p.n, p.tm) : ''; return h ? '<span class="fb-ev">' + h + '</span>' : ''; } catch (e) { return ''; } }   // v1.11 (LFC-SUB-3): off / on marks on your squad
  function evHtml(ev) {
    var t = '';
    if (ev.g) t += ev.g <= 4 ? '\u26BD'.repeat(ev.g) : '\u26BD' + ev.g;
    if (ev.a) t += (t ? ' ' : '') + 'A' + (ev.a > 1 ? ev.a : '');
    if (ev.y) t += (t ? ' ' : '') + '\uD83D\uDFE8' + (ev.y > 1 ? ev.y : '');
    if (ev.r) t += (t ? ' ' : '') + '\uD83D\uDFE5';
    return '<span class="fb-ev">' + t + '</span>';
  }
  function chipHtml(p, keep) {
    var m = matchOf(p); if (!m || !m.st || m.s == null || m.o == null) return '';
    if (m.st === 2 && !keep) { var k = Date.parse(m.k); if (!(isFinite(k) && Date.now() < k + 6 * 3600000)) return ''; }
    var live = m.st === 1, sent = '';
    if (p.t === 1 || p.t === 2) sent = m.o === 0 ? ' good' : (m.o >= 2 ? ' bad' : ''); else sent = m.s >= 2 ? ' good' : (m.s === 0 && !live ? ' bad' : '');
    var lp = 'FT ';
    if (live) { var mn = Number(m.mn) || 0, kk = Date.parse(m.k); lp = (mn === 45 && isFinite(kk) && Date.now() - kk >= 52 * 60000) ? 'HT ' : '\u25CF ' + (mn > 0 ? mn + "' " : ''); }
    return '<span class="fb-m' + (live ? ' live' : '') + sent + '">' + lp + m.s + '-' + m.o + ' ' + esc(String(m.n || '')) + '</span>';
  }
  function avOf(p, ov) { var a = (ov && ov.lfc && ov.lfc.p && ov.lfc.p[p.id] ? ov.lfc.p[p.id].a : p.a); return a && (a.lv === 'out' || a.lv === 'doubt') ? a : null; }
  function avWord(a) { var w = String(a.w == null ? (a.lv === 'out' ? 'Out' : 'Doubt') : a.w).slice(0, 12); return w + (a.c != null && a.lv === 'doubt' && w.indexOf('%') < 0 ? ' ' + a.c + '%' : ''); }
  var SHIRT = 'M14 3 3 9l4 10 5-2v24h24V17l5 2 4-10L34 3c-1 5-5 7-10 7S15 8 14 3z';
  // v1.13 (PITCH-MATCH, Pete 1 Jan 2027): the pitch and bench are laid out exactly as in the FPL app (chalk markings, tall pitch, plate names, dashed bench cells). Keep the two in step: any pitch change goes in both.
  var POSS = { 1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD' };
  function pitchOpen(red) { return '<div class="fb-pitch' + (red ? ' red' : '') + '"><i class="pl-box"></i><i class="pl-six"></i><i class="pl-arc"></i>'; }
  function benchStrip(players, fn) {
    var n = 0;
    return '<div class="fb-pbench' + (players.length === 3 ? ' s3' : '') + '">' + players.map(function (p) { var tag = p.t === 1 ? 'GK' : String(++n); return '<div class="fb-pb"><span class="fb-pbt">' + tag + ' \u00B7 ' + (POSS[p.t] || '') + '</span>' + fn(p) + '</div>'; }).join('') + '</div>';
  }
  function plate(p, o) {
    o = o || {}; var a = o.av !== undefined ? o.av : avOf(p), b = hex(p.b, '#888888');
    var started = !o.next && (function () { var m = matchOf(p); return !!(m && m.st > 0); })();   // v1.15: o.next = the squad is for the coming gameweek, so the finished one's scores are not shown
    return '<span class="fb-p" title="' + esc(p.n + (p.tm ? ' (' + p.tm + ')' : '') + (a ? ' - ' + avWord(a) + (a.t ? ' - ' + a.t : '') : '')) + '"><span class="fb-sw">' +
      '<svg class="fb-sh" viewBox="0 0 48 44" aria-hidden="true"><path class="b" d="' + SHIRT + '" fill="' + b + '"/><path class="c" d="M19 3c1 4 3 6 5 6s4-2 5-6" stroke="' + hex(p.c, '#ffffff') + '"/>' +
      (p.tm ? '<text x="24" y="29" fill="' + lum(b) + '">' + esc(String(p.tm).slice(0, 3).toUpperCase()) + '</text>' : '') + '</svg>' +
      (p.cap ? '<i class="fb-cb">' + (p.cap === 1 ? 'C' : 'V') + '</i>' : '') + (a ? '<i class="fb-fl ' + a.lv + '">' + (a.lv === 'out' ? '+' : '!') + '</i>' : '') + '</span>' +
      '<span class="fb-pq"><span class="fb-n">' + esc(p.n) + '</span>' + (a ? '<span class="fb-a ' + a.lv + '">' + esc(avWord(a)) + '</span>' : '') +
      (o.live ? (o.next ? '' : chipHtml(p, o.cur)) + (started ? evHtml(evOf(p)) + subMark(p) : '') : (o.sub || '')) +
      (o.pts != null && isFinite(o.pts) ? '<span class="fb-ptl' + (o.pts < 0 ? ' neg' : '') + '">' + esc(o.pts) + ' pts</span>' : '') +
      (o.live && !started && Array.isArray(p.o) && p.o.length ? '<span class="fb-o">' + p.o.slice(0, 2).map(function (f) { return '<i class="d' + (f.d >= 1 && f.d <= 5 ? f.d : 3) + '">' + esc(f.n) + ' (' + (f.h ? 'H' : 'A') + ')</i>'; }).join('') + '</span>' : '') + '</span></span>';
  }
  // v1.16 (LFC-CARDS-2): the Cards panel on the LFC tab. Premier League bans: 5 yellows before game 19, 10 before game 32, 15 before game 37; other competitions are shown as counts only.
  var CNAME = { PL: 'PL', LC: 'League Cup', FA: 'FA Cup', UCL: 'Europe', UEL: 'Europe', UECL: 'Europe' };
  function cardsPanel(allP, mt) {
    var CC = window.PalLfcCards, tot = {}; try { if (CC) tot = CC.forSquad(allP.map(function (p) { return { id: p.id, n: p.n, fn: p.fn || '' }; })); } catch (e) {}
    var played = 0; (mt || []).forEach(function (m) { if (m[1] === 'PL' && m[7] === 1) played++; });
    var rows = [], clean = 0;
    allP.forEach(function (p) {
      var t = tot[p.id] ? JSON.parse(JSON.stringify(tot[p.id])) : {};
      if (!t.PL && Array.isArray(p.c) && (p.c[0] || p.c[1])) t.PL = [p.c[0] || 0, p.c[1] || 0];   // before ESPN has answered, the FPL league totals stand in
      var keys = Object.keys(t), any = keys.some(function (k) { return t[k][0] || t[k][1]; });
      if (!any) { clean++; return; }
      var y = t.PL ? t.PL[0] : 0, target = [[5, 19], [10, 32], [15, 37]].filter(function (w) { return played < w[1] && y < w[0]; }).map(function (w) { return w[0]; })[0] || 0, toBan = target ? target - y : null;   // the first ban limit still open that he has not reached
      var sus = p.a && p.a.lv === 'out' && /suspen|ban/i.test(String(p.a.t || p.a.w || ''));
      rows.push({ p: p, t: t, y: y, toBan: toBan, target: target, sus: sus, all: keys.reduce(function (n, k) { return n + t[k][0]; }, 0) });
    });
    rows.sort(function (a, b) { return (b.sus ? 1 : 0) - (a.sus ? 1 : 0) || (a.toBan == null ? 99 : a.toBan) - (b.toBan == null ? 99 : b.toBan) || b.all - a.all || String(a.p.n).localeCompare(String(b.p.n)); });
    var ord = ['PL', 'LC', 'FA', 'UCL', 'UEL', 'UECL'];
    var h = '<div class="fb-inj"><h4>Cards \u00B7 ' + rows.length + '</h4>';
    h += rows.length ? rows.map(function (r) {
      var parts = ord.filter(function (k) { return r.t[k]; }).map(function (k) { var a = r.t[k]; return '<span class="fb-cc"><i>' + esc(CNAME[k]) + '</i> ' + (a[0] ? '\uD83D\uDFE8' + a[0] : '') + (a[0] && a[1] ? ' ' : '') + (a[1] ? '\uD83D\uDFE5' + a[1] : '') + '</span>'; }).join('');
      var tag = r.sus ? '<span class="fb-tag">Suspended</span>' : r.toBan === 1 ? '<span class="fb-tag doubt">1 yellow from ban</span>' : r.toBan ? '<span class="fb-tag ok">' + r.toBan + ' to ban</span>' : '';
      return '<div class="r"><b>' + esc(r.p.n) + '</b>' + tag + '<small>' + parts + '</small></div>';
    }).join('') : '<div class="fb-note">No cards yet this season.</div>';
    h += '<div class="fb-note">' + (clean ? clean + ' players clean. ' : '') + 'Premier League bans at 5 yellows before game 19, 10 before 32, 15 before 37 (' + played + ' played). Cup and European cards are counts only.</div></div>';
    return h;
  }
  function injPanel(title, list, none) {
    var h = '<div class="fb-inj"><h4>' + esc(title) + (list.length ? ' \u00B7 ' + list.length : '') + '</h4>';
    h += list.length ? list.map(function (x) { return '<div class="r"><b>' + esc(x.n) + '</b><span class="fb-tag ' + (x.lv === 'out' ? '' : 'doubt') + '">' + esc(avWord(x)) + '</span>' + (x.t ? '<small>' + esc(x.t) + '</small>' : '') + '</div>'; }).join('') : '<div class="fb-note">' + esc(none) + '</div>';
    return h + '</div>';
  }
  function injList(players, ov) {
    return players.map(function (p) { var a = avOf(p, ov); return a ? { n: p.n, lv: a.lv, w: a.w, c: a.c, t: a.t } : null; }).filter(Boolean)
      .sort(function (x, y) { return (x.lv === 'out' ? 0 : 1) - (y.lv === 'out' ? 0 : 1) || String(x.n).localeCompare(String(y.n)); });
  }
  function mayBeOld(X) {   // v1.08: a saved copy only matters while a match is live or has kicked off
    if (!Array.isArray(X.fx)) return true; var now = Date.now();
    return X.fx.some(function (f) { if (f.finished || f.finished_provisional) return false; if (f.started) return true; var k = Date.parse(f.kickoff_time); return isFinite(k) && k - now < 10 * 60000; });
  }
  function asOf() {
    var X = ffx(); if (!X || !X.at) return '';
    var old = !!(X.stale && (X.ageMs || 0) > 10 * 60000 && mayBeOld(X));   // v1.07: a saved copy under 10 minutes old is not worth a warning
    var t = new Date(X.at - (X.stale && X.ageMs ? X.ageMs : 0)), w = t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return '<div class="fb-asof' + (old || X.err ? ' warn' : '') + '">' + (X.err ? '\u26A0 Could not refresh (' + esc(X.err) + '). ' : old ? '\u26A0 FPL not responding. ' : '') + 'Scores read ' + w + '</div>';
  }
  function withWrap(side, main) { return '<div class="fb-body"><div class="fb-side">' + side + '</div><div class="fb-main">' + main + '</div></div>'; }

  /* ---------- tab: FPL ---------- */
  function tabFpl() {
    var x = ext(), sel = (typeof pxFfCardSquad === 'function') ? pxFfCardSquad() : null;
    if (!sel) return '<div class="fb-body" style="display:block"><div class="fb-note">No FPL squad has reached Home yet. Open the FPL app on this device, lock in or load your squad, then come back.</div></div>';
    var d = sel.d, cur = sel.cur, rows = { 1: [], 2: [], 3: [], 4: [] };
    d.starters.forEach(function (p) { if (rows[p.t]) rows[p.t].push(p); });
    var form = [2, 3, 4].map(function (t) { return rows[t].length; }).join('-');
    var main = '<div class="fb-cap"><span>' + (cur ? '\u26BD GW' + esc(d.gw) + (d.fin === 1 ? ' \u00B7 final' : ' \u00B7 this week') : '\uD83D\uDD12 Locked in \u00B7 GW' + esc(d.gw)) + '</span><span>' + esc(form) + '</span></div>' + asOf() + pitchOpen(false);
    [1, 2, 3, 4].forEach(function (t) { if (rows[t].length) main += '<div class="fb-row">' + rows[t].map(function (p) { return plate(p, { live: true, cur: cur, next: !cur, pts: cur ? p.pt : null }); }).join('') + '</div>'; });
    main += '</div>' + benchStrip(d.bench, function (p) { return plate(p, { live: true, cur: cur, next: !cur, pts: cur ? p.pt : null }); });
    main += '<div class="fb-legend">\u26BD goal \u00B7 A assist \u00B7 \uD83D\uDFE8 yellow \u00B7 \uD83D\uDFE5 red \u00B7 red + out \u00B7 amber ! doubtful \u00B7 C captain, V vice \u00B7 red score = match on now</div>';
    // left: points and leagues, then injured
    var side = '';
    if (x && (x.points != null || x.total != null || (x.lg && x.lg.length))) {
      side += '<div class="fb-sum">' + (x.points != null ? '<b>' + esc(x.points) + ' pts</b><small>GW' + esc(x.gwId != null ? x.gwId : d.gw) + (x.total != null ? ' \u00B7 total ' + num(x.total) : '') + (x.rank ? ' \u00B7 overall #' + num(x.rank) : '') + '</small>' : '');
      (x.lg || []).forEach(function (l) {
        var mv = l.l && l.r && l.l !== l.r ? (l.r < l.l ? ' <span class="up">\u25B2' + (l.l - l.r) + '</span>' : ' <span class="dn">\u25BC' + (l.r - l.l) + '</span>') : '';
        side += '<div class="lg"><span>' + esc(l.n) + '</span><b>#' + num(l.r) + mv + '</b></div>';
      });
      side += '</div>';
    } else if (x && x.points != null) side += '<div class="fb-sum"><b>' + esc(x.points) + ' pts</b><small>GW' + esc(x.gwId) + '</small></div>';
    side += injPanel('Injured / doubtful', injList(d.starters.concat(d.bench)), 'No injuries or doubts in your squad.');
    return withWrap(side, main);
  }

  /* ---------- tab: FPL fixtures ---------- */
  function curGw() {
    var X = ffx(); if (!X || !X.fx) return null;
    var by = {}; X.fx.forEach(function (f) { if (f.event != null) (by[f.event] = by[f.event] || []).push(f); });
    var gws = Object.keys(by).map(Number).sort(function (a, b) { return a - b; });
    var open = gws.filter(function (g) { return by[g].some(function (f) { return !(f.finished || f.finished_provisional); }); });
    var g = open.length ? open[0] : gws[gws.length - 1];
    return g == null ? null : { gw: g, list: by[g].slice().sort(function (a, b) { return String(a.kickoff_time || '').localeCompare(String(b.kickoff_time || '')) || a.id - b.id; }) };
  }
  function evIcons(p, f) {   // this player's goals and cards in this fixture, from f.stats
    var g = 0, a = 0, y = 0, r = 0;
    (f.stats || []).forEach(function (st) { (st.h || []).concat(st.a || []).forEach(function (x) { if (x && x.element === p.id && x.value) { var k = st.identifier; if (k === 'goals_scored') g += x.value; else if (k === 'assists') a += x.value; else if (k === 'yellow_cards') y += x.value; else if (k === 'red_cards') r += x.value; } }); });
    return (g ? ' ' + (g <= 4 ? '\u26BD'.repeat(g) : '\u26BD' + g) : '') + (a ? ' A' + (a > 1 ? a : '') : '') + (y ? ' \uD83D\uDFE8' : '') + (r ? ' \uD83D\uDFE5' : '');
  }
  function tabFx() {
    var X = ffx(), cur = curGw();
    if (!cur || !X.teams) return '<div class="fb-body"><div class="fb-note">' + (X && X.err ? 'Fixtures could not be read: ' + esc(X.err) : 'Reading the fixtures\u2026') + '</div></div>';
    var x = ext(), sq = null, assumed = false;
    if (x) {
      var ok = function (d) { return !!(d && Array.isArray(d.starters) && d.starters.length === 11 && Array.isArray(d.bench) && d.bench.length === 4); };
      sq = [x.current, x.locked].filter(function (d) { return ok(d) && Number(d.gw) === Number(cur.gw); })[0] || null;
      if (!sq && ok(x.current)) { sq = x.current; assumed = true; }   // next week not locked in yet: your current squad is the best guess
    }
    var nm = function (id) { return esc(X.teams[id] || '?'); }, done = cur.list.filter(function (f) { return f.finished || f.finished_provisional; }).length, day = '';
    var h = '<div class="fb-body" style="display:block"><div class="fb-cap"><span>\u26BD GW' + esc(cur.gw) + ' fixtures' + (assumed ? ' \u00B7 your current squad' : '') + '</span><span>' + done + ' of ' + cur.list.length + ' finished</span></div>' + asOf();
    cur.list.forEach(function (f) {
      var k = f.kickoff_time ? new Date(f.kickoff_time) : null, ok2 = k && isFinite(k.getTime());
      var dl = ok2 ? k.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : 'Date to be set';
      if (dl !== day) { day = dl; h += '<div class="fb-fxd">' + esc(dl) + '</div>'; }
      var fin = !!(f.finished || f.finished_provisional), lv = !!(f.started && !fin);
      var mid = (fin || lv) ? '<b class="s">' + esc(f.team_h_score == null ? 0 : f.team_h_score) + ' \u2013 ' + esc(f.team_a_score == null ? 0 : f.team_a_score) + '</b>' : '<span class="s k">' + (ok2 ? esc(k.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })) : 'TBC') + '</span>';
      var st = fin ? 'FT' : lv ? (f.minutes ? esc(f.minutes) + '\u2019' : 'Live') : '';
      var liv = X.teams[f.team_h] === 'LIV' || X.teams[f.team_a] === 'LIV', pl = '';
      if (sq) {
        var one = function (p, it) { var t = esc(p.n) + (p.cap === 1 ? ' (C)' : '') + esc(evIcons(p, f)); return it ? '<i>' + t + '</i>' : t; };
        [X.teams[f.team_h], X.teams[f.team_a]].forEach(function (tn) {
          var of = function (p) { return p && p.tm === tn; };
          var all = sq.starters.filter(of).sort(function (a, b) { return (a.t || 0) - (b.t || 0); }).map(function (p) { return one(p, false); }).concat(sq.bench.filter(of).map(function (p) { return one(p, true); }));
          if (all.length) pl += '<span class="fb-pl">' + badge(tn, 14) + '<b>' + esc(tn) + '</b>: ' + all.join(', ') + '</span>';
        });
        if (pl) pl = '<span class="pl">' + pl + '</span>';
      }
      h += '<div class="fb-fx' + (lv ? ' live' : '') + (liv ? ' lfc' : '') + '"><span class="h">' + nm(f.team_h) + badge(X.teams[f.team_h], 18) + '</span>' + mid + '<span class="a">' + badge(X.teams[f.team_a], 18) + nm(f.team_a) + '</span><span class="st">' + st + '</span>' + pl + '</div>';
    });
    return h + '<div class="fb-legend">Your players are listed under each match, bench in italics. Goals, assists and cards show once a match has started.</div></div>';
  }

  /* ---------- tab: LFC ---------- */
  function lfcData() { var x = ext(), l = x && x.lfc; return (l && Array.isArray(l.starters) && l.starters.length && Array.isArray(l.bench)) ? l : null; }
  function tabLfc() {
    var l = lfcData();
    if (!l) return '<div class="fb-body" style="display:block"><div class="fb-note">No Liverpool team has reached Home yet. Open the FPL app and its Liverpool tab once, then come back.</div></div>';
    // v1.03 (LFC-AUTO): the team is the latest line-up from ESPN (pal-lfc-lineup.js, confirmed team for the next match when out, else the latest match), matched to the squad the
    // Fantasy app published; if ESPN has nothing yet the published team (ESPN or FPL based) is shown as it is. The source line is always shown at the top.
    var useLu = false, allP = l.starters.concat(l.bench, l.rest || []), starters = l.starters, bench = l.bench, rest = l.rest || [], line = l.line || l.title || 'Liverpool', formation = '';
    try {
      var PL = window.PalLfcLineup, lu = PL ? PL.resolve(allP.map(function (p) { return { id: p.id, n: p.n, fn: p.fn || '', t: p.t }; })) : null;
      if (lu && lu.starters.length === 11) {
        var byId = {}; allP.forEach(function (p) { byId[p.id] = p; });
        var cv = function (x, i) { var q = x.id != null && byId[x.id] ? Object.assign({}, byId[x.id]) : { id: 'e' + i + x.n, n: x.n, t: x.t, k: [] }; if (x.on) q.on = 1; if (x.off) q.off = 1; if (x.ev) q.ev = x.ev; return q; };
        starters = lu.starters.map(cv); bench = lu.bench.map(function (x, i) { return cv(x, 100 + i); });
        var inTeam = {}; starters.concat(bench).forEach(function (q) { inTeam[q.id] = 1; });
        rest = allP.filter(function (p) { return !inTeam[p.id] && !(p.id < 0); });
        line = (lu.confirmed ? '\u2705 ' : '') + lu.line; formation = lu.form || ''; useLu = true;
      }
    } catch (e) {}
    var ov = null; try { ov = pxFeedRead('fantasy'); } catch (e) {}
    var live = (ov && ov.lfc && ov.lfc.p && Date.parse(ov.fetchedAt) > (Number(l.at) || 0)) ? ov : null;
    var pf = function (p) { return Object.assign({ b: l.kb, c: l.kc, tm: l.tm || 'LIV' }, p); };
    var flagged = function (p) { var a = avOf(p, live); return a || null; };
    var rows = { 1: [], 2: [], 3: [], 4: [] }, all = { 2: 0, 3: 0, 4: 0 };
    starters.forEach(function (p) { if (all[p.t] != null) all[p.t]++; if (rows[p.t] && !flagged(p)) rows[p.t].push(p); });
    var form = formation || [2, 3, 4].map(function (t) { return all[t]; }).join('-');
    var sub = function (p) {
      var f = live && live.lfc.p[p.id], k = f && Array.isArray(f.k) ? f.k : (Array.isArray(p.k) ? p.k : []);
      var g = k[1] || 0, as = k[2] || 0, cs = k[3] || 0, s2 = p.t === 1 ? 'CS ' + cs + ' Sv ' + (k[4] || 0) : p.t === 2 ? 'G' + g + ' A' + as + ' CS' + cs : 'G' + g + ' A' + as;
      var cards = (Array.isArray(p.c) && (p.c[0] || p.c[1])) ? '<span class="fb-m" title="Premier League cards this season">' + (p.c[0] ? '\uD83D\uDFE8' + p.c[0] : '') + (p.c[0] && p.c[1] ? ' ' : '') + (p.c[1] ? '\uD83D\uDFE5' + p.c[1] : '') + '</span>' + (p.yw ? '<span class="fb-a doubt" title="One more yellow and a one-match ban follows">1 yellow from ban</span>' : '') : '';   // v1.12 (LFC-CARDS)
      return cards + ((window.PalLfcLineup && (p.ev || p.on || p.off)) ? '<span class="fb-m" title="This match" style="letter-spacing:1px">' + (window.PalLfcLineup.iconsHtml ? window.PalLfcLineup.iconsHtml(p) : esc(window.PalLfcLineup.icons(p))) + '</span>' : '') + (k.length && !useLu ? '<span class="fb-m" title="Season">' + esc(k[0] || 0) + ' pts</span><span class="fb-m" title="Season">' + esc(s2) + '</span>' : '');
    };
    var pl = function (p) { var q = pf(p); return plate(q, { av: flagged(p), sub: sub(p) }); };
    var main = '<div class="fb-cap"><span><img src="icons/lfc-crest.svg" alt="" style="height:16px;vertical-align:-3px;margin-right:5px" onerror="this.style.display=\'none\'">' + esc(line) + '</span><span>' + esc(form) + '</span></div>' + pitchOpen(true);
    [1, 2, 3, 4].forEach(function (t) { if (rows[t].length) main += '<div class="fb-row">' + rows[t].map(pl).join('') + '</div>'; });
    main += '</div>';
    var subs = bench.filter(function (p) { return !flagged(p); });
    if (subs.length) main += benchStrip(subs, pl);
    main += '<div class="fb-legend">' + (useLu ? 'Icons are this match: \u26BD goal, \uD83C\uDD70\uFE0F assist, \uD83D\uDFE8 yellow, \uD83D\uDFE5 red, \uD83E\uDDE4 saves, \uD83D\uDD3B off, \uD83D\uDD3C on.' : 'Numbers under each name are the season: points, then G goals, A assists, CS clean sheets.') + '</div>';
    var t0 = new Date(live ? live.fetchedAt : Number(l.at) || 0);
    if (isFinite(t0.getTime()) && t0.getTime() > 0) main += '<div class="fb-asof">Stats and injury flags as of ' + (t0.toDateString() === new Date().toDateString() ? '' : t0.toLocaleDateString('en-GB', { weekday: 'short' }) + ' ') + t0.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + '</div>';
    var inj;
    if (live && Array.isArray(live.lfc.inj)) inj = live.lfc.inj.map(function (x) { return { n: x.n, lv: x.lv, w: x.w, c: x.c, t: x.t }; }).sort(function (a, b) { return (a.lv === 'out' ? 0 : 1) - (b.lv === 'out' ? 0 : 1) || String(a.n).localeCompare(String(b.n)); });
    else inj = injList(allP, live);
    var oth = rest.filter(function (p) { return !flagged(p); }).sort(function (a, b) { return (a.t || 0) - (b.t || 0) || String(a.n).localeCompare(String(b.n)); });
    var othHtml = oth.length ? '<div class="fb-inj"><h4>Other squad players \u00B7 ' + oth.length + '</h4><div class="fb-oth">' + oth.map(function (p) { return '<span><b>' + esc(p.n) + '</b> ' + (['', 'GK', 'DEF', 'MID', 'FWD'][p.t] || '') + '</span>'; }).join('') + '</div></div>' : '';
    return withWrap(injPanel('Liverpool injured / doubtful', inj, 'No injuries or doubts reported for Liverpool.') + cardsPanel(allP, l.mt) + othHtml, main);
  }

  /* ---------- tab: LFC fixtures and table ---------- */
  /* v1.09: with the app's list of every match (summary.lfc.mt), fixtures cover all competitions and a season timeline sits underneath */
  function mtRow(m, X) {
    var home = m[3] === 1, done = m[7] === 1, lv = m[8] === 1, k = m[2] ? new Date(m[2]) : null, ok = m[10] || '';
    var when = k && isFinite(k.getTime()) ? k.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + (done ? '' : ' \u00B7 ' + k.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })) : 'TBC';
    var sc = (done || lv) && m[5] !== '' && m[6] !== '' ? (m[5] + '-' + m[6]) : '', r = m[9] === 'W' ? ' \u2705' : m[9] === 'L' ? ' \u274C' : m[9] === 'D' ? ' \u2796' : '';
    var ob = ok ? badge(ok, 18) : '';
    return '<div class="fb-fx' + (lv ? ' live' : '') + '" data-mid="' + esc(m[0]) + '" style="grid-template-columns:minmax(0,1fr) auto;cursor:pointer"><span><b>' + (home ? badge('LIV', 18) + 'LIV v ' + esc(m[4]) + ob : ob + esc(m[4]) + ' v LIV' + badge('LIV', 18)) + '</b>' + (sc ? ' <b class="s">' + esc(sc) + '</b>' : '') + r + (lv ? ' <span class="st">LIVE</span>' : '') + '</span><span class="st">' + esc(m[1]) + ' \u00B7 ' + esc(when) + '</span></div>';
  }
  function mtTimeline(mt) {
    var slugs = [], nx = null;
    mt.forEach(function (m) { if (slugs.indexOf(m[1]) < 0) slugs.push(m[1]); if (!nx && m[7] !== 1) nx = m[0]; });
    slugs.sort(function (a, b) { return (a === 'PL' ? 0 : 1) - (b === 'PL' ? 0 : 1); });
    var h = '<div class="fb-fxd">Season timeline</div>';
    slugs.forEach(function (sl) {
      h += '<div class="fb-tl"><span class="fb-tlb">' + esc(sl) + '</span><span class="fb-tld">' + mt.filter(function (m) { return m[1] === sl; }).map(function (m) {
        var c = m[7] === 1 ? (m[9] || 'D') : m[0] === nx ? 'N' : 'F';
        return '<button type="button" class="fb-dot ' + c + '" data-mid="' + esc(m[0]) + '" aria-label="' + esc(m[1] + ': ' + (m[3] === 1 ? 'Liverpool v ' + m[4] : m[4] + ' v Liverpool') + (m[7] === 1 ? ', ' + m[5] + '-' + m[6] : '')) + '"></button>';
      }).join('') + '</span></div>';
    });
    var kd = function (c, t) { return '<span style="display:inline-flex;align-items:center;gap:4px;margin-right:10px"><button type="button" class="fb-dot ' + c + '" tabindex="-1" aria-hidden="true" style="width:14px;height:14px;cursor:default;pointer-events:none"></button>' + t + '</span>'; };   // v1.10: the key is drawn with the dots themselves
    return h + '<div class="fb-note" style="margin-top:6px;display:flex;flex-wrap:wrap;align-items:center">' + kd('W', 'Win') + kd('D', 'Draw') + kd('L', 'Defeat') + kd('N', 'Next') + kd('F', 'To play') + '<span style="flex-basis:100%;margin-top:4px">Tap a dot or a match to open it in the FPL app.</span></div>';
  }
  function tabLt() {
    var X = ffx(), lf = (ext() || {}).lfc, mt = lf && Array.isArray(lf.mt) && lf.mt.length ? lf.mt : null;
    if (mt && X && X.fx && X.teams) return tabLtAll(X, mt);
    return tabLtFpl(X);
  }
  function tabLtAll(X, mt) {
    var done = mt.filter(function (m) { return m[7] === 1; }), todo = mt.filter(function (m) { return m[7] !== 1; });
    var main = '<div class="fb-cap"><span>Liverpool, all competitions</span><span></span></div>' + asOf() + done.slice(-3).map(function (m) { return mtRow(m, X); }).join('') +
      (todo.length ? '<div class="fb-fxd">Coming up</div>' + todo.slice(0, 6).map(function (m) { return mtRow(m, X); }).join('') : '<div class="fb-note">No more fixtures stored.</div>') + mtTimeline(mt);
    return ltWrap(X, main);
  }
  function tabLtFpl(X) {
    if (!X || !X.fx || !X.teams) return '<div class="fb-body"><div class="fb-note">' + (X && X.err ? 'Fixtures could not be read: ' + esc(X.err) : 'Reading the fixtures\u2026') + '</div></div>';
    var liv = null; Object.keys(X.teams).forEach(function (k) { if (X.teams[k] === 'LIV') liv = Number(k); });
    var mine = X.fx.filter(function (f) { return f.team_h === liv || f.team_a === liv; }).sort(function (a, b) { return String(a.kickoff_time || '').localeCompare(String(b.kickoff_time || '')); });
    var isDone = function (f) { return f.finished || f.finished_provisional; };
    var past = mine.filter(isDone).slice(-3), next = mine.filter(function (f) { return !isDone(f); }).slice(0, 6);
    var row = function (f) {
      var home = f.team_h === liv, opp = esc(X.teams[home ? f.team_a : f.team_h] || '?'), k = f.kickoff_time ? new Date(f.kickoff_time) : null;
      var when = k && isFinite(k.getTime()) ? k.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) + (isDone(f) ? '' : ' \u00B7 ' + k.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })) : 'TBC';
      var lv = f.started && !isDone(f), sc = (isDone(f) || lv) ? (home ? f.team_h_score + '-' + f.team_a_score : f.team_a_score + '-' + f.team_h_score) : '';
      var res = '', ms = home ? f.team_h_score : f.team_a_score, os = home ? f.team_a_score : f.team_h_score;
      if (isDone(f) && ms != null) res = ms > os ? ' \u2705' : ms < os ? ' \u274C' : ' \u2796';
      return '<div class="fb-fx' + (lv ? ' live' : '') + '" style="grid-template-columns:minmax(0,1fr) auto"><span><b>' + (home ? badge('LIV', 18) + 'LIV v ' + opp + badge(X.teams[f.team_a], 18) : badge(X.teams[f.team_h], 18) + opp + ' v LIV' + badge('LIV', 18)) + '</b>' + (sc ? ' <b class="s">' + sc + '</b>' : '') + res + (lv ? ' \u25CF ' + (f.minutes || '') + '\u2019' : '') + '</span><span class="st">' + esc(when) + '</span></div>';
    };
    var main = '<div class="fb-cap"><span>Liverpool, Premier League</span><span></span></div>' + asOf() + past.map(row).join('') + (next.length ? '<div class="fb-fxd">Coming up</div>' + next.map(row).join('') : '<div class="fb-note">No more fixtures in the FPL feed.</div>');
    return ltWrap(X, main);
  }
  function ltWrap(X, main) {
    var isDone = function (f) { return f.finished || f.finished_provisional; };
    // league table from this season's finished results
    var T = {}; Object.keys(X.teams).forEach(function (k) { T[k] = { n: X.teams[k], p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0 }; });
    X.fx.forEach(function (f) {
      if (!isDone(f) || f.team_h_score == null || f.team_a_score == null) return;
      var h = T[f.team_h], a = T[f.team_a]; if (!h || !a) return;
      h.p++; a.p++; h.gf += f.team_h_score; h.ga += f.team_a_score; a.gf += f.team_a_score; a.ga += f.team_h_score;
      if (f.team_h_score > f.team_a_score) { h.w++; a.l++; h.pts += 3; } else if (f.team_h_score < f.team_a_score) { a.w++; h.l++; a.pts += 3; } else { h.d++; a.d++; h.pts++; a.pts++; }
    });
    var tab = Object.keys(T).map(function (k) { return T[k]; }).sort(function (a, b) { return b.pts - a.pts || (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf || a.n.localeCompare(b.n); });
    var t = '<table class="fb-lt"><tr><th>#</th><th>Team</th><th>P</th><th>W</th><th>D</th><th>L</th><th>GD</th><th>Pts</th></tr>';
    tab.forEach(function (r, i) { var gd = r.gf - r.ga; t += '<tr' + (r.n === 'LIV' ? ' class="me"' : '') + '><td>' + (i + 1) + '</td><td>' + badge(r.n, 16) + esc(r.n) + '</td><td>' + r.p + '</td><td>' + r.w + '</td><td>' + r.d + '</td><td>' + r.l + '</td><td>' + (gd > 0 ? '+' : '') + gd + '</td><td>' + r.pts + '</td></tr>'; });
    t += '</table><div class="fb-legend">Worked out from this season\u2019s finished results in the FPL feed; it can differ from the real table after a postponement or a points deduction. Premier League only (cups are in the FPL app).</div>';
    return '<div class="fb-body fb-two"><div class="fb-main">' + main + '</div><div class="fb-main"><p class="fb-cap" style="margin:0 0 6px"><span>Premier League table</span></p>' + t + '</div></div>';
  }

  /* ---------- draw ---------- */
  function body() {
    try { return S.tab === 'fx' ? tabFx() : S.tab === 'lfc' ? tabLfc() : S.tab === 'lt' ? tabLt() : tabFpl(); }
    catch (e) { return '<div class="fb-body"><div class="fb-note">This view could not be drawn (' + esc(String(e && e.message || e).slice(0, 80)) + ').</div></div>'; }
  }
  function render(force) {
    var el = S.el || (S.el = document.getElementById('fbBox')); if (!el) return;
    css();
    var tabs = '<div class="fb-tabs" role="tablist">' + TABS.map(function (t) { return '<button type="button" role="tab" data-t="' + t[0] + '" class="' + (t[0] === 'lfc' || t[0] === 'lt' ? 'lfc ' : '') + (t[0] === S.tab ? 'on' : '') + '" aria-selected="' + (t[0] === S.tab) + '">' + (t[0] === 'lfc' || t[0] === 'lt' ? badge('LIV', 15) : '') + esc(t[1]) + '</button>'; }).join('') + '</div>';
    var h = tabs + body();
    if (!force && h === S.html) return;
    var keep = el.querySelector('.fb-tabs'), sx = keep ? keep.scrollLeft : 0;
    S.html = h; el.innerHTML = h; el.hidden = false; wire(el);
    var kt = el.querySelector('.fb-tabs'); if (kt) kt.scrollLeft = sx;
    el.querySelectorAll('.fb-tabs button').forEach(function (b) { b.addEventListener('click', function () { S.tab = b.getAttribute('data-t'); try { localStorage.setItem('pal_fb_tab', S.tab); } catch (e) {} render(true); load(false); }); });
  }
  function wire(el) {   // v1.01: tapping the box (not the tabs) opens the FPL app
    if (el._fbWired) return; el._fbWired = true;
    el.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('.fb-tabs')) return;
      var mid = e.target.closest && e.target.closest('[data-mid]');   // v1.09: a match or a timeline dot opens that match in the app
      if (mid) { try { if (typeof pxOpen === 'function') pxOpen('fantasy', { view: 'liverpool', id: 'matches', match: mid.getAttribute('data-mid') }); } catch (x) {} return; }
      try { if (typeof pxOpen === 'function') pxOpen('fantasy', { view: S.tab === 'lfc' || S.tab === 'lt' ? 'liverpool' : 'squad', id: S.tab === 'lt' ? 'matches' : (S.tab === 'lfc' ? 'overview' : undefined) }); } catch (x) {}
    });
  }
  function liveNow() { var X = ffx(); return !!(X && X.fx && X.fx.some(function (f) { return f.started && !(f.finished || f.finished_provisional); })); }
  function subsRead() { try { if (window.PalMatchSubs && S.tab === 'fpl') window.PalMatchSubs.refresh(); } catch (e) {} }
  try { if (window.PalMatchSubs) window.PalMatchSubs.onChange(function () { if (S.tab === 'fpl') render(true); }); } catch (e) {}
  function lineup() { subsRead(); try { if (window.PalLfcLineup && (S.tab === 'lfc')) window.PalLfcLineup.refresh(false); } catch (e) {} try { if (window.PalLfcCards && (S.tab === 'lfc')) window.PalLfcCards.refresh(false); } catch (e) {} }
  try { if (window.PalLfcLineup) window.PalLfcLineup.onChange(function () { if (S.tab === 'lfc') render(true); }); } catch (e) {}
  try { if (window.PalLfcCards) window.PalLfcCards.onChange(function () { if (S.tab === 'lfc') render(true); }); } catch (e) {}
  function load(force) {
    lineup();
    var X = ffx(); if (!X || typeof ffxLoad !== 'function' || document.hidden) return;
    var age = Date.now() - (X.at || 0), need = !X.fx || force || age > (liveNow() ? 55000 : 15 * 60000);
    if (!need) return;
    var p = ffxLoad(true); if (p && p.then) p.then(function () { render(false); }, function () { render(false); });
  }
  function start() {
    if (S.timer) return;
    S.timer = setInterval(function () { if (document.hidden) return; var el = S.el || document.getElementById('fbBox'); if (!el || el.offsetParent === null) return; load(false); render(false); }, 60000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { load(false); render(false); } });
  }
  window.PalFootball = { render: function () { try { start(); render(false); load(false); } catch (e) {} }, version: '1.16' };
})();
