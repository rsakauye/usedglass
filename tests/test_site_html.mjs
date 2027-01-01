// Built-HTML checks: every sitemap model URL is linked from the hub/archive pages,
// and each /reports/... page emits Article JSON-LD next to BreadcrumbList.
// Run: node --test tests/test_site_html.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withSiteBuildLock } from './helpers/site_build_lock.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const DIST = path.join(SITE, 'dist');
const ORIGIN = 'https://usedglass.ca';

function newestMtime(dir, acc = 0) {
  if (!fs.existsSync(dir)) return acc;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    acc = Math.max(acc, st.mtimeMs);
    if (st.isDirectory() && name !== 'dist' && name !== 'node_modules') acc = newestMtime(p, acc);
  }
  return acc;
}

function ensureBuild() {
  const sitemap = path.join(DIST, 'sitemap.xml');
  const stale = !fs.existsSync(sitemap)
    || newestMtime(path.join(SITE, 'src')) > fs.statSync(sitemap).mtimeMs
    || newestMtime(path.join(ROOT, 'data')) > fs.statSync(sitemap).mtimeMs;
  if (!stale) return;
  withSiteBuildLock(() => {
    const sitemapNow = path.join(DIST, 'sitemap.xml');
    const stillStale = !fs.existsSync(sitemapNow)
      || newestMtime(path.join(SITE, 'src')) > fs.statSync(sitemapNow).mtimeMs
      || newestMtime(path.join(ROOT, 'data')) > fs.statSync(sitemapNow).mtimeMs;
    if (!stillStale) return;
    if (!fs.existsSync(path.join(SITE, 'node_modules', '.bin', 'astro'))) {
      execFileSync('npm', ['ci'], { cwd: SITE, stdio: 'inherit' });
    }
    execFileSync('npm', ['run', 'build'], {
      cwd: SITE,
      stdio: 'inherit',
      env: { ...process.env, SITE_URL: ORIGIN, BASE_PATH: '/', PUBLIC_AMAZON_TAG: process.env.PUBLIC_AMAZON_TAG || 'usedglass-20' },
    });
  });
}

function readDist(rel) {
  return fs.readFileSync(path.join(DIST, rel), 'utf8');
}

function hrefs(html) {
  return [...html.matchAll(/\bhref="([^"]+)"/g)].map((m) => m[1]);
}

function modelPath(href) {
  try {
    const u = new URL(href, ORIGIN + '/');
    const m = u.pathname.match(/\/model\/([a-z0-9][a-z0-9_-]*)\/?$/);
    return m ? `model/${m[1]}/` : null;
  } catch {
    return null;
  }
}

function sitemapLocs(xml) {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
}

function ldObjects(html) {
  const out = [];
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    const parsed = JSON.parse(m[1]);
    if (Array.isArray(parsed)) out.push(...parsed);
    else if (parsed && Array.isArray(parsed['@graph'])) out.push(...parsed['@graph']);
    else out.push(parsed);
  }
  return out;
}

function typesOf(node) {
  const t = node && node['@type'];
  return Array.isArray(t) ? t : t ? [t] : [];
}

function visibleH1(html) {
  const m = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  return m ? m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim() : '';
}

ensureBuild();

test('every sitemap model URL is linked from the models hub or archive index', () => {
  const xml = readDist('sitemap.xml');
  const modelUrls = sitemapLocs(xml).filter((loc) => /\/model\/[a-z0-9][a-z0-9_-]*\/$/.test(loc));
  assert.ok(modelUrls.length > 0, 'sitemap lists model URLs');

  const hub = readDist('models/index.html');
  const archive = readDist('models/archive/index.html');
  const vintage = readDist('vintage/index.html');
  assert.match(hub, /href="[^"]*models\/archive\/"/, '/models/ links to the archive index');
  assert.match(vintage, /href="[^"]*models\/archive\/"/, '/vintage/ links to the archive index');

  const linked = new Set();
  for (const html of [hub, archive]) {
    for (const href of hrefs(html)) {
      const p = modelPath(href);
      if (p) linked.add(`${ORIGIN}/${p}`);
    }
  }
  const missing = modelUrls.filter((loc) => !linked.has(loc));
  assert.equal(missing.length, 0, `sitemap-only model URLs: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ` (+${missing.length - 8} more)` : ''}`);
});

test('report pages emit Article JSON-LD alongside BreadcrumbList', () => {
  const reportsDir = path.join(DIST, 'reports');
  const slugs = fs.readdirSync(reportsDir).filter((name) => fs.existsSync(path.join(reportsDir, name, 'index.html')));
  assert.ok(slugs.length > 0, 'at least one report page is built');

  for (const slug of slugs) {
    const html = readDist(`reports/${slug}/index.html`);
    const nodes = ldObjects(html);
    const crumbs = nodes.filter((n) => typesOf(n).includes('BreadcrumbList'));
    const articles = nodes.filter((n) => typesOf(n).some((t) => t === 'Article' || t === 'Report'));
    assert.equal(crumbs.length, 1, `${slug} keeps one BreadcrumbList`);
    assert.equal(articles.length, 1, `${slug} emits one Article or Report`);

    const article = articles[0];
    const h1 = visibleH1(html);
    const url = `${ORIGIN}/reports/${slug}/`;
    assert.equal(article.headline, h1, `${slug} headline matches the visible h1`);
    assert.match(article.datePublished, /^\d{4}-\d{2}-\d{2}/, `${slug} datePublished`);
    assert.match(article.dateModified, /^\d{4}-\d{2}-\d{2}/, `${slug} dateModified`);
    assert.ok(article.dateModified >= article.datePublished, `${slug} dateModified is on or after datePublished`);
    assert.equal(article.description && article.description.length > 20, true, `${slug} has a description`);
    assert.equal(article.url, url, `${slug} url`);
    const main = article.mainEntityOfPage;
    const mainId = typeof main === 'string' ? main : main && (main['@id'] || main.url);
    assert.equal(mainId, url, `${slug} mainEntityOfPage`);

    for (const role of ['author', 'publisher']) {
      const org = article[role];
      assert.equal(org && org['@type'], 'Organization', `${slug} ${role} is an Organization`);
      assert.match(String(org.name || ''), /UsedGlass/, `${slug} ${role} is UsedGlass`);
    }

    const desc = html.match(/<meta name="description" content="([^"]*)"/);
    if (desc)     assert.equal(article.description, desc[1].replace(/&amp;/g, '&'), `${slug} description matches the meta description`);
  }
});

test('default HTML build leaves GoatCounter off and updates the privacy page', () => {
  const home = readDist('index.html');
  const privacy = readDist('privacy/index.html');
  const countJs = fs.readFileSync(path.join(DIST, 'analytics-goatcounter.js'), 'utf8');
  assert.equal(home.includes('goatcounter'), false, 'preview-style build does not load GoatCounter');
  assert.equal(home.includes('Analytics.astro_astro_type_script'), false);
  assert.equal(home.includes('gc.zgo.at'), false);
  assert.equal(privacy.includes('Cloudflare Web Analytics'), false);
  assert.match(privacy, /GoatCounter/);
  assert.match(privacy, /Finland and Germany/);
  assert.match(privacy, /Effective January 1, 2027/);
  assert.match(privacy, /Unmatched free text never leaves the browser/);
  assert.match(privacy, /does not send the sharer's display name or the kit name/);
  assert.match(privacy, /Turn off visit counting in this browser/);
  assert.equal(countJs.includes('q: location.search'), false);
  assert.match(countJs, /ISC license/);
  assert.equal(privacy.includes('\u2014'), false);

  const modelDir = path.join(DIST, 'model');
  const live = fs.readdirSync(modelDir).map((name) => path.join(modelDir, name, 'index.html')).find((p) => fs.existsSync(p) && fs.readFileSync(p, 'utf8').includes('data-affiliate="amazon"'));
  assert.ok(live, 'a live model page tags the Amazon affiliate link');
  const modelHtml = fs.readFileSync(live, 'utf8');
  assert.match(modelHtml, /data-placement="model-page"/);
  assert.match(modelHtml, /data-dealer=/);
  assert.match(home, /data-placement="home-search"/);
});
