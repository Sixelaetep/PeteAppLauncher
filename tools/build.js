#!/usr/bin/env node
// Builds dist/ for the published site: the same files with comments removed.
//   node tools/build.js [outDir]        (needs: cd tools && npm ci   or   npm install)
// - HTML comments are removed outside <script>/<style>.
// - Inline <script> blocks and the pal-*.js / *-music.js files go through terser with compress and mangle OFF (names and logic untouched),
//   comments off, layout kept readable (beautify, 1-space indent) so line numbers in the published copy stay meaningful.
// - <style> blocks lose /* */ comments (string and url() aware).
// - PROOF: every JavaScript unit is parsed before and after (acorn) and the syntax trees are compared ignoring positions and raw spelling.
//   Any difference fails the build, so nothing but comments and whitespace can change.
// - Source of truth stays the annotated files in the repo; dist/ is never committed.
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { minify } = require('terser');
const acorn = require('acorn');
const root = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'dist'));

const SKIP_DIRS = new Set(['.git', '.github', 'tools', 'supabase', 'archive', 'node_modules', 'dist']);
const COPY_AS_IS_EXT = new Set(['.woff2', '.png', '.json', '.css', '.txt', '.ico', '.svg']);

function norm(node) {   // syntax tree without positions or raw spelling, keys sorted
  return JSON.stringify(node, function (k, v) {
    if (k === 'start' || k === 'end' || k === 'raw' || k === 'loc' || k === 'range' || k === 'shorthand') return undefined;   // shorthand {a} and {a: a} are the same object
    if (v && (v.type === 'Property' || v.type === 'MethodDefinition' || v.type === 'PropertyDefinition') && !v.computed && v.key) {   // {'a': 1} and {a: 1} are the same object
      const kk = v.key.type === 'Identifier' ? v.key.name : (v.key.type === 'Literal' ? String(v.key.value) : null);
      if (kk !== null) v = Object.assign({}, v, { key: { type: 'Key', name: kk } });
    }
    if (v && v.type === 'ArrowFunctionExpression' && v.body && v.body.type === 'BlockStatement' && v.body.body.length === 1 && v.body.body[0].type === 'ReturnStatement' && v.body.body[0].argument) {
      v = Object.assign({}, v, { body: v.body.body[0].argument, expression: true });   // () => { return x } and () => x are the same function
    }
    if (v instanceof RegExp) return String(v);
    if (typeof v === 'bigint') return String(v) + 'n';
    if (v && typeof v === 'object' && !Array.isArray(v)) { const o = {}; Object.keys(v).sort().forEach(function (x) { o[x] = v[x]; }); return o; }
    return v;
  });
}
function parse(code, what) {
  try { return acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowHashBang: true }); }
  catch (e) { throw new Error('cannot parse ' + what + ': ' + e.message); }
}
async function stripJs(code, what) {
  const before = norm(parse(code, what + ' (source)'));
  let best = null;
  // readable layout first (line numbers stay meaningful); if that is not smaller than the source (dense code), compact layout; else keep the source as it is
  for (const beautify of [true, false]) {
    const r = await minify(code, { compress: false, mangle: false, format: { comments: false, beautify: beautify, indent_level: 1, semicolons: true } });
    if (r.error) throw r.error;
    if (r.code.length >= code.length) continue;
    const after = norm(parse(r.code, what + ' (output)'));
    if (before !== after) {
      const a = JSON.parse(before), b = JSON.parse(after);
      const find = (x, y, p) => { if (JSON.stringify(x) === JSON.stringify(y)) return null;
        if (x && y && typeof x === 'object' && typeof y === 'object') for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { const q = find(x[k], y[k], p + '.' + k); if (q) return q; }
        return p + ': ' + String(JSON.stringify(x)).slice(0, 160) + '  vs  ' + String(JSON.stringify(y)).slice(0, 160); };
      throw new Error('syntax tree changed in ' + what + ' at ' + find(a, b, 'root') + ': build stopped');
    }
    best = r.code; break;
  }
  return best === null ? code : best;
}
function stripCss(css) {
  let o = '', i = 0, n = css.length;
  while (i < n) {
    const c = css[i];
    if (c === '"' || c === "'") { let j = i + 1; while (j < n && css[j] !== c) { if (css[j] === '\\') j++; j++; } o += css.slice(i, j + 1); i = j + 1; continue; }
    if (c === '/' && css[i + 1] === '*') { const j = css.indexOf('*/', i + 2); i = j < 0 ? n : j + 2; continue; }
    if (css.startsWith('url(', i)) { const j = css.indexOf(')', i); const e = j < 0 ? n : j + 1; o += css.slice(i, e); i = e; continue; }
    o += c; i++;
  }
  return o.replace(/\n[ \t]*\n[ \t]*\n+/g, '\n\n');
}
function cssSig(css) { return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ').trim(); }
const JS_TYPES = /^(|text\/javascript|application\/javascript|module)$/i;

async function stripHtml(html, name, stats) {
  const re = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script>|<style\b([^>]*)>([\s\S]*?)<\/style>/gi;
  let o = '', last = 0, m;
  while ((m = re.exec(html))) {
    o += html.slice(last, m.index); last = m.index + m[0].length;
    if (m[0].startsWith('<!--')) { stats.htmlComments++; continue; }       // plain HTML comment
    if (m[0].slice(0, 7).toLowerCase() === '<script') {
      const attrs = m[1] || '', body = m[2] || '', t = (/\btype\s*=\s*["']?([^"'\s>]*)/i.exec(attrs) || [, ''])[1];
      if (/\bsrc\s*=/i.test(attrs) || !body.trim() || !JS_TYPES.test(t)) { o += m[0]; continue; }
      if (/^module$/i.test(t)) { o += m[0]; continue; }                      // none today; left alone rather than guessed at
      stats.scripts++;
      o += '<script' + attrs + '>\n' + await stripJs(body, name + ' inline script #' + stats.scripts) + '\n</script>';
    } else {
      const attrs = m[3] || '', body = m[4] || '';
      const s = stripCss(body);
      if (cssSig(s) !== cssSig(body)) throw new Error('CSS changed in ' + name + ': build stopped');
      stats.styles++;
      o += '<style' + attrs + '>' + s + '</style>';
    }
  }
  return o + html.slice(last);
}
function walk(dir, rel, files) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), path.join(rel, e.name), files); }
    else files.push(path.join(rel, e.name));
  }
  return files;
}
(async () => {
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  const report = { built: new Date().toISOString(), files: [], total: { before: 0, after: 0, beforeGz: 0, afterGz: 0 } };
  for (const rel of walk(root, '', []).sort()) {
    const src = path.join(root, rel), dst = path.join(out, rel), ext = path.extname(rel).toLowerCase();
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (rel === 'PeteAppsChangeLog.md' || rel === 'README.md' || ext === '.md') continue;   // documentation stays in the repo, not on the site
    const buf = fs.readFileSync(src);
    let outBuf = buf, stats = { htmlComments: 0, scripts: 0, styles: 0 };
    if (ext === '.html') outBuf = Buffer.from(await stripHtml(buf.toString('utf8'), rel, stats));
    else if (ext === '.js' && rel === 'vendor/qrcode.js') { /* third-party library: copied unchanged (terser's output differs in syntax tree, which fails the proof) */ }
    else if (ext === '.js') outBuf = Buffer.from(await stripJs(buf.toString('utf8'), rel));
    else if (!COPY_AS_IS_EXT.has(ext)) { /* unknown type: copied unchanged */ }
    fs.writeFileSync(dst, outBuf);
    if (ext === '.html' || ext === '.js') {
      const f = { file: rel, before: buf.length, after: outBuf.length, beforeGz: zlib.gzipSync(buf, { level: 9 }).length, afterGz: zlib.gzipSync(outBuf, { level: 9 }).length };
      report.files.push(f); for (const k of ['before', 'after', 'beforeGz', 'afterGz']) report.total[k] += f[k];
      console.log(rel.padEnd(34) + String(f.before).padStart(8) + ' -> ' + String(f.after).padStart(8) + '   gz ' + String(f.beforeGz).padStart(7) + ' -> ' + String(f.afterGz).padStart(7));
    }
  }
  fs.writeFileSync(path.join(out, 'build-report.json'), JSON.stringify(report, null, 1));
  const t = report.total;
  console.log('TOTAL'.padEnd(34) + String(t.before).padStart(8) + ' -> ' + String(t.after).padStart(8) + '   gz ' + String(t.beforeGz).padStart(7) + ' -> ' + String(t.afterGz).padStart(7));
})().catch(e => { console.error('BUILD FAILED: ' + e.message); process.exit(1); });
