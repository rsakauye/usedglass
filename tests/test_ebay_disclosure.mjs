
// eBay affiliate disclosure checks on the built site.
// Fails when an eBay affiliate link (an eBay URL carrying Partner Network tracking: campid, mkcid or mkevt)
// is rendered without the short tag "Ad · eBay affiliate" right after it, when a page with eBay affiliate
// links lacks the page sentence and "How this works" link (or repeats them), or when an eBay Partner
// Network script or pixel is loaded by a page.
// Client-rendered lists (home search, adapter checker, My kit) are checked in headless Chrome when one
// is installed (CHROME_PATH, google-chrome, chromium); otherwise their source templates are checked.
// Run: node --test tests/test_ebay_disclosure.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { execFileSync, execFile, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withSiteBuildLock } from './helpers/site_build_lock.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const ORIGIN = 'https://usedglass.ca';
const BT = String.fromCharCode(96);

export const LABEL = 'Ad · eBay affiliate';
export const OLD_LABEL = 'Ad · eBay affiliate link: I earn a commission from qualifying purchases.';
export const PAGE_NOTE = 'Some links on this page are eBay affiliate links. If you buy through them, UsedGlass earns a commission at no extra cost to you.';
export const HOW_IT_WORKS = 'How this works';
export const PRIVACY_HASH = 'ebay-affiliates';

const EBAY_HOST = /(^|\.)ebay\.(ca|com|co\.uk|de|fr|it|es|com\.au)$/i;
export function isEbayAffiliateUrl(href) {
  try {
    const u = new URL(String(href).replace(/&amp;/g, '&'), ORIGIN + '/');
    if (!EBAY_HOST.test(u.hostname)) return false;
    return ['campid', 'mkcid', 'mkevt'].some((k) => {
      const v = u.searchParams.get(k);
      return v != null && v !== '' && v !== '0';
    });
  } catch {
    return false;
  }
}

// Build into this test's own output folder. Other test files build site/dist at the same time
// (node --test runs files in parallel), and two builds sharing site/dist can break each other.
const OUT = path.join(SITE, 'node_modules', '.disclosure-dist');
const BUILT = path.join(OUT, 'sitemap.xml');

function newestMtime(dir, acc = 0) {
  if (!fs.existsSync(dir)) return acc;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    acc = Math.max(acc, st.mtimeMs);
    if (st.isDirectory() && !name.startsWith('.') && name !== 'dist' && name !== 'node_modules') acc = newestMtime(p, acc);
  }
  return acc;
}

function ensureBuild() {
  const stale = !fs.existsSync(BUILT)
    || newestMtime(path.join(SITE, 'src')) > fs.statSync(BUILT).mtimeMs
    || newestMtime(path.join(ROOT, 'data')) > fs.statSync(BUILT).mtimeMs;
  if (!stale) return;
  withSiteBuildLock(() => {
    const stillStale = !fs.existsSync(BUILT)
      || newestMtime(path.join(SITE, 'src')) > fs.statSync(BUILT).mtimeMs
      || newestMtime(path.join(ROOT, 'data')) > fs.statSync(BUILT).mtimeMs;
    if (!stillStale) return;
    if (!fs.existsSync(path.join(SITE, 'node_modules', 'astro'))) execFileSync('npm', ['ci'], { cwd: SITE, stdio: 'inherit' });
    fs.rmSync(OUT, { recursive: true, force: true });
    execFileSync(path.join(SITE, 'node_modules', '.bin', 'astro'), ['build', '--outDir', OUT], {
      cwd: SITE,
      stdio: 'inherit',
      env: { ...process.env, SITE_URL: ORIGIN, BASE_PATH: '/', PUBLIC_AMAZON_TAG: process.env.PUBLIC_AMAZON_TAG || 'usedglass-20' },
    });
  });
}

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.html')) out.push(p);
  }
  return out;
}

function countOccurrences(html, text) {
  let n = 0;
  let i = 0;
  while ((i = html.indexOf(text, i)) !== -1) {
    n++;
    i += text.length;
  }
  return n;
}

const HOW_LINK = /<a\b[^>]*\bhref="[^"]*privacy\/?#ebay-affiliates"[^>]*>\s*How this works\s*<\/a>/i;
const SHORT_TAG = /^\s*<span class="ebay-affiliate-note"[^>]*>\s*Ad · eBay affiliate\s*<\/span>/;

// eBay affiliate anchors in an HTML string that are not followed by the short tag.
export function unlabelledAffiliateLinks(html) {
  const body = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  const re = /<a\b[^>]*?\bhref="([^"]+)"[^>]*>[\s\S]*?<\/a>/gi;
  const missing = [];
  let count = 0;
  let m;
  while ((m = re.exec(body))) {
    if (!isEbayAffiliateUrl(m[1])) continue;
    count++;
    const after = body.slice(re.lastIndex, re.lastIndex + 200);
    if (!SHORT_TAG.test(after)) missing.push(m[1]);
  }
  return { count, missing };
}

test('every eBay affiliate link in the built HTML has the short tag right after it', () => {
  ensureBuild();
  let total = 0;
  const bad = [];
  for (const f of walk(OUT)) {
    const html = fs.readFileSync(f, 'utf8');
    assert.equal(html.includes(OLD_LABEL), false, path.relative(OUT, f) + ' still uses the long per-link sentence');
    const { count, missing } = unlabelledAffiliateLinks(html);
    total += count;
    for (const href of missing) bad.push(path.relative(OUT, f) + ' -> ' + href);
  }
  assert.ok(total > 0, 'expected the build to contain eBay affiliate links to check');
  assert.deepEqual(bad.slice(0, 20), [], bad.length + ' eBay affiliate link(s) rendered without the short tag');
});

test('pages with eBay affiliate links show the page sentence and How this works link once', () => {
  ensureBuild();
  const missing = [];
  const repeated = [];
  const noLink = [];
  for (const f of walk(OUT)) {
    const html = fs.readFileSync(f, 'utf8');
    const { count } = unlabelledAffiliateLinks(html);
    if (count < 1) continue;
    const notes = countOccurrences(html, PAGE_NOTE);
    const rel = path.relative(OUT, f);
    if (notes === 0) missing.push(rel);
    else if (notes !== 1) repeated.push(rel + ' (' + notes + ')');
    if (!HOW_LINK.test(html)) noLink.push(rel);
    const noteAt = html.indexOf(PAGE_NOTE);
    const firstAff = html.search(/<a\b[^>]*?\bhref="[^"]*ebay\.[^"]*(?:campid|mkcid|mkevt)=/i);
    if (noteAt !== -1 && firstAff !== -1 && noteAt > firstAff) missing.push(rel + ' (sentence is after the first eBay affiliate link)');
  }
  assert.deepEqual(missing.slice(0, 20), [], 'pages missing the eBay affiliate page sentence above the first affiliate link');
  assert.deepEqual(repeated.slice(0, 20), [], 'pages repeating the eBay affiliate page sentence');
  assert.deepEqual(noLink.slice(0, 20), [], 'pages missing the How this works link to the privacy section');
});

test('About and privacy pages carry the eBay affiliate wording', () => {
  ensureBuild();
  const about = fs.readFileSync(path.join(OUT, 'about', 'index.html'), 'utf8');
  assert.ok(about.includes('Links to eBay are affiliate links that earn UsedGlass a commission. Links to dealers are not affiliate links unless marked.'));
  const privacy = fs.readFileSync(path.join(OUT, 'privacy', 'index.html'), 'utf8');
  assert.ok(privacy.includes('id="' + PRIVACY_HASH + '"'));
  assert.ok(privacy.includes('Affiliate links and eBay tracking'));
  assert.ok(privacy.includes('UsedGlass is a member of the eBay Partner Network, an affiliate program.'));
  assert.ok(privacy.includes('eBay and eBay Partner Network may set cookies or use similar technology in your browser after you click'));
  assert.ok(privacy.includes('You can block or delete cookies in your browser settings, or use a private window.'));
});

test('no eBay Partner Network script, pixel or eBay resource loads with the page', () => {
  ensureBuild();
  const bad = [];
  const patterns = [/epn-smart-tools/i, /smartlinks?\.ebay/i, /rover\.ebay\./i, /ebaystatic\.com/i, /pulsar\.ebay\./i, /epn\.ebay\./i];
  for (const f of walk(OUT)) {
    const html = fs.readFileSync(f, 'utf8');
    for (const x of html.matchAll(/<(?:script|img|iframe|link|embed)\b[^>]*>/gi)) {
      const src = (x[0].match(/\b(?:src|href|data-src)="([^"]+)"/i) || [])[1];
      if (src && patterns.some((p) => p.test(src))) bad.push(path.relative(OUT, f) + ' -> ' + src);
    }
  }
  assert.deepEqual(bad.slice(0, 20), [], 'eBay script or pixel loaded on page open');
});

test('client-rendered list templates include the short tag', () => {
  const index = fs.readFileSync(path.join(SITE, 'src', 'pages', 'index.astro'), 'utf8');
  assert.ok(index.includes('</a>' + '$' + '{ebayNote(r[7])}'), 'home search rows must add the short tag after the listing link');
  assert.ok(index.includes(LABEL) || index.includes('EBAY_AFFILIATE_LABEL'), 'home search must use the short tag text');
  const adapt = fs.readFileSync(path.join(SITE, 'src', 'pages', 'adapt.astro'), 'utf8');
  assert.ok(adapt.includes('</a>' + '$' + '{ebayNoteHtml(a.url)}'), 'adapter listings must add the short tag after the listing link');
  const kit = fs.readFileSync(path.join(SITE, 'src', 'lib', 'mykit-ui.js'), 'utf8');
  assert.ok(kit.includes('</span>' + '$' + '{ebayNoteHtml(m.usedUrl)}') || kit.includes('</a>' + '$' + '{ebayNoteHtml(m.usedUrl)}'), 'My kit must add the short tag after the used listing link');
  const affiliate = fs.readFileSync(path.join(SITE, 'src', 'lib', 'affiliate.js'), 'utf8');
  assert.ok(affiliate.includes("export const EBAY_AFFILIATE_LABEL = '" + LABEL + "'"), 'short tag text must be the shared label');
  assert.ok(affiliate.includes(PAGE_NOTE), 'page sentence must stay unchanged');
  assert.ok(affiliate.includes(HOW_IT_WORKS), 'page sentence helper must include the How this works link');
});

function findChrome() {
  const candidates = [process.env.CHROME_PATH, 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].filter(Boolean);
  for (const c of candidates) {
    const r = spawnSync(c, ['--version'], { encoding: 'utf8' });
    if (r.status === 0) return c;
  }
  return null;
}

function serve(root) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let f = path.join(root, p);
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function dumpDom(chrome, url) {
  // Async on purpose: a sync call would block this process's static server and Chrome would wait forever.
  return new Promise((resolve, reject) => execFile(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=8000', '--dump-dom', url], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000 }, (err, stdout) => (err ? reject(err) : resolve(stdout))));
}

const chrome = findChrome();
test('client-rendered eBay affiliate links show the short tag in a browser', { skip: chrome ? false : 'no Chrome or Chromium installed' }, async () => {
  ensureBuild();
  const server = await serve(OUT);
  const port = server.address().port;
  try {
    for (const page of ['/?dealer=' + encodeURIComponent('eBay (Canadian sellers)')]) {
      const dom = await dumpDom(chrome, 'http://127.0.0.1:' + port + page);
      const rows = (dom.match(/<tbody>([\s\S]*?)<\/tbody>/) || [])[1] || '';
      const { count, missing } = unlabelledAffiliateLinks(rows);
      assert.ok(count > 0, 'home search should render eBay affiliate links for ' + page);
      assert.deepEqual(missing.slice(0, 10), [], 'home search rendered eBay affiliate links without the short tag');
      assert.equal(countOccurrences(dom, PAGE_NOTE), 1, 'home search page should show the page sentence once');
      assert.ok(HOW_LINK.test(dom), 'home search page should include the How this works link');
    }
  } finally {
    server.close();
  }
});
