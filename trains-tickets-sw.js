/* Offline shell for trains-tickets.html (Trains v1.08). Only that one page is controlled (scope). Network first, cached copy if the network is slow or away. */
var C = 'tk-shell-v1', PAGE = 'trains-tickets.html';
self.addEventListener('install', function (e) { e.waitUntil(caches.open(C).then(function (c) { return c.add(PAGE); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (e.request.mode !== 'navigate' || !/trains-tickets\.html$/.test(u.pathname)) return;
  var cached = function () { return caches.match(PAGE); };
  e.respondWith(new Promise(function (resolve) {
    var done = false, t = setTimeout(function () { cached().then(function (r) { if (r && !done) { done = true; resolve(r); } }); }, 2500);
    fetch(e.request).then(function (r) { clearTimeout(t); var cp = r.clone(); caches.open(C).then(function (c) { c.put(PAGE, cp); }); if (!done) { done = true; resolve(r); } }, function () { clearTimeout(t); cached().then(function (r) { if (!done) { done = true; resolve(r || Response.error()); } }); });
  }));
});
