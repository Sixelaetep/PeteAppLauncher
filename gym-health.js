/* gym-health.js 1.04 (HEALTH-5, 2 Jan 2027: This week card, bed and wake regularity chart, day-of-week pattern). 1.03 (HEALTH-4, 2 Jan 2027: the Shortcut name is a setting, default Send_Daily_Health_Data; Send now opens like Gym's weight link and Trains' app link, target=_blank). 1.01 (HEALTH-3, 2 Jan 2027: stacked sleep-stage bars with tap detail, gym-day dots, Today block, #health link). 1.00 (HEALTH-2, 2 Jan 2027): the Health section of the Gym app. Private to one person: it reads `health_daily` with the signed-in user's own login, and the table's
 * row security returns nothing for anyone else, so the Health tab stays hidden for everyone but its owner. Nothing is written from here; the Shortcut writes through pal-health-ingest.
 * Display only: patterns and plain numbers, no scores, no causes. Gym passes in two readers (manual weights, gym session dates) so nothing is logged twice.
 * A copy of the last read is kept in the device store (rebuildable) so the tab opens offline. Targets (steps, hours asleep) live in this browser only. */
(function () {
  'use strict';
  var CACHE = 'gym_health_cache_v1', TGT = 'gym_health_targets_v1';
  var host = null, rows = [], hooks = {}, range = 14, loaded = false, shownTab = false, err = '', sel = null;
  var targets = { steps: 8000, sleepH: 7, shortcut: 'Send_Daily_Health_Data' };
  try { var t = JSON.parse(localStorage.getItem(TGT) || 'null'); if (t) { targets.steps = +t.steps || 8000; targets.sleepH = +t.sleepH || 7; if (t.shortcut) targets.shortcut = String(t.shortcut); } } catch (e) {}
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var store = function () { return window.PalStore || { getItem: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, setItem: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} } }; };
  var hm = function (min) { min = Math.round(min); return Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0'); };
  var avg = function (a) { return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : null; };
  var sd = function (a) { if (a.length < 3) return null; var m = avg(a); return Math.sqrt(avg(a.map(function (x) { return (x - m) * (x - m); }))); };
  var dayMs = function (d) { return Date.parse(d + 'T12:00:00Z'); };
  var prevDay = function (d) { return new Date(dayMs(d) - 864e5).toISOString().slice(0, 10); };
  var short = function (d) { var x = new Date(dayMs(d)); return x.getUTCDate() + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][x.getUTCMonth()]; };
  var minAfter18 = function (m) { return (m - 18 * 60 + 1440) % 1440; };   // bed time as minutes after 18:00, so 23:30 and 00:30 sit close together
  var clock = function (m) { m = ((Math.round(m) % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };

  function css() {
    if ($('ghCss')) return;
    var s = document.createElement('style'); s.id = 'ghCss';
    s.textContent = '.gh-tabs{display:flex;gap:6px;margin:0 0 10px;flex-wrap:wrap}.gh-tabs button{border:1px solid var(--border);background:var(--surface);color:var(--ink2);border-radius:999px;padding:5px 12px;font:inherit;font-size:12px;font-weight:700;cursor:pointer}.gh-tabs button.on{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}' +
      '.gh-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px}@media(min-width:1100px){.gh-grid{grid-template-columns:repeat(4,1fr)}}.gh-grid .card{margin:0}' +
      '.gh-h{font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--ink3);margin-bottom:4px}.gh-big{font-size:24px;font-weight:800;color:var(--ink);line-height:1.15}.gh-sub{font-size:12px;color:var(--ink3);margin-top:2px}' +
      '.gh-ins{font-size:13px;color:var(--ink2);margin:7px 0;padding-left:10px;border-left:2px solid var(--accent);line-height:1.45}.gh-note{font-size:12px;color:var(--ink3);margin-top:8px;line-height:1.45}' +
      '.gh-row{display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-top:1px solid var(--sep);font-size:12.5px;color:var(--ink2)}.gh-row b{color:var(--ink)}.gh-set{display:flex;gap:12px;flex-wrap:wrap;align-items:center;font-size:12.5px;color:var(--ink2)}.gh-set input{width:76px;padding:6px 8px;border:1px solid var(--border);border-radius:8px;background:var(--surface2);color:var(--ink);font:inherit}' +
      '.gh-btn{display:inline-block;border:1px solid var(--border);background:var(--surface);color:var(--ink2);border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700;text-decoration:none}';
    document.head.appendChild(s);
  }

  function spark(vals, color) {
    var v = vals.filter(function (x) { return x != null; });
    if (v.length < 2) return '';
    var mn = Math.min.apply(null, v), mx = Math.max.apply(null, v), w = 120, h = 30, n = vals.length, pts = [];
    vals.forEach(function (x, i) { if (x == null) return; pts.push((i / Math.max(1, n - 1) * w).toFixed(1) + ',' + (h - 3 - (x - mn) / ((mx - mn) || 1) * (h - 6)).toFixed(1)); });
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:30px;display:block" aria-hidden="true"><polyline fill="none" stroke="' + color + '" stroke-width="1.8" points="' + pts.join(' ') + '"/></svg>';
  }
  function bars(days, valFn, flagFn, maxV, targetV, unitLabel) {
    var W = 520, H = 84, bw = W / days.length, s = '<svg viewBox="0 0 ' + W + ' ' + (H + 16) + '" style="width:100%;display:block" role="img" aria-label="' + esc(unitLabel) + ' by day">';
    if (targetV) s += '<line x1="0" x2="' + W + '" y1="' + (H - targetV / maxV * H) + '" y2="' + (H - targetV / maxV * H) + '" stroke="var(--ink4)" stroke-dasharray="3 3"/>';
    days.forEach(function (d, i) {
      var v = valFn(d); if (v == null) return;
      var bh = Math.max(2, Math.min(1, v / maxV) * H);
      s += '<rect x="' + (i * bw + 1.5) + '" y="' + (H - bh) + '" width="' + Math.max(2, bw - 3) + '" height="' + bh + '" rx="2" fill="' + (flagFn && flagFn(d) ? 'var(--accent)' : 'var(--ink3)') + '" opacity="' + (flagFn && flagFn(d) ? 1 : .7) + '"/>';
    });
    var step = days.length > 30 ? 10 : days.length > 14 ? 5 : 2;
    days.forEach(function (d, i) { if (i % step === 0) s += '<text x="' + (i * bw + bw / 2) + '" y="' + (H + 12) + '" fill="var(--ink4)" font-size="9" text-anchor="middle">' + short(d.day) + '</text>'; });
    return s + '</svg>';
  }

  var COL = { deep: '#5B7CFA', core: '#8DA4F7', rem: '#B58CF5', awake: 'var(--ink4)' };
  function sleepBars(days, gd) {
    var W = 520, H = 96, n = days.length, bw = W / n, mx = 540;
    days.forEach(function (d) { if (d.sleep) mx = Math.max(mx, d.sleep.asleepMin + d.sleep.awakeMin); });
    var y = function (m) { return H - m / mx * H; };
    var s = '<svg viewBox="0 0 ' + W + ' ' + (H + 28) + '" style="width:100%;display:block" role="img" aria-label="Sleep stages by night">';
    s += '<line x1="0" x2="' + W + '" y1="' + y(targets.sleepH * 60) + '" y2="' + y(targets.sleepH * 60) + '" stroke="var(--ink4)" stroke-dasharray="3 3"/>';
    days.forEach(function (d, i) {
      var x = i * bw + Math.min(2, bw * .15), w = Math.max(2, bw - 2 * Math.min(2, bw * .15)), base = H;
      if (d.sleep) {
        var u = d.sleep;
        [['deep', u.deepMin], ['core', u.coreMin], ['rem', u.remMin], ['awake', u.awakeMin]].forEach(function (p) {
          var hh = (p[1] || 0) / mx * H; if (hh <= 0) return; base -= hh;
          s += '<rect x="' + x + '" y="' + base + '" width="' + w + '" height="' + hh + '" fill="' + COL[p[0]] + '" opacity="' + (p[0] === 'awake' ? .45 : 1) + '"' + (sel === d.day ? ' stroke="var(--ink)" stroke-width="1"' : '') + '/>';
        });
        s += '<rect x="' + (i * bw) + '" y="0" width="' + bw + '" height="' + H + '" fill="transparent" style="cursor:pointer" onclick="GymHealth.pick(\'' + d.day + '\')"/>';
      }
      if (gd[prevDay(d.day)]) s += '<circle cx="' + (i * bw + bw / 2) + '" cy="' + (H + 22) + '" r="2.6" fill="var(--accent)"/>';
      var step = n > 30 ? 10 : n > 14 ? 5 : 2;
      if (i % step === 0) s += '<text x="' + (i * bw + bw / 2) + '" y="' + (H + 12) + '" fill="var(--ink4)" font-size="9" text-anchor="middle">' + short(d.day) + '</text>';
    });
    return s + '</svg>';
  }
  function legend() {
    var k = function (c, t, o) { return '<span style="display:inline-flex;align-items:center;gap:4px;margin-right:10px"><i style="width:10px;height:10px;border-radius:2px;background:' + c + ';opacity:' + (o || 1) + ';display:inline-block"></i>' + t + '</span>'; };
    return '<div class="gh-note">' + k(COL.deep, 'Deep') + k(COL.core, 'Core') + k(COL.rem, 'REM') + k(COL.awake, 'Awake', .45) + '<span style="display:inline-flex;align-items:center;gap:4px"><i style="width:7px;height:7px;border-radius:50%;background:var(--accent);display:inline-block"></i>after a gym day</span></div>';
  }
  function detail(all) {
    var d = all.filter(function (x) { return x.day === sel && x.sleep; })[0];
    if (!d) return '<div class="gh-note">Tap a bar to see that night.</div>';
    var u = d.sleep;
    return '<div class="gh-ins"><b>' + short(d.day) + '</b>: bed ' + u.bed + ', up ' + u.wake + '. ' + hm(u.asleepMin) + ' asleep: Deep ' + u.deepMin + ' min, Core ' + u.coreMin + ' min, REM ' + u.remMin + ' min. Awake ' + u.awakeMin + ' min over ' + u.awakenings + ' waking spells.</div>';
  }
  var DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var wakeMin = function (d) { var p = d.sleep.wake.split(':'); return +p[0] * 60 + +p[1]; };
  var bedClock = function (a) { return clock(a + 18 * 60); };   // average of minutes-after-18:00 back to a clock time
  var ord = function (a) { return a.slice().sort(function (x, y) { return x - y; }); };
  var med = function (a) { a = ord(a); return a.length ? (a[Math.floor((a.length - 1) / 2)] + a[Math.ceil((a.length - 1) / 2)]) / 2 : null; };

  function weekly(all) {
    var n = all.filter(function (d) { return d.sleep; }), a = n.slice(-7), b = n.slice(-14, -7);
    if (a.length < 4 || b.length < 4) return '';
    var ma = avg(a.map(function (d) { return d.sleep.asleepMin; })), mb = avg(b.map(function (d) { return d.sleep.asleepMin; })), dm = Math.round(ma - mb);
    var ba = avg(a.map(function (d) { return minAfter18(d.sleep.bedStartMin); })), bb = avg(b.map(function (d) { return minAfter18(d.sleep.bedStartMin); })), db = Math.round(ba - bb);
    var sa = avg(all.slice(-7).map(function (d) { return d.steps; }).filter(function (x) { return x != null; })), sb = avg(all.slice(-14, -7).map(function (d) { return d.steps; }).filter(function (x) { return x != null; }));
    var L = ['Over the last 7 nights you averaged ' + hm(ma) + ' asleep' + (Math.abs(dm) >= 5 ? ', about ' + Math.abs(dm) + ' minutes ' + (dm > 0 ? 'more' : 'less') + ' than the week before.' : ', much the same as the week before.')];
    L.push('Your average bed time was ' + bedClock(ba) + (Math.abs(db) >= 10 ? ', ' + Math.abs(db) + ' minutes ' + (db > 0 ? 'later' : 'earlier') + ' than the week before.' : ', about the same as the week before.'));
    if (sa != null && sb != null) L.push('Steps averaged ' + Math.round(sa).toLocaleString('en-GB') + ' a day' + (Math.abs(sa - sb) >= 300 ? ', ' + (sa > sb ? 'up' : 'down') + ' about ' + Math.round(Math.abs(sa - sb) / 100) * 100 + ' on the week before.' : ', about the same as the week before.'));
    return '<div class="card"><div class="gh-h">This week</div>' + L.map(function (x) { return '<div class="gh-ins">' + esc(x) + '</div>'; }).join('') + '<div class="gh-note">Week against week, from your own numbers. Some weeks are simply different.</div></div>';
  }
  function regularity(all) {
    var n = all.filter(function (d) { return d.sleep; }).slice(-30);
    if (n.length < 7) return '';
    var W = 520, rh = 6, H = n.length * rh + 16, a0 = 3 * 60, a1 = 16 * 60;   // 21:00 to 10:00 as minutes after 18:00 (3 h .. 16 h)
    var X = function (m) { return (m - a0) / (a1 - a0) * (W - 6) + 3; };
    var beds = n.map(function (d) { return minAfter18(d.sleep.bedStartMin); }), wakes = n.map(function (d) { return wakeMin(d) + 6 * 60; }), mb = med(beds), mw = med(wakes);
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;display:block" role="img" aria-label="Bed and wake times by night">';
    [21, 23, 1, 3, 5, 7, 9].forEach(function (hh) { var m = ((hh * 60 - 18 * 60) + 1440) % 1440; svg += '<line x1="' + X(m) + '" x2="' + X(m) + '" y1="0" y2="' + (H - 14) + '" stroke="var(--sep)"/><text x="' + X(m) + '" y="' + (H - 2) + '" fill="var(--ink4)" font-size="9" text-anchor="middle">' + String(hh).padStart(2, '0') + ':00</text>'; });
    svg += '<rect x="' + X(mb - 30) + '" y="0" width="' + (X(mb + 30) - X(mb - 30)) + '" height="' + (H - 14) + '" fill="var(--accent)" opacity=".10"/><rect x="' + X(mw - 30) + '" y="0" width="' + (X(mw + 30) - X(mw - 30)) + '" height="' + (H - 14) + '" fill="var(--accent)" opacity=".10"/>';
    n.forEach(function (d, i) { svg += '<rect x="' + X(beds[i]) + '" y="' + (i * rh + 1) + '" width="' + Math.max(2, X(wakes[i]) - X(beds[i])) + '" height="' + (rh - 2) + '" rx="2" fill="var(--ink3)" opacity=".85"/>'; });
    svg += '</svg>';
    var sb = sd(beds), sw = sd(wakes);
    return '<div class="card"><div class="gh-h">Bed and wake times · last ' + n.length + ' nights</div>' + svg + '<div class="gh-note">Each bar runs from going to bed to getting up, oldest at the top. The pale bands are your usual bed time (' + clock(mb + 18 * 60) + (sb != null ? ', varies about ' + Math.round(sb) + ' min' : '') + ') and usual wake time (' + clock(mw - 6 * 60) + (sw != null ? ', varies about ' + Math.round(sw) + ' min' : '') + '). Straighter edges mean a steadier routine.</div></div>';
  }
  function byWeekday(all) {
    var n = all.filter(function (d) { return d.sleep; }).slice(-60), g = {};
    n.forEach(function (d) { var k = (new Date(dayMs(d.day)).getUTCDay() + 6) % 7; (g[k] = g[k] || []).push(d); });   // the night's weekday = the evening you went to bed
    var ks = Object.keys(g).filter(function (k) { return g[k].length >= 3; });
    if (ks.length < 5) return '';
    var rows = [1, 2, 3, 4, 5, 6, 0].map(function (k) {
      var a = g[k]; if (!a || a.length < 3) return '';
      var m = avg(a.map(function (d) { return d.sleep.asleepMin; })), bd = avg(a.map(function (d) { return minAfter18(d.sleep.bedStartMin); }));
      return '<div class="gh-row" style="align-items:center"><span style="width:84px">' + DOW[k] + ' night</span><span style="flex:1;height:8px;background:var(--surface2);border-radius:4px;overflow:hidden"><i style="display:block;height:8px;width:' + Math.min(100, m / 540 * 100) + '%;background:var(--ink3)"></i></span><span style="width:150px;text-align:right"><b>' + hm(m) + '</b> · bed ' + bedClock(bd) + '</span></div>';
    }).join('');
    return '<div class="card"><div class="gh-h">By night of the week · up to 60 nights</div>' + rows + '<div class="gh-note">Each row is the evening you went to bed, so "Friday night" ends on Saturday morning. Averages over at least three nights each.</div></div>';
  }
  function mergedDays() {
    var manual = {}; try { (hooks.weights && hooks.weights() || []).forEach(function (w) { if (w.date && w.weightKg) manual[w.date] = +w.weightKg; }); } catch (e) {}
    return rows.map(function (r) {
      var d = r.data || {}, wt = manual[r.day] != null ? manual[r.day] : (d.weightKg != null ? d.weightKg : null);
      return { day: r.day, at: d.at || null, sleep: d.sleep || null, steps: d.steps != null ? d.steps : null, weight: wt, hr: d.hrAvg != null ? d.hrAvg : null };
    }).sort(function (a, b) { return a.day < b.day ? -1 : 1; });
  }

  function patterns(all) {
    var nights = all.filter(function (d) { return d.sleep; }).slice(-Math.max(range, 14));
    var out = [];
    if (nights.length < 5) return ['Patterns appear once there are five or more nights of sleep to look at (' + nights.length + ' so far).'];
    var hrs = nights.map(function (d) { return d.sleep.asleepMin; }), a = avg(hrs);
    out.push('Over the last ' + nights.length + ' nights you averaged ' + hm(a) + ' asleep, ranging from ' + hm(Math.min.apply(null, hrs)) + ' to ' + hm(Math.max.apply(null, hrs)) + '.');
    var bs = sd(nights.map(function (d) { return minAfter18(d.sleep.bedStartMin); })), ws = sd(nights.map(function (d) { var p = d.sleep.wake.split(':'); return +p[0] * 60 + +p[1]; }));
    if (bs != null) out.push('Your bed time tends to vary by about ' + Math.round(bs) + ' minutes' + (ws != null && ws >= 5 ? ' and your wake time by about ' + Math.round(ws) + ' minutes' : '') + (bs > 60 ? '. A steadier bed time is one thing some people find helps.' : '.'));
    var wk = [], we = [];
    nights.forEach(function (d) { var dow = new Date(dayMs(d.day)).getUTCDay(), bedDay = (dow + 6) % 7; (bedDay === 5 || bedDay === 6 ? we : wk).push(minAfter18(d.sleep.bedStartMin)); });
    if (wk.length >= 3 && we.length >= 2) { var df = avg(we) - avg(wk); if (Math.abs(df) >= 30) out.push('Weekend bed times were about ' + Math.round(Math.abs(df)) + ' minutes ' + (df > 0 ? 'later' : 'earlier') + ' than weeknights.'); }
    var gd = {}; try { (hooks.sessionDates && hooks.sessionDates() || []).forEach(function (d) { gd[d] = 1; }); } catch (e) {}
    var after = [], rest = [];
    nights.forEach(function (d) { (gd[prevDay(d.day)] ? after : rest).push(d.sleep.asleepMin); });
    if (after.length >= 3 && rest.length >= 3) {
      var dd = avg(after) - avg(rest);
      out.push(Math.abs(dd) >= 15 ? 'Nights after a gym day were about ' + Math.round(Math.abs(dd)) + ' minutes ' + (dd > 0 ? 'longer' : 'shorter') + ' on average (' + after.length + ' nights against ' + rest.length + '). That is a pattern in your numbers, not a reason.' : 'Nights after a gym day and after a rest day were about the same length (' + after.length + ' against ' + rest.length + ' nights).');
    }
    var wk2 = nights.map(function (d) { return d.sleep.awakenings; }); out.push('Waking spells recorded by your watch averaged ' + (Math.round(avg(wk2) * 10) / 10) + ' a night.');
    return out;
  }

  function render() {
    if (!host) return;
    css();
    if (!rows.length) { host.innerHTML = '<div class="card"><div class="gh-h">Health</div><div class="gh-sub">' + (loaded ? 'No health data yet.' : 'Loading…') + (err ? ' ' + esc(err) : '') + '</div></div>'; return; }
    var all = mergedDays(), shown = all.slice(-range), last = null;
    for (var i = all.length - 1; i >= 0; i--) if (all[i].sleep) { last = all[i]; break; }
    var sl = all.filter(function (d) { return d.sleep; }).slice(-14).map(function (d) { return d.sleep.asleepMin; });
    var st7 = all.slice(-7).map(function (d) { return d.steps; }).filter(function (x) { return x != null; });
    var wts = all.filter(function (d) { return d.weight != null; });
    var hr7 = all.slice(-14).map(function (d) { return d.hr; });
    var gd = {}; try { (hooks.sessionDates && hooks.sessionDates() || []).forEach(function (d) { gd[d] = 1; }); } catch (e) {}
    var today = all[all.length - 1];
    var h = '<div class="gh-tabs">' + [14, 30, 60].map(function (n) { return '<button class="' + (range === n ? 'on' : '') + '" onclick="GymHealth.setRange(' + n + ')">' + n + ' days</button>'; }).join('') + '<a class="gh-btn" target="_blank" rel="noopener" href="shortcuts://run-shortcut?name=' + encodeURIComponent(targets.shortcut) + '">Send now</a></div>';
    var ago = today && today.at ? today.at : null;
    h += '<div class="card"><div class="gh-h">Today</div><div class="gh-big">' + (today && today.steps != null ? today.steps.toLocaleString('en-GB') + ' steps' : 'No steps yet') + '</div><div class="gh-sub">' + (today && today.steps != null ? Math.round(today.steps / targets.steps * 100) + '% of your ' + targets.steps.toLocaleString('en-GB') + ' target' : '') + (last ? '<br>Last night ' + hm(last.sleep.asleepMin) + ' asleep' : '') + '<br>' + (ago ? 'Data last sent ' + new Date(ago).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : 'Use Send now to refresh') + '</div></div>';
    h += weekly(all);
    h += '<div class="gh-grid">';
    h += '<div class="card"><div class="gh-h">Sleep · last night</div><div class="gh-big">' + (last ? hm(last.sleep.asleepMin) : '—') + '</div>' + spark(all.filter(function (d) { return d.sleep; }).slice(-14).map(function (d) { return d.sleep.asleepMin; }), 'var(--accent)') + '<div class="gh-sub">' + (last ? (last.day === today.day ? 'Last night' : short(last.day)) + ' · bed ' + last.sleep.bed + ' · up ' + last.sleep.wake : 'No sleep recorded yet') + (sl.length ? '<br>14-night average ' + hm(avg(sl)) : '') + '</div></div>';
    h += '<div class="card"><div class="gh-h">Steps' + (today && today.steps != null ? ' · ' + (today.day === new Date().toISOString().slice(0, 10) ? 'today' : short(today.day)) : '') + '</div><div class="gh-big">' + (today && today.steps != null ? today.steps.toLocaleString('en-GB') : '—') + '</div>' + spark(all.slice(-14).map(function (d) { return d.steps; }), 'var(--ink2)') + '<div class="gh-sub">' + (st7.length ? '7-day average ' + Math.round(avg(st7)).toLocaleString('en-GB') : '') + '</div></div>';
    h += '<div class="card"><div class="gh-h">Weight</div><div class="gh-big">' + (wts.length ? wts[wts.length - 1].weight + ' kg' : '—') + '</div>' + spark(wts.slice(-14).map(function (d) { return d.weight; }), 'var(--ink2)') + '<div class="gh-sub">' + (wts.length ? short(wts[wts.length - 1].day) + ' · your own Gym entries win' : 'No weight in Health yet') + '</div></div>';
    h += '<div class="card"><div class="gh-h">Average heart rate</div><div class="gh-big">' + (hr7.filter(Boolean).length ? Math.round(avg(hr7.filter(Boolean))) + ' bpm' : '—') + '</div>' + spark(hr7, 'var(--ink2)') + '<div class="gh-sub">Average over each day, 14 days</div></div>';
    h += '</div>';
    h += '<div class="card"><div class="gh-h">Sleep by night · ' + range + ' nights</div>' + sleepBars(shown, gd) + legend() + detail(all) + '<div class="gh-note">Stage times are estimated by your watch. The dashed line is your ' + targets.sleepH + ' h target for time asleep (Deep, Core and REM). A guide, not a pass mark.</div></div>';
    h += regularity(all) + byWeekday(all);
    h += '<div class="card"><div class="gh-h">What the numbers show</div>' + patterns(all).map(function (p) { return '<div class="gh-ins">' + esc(p) + '</div>'; }).join('') + '<div class="gh-note">These are patterns in your own data, not a diagnosis, and one thing lining up with another does not mean it caused it. If poor sleep keeps going, your GP can help.</div></div>';
    h += '<div class="card"><div class="gh-h">Steps · ' + range + ' days</div>' + bars(shown, function (d) { return d.steps; }, function (d) { return d.steps >= targets.steps; }, Math.max(targets.steps * 1.6, 12000), targets.steps, 'Steps') + '<div class="gh-note">Bright bars reached your ' + targets.steps.toLocaleString('en-GB') + ' target.</div></div>';
    h += '<div class="card"><div class="gh-h">Nights</div>' + all.filter(function (d) { return d.sleep; }).slice(-range).reverse().slice(0, 30).map(function (d) { var s = d.sleep; return '<div class="gh-row" style="display:block"><div style="display:flex;justify-content:space-between;gap:8px"><span>' + short(d.day) + ' · ' + s.bed + ' to ' + s.wake + '</span><b>' + hm(s.asleepMin) + ' asleep</b></div><div style="font-size:11.5px;color:var(--ink3);margin-top:2px">Deep ' + s.deepMin + ' · Core ' + s.coreMin + ' · REM ' + s.remMin + ' · Awake ' + s.awakeMin + ' min</div></div>'; }).join('') + '</div>';
    h += '<div class="card"><div class="gh-h">Targets</div><div class="gh-set"><label>Steps a day <input id="ghTs" type="number" min="1000" step="500" value="' + targets.steps + '" onchange="GymHealth.setTargets()"></label><label>Hours asleep <input id="ghTh" type="number" min="4" max="12" step="0.25" value="' + targets.sleepH + '" onchange="GymHealth.setTargets()"></label><label>Shortcut name <input id="ghTn" type="text" style="width:190px" value="' + esc(targets.shortcut) + '" onchange="GymHealth.setTargets()"></label></div><div class="gh-note">Kept on this device only.</div></div>';
    host.innerHTML = h;
  }

  function showTab() {
    if (shownTab) return; shownTab = true;
    var b = $('tab-health'); if (b) b.style.display = '';
    try { if (location.hash === '#health' && window.switchTab) switchTab('health'); } catch (e) {}   // the reminder opens Gym on this tab
  }
  function load() {
    if (!(window.PalSync && PalSync.hasSession && PalSync.hasSession())) return Promise.resolve();
    return PalSync.sbFetch('/health_daily?select=day,data&order=day.desc&limit=400', 'GET').then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (j) {
      loaded = true; err = '';
      if (j.length) { rows = j; try { store().setItem(CACHE, JSON.stringify(j)); } catch (e) {} showTab(); }
      render();
    }).catch(function (e) { err = 'Could not refresh (' + (e && e.message || 'offline') + ').'; loaded = true; render(); });
  }
  // The launcher opens Gym on a section with pxOpen('gym', { view: 'health' }), which posts { type: 'PAL_OPEN', view: 'health' } to this page (an alert tap uses the same route).
  window.addEventListener('message', function (e) {
    if (e.origin === location.origin && e.data && e.data.type === 'PAL_OPEN' && e.data.view === 'health') { try { if (window.switchTab && $('tab-health')) switchTab('health'); } catch (x) {} }
  });
  window.GymHealth = {
    VERSION: '1.04',
    init: function (h) {
      hooks = h || {}; host = $('ghHost');
      try { var c = JSON.parse(store().getItem(CACHE) || 'null'); if (c && c.length) { rows = c; showTab(); } } catch (e) {}
      render();
    },
    refresh: load,
    onShow: function () { render(); load(); },
    setRange: function (n) { range = n; render(); },
    pick: function (d) { sel = sel === d ? null : d; render(); },
    setTargets: function () {
      var a = +($('ghTs') || {}).value, b = +($('ghTh') || {}).value;
      if (a >= 1000) targets.steps = Math.round(a); if (b >= 4 && b <= 12) targets.sleepH = b;
      var nm = (($('ghTn') || {}).value || '').trim(); if (nm) targets.shortcut = nm;
      try { localStorage.setItem(TGT, JSON.stringify(targets)); } catch (e) {}
      render();
    }
  };
})();
