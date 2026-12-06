/* pal-habits.js v1.0.0 (HAB-001, launcher v12.49)
 * Insights for the Habits panel on the P Apps Home (Pete only). Loaded on demand by the launcher the first time Insights is opened,
 * so the launcher itself only carries the tick list.
 * Reads habits in the launcher's own shape (never writes them directly): { id, name, archived, created, days: { 'YYYY-MM': bitmask, ... } }
 * where bit (day - 1) of a month's number is set when the habit was done that day. Ticks are changed only through host.setDay().
 * Host (from the launcher): { overlay, body, habits(), setDay(id, iso, on), today(), onChange(), toast(msg), close(), version }
 * Shows: current and longest streak, 30 day rate, a 12 week calendar (tap a day to fix it), best weekday, this week against last week.
 * "All" counts a day only when every habit that had started was done.
 */
(function () {
  'use strict';
  if (window.PalHabits) return;
  var VERSION = '1.0.0';

  /* ---- pure calculations (no DOM) ---- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fmt(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function addDays(iso, n) { var d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return fmt(d); }
  function dowOf(iso) { return (new Date(iso + 'T12:00:00').getDay() + 6) % 7; }   // Monday = 0
  function uk(iso) { return iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(2, 4); }
  var DN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  function done(h, iso) { var m = (h.days && h.days[iso.slice(0, 7)]) | 0; return ((m >> (parseInt(iso.slice(8, 10), 10) - 1)) & 1) === 1; }
  function firstDone(h) {
    var keys = Object.keys(h.days || {}).filter(function (k) { return h.days[k]; }).sort();
    if (!keys.length) return '';
    var m = h.days[keys[0]] | 0;
    for (var i = 0; i < 31; i++) if ((m >> i) & 1) return keys[0] + '-' + pad(i + 1);
    return '';
  }
  // A habit counts from the day it was created, or from its first tick if that is earlier (days back-filled before creation).
  function startOf(h) { var f = firstDone(h), c = /^\d{4}-\d{2}-\d{2}$/.test(h.created || '') ? h.created : ''; if (f && (!c || f < c)) return f; return c || f; }
  function prep(list) { return list.map(function (h) { return { h: h, s: startOf(h) }; }); }
  function stateOn(P, iso) {
    var dn = 0, po = 0;
    P.forEach(function (x) { if (x.s && x.s <= iso) { po++; if (done(x.h, iso)) dn++; } });
    return { done: dn, possible: po };
  }
  function isFull(st) { return st.possible > 0 && st.done === st.possible; }
  function streakNow(P, today) {
    var d = today, n = 0;
    if (!isFull(stateOn(P, d))) d = addDays(d, -1);   // today not ticked yet does not break the streak
    while (isFull(stateOn(P, d)) && n < 4000) { n++; d = addDays(d, -1); }
    return n;
  }
  function longest(P, today) {
    var s = ''; P.forEach(function (x) { if (x.s && (!s || x.s < s)) s = x.s; });
    if (!s) return 0;
    var best = 0, run = 0, d = s, g = 0;
    while (d <= today && g++ < 6000) { if (isFull(stateOn(P, d))) { run++; if (run > best) best = run; } else run = 0; d = addDays(d, 1); }
    return best;
  }
  function sumRange(P, from, to) {
    var dn = 0, po = 0, d = from, g = 0;
    while (d <= to && g++ < 400) { var st = stateOn(P, d); dn += st.done; po += st.possible; d = addDays(d, 1); }
    return { done: dn, possible: po };
  }
  function rate(P, today, days) { var r = sumRange(P, addDays(today, 1 - days), today); return r.possible ? Math.round(r.done / r.possible * 100) : null; }
  function weekdays(P, today) {
    var dn = [0, 0, 0, 0, 0, 0, 0], po = [0, 0, 0, 0, 0, 0, 0], d = addDays(today, -83), i;
    for (i = 0; i < 84; i++) { var st = stateOn(P, d), w = dowOf(d); dn[w] += st.done; po[w] += st.possible; d = addDays(d, 1); }
    return dn.map(function (v, k) { return po[k] ? v / po[k] : 0; });
  }
  function weeks(P, today) {
    var mon = addDays(today, -dowOf(today));
    return { thisWeek: sumRange(P, mon, today), lastWeek: sumRange(P, addDays(mon, -7), addDays(mon, -1)) };
  }
  function level(P, iso) {   // 0 none .. 3 all done
    var st = stateOn(P, iso); if (!st.possible || !st.done) return 0;
    return Math.max(1, Math.ceil(st.done / st.possible * 3));
  }

  /* ---- sheet ---- */
  var host = null, sel = 'all';
  function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; }
  function css() {
    if (document.getElementById('hbi-css')) return;
    var s = document.createElement('style'); s.id = 'hbi-css';
    s.textContent =
      '.hbi-h{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}.hbi-h b{font:800 22px var(--fd,var(--f));color:var(--ink)}' +
      '.hbi-chips{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 12px}.hbi-chip{min-height:36px;padding:0 14px;border-radius:18px;border:1px solid var(--border);background:var(--surface2);color:var(--ink);font:600 13px var(--f);cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.hbi-chip[aria-pressed=true]{background:var(--ink);color:var(--bg);border-color:var(--ink)}' +
      '.hbi-m{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:0 0 14px}.hbi-m div{background:var(--surface2);border-radius:14px;padding:10px 6px;text-align:center}' +
      '.hbi-m b{display:block;font:800 22px var(--fd,var(--f));color:var(--ink)}.hbi-m span{font:500 12px var(--f);color:var(--ink3)}' +
      '.hbi-l{font:700 11px var(--f);letter-spacing:.08em;text-transform:uppercase;color:var(--ink3);margin:14px 0 6px}.hbi-n{font:500 12px/1.4 var(--f);color:var(--ink3);margin:6px 0 0}' +
      '.hbi-hm{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:3px}.hbi-c{aspect-ratio:1;border-radius:4px;background:var(--surface2);border:0;padding:0;display:block;position:relative;min-width:0}' +
      '.hbi-c i{position:absolute;inset:0;border-radius:4px;background:var(--ok);display:block}.hbi-c.l1 i{opacity:.35}.hbi-c.l2 i{opacity:.65}.hbi-c.l3 i{opacity:1}.hbi-c.fu{background:transparent;border:1px dashed var(--sep)}' +
      'button.hbi-c{cursor:pointer}button.hbi-c:focus-visible{outline:2px solid var(--accent);outline-offset:1px}.hbi-c.td{outline:1.5px solid var(--ink3);outline-offset:1px}' +
      '.hbi-bars{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;align-items:end;height:64px}.hbi-bars i{display:block;background:var(--border);border-radius:4px 4px 0 0;min-height:3px}.hbi-bars i.top{background:var(--ok)}' +
      '.hbi-bl{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;font:500 11px var(--f);color:var(--ink3);text-align:center;margin-top:4px}' +
      '.hbi-w{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font:600 13px var(--f);color:var(--ink);margin-top:14px;padding-top:12px;border-top:1px solid var(--sep)}.hbi-w span+span{color:var(--ink3)}' +
      '.hbi-v{font:500 11px var(--f);color:var(--ink3);margin-top:14px;text-align:right}';
    document.head.appendChild(s);
  }
  function render() {
    var root = host.body; root.textContent = '';
    var all = host.habits(), active = all.filter(function (h) { return !h.archived; }), today = host.today();
    var head = el('div', 'hbi-h'); head.appendChild(el('b', '', 'Insights'));
    var cl = el('button', 'grat-btn sm', 'Close'); cl.type = 'button'; cl.id = 'hbiClose'; cl.addEventListener('click', function () { host.close(); }); head.appendChild(cl); root.appendChild(head);
    if (!all.length) { root.appendChild(el('div', 'hbi-n', 'Add a habit and tick it for a few days. Streaks and the calendar appear here.')); root.appendChild(el('div', 'hbi-v', 'Habits ' + VERSION)); return; }
    var one = null; all.forEach(function (h) { if (h.id === sel) one = h; });
    if (!one) sel = 'all';
    var chips = el('div', 'hbi-chips');
    function chip(label, id) { var b = el('button', 'hbi-chip', label); b.type = 'button'; b.setAttribute('aria-pressed', sel === id ? 'true' : 'false'); b.addEventListener('click', function () { sel = id; render(); }); chips.appendChild(b); }
    if (active.length > 1) chip('All', 'all'); else if (sel === 'all') sel = (active[0] || all[0]).id;
    all.forEach(function (h) { chip(h.name + (h.archived ? ' (archived)' : ''), h.id); });
    root.appendChild(chips);
    one = null; all.forEach(function (h) { if (h.id === sel) one = h; });
    var list = one ? [one] : active, P = prep(list), r30 = rate(P, today, 30);
    var m = el('div', 'hbi-m');
    [[streakNow(P, today), 'day streak'], [longest(P, today), 'longest'], [r30 == null ? '–' : r30 + '%', 'last 30 days']].forEach(function (x) { var d = el('div'); d.appendChild(el('b', '', String(x[0]))); d.appendChild(el('span', '', x[1])); m.appendChild(d); });
    root.appendChild(m);
    if (!one) root.appendChild(el('div', 'hbi-n', 'All habits: a day counts only when every habit was done.'));
    root.appendChild(el('div', 'hbi-l', 'Last 12 weeks'));
    var hm = el('div', 'hbi-hm'), mon0 = addDays(addDays(today, -dowOf(today)), -77), r, c;
    for (r = 0; r < 7; r++) for (c = 0; c < 12; c++) {
      var iso = addDays(mon0, c * 7 + r), future = iso > today, lv = future ? 0 : level(P, iso), cell;
      if (!future && one) {
        cell = el('button', 'hbi-c'); cell.type = 'button'; cell.setAttribute('data-iso', iso); cell.setAttribute('aria-pressed', done(one, iso) ? 'true' : 'false');
        cell.setAttribute('aria-label', DN[dowOf(iso)] + ' ' + uk(iso) + ': ' + (done(one, iso) ? 'done' : 'not done') + '. Tap to change');
        (function (iso2, was) { cell.addEventListener('click', function () {
          if (host.setDay(one.id, iso2, !was)) { host.toast(one.name + ', ' + uk(iso2) + (was ? ': cleared' : ': done')); host.onChange(); render(); var again = host.body.querySelector('[data-iso="' + iso2 + '"]'); if (again) again.focus(); }
        }); })(iso, done(one, iso));
      } else { cell = el('div', 'hbi-c'); if (!future) cell.setAttribute('title', DN[dowOf(iso)] + ' ' + uk(iso)); }
      if (future) cell.className += ' fu'; else if (iso === today) cell.className += ' td';
      if (lv) { cell.className += ' l' + lv; cell.appendChild(el('i')); }
      hm.appendChild(cell);
    }
    root.appendChild(hm);
    root.appendChild(el('div', 'hbi-n', one ? 'Monday at the top, this week on the right. Tap a day to fix it.' : 'Monday at the top, this week on the right. Pick one habit to fix a day.'));
    root.appendChild(el('div', 'hbi-l', 'Best weekday, last 12 weeks'));
    var wd = weekdays(P, today), mx = Math.max.apply(null, wd), bars = el('div', 'hbi-bars'), lab = el('div', 'hbi-bl');
    wd.forEach(function (v, i) { var b = el('i', mx > 0 && v === mx ? 'top' : ''); b.style.height = Math.max(5, Math.round(v * 100)) + '%'; b.setAttribute('title', DN[i] + ': ' + Math.round(v * 100) + '%'); bars.appendChild(b); lab.appendChild(el('span', '', DN[i].charAt(0))); });
    root.appendChild(bars); root.appendChild(lab);
    var w = weeks(P, today), unit = one ? ' of ' : ' of ', sfx = one ? '' : ' ticks';
    var wk = el('div', 'hbi-w');
    wk.appendChild(el('span', '', 'This week ' + w.thisWeek.done + unit + w.thisWeek.possible + sfx));
    wk.appendChild(el('span', '', 'Last week ' + w.lastWeek.done + unit + w.lastWeek.possible + sfx));
    root.appendChild(wk);
    root.appendChild(el('div', 'hbi-v', 'Habits ' + VERSION));
  }
  function open(h) {
    host = h; if (!host || !host.body) return;
    css(); render(); host.overlay.classList.add('open');
    var b = document.getElementById('hbiClose'); if (b) try { b.focus(); } catch (e) {}
  }
  window.PalHabits = { VERSION: VERSION, open: open, refresh: function () { if (host && host.overlay.classList.contains('open')) render(); },
    _calc: { done: done, startOf: startOf, prep: prep, stateOn: stateOn, streakNow: streakNow, longest: longest, rate: rate, weekdays: weekdays, weeks: weeks, level: level, addDays: addDays } };
  try { if (window.PalShared && PalShared.app && PalShared.app.addPart) PalShared.app.addPart({ id: 'habits', name: 'Habits', version: VERSION }); } catch (e) {}
})();
