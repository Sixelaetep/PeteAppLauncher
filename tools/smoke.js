// Smoke test: every shipped page loads over http with no script errors and a <title> version matching versions.json.
// Run: node tools/smoke.js   (needs playwright; CI installs it)
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));   // node tools/smoke.js [dir]  (dir = repo root or a built dist/)
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
});
(async () => {
  await new Promise(res => server.listen(0, res));
  const base = 'http://localhost:' + server.address().port + '/';
  const versions = JSON.parse(fs.readFileSync(path.join(root, 'versions.json'), 'utf8'));
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  let failed = 0;
  for (const [file, ver] of Object.entries(versions)) {
    const page = await browser.newPage(); const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    // external hosts are not reachable/needed in CI; only same-origin failures matter
    await page.route(u => !u.href.startsWith(base), r => r.abort());
    await page.goto(base + file, { waitUntil: 'load' }); await page.waitForTimeout(1500);
    const title = await page.title();
    const ok = !errs.length && title.includes('v' + ver);
    console.log((ok ? 'ok   ' : 'FAIL ') + file + ' "' + title + '"' + (errs.length ? ' errors: ' + errs.slice(0, 3).join(' | ') : ''));
    if (!ok) failed++;
    await page.close();
  }
  await browser.close(); server.close();
  process.exit(failed ? 1 : 0);
})();
