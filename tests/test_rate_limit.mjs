// Rate limiting for Pages Functions: event form, eBay webhook, and later lookup routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLimit } from '../workers/rate-limit/src/index.js';
import worker from '../workers/rate-limit/src/index.js';
import {
  allowRequest, clientKey, limitOrContinue, normalizePath, routeBucket,
} from '../site/functions/_lib/rate-limit.js';
import { onRequest as apiMiddleware } from '../site/functions/api/_middleware.js';
import { onRequest as ebayMiddleware } from '../site/functions/ebay/_middleware.js';
import { onRequestGet, onRequestPost } from '../site/functions/ebay/account-deletion.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = '0123456789abcdefghijklmnopqrstuvwxyzABCD';
const ENDPOINT = 'https://usedglass.ca/ebay/account-deletion';
const CODE = 'c8314a63-6f4f-4f1e-9a6b-2c0d5e7f9a1b';

function limiter(limit) {
  const counts = new Map();
  return {
    counts,
    async limit({ key }) {
      const n = (counts.get(key) || 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  };
}

function mockEnv({ event = 60, eventGlobal = 240, webhook = 600, lookup = 120 } = {}) {
  return {
    EVENT_LIMIT: limiter(event),
    EVENT_GLOBAL_LIMIT: limiter(eventGlobal),
    WEBHOOK_LIMIT: limiter(webhook),
    LOOKUP_LIMIT: limiter(lookup),
  };
}

function serviceBinding(env) {
  return {
    fetch(url, init) {
      return worker.fetch(new Request(url, init), env);
    },
  };
}

async function runMiddleware(handler, { url, method = 'POST', env = {}, accept, ip = '203.0.113.10' }) {
  let nextCalls = 0;
  const headers = { 'cf-connecting-ip': ip };
  if (accept) headers.accept = accept;
  const context = {
    request: new Request(url, { method, headers }),
    env,
    next: async () => {
      nextCalls += 1;
      return new Response('continued', { status: 200 });
    },
  };
  const fn = Array.isArray(handler) ? handler[0] : handler;
  const res = await fn(context);
  return { res, nextCalls };
}

test('route buckets cover the form, webhook, and later lookup paths', () => {
  assert.equal(normalizePath('/api/event/'), '/api/event');
  assert.equal(routeBucket('/api/event'), 'event');
  assert.equal(routeBucket('/api/event/'), 'event');
  assert.equal(routeBucket('/ebay/account-deletion'), 'webhook');
  assert.equal(routeBucket('/ebay/account-deletion/'), 'webhook');
  assert.equal(routeBucket('/api/ebay-lookup'), 'lookup');
  assert.equal(routeBucket('/ebay/browse'), 'lookup');
  assert.equal(routeBucket('/robots.txt'), null);
  assert.equal(routeBucket('/sitemap.xml'), null);
  assert.equal(routeBucket('/events/'), null);
});

test('Pages function routes stay limited to /api and /ebay', () => {
  const routes = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/public/_routes.json'), 'utf8'));
  assert.deepEqual(routes.include, ['/api/*', '/ebay/*']);
  assert.deepEqual(routes.exclude, []);
});

test('client keys are hashed and do not contain the raw IP', async () => {
  const key = await clientKey(new Request('https://usedglass.ca/api/event', {
    headers: { 'cf-connecting-ip': '203.0.113.10' },
  }));
  assert.equal(key.length, 32);
  assert.equal(key.includes('203.0.113.10'), false);
  const again = await clientKey(new Request('https://usedglass.ca/api/event', {
    headers: { 'cf-connecting-ip': '203.0.113.10' },
  }));
  assert.equal(again, key);
});

test('event checks use a per-client cap and a global cap', async () => {
  const env = mockEnv({ event: 2, eventGlobal: 3 });
  assert.equal((await checkLimit(env, 'event', 'aaa')).success, true);
  assert.equal((await checkLimit(env, 'event', 'aaa')).success, true);
  assert.equal((await checkLimit(env, 'event', 'aaa')).success, false);
  assert.equal((await checkLimit(env, 'event', 'bbb')).success, true);
  assert.equal((await checkLimit(env, 'event', 'ccc')).success, false);
});

test('webhook checks share one generous bucket and ignore the caller key', async () => {
  const env = mockEnv({ webhook: 2 });
  assert.equal((await checkLimit(env, 'webhook', 'one')).success, true);
  assert.equal((await checkLimit(env, 'webhook', 'two')).success, true);
  assert.equal((await checkLimit(env, 'webhook', 'three')).success, false);
  assert.equal(env.WEBHOOK_LIMIT.counts.get('ebay-webhook'), 3);
});

test('lookup checks are per client and stay separate from the form', async () => {
  const env = mockEnv({ lookup: 1, event: 5 });
  assert.equal((await checkLimit(env, 'lookup', 'client')).success, true);
  assert.equal((await checkLimit(env, 'lookup', 'client')).success, false);
  assert.equal((await checkLimit(env, 'event', 'client')).success, true);
});

test('the Worker rejects unknown buckets and answers service-binding POSTs', async () => {
  const env = mockEnv({ event: 1 });
  const bad = await worker.fetch(new Request('https://rate-limit/check', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bucket: 'nope', key: 'abc' }),
  }), env);
  assert.equal(bad.status, 400);

  const first = await worker.fetch(new Request('https://rate-limit/check', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bucket: 'event', key: 'abc' }),
  }), env);
  assert.deepEqual(await first.json(), { success: true });
  const second = await worker.fetch(new Request('https://rate-limit/check', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bucket: 'event', key: 'abc' }),
  }), env);
  assert.deepEqual(await second.json(), { success: false });
});

test('event form returns 429 JSON after the allowance and does not continue', async () => {
  const env = { UG_RATE_LIMIT: serviceBinding(mockEnv({ event: 1 })) };
  const first = await runMiddleware(apiMiddleware, {
    url: 'https://usedglass.ca/api/event',
    env,
    accept: 'application/json',
  });
  assert.equal(first.nextCalls, 1);
  assert.equal(first.res.status, 200);

  const second = await runMiddleware(apiMiddleware, {
    url: 'https://usedglass.ca/api/event',
    env,
    accept: 'application/json',
  });
  assert.equal(second.nextCalls, 0);
  assert.equal(second.res.status, 429);
  assert.equal(second.res.headers.get('retry-after'), '60');
  assert.deepEqual(await second.res.json(), { ok: false, error: 'Too many requests. Please try again in a minute.' });
});

test('a missing or failing rate-limit binding fails open', async () => {
  const missing = await runMiddleware(apiMiddleware, {
    url: 'https://usedglass.ca/api/event',
    env: {},
    accept: 'application/json',
  });
  assert.equal(missing.nextCalls, 1);

  const failing = await runMiddleware(apiMiddleware, {
    url: 'https://usedglass.ca/api/event',
    env: { UG_RATE_LIMIT: { fetch: async () => { throw new Error('down'); } } },
    accept: 'application/json',
  });
  assert.equal(failing.nextCalls, 1);
  assert.equal(await allowRequest({}, 'event', 'abc'), true);
});

test('webhook middleware never challenges and still lets a signed handler run', async () => {
  const env = {
    UG_RATE_LIMIT: serviceBinding(mockEnv({ webhook: 5 })),
    EBAY_VERIFICATION_TOKEN: TOKEN,
    EBAY_ENDPOINT_URL: ENDPOINT,
  };
  const allowed = await runMiddleware(ebayMiddleware, {
    url: `${ENDPOINT}?challenge_code=${CODE}`,
    method: 'GET',
    env,
  });
  assert.equal(allowed.nextCalls, 1);
  assert.equal(allowed.res.status, 200);
  assert.equal(allowed.res.headers.get('cf-mitigated'), null);

  const challenge = await onRequestGet({
    request: new Request(`${ENDPOINT}?challenge_code=${CODE}`),
    env,
  });
  assert.equal(challenge.status, 200);
  const body = await challenge.json();
  assert.equal(typeof body.challengeResponse, 'string');
  assert.equal(body.challengeResponse.length, 64);
});

test('webhook over the generous cap returns 429 and does not start verification', async () => {
  const env = { UG_RATE_LIMIT: serviceBinding(mockEnv({ webhook: 1 })) };
  const first = await runMiddleware(ebayMiddleware, {
    url: ENDPOINT,
    env,
  });
  assert.equal(first.nextCalls, 1);

  const blocked = await runMiddleware(ebayMiddleware, {
    url: ENDPOINT,
    env,
  });
  assert.equal(blocked.nextCalls, 0);
  assert.equal(blocked.res.status, 429);
  assert.equal(await blocked.res.text(), 'Too many requests');
});

test('account-deletion POST still acknowledges first and keeps signature checks', async () => {
  let waited = false;
  const post = await onRequestPost({
    request: new Request(ENDPOINT, { method: 'POST', body: '{}' }),
    env: {},
    waitUntil() { waited = true; },
  });
  assert.equal(post.status, 204);
  assert.equal(waited, true);
});

test('middleware arrays export the shared limiter', () => {
  assert.equal(apiMiddleware[0], limitOrContinue);
  assert.equal(ebayMiddleware[0], limitOrContinue);
});
