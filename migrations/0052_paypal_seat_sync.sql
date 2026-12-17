-- 0052 — PayPal seat sync.
--
-- Additive only. No DROP / no DELETE / no backfill. Applied at runtime via
-- the startup DDL in server/index.ts ("PayPal seat sync (migration 0052)").

ALTER TABLE companies ADD COLUMN IF NOT EXISTS paypal_pending_quantity INTEGER;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS paypal_revision_approve_url TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS paypal_seat_synced_at TIMESTAMP;
