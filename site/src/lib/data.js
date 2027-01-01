import fs from 'node:fs';
import path from 'node:path';

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), '..', 'data');

function read(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
  } catch {
    return fallback;
  }
}

export const meta = read('meta.json', { dealers: {}, dealer_info: {} });
// Keep in sync with PAUSED_DEALERS in scraper/dealers.py. Names stay for historical display.
export const PAUSED_DEALER_IDS = new Set([
  'plotcamera', 'cameratraders', 'maplecamera', 'gosselin', 'cameratrading', 'downtowncamera', 'mcbain',
]);
const pausedNames = new Set(
  Object.entries(meta.dealer_info || {})
    .filter(([id, info]) => PAUSED_DEALER_IDS.has(id) || info?.paused)
    .map(([, info]) => info?.name)
    .filter(Boolean),
);
function listingPaused(row) {
  const id = row?.dealer_id || String(row?.id || '').split('-')[0];
  return PAUSED_DEALER_IDS.has(id) || pausedNames.has(row?.dealer);
}
function publishListing(row) {
  const out = { ...row };
  if (out.source === 'dealer' || (out.dealer_id && out.dealer_id !== 'ebay')) out.image = null;
  if (!out.last_ok_fetch) out.last_ok_fetch = out.fetched_at;
  return out;
}
export const listings = read('listings.json', []).filter((row) => !listingPaused(row)).map(publishListing);
const liveById = Object.fromEntries(listings.map((l) => [l.id, l]));
function publishModel(model) {
  const ids = (model.listing_ids || []).filter((id) => liveById[id]);
  const rows = ids.map((id) => liveById[id]);
  const prices = rows.map((r) => r.price_cad).filter((p) => p > 0).sort((a, b) => a - b);
  const solo = rows.filter((r) => !r.bundle).map((r) => r.price_cad).filter((p) => p > 0).sort((a, b) => a - b);
  const medianSrc = solo.length ? solo : prices;
  const mid = medianSrc.length >> 1;
  const median = !medianSrc.length ? null
    : medianSrc.length % 2 ? medianSrc[mid] : (medianSrc[mid - 1] + medianSrc[mid]) / 2;
  return {
    ...model,
    listing_ids: ids,
    count: ids.length,
    min_price: prices.length ? prices[0] : null,
    median_price: median == null ? null : Math.round(median * 100) / 100,
    dealers: [...new Set(rows.map((r) => r.dealer_id).filter(Boolean))].sort(),
  };
}
export const models = Object.fromEntries(
  Object.entries(read('models.json', {}))
    .map(([k, m]) => [k, publishModel(m)])
    .filter(([, m]) => m.count > 0),
);
// Models with no listing today, last matched within retain_days. Identity and the last price/date
// come from data/model-seen.json (written by the scraper from real listings). Not merged into `models`,
// so counts, the A–Z index and the kit catalog stay "for sale today".
const seenRoot = read('model-seen.json', {});
const seenModels = seenRoot && typeof seenRoot.models === 'object' && seenRoot.models ? seenRoot.models : {};
export const retainDays = Number(seenRoot.retain_days) > 0 ? Number(seenRoot.retain_days) : 90;
const KEY_OK = /^[a-z0-9][a-z0-9_-]*$/;
function isoShift(iso, days) {
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  return new Date(t + days * 86400000).toISOString().slice(0, 10);
}
const seenCutoff = meta.date ? isoShift(meta.date, -retainDays) : null;
function dormantFromSeen(key, e) {
  if (!KEY_OK.test(key) || models[key] || !e || typeof e.name !== 'string' || !e.name.trim()) return null;
  if (typeof e.last_seen !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.last_seen)) return null;
  if (seenCutoff && e.last_seen < seenCutoff) return null;
  const lastPrice = typeof e.last_price === 'number' && e.last_price > 0 ? e.last_price : null;
  const row = {
    key, name: e.name.trim(), category: e.category || null, brand: e.brand || null, mount: e.mount || null,
    listing_ids: [], dealers: [], count: 0, min_price: null, median_price: null,
    median_90d: typeof e.median_90d === 'number' && e.median_90d > 0 ? e.median_90d : null,
    observations_90d: Number.isInteger(e.observations_90d) && e.observations_90d > 0 ? e.observations_90d : 0,
    median_90d_as_of: e.median_90d_as_of || e.last_seen, last_seen: e.last_seen, last_price: lastPrice,
    last_price_on: lastPrice && typeof e.last_price_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.last_price_on) ? e.last_price_on : null,
    dormant: true,
  };
  if (typeof e.new_price === 'number' && e.new_price > 0 && typeof e.new_price_url === 'string') {
    row.new_price = e.new_price;
    row.new_price_url = e.new_price_url;
    row.new_price_dealer = e.new_price_dealer || '';
  }
  return row;
}
export const dormantModels = Object.entries(seenModels).map(([k, e]) => dormantFromSeen(k, e)).filter(Boolean);
export const modelPages = [...Object.values(models), ...dormantModels];
export const modelByKey = Object.fromEntries(modelPages.map((m) => [m.key, m]));
const rawChanges = read('changes.json', { new_today: [], price_dropped: [] });
export const changes = {
  ...rawChanges,
  new_today: (rawChanges.new_today || []).filter((id) => liveById[id]),
  price_dropped: (rawChanges.price_dropped || []).filter((row) => liveById[row.id]),
};
// Weekly rollup written by scraper/dropsfeed.py. Missing file (first build after merge) = empty feed.
const rawDrops = { week_start: null, week_end: null, generated_at: null, count: 0, items: [], ...read('biggest-drops.json', {}) };
const dropItems = (rawDrops.items || []).filter((row) => !listingPaused(row) && !pausedNames.has(row.dealer));
export const biggestDrops = { ...rawDrops, items: dropItems, count: dropItems.length };
const rawDeals = read('deals.json', { deals: [], deal_of_the_day: null });
const dealRows = (rawDeals.deals || []).filter((row) => !listingPaused(row) && !pausedNames.has(row.dealer));
const dealOfDay = rawDeals.deal_of_the_day && !listingPaused(rawDeals.deal_of_the_day) && !pausedNames.has(rawDeals.deal_of_the_day.dealer)
  ? rawDeals.deal_of_the_day : (dealRows[0] || null);
export const deals = { ...rawDeals, deals: dealRows, deal_of_the_day: dealOfDay };
export const dotdHistory = read('deal-of-the-day.json', []).filter((row) => !listingPaused(row) && !pausedNames.has(row.dealer));
export const rebates = read('rebates.json', { items: [], manual_check: [] });
export const fx = read('fx.json', { series: {}, latest: {} });
export const currency = read('currency.json', { gaps: [], rate_moved: { items: [] }, fx_latest: {} });
export const modelMeta = read('model-meta.json', { models: {} }).models || {};
export const byId = Object.fromEntries(listings.map((l) => [l.id, l]));

const BASE_URL = (import.meta.env && import.meta.env.BASE_URL) || '/';
export const BASE = BASE_URL.endsWith('/') ? BASE_URL : BASE_URL + '/';
export const u = (p = '') => BASE + String(p).replace(/^\//, '');

export const money = (v) =>
  v == null ? '-' : '$' + Number(v).toLocaleString('en-CA', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });

export function asOf(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('en-CA', {
    timeZone: 'America/Edmonton', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }) + ' MT';
}

export const shortDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Edmonton', month: 'short', day: 'numeric' }) : '');

export const modelUrl = (key) => u(`model/${key}/`);
export const uniqSorted = (arr) => [...new Set(arr.filter(Boolean))].sort((a, b) => a.localeCompare(b));

export const pct = (v, digits = 1) => (v == null ? '-' : (v > 0 ? '+' : '') + (v * 100).toFixed(digits) + '%');
export const scoreLabel = (s) => (s >= 80 ? 'Great' : s >= 65 ? 'Good' : s >= 45 ? 'Fair' : 'Weak');
export const scoreClass = (s) => (s >= 65 ? 'good' : s >= 45 ? '' : 'warn');
