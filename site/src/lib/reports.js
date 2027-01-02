// Monthly used-price reports, computed at build time from the permanent daily per-model
// history (data/model-history.json). That file is never pruned. When it is not on disk yet,
// the generated seed at data-seed/model-history-backfill.json fills the same role.
// Pruned listing state and short-lived daily snapshots are not used: state drops listings
// unseen for 120 days, and snapshot rows then lose their model key. Nothing is estimated
// or invented: every number is a summary of prices Canadian dealers showed on a day our
// daily scrape ran.
// The current month refreshes with each daily build; past months keep their numbers.
import fs from 'node:fs';
import path from 'node:path';
import { modelByKey, listings, meta, PAUSED_DEALER_IDS } from './data.js';

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), '..', 'data');
const SEED_DIR = process.env.SEED_DIR || path.resolve(DATA_DIR, '..', 'data-seed');
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };

class ReportDataError extends Error {}

// Live permanent files: missing is OK (seed fallback). Present but unreadable or malformed fails the build.
function readLiveObject(file, label) {
  if (!fs.existsSync(file)) return null;
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new ReportDataError(`${label} exists but cannot be read (${err.message}). Refusing to fall back to the seed.`);
  }
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch (err) {
    throw new ReportDataError(`${label} exists but is not valid JSON (${err.message}). Refusing to fall back to the seed.`);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new ReportDataError(`${label} exists but is not a JSON object. Refusing to fall back to the seed.`);
  }
  return obj;
}

// Which reports to publish each month. Add a line to add a report.
export const REPORT_TOPICS = [
  { brand: 'Fujifilm', category: 'camera', slug: 'used-fujifilm-camera-prices', title: 'Used Fujifilm camera prices in Canada', noun: 'Fujifilm camera bodies' },
];
const ROW_FIELDS = ['median', 'min', 'max', 'p25', 'p75', 'listing_count', 'dealer_count'];
const round = (v) => (v == null ? null : Math.round(v * 100) / 100);
const monthLabel = (ym) => new Date(ym + '-15T12:00:00Z').toLocaleDateString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayLabel = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

const dealerIdFromListingId = (id) => String(id || '').split('-')[0];
const pausedNames = new Set(
  Object.entries(meta.dealer_info || {})
    .filter(([id, info]) => PAUSED_DEALER_IDS.has(id) || info?.paused)
    .map(([, info]) => info?.name)
    .filter(Boolean),
);

function isPausedDealer(dealerId, dealerName) {
  return PAUSED_DEALER_IDS.has(dealerId) || !!meta.dealer_info?.[dealerId]?.paused || pausedNames.has(dealerName);
}

function dealerName(dealerId) {
  return meta.dealer_info?.[dealerId]?.name || dealerId;
}

function unpackRow(row) {
  if (Array.isArray(row) && row.length >= ROW_FIELDS.length) {
    const out = {};
    ROW_FIELDS.forEach((k, i) => { out[k] = row[i]; });
    return out;
  }
  if (row && typeof row === 'object') return row;
  return null;
}

function usableRow(row) {
  const stats = unpackRow(row);
  if (!stats) return null;
  const median = Number(stats.median);
  const min = Number(stats.min);
  const max = Number(stats.max);
  const listingCount = Number(stats.listing_count);
  if (!(median > 0) || !(min > 0) || !(max > 0) || !(listingCount > 0)) return null;
  return { median, min, max, listing_count: listingCount, dealer_count: Number(stats.dealer_count) || 0 };
}

function daysFromBlob(blob) {
  const days = blob && typeof blob === 'object' ? blob.days : null;
  if (!days || typeof days !== 'object') return {};
  const out = {};
  for (const [date, models] of Object.entries(days)) {
    if (!ISO_DAY.test(date) || !models || typeof models !== 'object') continue;
    out[date] = models;
  }
  return out;
}

// Use the live permanent file when it exists. Fall back to the seed only when the live file is absent.
function loadHistoryDays() {
  const livePath = path.join(DATA_DIR, 'model-history.json');
  const live = readLiveObject(livePath, livePath);
  if (live) {
    if (!live.days || typeof live.days !== 'object' || Array.isArray(live.days)) {
      throw new ReportDataError(`${livePath} exists but is missing a valid days object. Refusing to fall back to the seed.`);
    }
    return daysFromBlob(live);
  }
  return daysFromBlob(readJson(path.join(SEED_DIR, 'model-history-backfill.json'), null));
}

function loadListingMap() {
  const livePath = path.join(DATA_DIR, 'listing-model-map.json');
  const live = readLiveObject(livePath, livePath);
  if (live) {
    if (!live.listings || typeof live.listings !== 'object' || Array.isArray(live.listings)) {
      throw new ReportDataError(`${livePath} exists but is missing a valid listings object. Refusing to fall back to the seed.`);
    }
    return live.listings;
  }
  const seed = readJson(path.join(SEED_DIR, 'listing-model-map.json'), null);
  return seed && seed.listings && typeof seed.listings === 'object' && !Array.isArray(seed.listings) ? seed.listings : {};
}

let cache = null;
function load() {
  if (cache) return cache;
  const days = loadHistoryDays();
  const listingMap = loadListingMap();
  const byId = Object.fromEntries(listings.map((l) => [l.id, l]));
  const catalog = readJson(path.join(DATA_DIR, 'models.json'), {});
  const seenRoot = readJson(path.join(DATA_DIR, 'model-seen.json'), {});
  const seen = seenRoot && typeof seenRoot.models === 'object' && seenRoot.models ? seenRoot.models : {};
  cache = { days, listingMap, byId, catalog, seen };
  return cache;
}

function modelName(key, prefix, topic) {
  const { catalog, seen } = load();
  const live = listings.find((l) => l.model_key === key && l.model_name);
  if (modelByKey[key]?.name) return modelByKey[key].name;
  if (catalog[key]?.name) return catalog[key].name;
  if (seen[key]?.name) return seen[key].name;
  if (live?.model_name) return live.model_name;
  const pretty = key.slice(prefix.length).split('-').filter(Boolean).map((part) => part.toUpperCase()).join(' ');
  return pretty ? `${topic.brand} ${pretty}` : key;
}

function addDealerName(names, dealerId, name) {
  if (!dealerId || isPausedDealer(dealerId, name)) return;
  names.add(name || dealerName(dealerId));
}

function monthBounds(ym) {
  const start = `${ym}-01`;
  const endDate = new Date(`${ym}-01T12:00:00Z`);
  endDate.setUTCMonth(endDate.getUTCMonth() + 1);
  endDate.setUTCDate(0);
  return { start, end: endDate.toISOString().slice(0, 10) };
}

function dayStamp(value) {
  if (typeof value !== 'string' || value.length < 10) return null;
  const day = value.slice(0, 10);
  return ISO_DAY.test(day) ? day : null;
}

// A current listing counts for a month when its observed dates overlap that month.
function listingOverlapsMonth(listing, ym) {
  if (!listing) return false;
  const { start, end } = monthBounds(ym);
  const first = dayStamp(listing.first_seen) || dayStamp(listing.fetched_at) || dayStamp(listing.last_ok_fetch);
  const last = dayStamp(listing.last_ok_fetch) || dayStamp(listing.fetched_at) || dayStamp(meta.date) || first;
  if (!first || !last) return false;
  return first <= end && last >= start;
}

// Dealers with a mapped listing for these models on a snapshot day in this month.
// Snapshot files are used only to name dealers, never as the price source.
// If this checkout has no snapshot files for the month, keep only dealers whose
// current listing for those models overlaps the month. Mapped ids with no dated
// listing are left out, so an active dealer with no listing that month is not named.
function dealersForMonth(ym, keys) {
  const { listingMap, byId } = load();
  const wanted = new Set(keys);
  const names = new Set();
  const histDir = path.join(DATA_DIR, 'history');
  let files = [];
  try {
    files = fs.readdirSync(histDir).filter((f) => f.startsWith(ym) && /^\d{4}-\d{2}-\d{2}\.json$/.test(f));
  } catch {}
  if (files.length) {
    for (const file of files) {
      const prices = (readJson(path.join(histDir, file), {}).prices) || {};
      for (const id of Object.keys(prices)) {
        const mk = listingMap[id] || byId[id]?.model_key;
        if (!wanted.has(mk)) continue;
        const dealerId = dealerIdFromListingId(id);
        addDealerName(names, dealerId, byId[id]?.dealer || dealerName(dealerId));
      }
    }
    names.scopedToMonth = true;
    return names;
  }
  for (const listing of listings) {
    const mk = listing.model_key || listingMap[listing.id];
    if (!wanted.has(mk) || !listingOverlapsMonth(listing, ym)) continue;
    addDealerName(names, listing.dealer_id || dealerIdFromListingId(listing.id), listing.dealer);
  }
  names.scopedToMonth = true;
  return names;
}

function peakDailyListings(byModel, inMonth) {
  let peak = 0;
  for (const date of inMonth) {
    let total = 0;
    for (const series of byModel.values()) {
      const hit = series.find((d) => d.date === date);
      if (hit) total += hit.stats.listing_count;
    }
    if (total > peak) peak = total;
  }
  return peak;
}

function build(ym, topic) {
  const { days } = load();
  const inMonth = Object.keys(days).filter((d) => d.startsWith(ym)).sort();
  if (!inMonth.length) return null;
  const prefix = `${topic.category}-${topic.brand.toLowerCase()}-`;
  const lastDay = inMonth.at(-1);
  const byModel = new Map(); // key -> [{date, stats}]
  for (const date of inMonth) {
    const models = days[date] || {};
    for (const [key, raw] of Object.entries(models)) {
      if (!key.startsWith(prefix)) continue;
      const stats = usableRow(raw);
      if (!stats) continue;
      // Under $150 is never a used body from these brands at a dealer; it's an accessory or a typo.
      if (topic.category === 'camera' && stats.median < 150) continue;
      if (!byModel.has(key)) byModel.set(key, []);
      byModel.get(key).push({ date, stats });
    }
  }
  const rows = [];
  const drops = [];
  for (const [key, series] of byModel) {
    series.sort((a, b) => a.date.localeCompare(b.date));
    const last = series.at(-1);
    const first = series[0];
    const m = modelByKey[key];
    const name = modelName(key, prefix, topic);
    const listingsCount = Math.max(...series.map((d) => d.stats.listing_count));
    const onSaleNow = last.date === lastDay ? last.stats.listing_count : 0;
    const low = Math.min(...series.map((d) => d.stats.min));
    const high = Math.max(...series.map((d) => d.stats.max));
    rows.push({
      key, name, hasPage: !!m, listings: listingsCount, onSaleNow,
      median: round(last.stats.median), low: round(low), high: round(high),
    });
    if (last.stats.median < first.stats.median) {
      drops.push({
        key, name, hasPage: !!m,
        from: first.stats.median, to: last.stats.median,
        pct: (last.stats.median - first.stats.median) / first.stats.median,
        onSale: last.date === lastDay,
      });
    }
  }
  rows.sort((a, b) => b.listings - a.listings || (b.median || 0) - (a.median || 0) || a.name.localeCompare(b.name));
  drops.sort((a, b) => a.pct - b.pct);
  const dealerSet = dealersForMonth(ym, rows.map((r) => r.key));
  const dealerNames = [...dealerSet].sort();
  const dealersScopedToMonth = dealerSet.scopedToMonth === true;
  return {
    slug: `${ym}-${topic.slug}`, ym, month: monthLabel(ym), topic,
    title: `${topic.title}, ${monthLabel(ym)}`,
    from: inMonth[0], to: lastDay, fromLabel: dayLabel(inMonth[0]), toLabel: dayLabel(lastDay), daysCount: inMonth.length,
    complete: ym < (Object.keys(days).sort().at(-1) || lastDay).slice(0, 7),
    totals: {
      listings: peakDailyListings(byModel, inMonth),
      models: rows.length,
      dealers: dealerNames.length,
      onSaleNow: rows.reduce((s, r) => s + r.onSaleNow, 0),
      excluded: 0,
    },
    dealers: dealerNames, dealersScopedToMonth, rows, drops: drops.slice(0, 10),
  };
}

let all = null;
export function getReports() {
  if (all) return all;
  const { days } = load();
  const months = [...new Set(Object.keys(days).map((d) => d.slice(0, 7)))].sort().reverse();
  all = months.flatMap((ym) => REPORT_TOPICS.map((t) => build(ym, t))).filter((r) => r && r.rows.length);
  return all;
}
// [path, lastmod] pairs for the sitemap: a report changes only when a new day of data lands in its month.
export function sitemapEntries() {
  const rs = getReports();
  return rs.map((r) => [`reports/${r.slug}/`, r.to]);
}

const ORIGIN = 'https://usedglass.ca';
const ORG = { '@type': 'Organization', '@id': `${ORIGIN}/#org`, name: 'UsedGlass.ca', url: `${ORIGIN}/` };

// Article JSON-LD for a monthly price report. Headline matches the visible h1; dates are the
// first and last tracking days in the report window. BreadcrumbList still comes from the layout.
export function reportJsonLd(r, description) {
  const url = `${ORIGIN}/reports/${r.slug}/`;
  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: r.title,
    description,
    datePublished: r.from,
    dateModified: r.to,
    author: ORG,
    publisher: ORG,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    url,
    image: `${ORIGIN}/og.png`,
    inLanguage: 'en-CA',
  };
}
