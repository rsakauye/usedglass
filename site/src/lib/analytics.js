// Privacy-respecting GoatCounter wrapper. Counts visits and a few named actions
// on usedglass.ca only. Never sends typed search text, emails, saved lists,
// full URLs, query strings or fragments.
import { AMAZON_TAG, isEbayAffiliateUrl } from './affiliate.js';

export const QUEUE_LIMIT = 20;
export const SEARCH_DEBOUNCE_MS = 1500;
export const CAMPAIGN_ALLOWLIST = new Set(['welcome', 'weekly-1']);
export const ENDPOINT_HOST_SUFFIX = '.goatcounter.com';

export function slug(value, max = 48) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max);
}

export function normalizeTerm(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function dntEnabled(nav, win) {
  const v = (nav && (nav.doNotTrack || nav.msDoNotTrack)) || (win && win.doNotTrack);
  return v === '1' || v === 'yes';
}

export function optedOut(storage) {
  try { return !!(storage && storage.getItem('skipgc') === 't'); } catch { return false; }
}

export function shouldSkip({ hostname, nav, win, storage } = {}) {
  if (hostname !== 'usedglass.ca') return true;
  if (!nav) return true;
  if (nav.webdriver) return true;
  if (nav.globalPrivacyControl) return true;
  if (dntEnabled(nav, win)) return true;
  if (optedOut(storage)) return true;
  return false;
}

export function cleanReferrer(referrer, hostname) {
  if (!referrer) return '';
  try {
    const u = new URL(referrer);
    const host = String(hostname || '').replace(/^www\./, '');
    if (u.hostname.replace(/^www\./, '') === host) return u.pathname || '/';
    return u.origin;
  } catch {
    return '';
  }
}

export function campaignFromSearch(search) {
  try {
    const raw = String(search || '');
    const params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
    const c = params.get('utm_campaign') || '';
    return CAMPAIGN_ALLOWLIST.has(c) ? c : '';
  } catch {
    return '';
  }
}

export function campaignReferrer(search) {
  const c = campaignFromSearch(search);
  return c ? 'newsletter:' + c : '';
}

export function isAmazonAffiliateUrl(url, tag = AMAZON_TAG) {
  try {
    const x = new URL(url, 'https://usedglass.ca/');
    if (!/(^|\.)amazon\.ca$/i.test(x.hostname)) return false;
    const t = x.searchParams.get('tag');
    return !!(t && (!tag || t === tag));
  } catch {
    return false;
  }
}

export function inferPlacement(pathname) {
  const p = String(pathname || '/');
  if (p === '/' || p === '') return 'home-search';
  if (p.startsWith('/model/')) return 'model-page';
  if (p.startsWith('/deals')) return 'deals';
  if (p.startsWith('/my') || p.startsWith('/kit')) return 'my-kit';
  if (p.startsWith('/adapt')) return 'adapter';
  if (p.startsWith('/new')) return 'new';
  if (p.startsWith('/drops')) return 'drops';
  if (p.startsWith('/vintage')) return 'vintage';
  if (p.startsWith('/currency')) return 'currency';
  if (p.startsWith('/compare')) return 'compare';
  return 'site';
}

export function classifyOutbound(anchor, { amazonTag = AMAZON_TAG, pathname = '/' } = {}) {
  if (!anchor) return null;
  const href = anchor.href || anchor.getAttribute && anchor.getAttribute('href') || '';
  if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('javascript:')) return null;
  const placement = slug(anchor.getAttribute && anchor.getAttribute('data-placement')) || inferPlacement(pathname);
  const affiliate = (anchor.getAttribute && anchor.getAttribute('data-affiliate')) || '';
  if (affiliate === 'amazon' || isAmazonAffiliateUrl(href, amazonTag)) {
    return { name: 'affiliate-click', detail: 'amazon/' + placement };
  }
  if (affiliate === 'ebay' || isEbayAffiliateUrl(href)) {
    return { name: 'affiliate-click', detail: 'ebay/' + placement };
  }
  const dealer = anchor.getAttribute && anchor.getAttribute('data-dealer');
  if (dealer) return { name: 'dealer-click', detail: slug(dealer) + '/' + placement };
  return null;
}

export function matchCatalog(query, catalog) {
  const n = normalizeTerm(query);
  if (!n || !catalog || !catalog.length) return '';
  for (const item of catalog) {
    if (normalizeTerm(item.term) === n) return slug(item.key || item.term);
  }
  return '';
}

export function catalogFromRows(rows) {
  const seen = new Set();
  const out = [];
  const add = (term, key) => {
    const n = normalizeTerm(term);
    if (!n || seen.has(n)) return;
    seen.add(n);
    out.push({ term, key: key || term });
  };
  for (const r of rows || []) {
    add(r[2], r[2]);
    add(r[3], r[3]);
    add(r[8], r[8]);
    add(r[0], r[8] || r[0]);
  }
  return out;
}

export function searchEventDetail({ resultCount, query, catalog }) {
  const bucket = resultCount > 0 ? 'results' : 'zero-results';
  return bucket + '/' + (matchCatalog(query, catalog) || 'other');
}

export function eventPath(name, detail) {
  const n = slug(name, 40);
  if (!n) return '';
  const parts = String(detail || '').split('/').map((p) => slug(p, 48)).filter(Boolean);
  return parts.length ? n + '/' + parts.join('/') : n;
}

export function publicTitle(pathname) {
  const p = String(pathname || '/');
  if (p === '/' || p === '') return 'UsedGlass.ca: used camera and lens prices in Canada';
  if (p.startsWith('/kit')) return 'Shared camera kit · UsedGlass.ca';
  if (p.startsWith('/my')) return 'My kit · UsedGlass.ca';
  if (p.startsWith('/model/')) return 'Model page · UsedGlass.ca';
  if (p.startsWith('/models')) return 'Model index · UsedGlass.ca';
  if (p.startsWith('/deals')) return 'Deals · UsedGlass.ca';
  if (p.startsWith('/new')) return 'New listings · UsedGlass.ca';
  if (p.startsWith('/drops')) return 'Price drops · UsedGlass.ca';
  if (p.startsWith('/vintage')) return 'Vintage finds · UsedGlass.ca';
  if (p.startsWith('/adapt')) return 'Adapter checker · UsedGlass.ca';
  if (p.startsWith('/compare')) return 'Compare bodies · UsedGlass.ca';
  if (p.startsWith('/currency')) return 'Currency watch · UsedGlass.ca';
  if (p.startsWith('/dealers')) return 'Dealers · UsedGlass.ca';
  if (p.startsWith('/rebates')) return 'Rebates · UsedGlass.ca';
  if (p.startsWith('/events')) return 'Events · UsedGlass.ca';
  if (p.startsWith('/reports')) return 'Price reports · UsedGlass.ca';
  if (p.startsWith('/newsletter')) return 'Newsletter · UsedGlass.ca';
  if (p.startsWith('/privacy')) return 'Privacy policy · UsedGlass.ca';
  if (p.startsWith('/terms')) return 'Terms of use · UsedGlass.ca';
  if (p.startsWith('/about')) return 'About · UsedGlass.ca';
  return 'UsedGlass.ca';
}

export function outboundPayloadSafe(payload, secrets) {
  const s = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return !(secrets || []).some((item) => item && s.includes(item));
}

function endpointFor(code) {
  const c = String(code || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(c)) return '';
  return 'https://' + c + ENDPOINT_HOST_SUFFIX + '/count';
}

export function initAnalytics(opts = {}) {
  const win = opts.win || (typeof window !== 'undefined' ? window : null);
  const doc = opts.doc || (win && win.document) || (typeof document !== 'undefined' ? document : null);
  if (!win || !doc) return { enabled: false };

  const code = String(opts.code || '').trim();
  const endpoint = opts.endpoint || endpointFor(code);
  const scriptSrc = opts.scriptSrc || '/analytics-goatcounter.js';
  const nav = win.navigator || {};
  const storage = (() => { try { return win.localStorage; } catch { return null; } })();
  const loc = win.location || {};
  const initialSearch = String(loc.search || '');
  const initialCampaign = campaignReferrer(initialSearch);

  const state = {
    enabled: false,
    ready: false,
    queue: [],
    pageSent: false,
    compareSent: false,
    lastAdapterPair: '',
    lastSearchSig: '',
    searchTimer: null,
    openedWithSearch: !!initialSearch,
    catalog: [],
  };

  const skip = () => shouldSkip({ hostname: loc.hostname, nav, win, storage });

  function send(vars) {
    try {
      if (skip() || !win.goatcounter || typeof win.goatcounter.count !== 'function') return false;
      win.goatcounter.count(vars);
      return true;
    } catch {
      return false;
    }
  }

  function flush() {
    state.ready = true;
    if (!state.pageSent) {
      state.pageSent = true;
      send({
        path: loc.pathname || '/',
        title: publicTitle(loc.pathname),
        referrer: initialCampaign || cleanReferrer(doc.referrer, loc.hostname),
      });
    }
    const pending = state.queue.splice(0, state.queue.length);
    for (const item of pending) send(item);
  }

  function enqueue(vars) {
    if (skip()) return;
    if (state.ready && win.goatcounter && typeof win.goatcounter.count === 'function') {
      send(vars);
      return;
    }
    if (state.queue.length < QUEUE_LIMIT) state.queue.push(vars);
  }

  function track(name, detail) {
    try {
      if (skip()) return;
      const path = eventPath(name, detail);
      if (!path) return;
      enqueue({
        path,
        title: slug(name, 40) || 'event',
        referrer: 'site',
        event: true,
        no_session: true,
      });
    } catch {}
  }

  win.ugTrack = track;

  if (!code || !endpoint || skip()) {
    win.ugTrack = function () {};
    return { enabled: false, track: win.ugTrack, state };
  }

  state.enabled = true;

  function onOutbound(e) {
    try {
      if (e.type === 'click' && e.button !== 0) return;
      if (e.type === 'auxclick' && e.button !== 1) return;
      const a = e.target && e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      const hit = classifyOutbound(a, { pathname: loc.pathname });
      if (!hit) return;
      track(hit.name, hit.detail);
    } catch {}
  }
  doc.addEventListener('click', onOutbound);
  doc.addEventListener('auxclick', onOutbound);

  doc.addEventListener('submit', (e) => {
    try {
      const form = e.target;
      if (!form || !form.classList || !form.classList.contains('nl-form')) return;
      if (typeof form.checkValidity === 'function' && !form.checkValidity()) return;
      const model = form.querySelector && form.querySelector('[name="fields[model_key]"]');
      const kind = model && model.value ? 'price-alert' : 'newsletter';
      const placement = (form.getAttribute && form.getAttribute('data-placement')) || inferPlacement(loc.pathname);
      track('alert-submit', kind + '/' + placement);
    } catch {}
  });

  function bindCompare() {
    const boxes = [0, 1, 2].map((i) => doc.getElementById('cmp-' + i)).filter(Boolean);
    if (!boxes.length) return;
    const onChange = () => {
      if (state.compareSent) return;
      const n = boxes.filter((el) => el.value).length;
      if (n >= 2) {
        state.compareSent = true;
        track('compare-use', 'changed');
      }
    };
    boxes.forEach((el) => el.addEventListener('change', onChange));
  }

  function bindAdapter() {
    const lens = doc.getElementById('ad-lens');
    const body = doc.getElementById('ad-body');
    if (!lens || !body) return;
    const maybe = () => {
      const L = lens.value, B = body.value;
      if (!L || !B) return;
      const pair = slug(L) + '/' + slug(B);
      if (pair === state.lastAdapterPair) return;
      state.lastAdapterPair = pair;
      track('adapter-check', pair);
    };
    lens.addEventListener('change', maybe);
    body.addEventListener('change', maybe);
    const swap = doc.getElementById('ad-swap');
    if (swap) swap.addEventListener('click', () => setTimeout(maybe, 0));
    maybe();
  }

  function currentSearch() {
    const qEl = doc.getElementById('q');
    const countEl = doc.getElementById('count');
    const q = qEl ? String(qEl.value || '') : '';
    let n = 0;
    if (win.ugSearchCount != null) n = Number(win.ugSearchCount) || 0;
    else if (countEl) {
      const m = String(countEl.textContent || '').replace(/,/g, '').match(/(\d+)/);
      n = m ? Number(m[1]) : 0;
    }
    return { q, n };
  }

  function fireSearch(force) {
    const form = doc.getElementById('f');
    if (!form) return;
    const { q, n } = currentSearch();
    const trimmed = q.trim();
    if (!trimmed && !state.openedWithSearch) return;
    const detail = searchEventDetail({ resultCount: n, query: trimmed, catalog: state.catalog });
    const sig = detail + '|' + n + '|' + normalizeTerm(trimmed);
    if (sig === state.lastSearchSig) return;
    state.lastSearchSig = sig;
    state.openedWithSearch = false;
    track('search', detail);
  }

  function bindSearch() {
    const form = doc.getElementById('f');
    const qEl = doc.getElementById('q');
    if (!form || !qEl) return;
    const schedule = () => {
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(() => fireSearch(false), SEARCH_DEBOUNCE_MS);
    };
    form.addEventListener('input', schedule);
    qEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        clearTimeout(state.searchTimer);
        fireSearch(true);
      }
    });
    doc.addEventListener('ug:search', (e) => {
      try {
        const d = (e && e.detail) || {};
        if (Array.isArray(win.ugSearchCatalog) && win.ugSearchCatalog.length) state.catalog = win.ugSearchCatalog;
        else if (Array.isArray(d.rows)) state.catalog = catalogFromRows(d.rows);
        if (d.n != null) win.ugSearchCount = d.n;
        if (state.openedWithSearch) fireSearch(true);
      } catch {}
    });
  }

  function start() {
    bindCompare();
    bindAdapter();
    bindSearch();
    const s = doc.createElement('script');
    s.async = true;
    s.src = scriptSrc;
    s.setAttribute('data-goatcounter', endpoint);
    s.setAttribute('data-goatcounter-settings', '{"no_onload":true}');
    s.addEventListener('load', flush);
    s.addEventListener('error', () => { state.queue.length = 0; });
    (doc.body || doc.documentElement).appendChild(s);
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start);
  else start();

  return { enabled: true, track, state, flush };
}
