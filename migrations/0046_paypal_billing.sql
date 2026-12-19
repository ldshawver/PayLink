-- 0046 — PayPal tenant subscriptions.
--
-- Additive only. No DROP / no DELETE / no backfill. Applied at runtime via
-- the startup DDL in server/index.ts (see "paypal billing columns").
--
-- 0041–0045 are reserved for the contractor-onboarding stack on main.

ALTER TABLE companies ADD COLUMN IF NOT EXISTS paypal_subscription_id TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS paypal_plan_id TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS paypal_quantity INTEGER;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS paypal_next_billing_at TIMESTAMP;

CREATE TABLE IF NOT EXISTS paypal_webhook_events (
  event_id    TEXT PRIMARY KEY,
  event_type  TEXT NOT NULL,
  company_id  VARCHAR,
  resource_id TEXT,
  received_at TIMESTAMP NOT NULL DEFAULT NOW()
);
