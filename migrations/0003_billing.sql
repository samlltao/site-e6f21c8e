CREATE TABLE IF NOT EXISTS billing_customers (
  account_id TEXT PRIMARY KEY,
  customer_id TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS billing_subscriptions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  price_id TEXT NOT NULL,
  status TEXT NOT NULL,
  starts INTEGER NOT NULL,
  paid_until INTEGER NOT NULL,
  cancel_at_end INTEGER NOT NULL,
  event_at INTEGER NOT NULL,
  refunded_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS billing_subscriptions_customer ON billing_subscriptions(customer_id, paid_until);
CREATE TABLE IF NOT EXISTS billing_events (id TEXT PRIMARY KEY, processed_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS billing_checkouts (id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL);
