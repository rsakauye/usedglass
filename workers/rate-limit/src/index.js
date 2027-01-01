// usedglass-rate-limit: Workers Rate Limiting binding for Pages Functions.
// Pages cannot attach ratelimit bindings, so this Worker holds them and answers
// service-binding checks from site/functions. It is not published on workers.dev.
//
// Limits are generous on purpose: event organizers can retry the form, seasonal
// traffic can rise, and eBay can send a burst of account-deletion notices.
// Counts are per Cloudflare location and approximate.

const MAX_KEY = 128;
const BUCKETS = new Set(['event', 'webhook', 'lookup']);

export async function checkLimit(env, bucket, key) {
  if (!BUCKETS.has(bucket) || typeof key !== 'string' || !key || key.length > MAX_KEY) {
    return { success: false, error: 'bad_request' };
  }
  if (bucket === 'webhook') {
    // Key the webhook as one client. eBay notices can share a small set of IPs,
    // and the allowance is high enough for retries and test notifications.
    return env.WEBHOOK_LIMIT.limit({ key: 'ebay-webhook' });
  }
  if (bucket === 'event') {
    const perClient = await env.EVENT_LIMIT.limit({ key: 'event:' + key });
    if (!perClient.success) return perClient;
    return env.EVENT_GLOBAL_LIMIT.limit({ key: 'event-global' });
  }
  return env.LOOKUP_LIMIT.limit({ key: 'lookup:' + key });
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') {
      return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
    }
    let body;
    try { body = await request.json(); } catch { body = null; }
    const bucket = body && body.bucket;
    const key = body && body.key;
    const result = await checkLimit(env, bucket, key);
    if (result.error) {
      return Response.json({ success: false, error: result.error }, { status: 400, headers: { 'cache-control': 'no-store' } });
    }
    return Response.json({ success: !!result.success }, { status: 200, headers: { 'cache-control': 'no-store' } });
  },
};
