// Monthly report builder: reads permanent per-model history, excludes paused dealers,
// and handles missing days plus the seed-to-live boundary around 2026-12-31 / 2027-01-01.
// Run: node --test tests/test_reports.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');
const REPORTS = path.join(SITE, 'src/lib/reports.js');

const PAUSED_NAMES = [
  'Plot Camera',
  'Camera Traders',
  'Maple Camera Co.',
  'Gosselin Photo',
  'Camera Trading Company',
  'Downtown Camera',
  'McBain Camera',
];

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj));
}

function dealerInfo() {
  return {
    beauphoto: { name: 'Beau Photo' },
    camtec: { name: 'Camtec Photo' },
    ebay: { name: 'eBay (Canadian sellers)' },
    mcbain: { name: 'McBain Camera', paused: 'paused (site unavailable)' },
    plotcamera: { name: 'Plot Camera', paused: 'paused (source paused)' },
    downtowncamera: { name: 'Downtown Camera', paused: 'paused (permission pending)' },
    gosselin: { name: 'Gosselin Photo', paused: 'paused (permission pending)' },
    cameratraders: { name: 'Camera Traders', paused: 'paused (source paused)' },
    maplecamera: { name: 'Maple Camera Co.', paused: 'paused (source paused)' },
    cameratrading: { name: 'Camera Trading Company', paused: 'paused (permission pending)' },
  };
}

function historyRow(median, min, max, listings, dealers) {
  return [median, min, max, min, max, listings, dealers];
}

function makeFixture({ liveHistory, seedHistory, snapshots, state, listings, listingMap, seedMap, metaDate }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ug-reports-'));
  const data = path.join(dir, 'data');
  const seed = path.join(dir, 'data-seed');
  fs.mkdirSync(path.join(data, 'history'), { recursive: true });
  fs.mkdirSync(seed, { recursive: true });

  writeJson(path.join(data, 'meta.json'), {
    date: metaDate || '2027-01-01',
    dealers: {},
    dealer_info: dealerInfo(),
  });
  writeJson(path.join(data, 'models.json'), {
    'camera-fujifilm-xt5': {
      key: 'camera-fujifilm-xt5',
      name: 'Fujifilm X-T5',
      category: 'camera',
      brand: 'Fujifilm',
      listing_ids: ['beauphoto-aaaaaaaaaa'],
    },
  });
  writeJson(path.join(data, 'model-seen.json'), { retain_days: 90, models: {} });
  writeJson(path.join(data, 'listings.json'), listings || [
    {
      id: 'beauphoto-aaaaaaaaaa',
      dealer_id: 'beauphoto',
      dealer: 'Beau Photo',
      title: 'Fujifilm X-T5 body',
      model_key: 'camera-fujifilm-xt5',
      model_name: 'Fujifilm X-T5',
      price_cad: 2100,
      url: 'https://example.test/xt5',
    },
  ]);
  writeJson(path.join(data, 'state.json'), state || {
    'beauphoto-aaaaaaaaaa': { mk: 'camera-fujifilm-xt5', ls: '2027-01-01' },
    'mcbain-bbbbbbbbbb': { mk: 'camera-fujifilm-xt5', ls: '2027-01-01' },
  });
  for (const [date, prices] of Object.entries(snapshots || {})) {
    writeJson(path.join(data, 'history', `${date}.json`), { date, prices });
  }
  if (liveHistory) writeJson(path.join(data, 'model-history.json'), liveHistory);
  if (listingMap) writeJson(path.join(data, 'listing-model-map.json'), listingMap);
  if (seedHistory) writeJson(path.join(seed, 'model-history-backfill.json'), seedHistory);
  if (seedMap) writeJson(path.join(seed, 'listing-model-map.json'), seedMap);
  return { dir, data, seed };
}

function loadReports(dataDir, seedDir) {
  const script = `
    process.env.DATA_DIR = ${JSON.stringify(dataDir)};
    process.env.SEED_DIR = ${JSON.stringify(seedDir)};
    const { getReports } = await import(${JSON.stringify(REPORTS)});
    process.stdout.write(JSON.stringify(getReports()));
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: SITE,
    encoding: 'utf8',
    env: { ...process.env, DATA_DIR: dataDir, SEED_DIR: seedDir },
  });
  if (run.status !== 0) {
    throw new Error(`getReports failed (${run.status}): ${run.stderr || run.stdout}`);
  }
  return JSON.parse(run.stdout);
}

function reportText(reports) {
  return JSON.stringify(reports);
}

test('monthly reports read permanent per-model history, not pruned snapshots or state', () => {
  const fx = makeFixture({
    snapshots: {
      '2026-12-15': { 'beauphoto-aaaaaaaaaa': 9999, 'mcbain-bbbbbbbbbb': 50 },
    },
    state: {
      'beauphoto-aaaaaaaaaa': { mk: 'camera-fujifilm-xt5', ls: '2026-12-15' },
    },
    liveHistory: {
      days: {
        '2026-12-15': {
          'camera-fujifilm-xt5': historyRow(1800, 1700, 1900, 2, 1),
        },
      },
    },
    listingMap: {
      listings: {
        'beauphoto-aaaaaaaaaa': 'camera-fujifilm-xt5',
        'mcbain-bbbbbbbbbb': 'camera-fujifilm-xt5',
      },
    },
    metaDate: '2026-12-15',
  });
  const reports = loadReports(fx.data, fx.seed);
  assert.equal(reports.length, 1);
  const r = reports[0];
  assert.equal(r.ym, '2026-12');
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].key, 'camera-fujifilm-xt5');
  assert.equal(r.rows[0].median, 1800);
  assert.equal(r.rows[0].low, 1700);
  assert.equal(r.rows[0].high, 1900);
  assert.notEqual(r.rows[0].median, 9999);
  const src = fs.readFileSync(REPORTS, 'utf8');
  assert.match(src, /model-history\.json/);
  assert.equal(src.includes('state.json'), false, 'reports must not read pruned state.json');
  assert.equal(/data\/history|HIST\b/.test(src), false, 'reports must not read short-lived daily snapshots');
});

test('paused dealers never appear in monthly report output', () => {
  const fx = makeFixture({
    listings: [
      {
        id: 'beauphoto-aaaaaaaaaa',
        dealer_id: 'beauphoto',
        dealer: 'Beau Photo',
        title: 'Fujifilm X-T5 body',
        model_key: 'camera-fujifilm-xt5',
        model_name: 'Fujifilm X-T5',
        price_cad: 1800,
        url: 'https://example.test/xt5',
      },
      {
        id: 'mcbain-bbbbbbbbbb',
        dealer_id: 'mcbain',
        dealer: 'McBain Camera',
        title: 'Fujifilm X-T5 body',
        model_key: 'camera-fujifilm-xt5',
        model_name: 'Fujifilm X-T5',
        price_cad: 900,
        url: 'https://example.test/paused',
      },
      {
        id: 'plotcamera-cccccccccc',
        dealer_id: 'plotcamera',
        dealer: 'Plot Camera',
        title: 'Fujifilm X-T5 body',
        model_key: 'camera-fujifilm-xt5',
        model_name: 'Fujifilm X-T5',
        price_cad: 850,
        url: 'https://example.test/plot',
      },
    ],
    liveHistory: {
      days: {
        '2026-12-20': {
          'camera-fujifilm-xt5': historyRow(1800, 1750, 1850, 2, 1),
        },
        '2026-12-21': {
          'camera-fujifilm-xt5': historyRow(1700, 1650, 1750, 2, 1),
        },
      },
    },
    listingMap: {
      listings: {
        'beauphoto-aaaaaaaaaa': 'camera-fujifilm-xt5',
        'mcbain-bbbbbbbbbb': 'camera-fujifilm-xt5',
        'plotcamera-cccccccccc': 'camera-fujifilm-xt5',
        'gosselin-dddddddddd': 'camera-fujifilm-xt5',
      },
    },
    snapshots: {
      '2026-12-20': {
        'beauphoto-aaaaaaaaaa': 1800,
        'mcbain-bbbbbbbbbb': 900,
        'plotcamera-cccccccccc': 850,
      },
      '2026-12-21': {
        'beauphoto-aaaaaaaaaa': 1700,
        'mcbain-bbbbbbbbbb': 800,
      },
    },
    metaDate: '2026-12-21',
  });
  const reports = loadReports(fx.data, fx.seed);
  assert.equal(reports.length, 1);
  const text = reportText(reports);
  for (const name of PAUSED_NAMES) {
    assert.equal(text.includes(name), false, `paused dealer ${name} must not appear in report output`);
  }
  assert.ok(reports[0].dealers.includes('Beau Photo'));
  for (const drop of reports[0].drops) {
    assert.equal(PAUSED_NAMES.includes(drop.dealer), false);
  }
});

test('a month spanning the seed-to-live boundary around Dec 31 2026 and Jan 1 2027 works', () => {
  const fx = makeFixture({
    seedHistory: {
      days: {
        '2026-12-30': { 'camera-fujifilm-xt5': historyRow(2000, 1900, 2100, 2, 1) },
        '2026-12-31': { 'camera-fujifilm-xt5': historyRow(1950, 1850, 2050, 2, 1) },
      },
    },
    liveHistory: {
      days: {
        '2026-12-31': { 'camera-fujifilm-xt5': historyRow(1950, 1850, 2050, 2, 1) },
        '2027-01-01': { 'camera-fujifilm-xt5': historyRow(1880, 1800, 1960, 3, 2) },
      },
    },
    listingMap: { listings: { 'beauphoto-aaaaaaaaaa': 'camera-fujifilm-xt5' } },
    metaDate: '2027-01-01',
  });
  const reports = loadReports(fx.data, fx.seed);
  const byMonth = Object.fromEntries(reports.map((r) => [r.ym, r]));
  assert.ok(byMonth['2026-12'], 'December report is built from seed days');
  assert.ok(byMonth['2027-01'], 'January report is built from the live day');
  assert.equal(byMonth['2026-12'].from, '2026-12-30');
  assert.equal(byMonth['2026-12'].to, '2026-12-31');
  assert.equal(byMonth['2026-12'].daysCount, 2);
  assert.equal(byMonth['2026-12'].rows[0].median, 1950);
  assert.equal(byMonth['2026-12'].rows[0].low, 1850);
  assert.equal(byMonth['2026-12'].rows[0].high, 2100);
  assert.equal(byMonth['2027-01'].from, '2027-01-01');
  assert.equal(byMonth['2027-01'].to, '2027-01-01');
  assert.equal(byMonth['2027-01'].rows[0].median, 1880);
  assert.equal(byMonth['2027-01'].complete, false);
  assert.equal(byMonth['2026-12'].complete, true);
});

test('a finished month stays complete when meta.date is older than the history', () => {
  const fx = makeFixture({
    liveHistory: {
      days: {
        '2026-11-30': { 'camera-fujifilm-xt5': historyRow(1600, 1500, 1700, 2, 1) },
        '2026-12-31': { 'camera-fujifilm-xt5': historyRow(1700, 1600, 1800, 2, 1) },
      },
    },
    listingMap: { listings: { 'beauphoto-aaaaaaaaaa': 'camera-fujifilm-xt5' } },
    metaDate: '2026-11-08',
  });
  const reports = loadReports(fx.data, fx.seed);
  const byMonth = Object.fromEntries(reports.map((r) => [r.ym, r]));
  assert.equal(byMonth['2026-11'].complete, true);
  assert.equal(byMonth['2026-12'].complete, false);
});

test('months with missing days skip the gaps and do not invent prices', () => {
  const fx = makeFixture({
    liveHistory: {
      days: {
        '2026-11-01': { 'camera-fujifilm-xt5': historyRow(1600, 1500, 1700, 2, 1) },
        '2026-11-03': { 'camera-fujifilm-xt5': historyRow(1620, 1510, 1710, 2, 1) },
      },
    },
    listingMap: { listings: { 'beauphoto-aaaaaaaaaa': 'camera-fujifilm-xt5' } },
    metaDate: '2026-11-03',
  });
  const reports = loadReports(fx.data, fx.seed);
  assert.equal(reports.length, 1);
  const r = reports[0];
  assert.equal(r.from, '2026-11-01');
  assert.equal(r.to, '2026-11-03');
  assert.equal(r.daysCount, 2);
  assert.equal(r.rows[0].low, 1500);
  assert.equal(r.rows[0].high, 1710);
  assert.equal(r.rows[0].median, 1620);
});

test('seed history is used when the live permanent file is not present yet', () => {
  const fx = makeFixture({
    seedHistory: {
      days: {
        '2026-10-17': { 'camera-fujifilm-xt5': historyRow(1400, 1300, 1500, 1, 1) },
      },
    },
    seedMap: { listings: { 'camtec-eeeeeeeeee': 'camera-fujifilm-xt5' } },
    snapshots: {
      '2026-10-17': { 'camtec-eeeeeeeeee': 999 },
    },
    metaDate: '2026-10-17',
  });
  const reports = loadReports(fx.data, fx.seed);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].rows[0].median, 1400);
  assert.notEqual(reports[0].rows[0].median, 999);
});
