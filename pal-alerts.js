/* pal-alerts.js v1.3.0 (ALERTS-5, launcher v12.211: three optional extra health-data reminder times). Earlier: v1.2.0 (ALERTS-4, launcher v12.210: Pete-only Health data reminders, morning and evening). Earlier: v1.1.1 (ALERTS-3, launcher v12.209: Lex can use Alerts; the Mandolin row is shown to Pete only). Earlier: v1.1.0 (ALERTS-2, launcher v12.208: FPL deadlines, House put-backs, Food reminders and the daily list, each with a switch, a time and Send a sample now). Earlier: v1.0.1 (ALERTS-1, launcher v12.206; v1.0.1 ALERTS-1b, launcher v12.207: every switch says On or Off and has clearly different colours; a line under Mandolin says what will happen next and why; Send the Mandolin alert now)
 * Phone alerts screen for the launcher (Pete only for now). Loaded on demand the first time Alerts is opened, and once after sign-in
 * on a device where alerts are already on (to re-create the push subscription if the system dropped it).
 * Talks to: table pal_alerts (records settings, sub_<id>) through PalSync.sbFetch; Edge Function pal-alerts (actions vapid, test).
 * Host (from the launcher): { token(), toast(msg), cfg: { SB_URL, SB_KEY }, isPete, mandolin() -> '' | 'done' | 'missed' | null (today's Mandolin state) }
 * Alert types: Mandolin practice, FPL deadlines (24 h and 2 h before), House put-backs, Food reminders, daily list. Calendar event starts are not built (off by default).
 */
(function () {
  'use strict';
  if (window.PalAlerts) return;
  var VERSION = '1.1.1', FLAG = 'pal_alerts_dev', SEEN = 'pal_alerts_sub_seen';
  var host = null, settings = null, saveT = null;

  function supported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function standalone() { return (window.navigator && window.navigator.standalone === true) || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches); }
  function b64uToBytes(s) { var p = '='.repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')), a = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
  function sha16(str) { return crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)).then(function (d) { return Array.prototype.map.call(new Uint8Array(d), function (x) { return ('0' + x.toString(16)).slice(-2); }).join('').slice(0, 16); }); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function uid() { return window.PalSync && window.PalSync.getUserId && window.PalSync.getUserId(); }

  /* ---- settings (same shape as the server's defaults in supabase/functions/pal-alerts/logic.ts) ---- */
  var DEFAULTS = { tz: 'Europe/London', details: true, mandolin: { on: true, time: '19:00' }, fpl: { on: true, h24: true, h2: true }, house: { on: true, time: '09:00' }, daily: { on: true, time: '07:30' }, food: { on: true, time: '08:00' }, healthAm: { on: true, time: '08:30' }, healthPm: { on: true, time: '20:30' }, healthE1: { on: false, time: '12:30' }, healthE2: { on: false, time: '16:00' }, healthE3: { on: false, time: '22:00' }, cal: { on: false, mins: 15 } };
  function merge(saved) { var s = JSON.parse(JSON.stringify(DEFAULTS)); if (!saved) return s; ['mandolin', 'house', 'daily', 'food', 'healthAm', 'healthPm', 'healthE1', 'healthE2', 'healthE3', 'fpl', 'cal'].forEach(function (k) { if (saved[k] && typeof saved[k] === 'object') Object.keys(saved[k]).forEach(function (f) { s[k][f] = saved[k][f]; }); }); if (typeof saved.details === 'boolean') s.details = saved.details; return s; }
  function rest(path, method, body, extra) { return window.PalSync.sbFetch(path, method, body, extra); }
  function loadSettings() {
    return rest('/pal_alerts?user_id=eq.' + uid() + '&record_key=eq.settings&select=data', 'GET').then(function (r) { return r.ok ? r.json() : []; }).then(function (a) { settings = merge(a[0] && a[0].data); return settings; }).catch(function () { settings = merge(null); return settings; });
  }
  function upsert(key, data) { return rest('/pal_alerts?on_conflict=user_id,record_key', 'POST', { user_id: uid(), record_key: key, data: data }, { Prefer: 'resolution=merge-duplicates,return=minimal' }); }
  function saveSettings() { clearTimeout(saveT); saveT = setTimeout(function () { upsert('settings', settings).then(function (r) { if (!r.ok) host.toast('Could not save the alert settings'); }).catch(function () { host.toast('Could not save the alert settings'); }); }, 500); }

  /* ---- the server function ---- */
  function fn(action, extra) {
    return fetch(host.cfg.SB_URL + '/functions/v1/pal-alerts', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + host.token(), apikey: host.cfg.SB_KEY }, body: JSON.stringify(Object.assign({ action: action }, extra || {})) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); });
  }

  /* ---- this device ---- */
  function getReg() { return navigator.serviceWorker.register('pal-sw.js').then(function () { return navigator.serviceWorker.ready; }); }
  function saveSub(sub) {
    var j = sub.toJSON();
    return sha16(j.endpoint).then(function (id) { return upsert('sub_' + id, { endpoint: j.endpoint, keys: j.keys, ua: (navigator.userAgent.match(/iPhone|iPad|Macintosh|Android/) || ['device'])[0], at: new Date().toISOString() }); })
      .then(function (r) { if (!r.ok) throw new Error('save'); try { localStorage.setItem(SEEN, String(Date.now())); } catch (e) {} });
  }
  function enableDevice() {   /* must run inside a tap: the permission prompt needs it */
    return Notification.requestPermission().then(function (p) {
      if (p !== 'granted') throw new Error('denied');
      return Promise.all([getReg(), fn('vapid')]);
    }).then(function (x) {
      var reg = x[0], key = b64uToBytes(x[1].publicKey);
      return reg.pushManager.getSubscription().then(function (old) { return old ? old.unsubscribe().then(function () { return null; }) : null; }).then(function () { return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); });
    }).then(function (sub) { return saveSub(sub); }).then(function () { try { localStorage.setItem(FLAG, '1'); } catch (e) {} });
  }
  function disableDevice() {
    return getReg().then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
      var endpoint = sub && sub.endpoint;
      return (sub ? sub.unsubscribe() : Promise.resolve()).then(function () { return endpoint ? sha16(endpoint) : null; });
    }).then(function (id) { try { localStorage.removeItem(FLAG); } catch (e) {} return id ? rest('/pal_alerts?user_id=eq.' + uid() + '&record_key=eq.sub_' + id, 'DELETE') : null; });
  }
  function deviceState() {
    if (!supported()) return Promise.resolve({ state: standalone() ? 'unsupported' : 'needshome' });
    if (Notification.permission === 'denied') return Promise.resolve({ state: 'blocked' });
    return navigator.serviceWorker.getRegistration().then(function (reg) { return reg ? reg.pushManager.getSubscription() : null; }).then(function (sub) { return { state: sub && Notification.permission === 'granted' ? 'on' : 'off' }; }).catch(function () { return { state: 'off' }; });
  }
  /* After sign-in on a device where alerts are on: make sure the subscription still exists (the Reload button and the system can drop it), and refresh its saved copy about once a day. */
  function ensure(h) {
    host = h || host;
    try { if (localStorage.getItem(FLAG) !== '1' || !supported() || Notification.permission !== 'granted' || !uid()) return Promise.resolve(false); } catch (e) { return Promise.resolve(false); }
    return Promise.all([getReg(), fn('vapid')]).then(function (x) {
      var reg = x[0];
      return reg.pushManager.getSubscription().then(function (sub) {
        if (sub) { var seen = +localStorage.getItem(SEEN) || 0; return Date.now() - seen > 86400000 ? saveSub(sub) : null; }
        return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(x[1].publicKey) }).then(saveSub);
      });
    }).then(function () { return true; }).catch(function () { return false; });
  }

  /* ---- screen ---- */
  var css = '#alOverlay{position:fixed;inset:0;z-index:9200;background:rgba(0,0,0,.55);display:none;align-items:flex-start;justify-content:center;padding:4vh 12px;overflow-y:auto}#alOverlay.open{display:flex}' +
    '#alPanel{width:100%;max-width:560px;background:var(--bg,var(--surface));border:1px solid var(--sep);border-radius:22px;padding:16px 16px 18px;color:var(--ink);font:400 14px var(--f)}' +
    '#alPanel h2{margin:0;font:700 20px var(--f)}#alPanel .alh{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}' +
    '#alPanel .alc{background:var(--surface);border-radius:14px;padding:12px 14px;margin:10px 0;box-shadow:var(--shadow)}#alPanel .alc p{margin:4px 0;color:var(--ink3);font-size:13px;line-height:1.4}' +
    '#alPanel .alr{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:44px}#alPanel .alr b{font-weight:600}' +
    '#alPanel button.alb{min-height:44px;padding:0 16px;border-radius:12px;border:1px solid var(--sep);background:var(--surface);color:var(--ink);font:600 14px var(--f);cursor:pointer}#alPanel button.alb.pri{background:var(--acc);color:var(--accTx);border-color:transparent}#alPanel button.alb:disabled{opacity:.5}' +
    '#alPanel input[type=time]{min-height:40px;border-radius:10px;border:1px solid var(--sep);background:var(--surface);color:var(--ink);font:600 15px var(--f);padding:0 8px}' +
    '#alPanel .alsws{display:flex;align-items:center;gap:8px;flex:none}#alPanel .alsl{min-width:28px;font:700 13px var(--f);color:#6b7280}#alPanel .alsl.on{color:#15803d}#alPanel .alsw{width:52px;height:32px;border-radius:16px;border:2px solid #9ca3af;background:#d1d5db;position:relative;cursor:pointer;flex:none;padding:0}#alPanel .alsw::after{content:"";position:absolute;top:2px;left:2px;width:24px;height:24px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.35);transition:left .15s}#alPanel .alsw[aria-checked=true]{background:#16a34a;border-color:#15803d}#alPanel .alsw[aria-checked=true]::after{left:22px}';
  function ui() {
    var o = document.getElementById('alOverlay');
    if (!o) {
      var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
      o = document.createElement('div'); o.id = 'alOverlay'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-label', 'Alerts');
      o.innerHTML = '<div id="alPanel"></div>'; document.body.appendChild(o);
      o.addEventListener('click', function (e) { if (e.target === o) close(); });
    }
    return o;
  }
  function close() { var o = document.getElementById('alOverlay'); if (o) o.classList.remove('open'); }
  function sw(id, on, label) { return '<span class="alsws"><span class="alsl' + (on ? ' on' : '') + '" id="' + id + 'L">' + (on ? 'On' : 'Off') + '</span><button type="button" class="alsw" id="' + id + '" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" aria-label="' + esc(label) + '"></button></span>'; }
  function setSw(b, on) { b.setAttribute('aria-checked', on ? 'true' : 'false'); var l = document.getElementById(b.id + 'L'); if (l) { l.textContent = on ? 'On' : 'Off'; l.className = 'alsl' + (on ? ' on' : ''); } }
  var SPECS = [
    { key: 'fpl', kind: 'fpl', id: 'Fpl', title: 'FPL deadlines', desc: 'Before the gameweek locks.', subs: [['h24', '24 hours before'], ['h2', '2 hours before']] },
    { key: 'house', kind: 'house', id: 'House', title: 'House put-backs', desc: 'On the day a checked-out thing is due back.', time: true },
    { key: 'food', kind: 'food', id: 'Food', title: 'Food reminders', desc: 'Reminders due today (on a meal or with no meal).', time: true },
    { key: 'healthAm', kind: 'healthAm', id: 'HealthAm', title: 'Health data, morning', desc: 'A nudge to send your health data. Opens Gym on Health. No figures in the alert. Skipped if data arrived in the last 2 hours.', time: true, peteOnly: true },
    { key: 'healthPm', kind: 'healthPm', id: 'HealthPm', title: 'Health data, evening', desc: 'The same nudge in the evening.', time: true, peteOnly: true },
    { key: 'healthE1', kind: 'healthE1', id: 'HealthE1', title: 'Health data, extra 1', desc: 'An extra nudge to send your health data, at a time you choose. Off until you turn it on.', time: true, peteOnly: true },
    { key: 'healthE2', kind: 'healthE2', id: 'HealthE2', title: 'Health data, extra 2', desc: 'Another extra nudge.', time: true, peteOnly: true },
    { key: 'healthE3', kind: 'healthE3', id: 'HealthE3', title: 'Health data, extra 3', desc: 'A third extra nudge.', time: true, peteOnly: true },
    { key: 'daily', kind: 'daily', id: 'Daily', title: 'Daily list', desc: 'Today\'s calendar events, Food reminders and put-backs in one alert. Nothing on today: no alert.', time: true }
  ];
  function specCard(x, dev) {
    var c = settings[x.key], h = '<div class="alc"><div class="alr"><span><b>' + x.title + '</b><p style="margin:0">' + x.desc + '</p></span>' + sw('al' + x.id + 'On', c.on, x.title) + '</div>';
    if (x.time) h += '<div class="alr"><span>Time</span><input type="time" id="al' + x.id + 'Time" value="' + esc(c.time) + '"></div>';
    (x.subs || []).forEach(function (u) { h += '<div class="alr"><span>' + u[1] + '</span>' + sw('al' + x.id + u[0], c[u[0]], x.title + ' ' + u[1]) + '</div>'; });
    if (dev.state === 'on') h += '<div class="alr"><span>See it without waiting</span><button type="button" class="alb" id="al' + x.id + 'Now">Send a sample now</button></div>';
    return h + '</div>';
  }
  function wireSpec(x) {
    function $(i) { return document.getElementById(i); }
    var c = settings[x.key];
    $('al' + x.id + 'On').onclick = function () { c.on = !c.on; setSw(this, c.on); saveSettings(); };
    if (x.time) $('al' + x.id + 'Time').onchange = function () { if (/^\d\d:\d\d$/.test(this.value)) { c.time = this.value; saveSettings(); } };
    (x.subs || []).forEach(function (u) { $('al' + x.id + u[0]).onclick = function () { c[u[0]] = !c[u[0]]; setSw(this, c[u[0]]); saveSettings(); }; });
    var b = $('al' + x.id + 'Now');
    if (b) b.onclick = function () { b.disabled = true; upsert('settings', settings).then(function () { return fn('test', { kind: x.kind }); }).then(function (r) { refresh(r.sent > 0 ? 'Sample sent. It should arrive in a few seconds; tap it to open the app.' : (r.note || 'No device accepted the alert. Turn alerts off and on again here.')); }, function () { refresh('Could not send it. Try again in a moment.'); }); };
  }
  function render(dev, msg) {
    var p = document.getElementById('alPanel'); if (!p) return;
    var d = '', s = settings;
    if (dev.state === 'on') d = '<div class="alr"><span><b>This iPhone: on</b></span><button type="button" class="alb" id="alOff">Turn off</button></div><div class="alr"><span>Check it works</span><button type="button" class="alb pri" id="alTest">Send a test alert</button></div>';
    else if (dev.state === 'off') d = '<div class="alr"><span><b>This device: off</b></span><button type="button" class="alb pri" id="alOn">Turn on alerts here</button></div><p>You will be asked to allow notifications.</p>';
    else if (dev.state === 'blocked') d = '<p><b>Notifications are blocked for this app.</b> Turn them on in iPhone Settings &gt; Notifications &gt; Pete\'s Apps, then come back here.</p>';
    else if (dev.state === 'needshome') d = '<p><b>Open this from the Home Screen icon.</b> Alerts only work for the app added to the Home Screen (Share &gt; Add to Home Screen) on iOS 16.4 or later, not in a Safari tab.</p>';
    else d = '<p><b>This device cannot receive alerts.</b> It needs iOS 16.4 or later (or a current Mac browser).</p>';
    p.innerHTML = '<div class="alh"><h2>Alerts</h2><button type="button" class="alb" id="alClose">Close</button></div>' +
      '<div class="alc">' + d + (msg ? '<p id="alMsg"><b>' + esc(msg) + '</b></p>' : '') + '</div>' +
      (host.isPete ? (      '<div class="alc"><div class="alr"><span><b>Mandolin practice</b><p style="margin:0">One alert at this time if today is not ticked or logged.</p></span>' + sw('alMandOn', s.mandolin.on, 'Mandolin practice alert') + '</div>' +
      '<div class="alr"><span>Time</span><input type="time" id="alMandTime" value="' + esc(s.mandolin.time) + '"></div>' +
      '<p id="alNext"><b>' + esc(nextText()) + '</b></p>' +
      (dev.state === 'on' ? '<div class="alr"><span>See it without waiting</span><button type="button" class="alb" id="alMandNow">Send the Mandolin alert now</button></div>' : '') + '</div>') : '') +
      '<div class="alc"><div class="alr"><span><b>Show details on the lock screen</b><p style="margin:0">Off: the alert just says Reminder.</p></span>' + sw('alDetails', s.details, 'Show details on the lock screen') + '</div></div>' +
      SPECS.filter(function (x) { return !x.peteOnly || host.isPete; }).map(function (x) { return specCard(x, dev); }).join('');
    function $(i) { return document.getElementById(i); }
    $('alClose').onclick = close;
    SPECS.forEach(function (x) { if (!x.peteOnly || host.isPete) wireSpec(x); });
    if ($('alMandOn')) $('alMandOn').onclick = function () { settings.mandolin.on = !settings.mandolin.on; setSw(this, settings.mandolin.on); $('alNext').innerHTML = '<b>' + esc(nextText()) + '</b>'; saveSettings(); };
    $('alDetails').onclick = function () { settings.details = !settings.details; setSw(this, settings.details); saveSettings(); };
    if ($('alMandTime')) $('alMandTime').onchange = function () { if (/^\d\d:\d\d$/.test(this.value)) { settings.mandolin.time = this.value; $('alNext').innerHTML = '<b>' + esc(nextText()) + '</b>'; saveSettings(); } };
    if ($('alMandNow')) $('alMandNow').onclick = function () { var b = this; b.disabled = true; upsert('settings', settings).then(function () { return fn('test', { kind: 'mandolin' }); }).then(function (r) { refresh(r.sent > 0 ? 'Sent. It should arrive in a few seconds; tap it to open Mandolin.' : 'No device accepted the alert. Turn alerts off and on again here.'); }, function () { refresh('Could not send it. Try again in a moment.'); }); };
    if ($('alOn')) $('alOn').onclick = function () { this.disabled = true; enableDevice().then(function () { return refresh('Alerts are on for this device. Tap "Send a test alert".'); }, function (e) { refresh(e && e.message === 'denied' ? 'Not allowed: notifications were declined.' : 'Could not turn alerts on. Try again in a moment.'); }); };
    if ($('alOff')) $('alOff').onclick = function () { this.disabled = true; disableDevice().then(function () { return refresh('Alerts are off for this device.'); }, function () { refresh('Could not turn alerts off.'); }); };
    if ($('alTest')) $('alTest').onclick = function () { var b = this; b.disabled = true; fn('test').then(function (r) { refresh(r.sent > 0 ? 'Test alert sent to ' + r.sent + (r.sent === 1 ? ' device.' : ' devices.') + ' It should arrive in a few seconds.' : 'No device accepted the alert. Turn alerts off and on again here.'); }, function () { refresh('The test could not be sent. Try again in a moment.'); }); };
  }
  /* What will happen next, and why (the alert is skipped when today is already ticked, missed or logged). */
  function nextText() {
    var m = settings.mandolin, now = new Date(), mins = now.getHours() * 60 + now.getMinutes(), t = (+m.time.slice(0, 2)) * 60 + (+m.time.slice(3, 5));
    if (!m.on) return 'Off: no Mandolin alert will be sent.';
    var st = null; try { st = host.mandolin ? host.mandolin() : null; } catch (e) {}
    if (st === 'done') return 'Today is already ticked or logged, so no alert today. Next: tomorrow ' + m.time + '.';
    if (st === 'missed') return 'Today is marked missed, so no alert today. Next: tomorrow ' + m.time + '.';
    if (mins < t) return 'Next: today at ' + m.time + ' (if today is still not ticked or logged).';
    if (mins < t + 10) return 'Due now: it is sent within a minute if today is not ticked or logged.';
    return 'Today\'s time (' + m.time + ') has passed. Next: tomorrow ' + m.time + '.';
  }
  function refresh(msg) { return deviceState().then(function (d) { render(d, msg); }); }
  function open(h) {
    host = h || host; var o = ui(); o.classList.add('open');
    document.getElementById('alPanel').innerHTML = '<div class="alh"><h2>Alerts</h2></div><p>Loading\u2026</p>';
    return loadSettings().then(function () { return refresh(''); });
  }
  window.PalAlerts = { version: VERSION, open: open, close: close, ensure: ensure };
})();
