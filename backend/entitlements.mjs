import { account, googleReady } from './account.mjs';

const tier = (minutes, seconds, mb, concurrent) => Object.freeze({
  metered_units_per_month: minutes, max_audio_minutes_per_job: seconds / 60,
  max_file_mb: mb, concurrent_jobs: concurrent, cloud_minutes: minutes,
  max_file_seconds: seconds, max_file_bytes: mb * 1_000_000, max_concurrent: concurrent,
});
export const limits = Object.freeze({ free: tier(0, 0, 0, 0), practice: tier(100, 900, 100, 1), long: tier(200, 1800, 200, 1) });
export const priceSpecs = Object.freeze([
  ['practice', 'month', 800, 'STRIPE_PRICE_PRACTICE_MONTH'],
  ['practice', 'year', 8000, 'STRIPE_PRICE_PRACTICE_YEAR'],
  ['long', 'month', 1600, 'STRIPE_PRICE_LONG_MONTH'],
  ['long', 'year', 16000, 'STRIPE_PRICE_LONG_YEAR'],
]);
export const stripeKey = env => {
  if (env.PAYMENT_PROVIDER !== 'stripe') return null;
  const preview = env.SHIPSITE_ENVIRONMENT === 'preview';
  if (!preview && env.SHIPSITE_ENVIRONMENT !== 'production') return null;
  const key = preview ? env.PAYMENT_TEST_SECRET_KEY : env.PAYMENT_SECRET_KEY;
  return typeof key === 'string' && new RegExp(`^(sk|rk)_${preview ? 'test' : 'live'}_`).test(key) ? key : null;
};
export const stripeReady = env => Boolean(env.DB && stripeKey(env) && env.STRIPE_WEBHOOK_SECRET && priceSpecs.every(spec => /^price_[A-Za-z0-9]+$/.test(env[spec[3]] ?? '')));

function anniversary(anchor, index) {
  const start = new Date(anchor * 1000);
  const date = new Date(start);
  date.setUTCDate(1);
  date.setUTCMonth(start.getUTCMonth() + index);
  const monthEnd = new Date(date);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(monthEnd.getUTCDate(), start.getUTCDate()));
  return date.getTime() / 1000;
}

export async function paidEntitlement(env, user, now) {
  if (!user) return null;
  const rows = await env.DB.prepare(`SELECT s.* FROM billing_subscriptions s JOIN billing_customers c ON c.customer_id=s.customer_id
    WHERE c.account_id=? AND s.starts<=? AND s.paid_until>? AND s.refunded_until<?
    AND s.status IN ('active','past_due','canceled') ORDER BY s.paid_until DESC`).bind(user.user_sub, now, now, now).all();
  for (const row of rows.results) {
    const spec = priceSpecs.find(p => env[p[3]] === row.price_id);
    if (!spec) continue;
    const [tierId, period, amount] = spec;
    const start = new Date(row.starts * 1000), date = new Date(now * 1000);
    let index = (date.getUTCFullYear() - start.getUTCFullYear()) * 12 + date.getUTCMonth() - start.getUTCMonth();
    if (anniversary(row.starts, index) > now) index--;
    const renewal = row.cancel_at_end || row.status === 'canceled' ? null : { amount_minor: amount, currency: 'USD', at: new Date(row.paid_until * 1000).toISOString() };
    return { tierId, period, renewal, windowStart: anniversary(row.starts, index), windowEnd: Math.min(row.paid_until, anniversary(row.starts, index + 1)) };
  }
  return null;
}

export async function planRoute(req, env, url, json, publicSales) {
  try {
    if (url.searchParams.has('session_id')) return checkoutStatus(env, url, json);
    const user = await account(req, env);
    const now = Math.floor(Date.now() / 1000);
    const entitlement = await paidEntitlement(env, user, now);
    const tierId = entitlement?.tierId ?? 'free';
    const effective = limits[tierId];
    const usage = entitlement ? await env.DB.prepare('SELECT used_seconds,reserved_seconds FROM cloud_usage WHERE account_id=? AND window_start=?').bind(user.user_sub, entitlement.windowStart).first() : null;
    const used = usage?.used_seconds ?? 0, reserved = usage?.reserved_seconds ?? 0;
    return json({ tier: tierId, ...effective, paid: Boolean(entitlement), plan: entitlement ? tierId : null, limits: effective,
      plans: Object.fromEntries(Object.entries(limits).map(([id, value]) => [id, { limits: value }])),
      used: {cloud_seconds: used}, used_seconds: used, reserved_seconds: reserved,
      remaining_seconds: Math.max(0, effective.cloud_minutes * 60 - used - reserved),
      resets_at: entitlement ? new Date(entitlement.windowEnd * 1000).toISOString() : null, renewal: entitlement?.renewal ?? null,
      readiness: { public_sales: publicSales, google: googleReady(env), payments: stripeReady(env),
        cloud: Boolean(env.REPLICATE_API_TOKEN && env.AUDIO && env.SEPARATION) } });
  } catch (error) {
    console.error('plan lookup failed', error?.name);
    return json({ error: 'temporarily_unavailable' }, 503);
  }
}

async function checkoutStatus(env, url, json) {
  const id = url.searchParams.get('session_id');
  if (!/^cs_(test|live)_[A-Za-z0-9]{1,200}$/.test(id)) return json({ error: 'invalid_session_id' }, 400);
  const row = env.DB && await env.DB.prepare('SELECT s.* FROM billing_checkouts b JOIN billing_subscriptions s ON s.id=b.subscription_id WHERE b.id=?').bind(id).first();
  const plan = row && priceSpecs.find(spec => env[spec[3]] === row.price_id)?.[0];
  const now = Math.floor(Date.now() / 1000);
  if (!plan || row.paid_until <= row.starts) return json({ status: 'pending', plan: null, paid: false });
  const status = row.refunded_until >= now ? 'refunded' : row.paid_until <= now || !['active', 'past_due', 'canceled'].includes(row.status) ? 'canceled' : 'active';
  return json({ status, plan, paid: status === 'active' });
}
