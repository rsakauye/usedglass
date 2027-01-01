// Privacy and counting checks for GoatCounter analytics.
// Run: node --test tests/test_analytics.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  shouldSkip,
  cleanReferrer,
  campaignReferrer,
  classifyOutbound,
  searchEventDetail,
  matchCatalog,
  eventPath,
  publicTitle,
  initAnalytics,
  SEARCH_DEBOUNCE_MS,
} from '../site/src/lib/analytics.js';
import { withSiteBuildLock } from './helpers/site_build_lock.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const COUNT_JS = fs.readFileSync(path.join(SITE, 'public', 'analytics-goatcounter.js'), 'utf8');
const DAILY = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'daily.yml'), 'utf8');
const CI = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');

function memoryStorage(init = {}) {
  const data = { ...init };
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: (k) => { delete data[k]; },
  };
}

function loadCountJs({ search = '', pathname = '/', hostname = 'usedglass.ca' } = {}) {
  const sent = [];
  const sandbox = {
    console,
    encodeURIComponent,
    Math,
    setTimeout,
    clearTimeout,
    location: { search, pathname, hostname, protocol: 'https:', hash: '', href: `https://${hostname}${pathname}${search}` },
    navigator: { webdriver: false, sendBeacon: (url) => { sent.push(String(url)); return true; } },
    screen: { width: 1280 },
    localStorage: memoryStorage(),
    document: {
      title: 'UsedGlass.ca',
      referrer: 'https://example.com/from?x=1#frag',
      visibilityState: 'visible',
      body: { appendChild() {} },
      querySelector: (sel) => {
        if (String(sel).includes('data-goatcounter')) {
          return { dataset: { goatcounter: 'https://usedglass.goatcounter.com/count', goatcounterSettings: '{"no_onload":true}' } };
        }
        return null;
      },
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: (tag) => {
        const el = { style: {}, setAttribute() {}, addEventListener() {}, hostname: '', pathname: '/' };
        if (String(tag).toLowerCase() === 'a') {
          Object.defineProperty(el, 'href', {
            set(v) {
              try { const u = new URL(v, 'https://usedglass.ca/'); el.hostname = u.hostname; el.pathname = u.pathname; el.search = u.search; } catch {}
            },
            get() { return ''; },
          });
        }
        return el;
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.parent = sandbox;
  vm.runInNewContext(COUNT_JS, sandbox);
  return { gc: sandbox.window.goatcounter, sent, sandbox };
}

function fakeAnchor({ href, dealer, placement, affiliate, model } = {}) {
  const attrs = {
    href,
    'data-dealer': dealer || null,
    'data-placement': placement || null,
    'data-affiliate': affiliate || null,
    'data-model': model || null,
  };
  return {
    href,
    getAttribute: (k) => attrs[k] || null,
  };
}

class FakeEl {
  constructor(tag, doc) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.ownerDocument = doc;
    this.attrs = {};
    this.children = [];
    this.listeners = {};
    this.classList = {
      contains: (c) => String(this.attrs.class || '').split(/\s+/).includes(c),
    };
    this.style = {};
    this.value = '';
    this.dataset = {};
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
  }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatch(type, event) {
    for (const fn of this.listeners[type] || []) fn(event);
  }
  appendChild(child) { this.children.push(child); child.parentNode = this; return child; }
  querySelector(sel) {
    if (sel.startsWith('[name="') && sel.endsWith('"]')) {
      const name = sel.slice(7, -2);
      return this.children.find((c) => c.attrs.name === name) || null;
    }
    return null;
  }
  closest(sel) {
    if (sel === 'a[href]' && this.tagName === 'A' && this.attrs.href) return this;
    return this.parentNode && this.parentNode.closest ? this.parentNode.closest(sel) : null;
  }
  checkValidity() { return this.valid !== false; }
}

function makeDom({ hostname = 'usedglass.ca', search = '', pathname = '/', webdriver = false, gpc = false, dnt = null, skipgc = null } = {}) {
  const listeners = {};
  const ids = {};
  const doc = {
    title: 'UsedGlass.ca',
    referrer: 'https://news.example/path?utm=1#x',
    readyState: 'complete',
    listeners,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    dispatch(type, event) { for (const fn of listeners[type] || []) fn(event); },
    getElementById: (id) => ids[id] || null,
    createElement: (tag) => new FakeEl(tag, doc),
    body: null,
    documentElement: null,
  };
  doc.body = new FakeEl('body', doc);
  doc.documentElement = doc.body;
  const storage = memoryStorage(skipgc ? { skipgc } : {});
  const win = {
    document: doc,
    location: { hostname, search, pathname, hash: '' },
    navigator: { webdriver, globalPrivacyControl: gpc, doNotTrack: dnt },
    localStorage: storage,
    goatcounter: null,
  };
  win.window = win;
  return { win, doc, ids, storage };
}

test('vendored count.js keeps the ISC licence and never sends location.search', () => {
  assert.match(COUNT_JS, /ISC license/);
  assert.match(COUNT_JS, /478f026eb9deacb9378a46b96db72e11e9f20557/);
  assert.doesNotMatch(COUNT_JS, /q:\s*location\.search/);
  assert.match(COUNT_JS, /q:\s*campaign_query\(\)/);
  const typed = 'sony-a7-secret-query';
  const { gc } = loadCountJs({ search: `?q=${typed}&cat=lens#hash` });
  const data = gc.get_data({ path: '/' });
  assert.equal(data.q, '');
  assert.equal(JSON.stringify(data).includes(typed), false);
  const fallback = gc.get_data({});
  assert.equal(String(fallback.p).includes(typed), false);
  assert.equal(fallback.p, '/');
  const campaign = loadCountJs({ search: '?q=typed-text&utm_campaign=weekly-1' }).gc.get_data({});
  assert.equal(campaign.q, 'utm_campaign=weekly-1');
  assert.equal(JSON.stringify(campaign).includes('typed-text'), false);
  const bad = loadCountJs({ search: '?utm_campaign=weekly 1&q=nope' }).gc.get_data({});
  assert.equal(bad.q, '');
  const unknown = loadCountJs({ search: '?utm_campaign=spring-sale' }).gc.get_data({ title: undefined });
  assert.equal(unknown.q, '');
  assert.equal(unknown.t, 'UsedGlass.ca');
});

test('count.js path fallback uses pathname only', () => {
  const { gc, sandbox } = loadCountJs({ search: '?q=secret-search', pathname: '/deals/' });
  sandbox.document.querySelector = (sel) => {
    if (String(sel).includes('canonical')) return { href: 'https://usedglass.ca/deals/?q=secret-search' };
    if (String(sel).includes('data-goatcounter')) {
      return { dataset: { goatcounter: 'https://usedglass.goatcounter.com/count' } };
    }
    return null;
  };
  const url = gc.url({ path: undefined });
  assert.equal(String(url).includes('secret-search'), false);
  assert.match(String(url), /p=%2Fdeals%2F|p=\/deals\//);
});

test('skip counting on previews, webdriver, DNT, GPC and opt-out', () => {
  const storage = memoryStorage();
  const nav = { webdriver: false, globalPrivacyControl: false, doNotTrack: null };
  assert.equal(shouldSkip({ hostname: 'usedglass.ca', nav, storage }), false);
  assert.equal(shouldSkip({ hostname: 'localhost', nav, storage }), true);
  assert.equal(shouldSkip({ hostname: 'usedglass.pages.dev', nav, storage }), true);
  assert.equal(shouldSkip({ hostname: 'rsakauye.github.io', nav, storage }), true);
  assert.equal(shouldSkip({ hostname: 'usedglass.ca', nav: { ...nav, webdriver: true }, storage }), true);
  assert.equal(shouldSkip({ hostname: 'usedglass.ca', nav: { ...nav, globalPrivacyControl: true }, storage }), true);
  assert.equal(shouldSkip({ hostname: 'usedglass.ca', nav: { ...nav, doNotTrack: '1' }, storage }), true);
  assert.equal(shouldSkip({ hostname: 'usedglass.ca', nav, storage: memoryStorage({ skipgc: 't' }) }), true);
});

test('referrers drop paths and fragments; campaigns use an allowlisted value', () => {
  assert.equal(cleanReferrer('https://news.example/story?id=9#comments', 'usedglass.ca'), 'https://news.example');
  assert.equal(cleanReferrer('https://usedglass.ca/model/sony-a7/?q=typed#x', 'usedglass.ca'), '/model/sony-a7/');
  assert.equal(campaignReferrer('?utm_campaign=weekly-1&q=typed'), 'newsletter:weekly-1');
  assert.equal(campaignReferrer('?utm_campaign=welcome'), 'newsletter:welcome');
  assert.equal(campaignReferrer('?utm_campaign=weekly 1'), '');
  assert.equal(campaignReferrer('?utm_campaign=spring-sale'), '');
  assert.equal(campaignReferrer('?q=typed'), '');
});

test('dealer and affiliate clicks are classified once, without the listing URL', () => {
  const dealer = classifyOutbound(fakeAnchor({
    href: 'https://www.mcbaincamera.com/item?id=1#photo',
    dealer: 'McBain Camera',
    placement: 'model-page',
  }), { pathname: '/model/sony-a7/' });
  assert.deepEqual(dealer, { name: 'dealer-click', detail: 'mcbain-camera/model-page' });

  const ebay = classifyOutbound(fakeAnchor({
    href: 'https://www.ebay.ca/itm/123?campid=5339231596&mkcid=1&mkevt=1',
    dealer: 'eBay',
    placement: 'home-search',
  }), { pathname: '/' });
  assert.deepEqual(ebay, { name: 'affiliate-click', detail: 'ebay/home-search' });

  const amazon = classifyOutbound(fakeAnchor({
    href: 'https://www.amazon.ca/s?k=Sony+A7&tag=usedglass-20',
    affiliate: 'amazon',
    placement: 'model-page',
  }), { pathname: '/model/sony-a7/' });
  assert.deepEqual(amazon, { name: 'affiliate-click', detail: 'amazon/model-page' });

  const internal = classifyOutbound(fakeAnchor({ href: 'https://usedglass.ca/deals/' }), { pathname: '/' });
  assert.equal(internal, null);
});

test('search events keep a matched catalog key and never the typed text', () => {
  const catalog = [
    { term: 'Sony', key: 'Sony' },
    { term: 'Sony A7 III', key: 'camera-sony-a7-iii' },
    { term: 'Sony E', key: 'Sony E' },
  ];
  assert.equal(matchCatalog('Sony A7 III', catalog), 'camera-sony-a7-iii');
  const matched = searchEventDetail({ resultCount: 4, query: 'Sony A7 III', catalog });
  assert.equal(matched, 'results/camera-sony-a7-iii');
  const other = searchEventDetail({ resultCount: 0, query: 'my secret lens hunt', catalog });
  assert.equal(other, 'zero-results/other');
  assert.equal(other.includes('secret'), false);
  assert.equal(eventPath('search', other), 'search/zero-results/other');
});

test('initAnalytics sends nothing on preview hosts, webdriver, DNT, GPC or opt-out', () => {
  for (const cfg of [
    { hostname: 'rsakauye.github.io' },
    { hostname: 'usedglass.pages.dev' },
    { hostname: 'localhost' },
    { hostname: 'usedglass.ca', webdriver: true },
    { hostname: 'usedglass.ca', dnt: '1' },
    { hostname: 'usedglass.ca', gpc: true },
    { hostname: 'usedglass.ca', skipgc: 't' },
  ]) {
    const { win, doc } = makeDom(cfg);
    const result = initAnalytics({ win, doc, code: 'usedglass', scriptSrc: '/analytics-goatcounter.js' });
    assert.equal(result.enabled, false, JSON.stringify(cfg));
    assert.equal(doc.body.children.length, 0, JSON.stringify(cfg));
    win.ugTrack('dealer-click', 'mcbain/home-search');
  }
});

test('enabled tracker queues one event per click and strips private fields', async () => {
  const { win, doc, ids } = makeDom({ hostname: 'usedglass.ca', search: '?q=typed-secret&utm_campaign=weekly-1' });
  ids.f = new FakeEl('form', doc);
  ids.q = new FakeEl('input', doc);
  ids.q.value = 'typed-secret';
  ids.count = { textContent: '0 matching listings' };
  win.ugSearchCatalog = [{ term: 'Sony A7 III', key: 'camera-sony-a7-iii' }];
  const counts = [];
  const result = initAnalytics({ win, doc, code: 'usedglass', scriptSrc: '/analytics-goatcounter.js' });
  assert.equal(result.enabled, true);
  assert.equal(doc.body.children.length, 1);
  const script = doc.body.children[0];
  assert.equal(script.getAttribute('data-goatcounter'), 'https://usedglass.goatcounter.com/count');
  win.goatcounter = { count: (vars) => counts.push(vars) };
  result.flush();
  assert.equal(counts.length, 1);
  assert.equal(counts[0].path, '/');
  assert.equal(counts[0].title, publicTitle('/'));
  assert.equal(counts[0].referrer, 'newsletter:weekly-1');
  assert.equal(JSON.stringify(counts[0]).includes('typed-secret'), false);

  const link = new FakeEl('a', doc);
  link.setAttribute('href', 'https://www.mcbaincamera.com/x?email=person@example.com#frag');
  link.setAttribute('data-dealer', 'McBain Camera');
  link.setAttribute('data-placement', 'home-search');
  doc.dispatch('click', { type: 'click', button: 0, target: link });
  assert.equal(counts.filter((c) => c.event).length, 1);
  doc.dispatch('auxclick', { type: 'auxclick', button: 1, target: link });
  assert.equal(counts.filter((c) => c.event).length, 2);
  assert.equal(counts[1].path, 'dealer-click/mcbain-camera/home-search');
  assert.equal(counts[1].referrer, 'site');
  assert.equal(counts[1].no_session, true);
  const blob = JSON.stringify(counts);
  assert.equal(blob.includes('person@example.com'), false);
  assert.equal(blob.includes('mcbaincamera.com'), false);
  assert.equal(blob.includes('#frag'), false);
  assert.equal(blob.includes('typed-secret'), false);

  const form = new FakeEl('form', doc);
  form.setAttribute('class', 'nl-form');
  form.setAttribute('data-placement', 'model-page');
  const email = new FakeEl('input', doc);
  email.setAttribute('name', 'email_address');
  email.value = 'person@example.com';
  const model = new FakeEl('input', doc);
  model.setAttribute('name', 'fields[model_key]');
  model.value = 'camera-sony-a7-iii';
  form.children.push(email, model);
  form.querySelector = (sel) => (sel.includes('model_key') ? model : null);
  doc.dispatch('submit', { target: form });
  const alert = counts.find((c) => String(c.path).startsWith('alert-submit/'));
  assert.equal(alert.path, 'alert-submit/price-alert/model-page');
  assert.equal(JSON.stringify(alert).includes('person@example.com'), false);

  win.ugSearchCount = 0;
  doc.dispatch('ug:search', { detail: { q: 'typed-secret', n: 0, rows: [] } });
  const firstSearch = counts.filter((c) => String(c.path).startsWith('search/'));
  assert.equal(firstSearch.length, 1);
  assert.equal(firstSearch[0].path, 'search/zero-results/other');
  ids.q.value = 'x';
  ids.f.dispatch('input', {});
  ids.q.value = 'xy';
  ids.f.dispatch('input', {});
  ids.q.value = 'Sony A7 III';
  win.ugSearchCount = 3;
  ids.f.dispatch('input', {});
  await new Promise((r) => setTimeout(r, SEARCH_DEBOUNCE_MS + 80));
  const searches = counts.filter((c) => String(c.path).startsWith('search/'));
  assert.equal(searches.length, 2);
  assert.equal(searches[1].path, 'search/results/camera-sony-a7-iii');
  assert.equal(JSON.stringify(counts).includes('typed-secret'), false);
  assert.equal(JSON.stringify(counts).includes('Sony A7 III'), false);
});

test('workflow enables GoatCounter only on the Cloudflare Pages build', () => {
  const preview = DAILY.split('Build site (GitHub Pages preview base path)')[1].split('Publish preview')[0];
  const prod = DAILY.split('Build site for Cloudflare Pages (root base path)')[1].split('IndexNow snapshot')[0];
  assert.equal(preview.includes('PUBLIC_GOATCOUNTER_CODE'), false);
  assert.equal(preview.includes('GOATCOUNTER_CODE'), false);
  assert.match(prod, /PUBLIC_GOATCOUNTER_CODE:\s*\$\{\{\s*vars\.GOATCOUNTER_CODE \|\| 'usedglass'\s*\}\}/);
  assert.equal(CI.includes('PUBLIC_GOATCOUNTER_CODE'), false);
  assert.match(DAILY, /tests\/test_analytics\.mjs/);
});

test('shared kit view sends a fixed public title and no sharer or kit name', () => {
  const { win, doc } = makeDom({ hostname: 'usedglass.ca', pathname: '/kit/' });
  doc.title = "Russ's Wedding kit · UsedGlass.ca";
  const counts = [];
  const result = initAnalytics({ win, doc, code: 'usedglass', scriptSrc: '/analytics-goatcounter.js' });
  win.goatcounter = { count: (vars) => counts.push(vars) };
  result.flush();
  assert.equal(counts.length, 1);
  assert.equal(counts[0].path, '/kit/');
  assert.equal(counts[0].title, 'Shared camera kit · UsedGlass.ca');
  const blob = JSON.stringify(counts[0]);
  assert.equal(blob.includes('Russ'), false);
  assert.equal(blob.includes('Wedding'), false);
  assert.equal(publicTitle('/kit/'), 'Shared camera kit · UsedGlass.ca');
  assert.equal(publicTitle('/newsletter/'), 'Newsletter · UsedGlass.ca');
  assert.equal(publicTitle('/new/'), 'New listings · UsedGlass.ca');
  assert.equal(fs.readFileSync(path.join(SITE, 'src', 'lib', 'analytics.js'), 'utf8').includes('doc.title'), false);
});

test('privacy page source describes GoatCounter and keeps the search promise', () => {
  const privacy = fs.readFileSync(path.join(SITE, 'src', 'pages', 'privacy.astro'), 'utf8');
  assert.equal(privacy.includes('Cloudflare Web Analytics'), false);
  assert.match(privacy, /GoatCounter/);
  assert.match(privacy, /Finland and Germany/);
  assert.match(privacy, /Effective January 1, 2027/);
  assert.match(privacy, /Unmatched free text never leaves the browser/);
  assert.match(privacy, /exactly match a known catalog item/);
  assert.match(privacy, /does not send the sharer's display name or the kit name/);
  assert.equal(privacy.includes("What you type isn't sent to us"), false);
  assert.match(privacy, /never includes the email address/);
  assert.match(privacy, /skipgc/);
  assert.match(privacy, /ug-analytics-optout/);
  assert.equal(privacy.includes('\u2014'), false);
});

test('site build lock is per checkout and clears a stale pid', () => {
  const lock = path.join(SITE, '.site-build-lock-test');
  fs.writeFileSync(lock, '999999 1');
  let ran = false;
  withSiteBuildLock(() => { ran = true; }, lock);
  assert.equal(ran, true);
  assert.equal(fs.existsSync(lock), false);
  assert.equal(fs.readFileSync(path.join(ROOT, 'tests', 'helpers', 'site_build_lock.mjs'), 'utf8').includes("site', '.site-build.lock'"), true);
});

test('site build lock waits on an unreadable holder', async () => {
  const lock = path.join(SITE, '.site-build-lock-unreadable');
  fs.writeFileSync(lock, '');
  const helper = path.join(ROOT, 'tests', 'helpers', 'site_build_lock.mjs');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { withSiteBuildLock } from ${JSON.stringify(helper)};
    withSiteBuildLock(() => {}, ${JSON.stringify(lock)});
  `], { stdio: 'ignore' });
  const exited = new Promise((resolve, reject) => {
    child.on('exit', resolve);
    child.on('error', reject);
  });
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(child.exitCode, null, 'waiter should still be blocked on an unreadable lock');
  assert.equal(fs.existsSync(lock), true);
  fs.unlinkSync(lock);
  assert.equal(await exited, 0);
  assert.equal(fs.existsSync(lock), false);
});

test('analytics component loads only when the site code is set', () => {
  const analytics = fs.readFileSync(path.join(SITE, 'src', 'components', 'Analytics.astro'), 'utf8');
  const base = fs.readFileSync(path.join(SITE, 'src', 'layouts', 'Base.astro'), 'utf8');
  const model = fs.readFileSync(path.join(SITE, 'src', 'pages', 'model', '[key].astro'), 'utf8');
  const table = fs.readFileSync(path.join(SITE, 'src', 'components', 'ListingTable.astro'), 'utf8');
  assert.match(analytics, /PUBLIC_GOATCOUNTER_CODE/);
  assert.match(analytics, /\{code && \(/);
  assert.match(analytics, /analytics-goatcounter\.js/);
  assert.match(base, /<Analytics \/>/);
  assert.match(model, /data-affiliate="amazon"/);
  assert.match(model, /placement="model-page"/);
  assert.match(table, /data-dealer=\{l\.dealer\}/);
  assert.match(table, /data-placement=\{placement\}/);
});
