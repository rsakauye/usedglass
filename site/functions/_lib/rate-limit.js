// App-level rate limiting for Pages Functions. Pages cannot bind the Workers
// Rate Limiting API, so checks go to the usedglass-rate-limit Worker through
// the UG_RATE_LIMIT service binding. If that binding is missing or the Worker
// errors, the request is allowed through so the form and eBay webhook stay up.
// Static files, including robots.txt and sitemap.xml, never enter these routes.

const RETRY_AFTER = '60';

export function normalizePath(pathname) {
  if (!pathname) return '/';
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.slice(0, -1);
  return pathname;
}

export function routeBucket(pathname) {
  const path = normalizePath(pathname);
  if (path === '/api/event') return 'event';
  if (path === '/ebay/account-deletion') return 'webhook';
  if (path.startsWith('/api/') || path.startsWith('/ebay/')) return 'lookup';
  return null;
}

export async function clientKey(request) {
  const ip = request.headers.get('cf-connecting-ip') || '';
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('ug-rl|' + ip));
  return [...new Uint8Array(bytes)].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

function tooMany(request, bucket) {
  const headers = { 'retry-after': RETRY_AFTER, 'cache-control': 'no-store' };
  if (bucket === 'event') {
    const wantsJson = (request.headers.get('accept') || '').includes('application/json');
    const error = 'Too many requests. Please try again in a minute.';
    if (wantsJson) {
      return Response.json({ ok: false, error }, { status: 429, headers: { ...headers, 'content-type': 'application/json' } });
    }
    return Response.redirect(new URL('/events/?submit_error=' + encodeURIComponent(error) + '#submit', request.url).href, 303);
  }
  return new Response('Too many requests', { status: 429, headers });
}

export async function allowRequest(env, bucket, key) {
  const binding = env && env.UG_RATE_LIMIT;
  if (!binding || typeof binding.fetch !== 'function') return true;
  try {
    const res = await binding.fetch('https://rate-limit/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ bucket, key }),
    });
    if (!res.ok) return true;
    const body = await res.json();
    return body && body.success !== false;
  } catch {
    return true;
  }
}

export async function limitOrContinue(context) {
  const url = new URL(context.request.url);
  const bucket = routeBucket(url.pathname);
  if (!bucket) return context.next();
  const key = bucket === 'webhook' ? 'ebay-webhook' : await clientKey(context.request);
  const allowed = await allowRequest(context.env || {}, bucket, key);
  if (!allowed) return tooMany(context.request, bucket);
  return context.next();
}
