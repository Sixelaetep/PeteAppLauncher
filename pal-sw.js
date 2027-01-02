/* Pete's Apps offline copy (OFFLINE-1, v1.0.0). Scope: the whole site folder.
   Rule: the internet always comes first. A saved copy is used only when the network fails or is slow (over 4 seconds),
   and the slow request keeps going in the background so the saved copy is refreshed for next time.
   Only same-site GET requests are handled. Supabase, Google, ESPN and other services are never touched or saved.
   Reset: the launcher's Reload button unregisters this worker and deletes its cache (not the train ticket caches). */
var CACHE = 'pal-shell-v1';
var SLOW_MS = 4000;
var CORE = ['index.html', 'manifest.json', 'pal-shared.js', 'pal-store.js', 'pal-clean.css', 'pal-diag.js', 'pal-weather.js', 'pal-football.js', 'pal-espn-scores.js', 'pal-lfc-lineup.js', 'pal-lfc-cards.js', 'pal-match-subs.js', 'pal-gcal.js', 'pal-habits.js',
  'fonts/barlowcond-600-latin.woff2', 'fonts/barlowcond-700-latin.woff2', 'fonts/barlowcond-800-latin.woff2', 'fonts/bricolage-latin-ext.woff2', 'fonts/bricolage-latin.woff2', 'fonts/courierprime-400-latin.woff2', 'fonts/courierprime-700-latin.woff2', 'fonts/dmsans-latin-ext.woff2', 'fonts/dmsans-latin.woff2', 'fonts/nunito-latin.woff2', 'fonts/pal-fonts.css', 'fonts/specialelite-latin.woff2', 'icons/icon-192.png', 'icons/lfc-crest.svg',
  'larder.html', 'house.html', 'gym-tracker.html', 'petecal.html', 'trains.html'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(CORE.map(function (u) { return c.add(new Request(u, { cache: 'reload' })).catch(function () {}); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return /^pal-shell-/.test(k) && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function keyFor(url) {   /* one saved copy per page whatever its ?r= or ?v= query */
  var u = new URL(url);
  var p = u.pathname;
  if (/\/$/.test(p)) p += 'index.html';
  return u.origin + p;
}
function cacheable(req, url) {
  if (req.method !== 'GET' || url.origin !== self.location.origin) return false;
  return /\.(html|js|css|json|png|jpg|jpeg|svg|ico|woff2?|ttf|webmanifest)$/i.test(url.pathname) || /\/$/.test(url.pathname);
}
self.addEventListener('fetch', function (e) {
  var req = e.request, url = new URL(req.url);
  if (!cacheable(req, url)) return;
  if (/trains-tickets\.html$/.test(url.pathname)) return;   /* that page has its own worker */
  var key = keyFor(req.url);
  e.respondWith(new Promise(function (resolve) {
    var settled = false;
    function saved() { return caches.open(CACHE).then(function (c) { return c.match(key); }); }
    function useSaved(last) {
      saved().then(function (r) { if (settled) return; if (r) { settled = true; resolve(r); } else if (last) { settled = true; resolve(Response.error()); } });
    }
    var timer = setTimeout(function () { useSaved(false); }, SLOW_MS);
    var net = fetch(req, { cache: 'no-cache' }).then(function (r) {   /* VER-CACHE (v12.203): always ask the server whether the page changed (a 304 is tiny). The site says max-age=600, so a plain fetch could hand back a 10-minute-old page and then save it as the offline copy. */
      clearTimeout(timer);
      if (r && r.ok && r.type === 'basic') { var copy = r.clone(); caches.open(CACHE).then(function (c) { return c.put(key, copy); }).catch(function () {}); }
      if (!settled) { settled = true; resolve(r); }
    }, function () { clearTimeout(timer); useSaved(true); });
    e.waitUntil(net.catch(function () {}));
  }));
});
