import { account, rate } from './account.mjs';
import { priceSpecs, stripeKey, stripeReady } from './entitlements.mjs';

const STRIPE = 'https://api.stripe.com/v1';
const nowSec = () => Math.floor(Date.now() / 1000);

async function stripeFetch(env, path, init = {}) {
  return fetch(STRIPE + path, {
    ...init,
    headers: { Authorization: `Bearer ${stripeKey(env)}`, ...(init.headers || {}) },
  });
}

const page = (title, body, origin) => new Response(
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${title}</title>
<style>body{margin:0;font:16px/1.6 system-ui,"Noto Sans SC",sans-serif;background:#f7f3ec;color:#1d1b18}
main{max-width:38rem;margin:12vh auto;padding:1.5rem 1.25rem;background:#fff;border:1px solid #d9d2c7;border-radius:12px}
h1{font-size:1.35rem;margin:0 0 .75rem}a{color:#8a4b16}</style></head>
<body><main><h1>${title}</h1>${body}<p><a href="${origin}/pricing/">返回定价</a> · <a href="${origin}/">本机免费分离</a></p></main></body></html>`,
  { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff' } },
);

// GET /api/pay/portal — a browser route, never a dead link: it either opens the
// provider's own subscription portal or says plainly that there is nothing to
// manage (sales are paused and no plan was bought).
export async function portalRoute(request, env, url, json) {
  const origin = url.origin;
  if (!env.DB) return page('管理订阅', '<p>订阅服务尚未接通，这个站点目前不接受订阅，因此没有可管理的订阅。</p>', origin);
  const user = await account(request, env);
  if (!user) return page('管理订阅', '<p>本站目前不接受订阅。以后开放订阅时，用购买时的账户登录即可在这里管理或取消。</p>', origin);
  if (!stripeReady(env)) return page('管理订阅', '<p>订阅服务尚未接通，这个账户目前没有可管理的订阅。</p>', origin);
  let map = null;
  try {
    map = await env.DB.prepare('SELECT customer_id FROM billing_customers WHERE account_id=?').bind(user.user_sub).first();
  } catch { map = null; }
  if (!map?.customer_id) return page('管理订阅', '<p>这个账户还没有购买过订阅，因此没有可管理的订阅。</p>', origin);
  const res = await stripeFetch(env, '/billing_portal/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ customer: map.customer_id, return_url: `${origin}/pricing/` }).toString(),
  });
  if (!res.ok) return page('管理订阅', '<p>订阅管理暂时打不开，请稍后再试，或通过联系页写信给本站。</p>', origin);
  const session = await res.json();
  if (!session?.url) return page('管理订阅', '<p>订阅管理暂时打不开，请稍后再试。</p>', origin);
  return new Response(null, { status: 303, headers: { Location: session.url, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'X-Content-Type-Options': 'nosniff' } });
}

export async function payRoute(request, env, url, json, publicSales, method) {
  if (url.pathname === '/api/pay/checkout') return method === 'POST' ? checkout(request, env, url, json, publicSales) : json({ error: 'method_not_allowed' }, 405);
  if (url.pathname === '/api/pay/webhook') return method === 'POST' ? webhook(request, env, json) : json({ error: 'method_not_allowed' }, 405);
  return json({ error: 'not_found' }, 404);
}

async function checkout(req, env, url, json, publicSales) {
  if (!publicSales) return json({ error: 'sales_not_open', detail: 'public_sales_paused' }, 503);
  if (!env.DB) return json({ error: 'temporarily_unavailable' }, 503);
  if (!stripeReady(env)) return json({ error: 'payments_not_connected' }, 503);
  if (req.headers.get('origin') !== url.origin) return json({ error: 'origin_mismatch' }, 403);
  const user = await account(req, env);
  if (!user) return json({ error: 'sign_in_required' }, 401);
  const idem = req.headers.get('idempotency-key');
  if (!idem || idem.length > 200) return json({ error: 'invalid_quote', detail: 'idempotency_key_required' }, 400);
  if (!(await rate(req, env, 'checkout', 6, 60, user.user_sub))) return json({ error: 'rate_limited' }, 429);
  let body;
  try { body = await req.json(); } catch { return json({ error: 'invalid_quote' }, 400); }
  const spec = priceSpecs.find(s => s[0] === body?.tier && s[1] === body?.period);
  if (!spec) return json({ error: 'invalid_quote' }, 400);
  const price = env[spec[3]];
  if (!price) return json({ error: 'payments_not_connected', detail: 'price_missing' }, 503);
  const origin = url.origin;
  const params = new URLSearchParams({
    mode: 'subscription',
    'line_items[0][price]': price,
    'line_items[0][quantity]': '1',
    success_url: `${origin}/pricing/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/pricing/?checkout=canceled`,
    client_reference_id: user.user_sub,
    'metadata[shipsite_project_id]': env.SHIPSITE_PROJECT_ID || '',
    'metadata[shipsite_tier_id]': spec[0],
    'metadata[account_id]': user.user_sub,
    'subscription_data[metadata][account_id]': user.user_sub,
    'subscription_data[metadata][shipsite_tier_id]': spec[0],
    allow_promotion_codes: 'false',
  });
  if (user.user_email) params.set('customer_email', user.user_email);
  const res = await stripeFetch(env, '/checkout/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': idem },
    body: params.toString(),
  });
  if (!res.ok) return json({ error: 'provider_unavailable', upstream_status: res.status }, 502);
  const session = await res.json();
  if (!session?.url) return json({ error: 'provider_unavailable', upstream_status: 200 }, 502);
  return json({ id: session.id, url: session.url, tier: spec[0], period: spec[1], amount_usd: spec[2] / 100 });
}

async function verify(payload, header, secret) {
  if (!header) return false;
  const parts = {};
  for (const kv of header.split(',')) {
    const i = kv.indexOf('=');
    if (i < 0) continue;
    const k = kv.slice(0, i).trim(), v = kv.slice(i + 1).trim();
    (parts[k] ||= []).push(v);
  }
  const ts = Number(parts.t?.[0]);
  if (!Number.isFinite(ts) || Math.abs(nowSec() - ts) > 300) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${payload}`)));
  const hex = [...mac].map(b => b.toString(16).padStart(2, '0')).join('');
  return (parts.v1 ?? []).includes(hex);
}

async function webhook(req, env, json) {
  if (!env.DB) return json({ error: 'temporarily_unavailable' }, 503);
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !stripeReady(env)) return json({ error: 'payments_not_connected' }, 503);
  const payload = await req.text();
  if (payload.length > 512 * 1024) return json({ error: 'payload_too_large' }, 413);
  if (!(await verify(payload, req.headers.get('stripe-signature'), secret))) return json({ error: 'invalid_signature' }, 400);
  let event;
  try { event = JSON.parse(payload); } catch { return json({ error: 'invalid_payload' }, 400); }
  if (!event?.id || !event?.type) return json({ error: 'invalid_payload' }, 400);
  const seen = await env.DB.prepare('SELECT id FROM billing_events WHERE id=?').bind(event.id).first();
  if (seen) return json({ received: true, duplicate: true });
  await env.DB.prepare('INSERT OR IGNORE INTO billing_events(id,processed_at) VALUES(?,?)').bind(event.id, nowSec()).run();
  try {
    await apply(env, event);
  } catch {
    return json({ error: 'handler_error', detail: 'event_apply_failed' }, 500);
  }
  return json({ received: true });
}

const idOf = value => (typeof value === 'string' ? value : value?.id ?? null);

async function linkCustomer(env, accountId, customerId) {
  if (!accountId || !customerId) return null;
  await env.DB.prepare('INSERT INTO billing_customers(account_id,customer_id) VALUES(?,?) ON CONFLICT(account_id) DO UPDATE SET customer_id=excluded.customer_id').bind(accountId, customerId).run();
  return accountId;
}

async function syncSubscription(env, subscriptionId, accountHint) {
  if (!subscriptionId) return;
  const res = await stripeFetch(env, `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  if (!res.ok) throw new Error(`subscription_fetch_${res.status}`);
  const s = await res.json();
  const item = s.items?.data?.[0];
  const priceId = item?.price?.id;
  const customerId = idOf(s.customer);
  if (!priceId || !customerId) return;
  let accountId = s.metadata?.account_id || accountHint || null;
  if (!accountId) {
    const row = await env.DB.prepare('SELECT account_id FROM billing_customers WHERE customer_id=?').bind(customerId).first();
    accountId = row?.account_id ?? null;
  }
  if (!accountId) return;
  await linkCustomer(env, accountId, customerId);
  const starts = item?.current_period_start ?? s.current_period_start ?? nowSec();
  const paidUntil = item?.current_period_end ?? s.current_period_end ?? starts;
  await env.DB.prepare(`INSERT INTO billing_subscriptions(id,customer_id,price_id,status,starts,paid_until,cancel_at_end,event_at,refunded_until)
    VALUES(?,?,?,?,?,?,?,?,0)
    ON CONFLICT(id) DO UPDATE SET price_id=excluded.price_id,status=excluded.status,
      paid_until=MAX(paid_until,excluded.paid_until),cancel_at_end=excluded.cancel_at_end,event_at=excluded.event_at`)
    .bind(s.id, customerId, priceId, s.status, starts, paidUntil, s.cancel_at_period_end ? 1 : 0, nowSec()).run();
}

async function apply(env, event) {
  const obj = event.data?.object ?? {};
  switch (event.type) {
    case 'checkout.session.completed': {
      const accountId = obj.client_reference_id || obj.metadata?.account_id || null;
      await linkCustomer(env, accountId, idOf(obj.customer));
      await syncSubscription(env, idOf(obj.subscription), accountId);
      return;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      await syncSubscription(env, obj.id, obj.metadata?.account_id);
      return;
    case 'invoice.paid':
    case 'invoice.payment_succeeded':
      await syncSubscription(env, idOf(obj.subscription));
      return;
    case 'charge.refunded':
    case 'refund.created': {
      // A refund revokes the paid period it came from; other periods are kept.
      const customerId = idOf(obj.customer);
      if (customerId) await env.DB.prepare('UPDATE billing_subscriptions SET refunded_until=MAX(COALESCE(refunded_until,0),paid_until) WHERE customer_id=? AND paid_until>?').bind(customerId, nowSec()).run();
      return;
    }
    default:
      return;
  }
}
