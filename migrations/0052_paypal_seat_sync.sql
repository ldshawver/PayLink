-- 0052 — PayPal seat sync.
--
-- Three nullable columns on companies, used while a PayPal quantity revision
-- waits on the subscriber's approval:
--   paypal_pending_quantity       quantity PayPal was asked for
--   paypal_revision_approve_url   PayPal-hosted approval link (paypal.com only)
--   paypal_seat_synced_at         last time the seat sync touched the company
--
-- Additive only. No DROP / no DELETE / no backfill. Versioning: records '0052'.
-- Requires 0046 (companies.paypal_* billing columns).
-- NOT applied at app startup: apply it with the "Apply Contractor Workflow
-- Migrations" workflow, which takes a verified pg_dump backup first. Until it is
-- applied, the app keeps seat sync off (see server/paypal-seat-sync.ts).
-- Rollback: code that predates this ignores the columns; they can stay.
--
-- Back up first. Apply AS THE ROLE THAT OWNS THE APP TABLES:
--   psql "<app DATABASE_URL>" -v ON_ERROR_STOP=1 -f migrations/0052_paypal_seat_sync.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
DECLARE app_owner text;
BEGIN
  SELECT tableowner INTO app_owner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'companies';
  IF app_owner IS NULL THEN RAISE EXCEPTION '0052: public.companies not found — wrong database?'; END IF;
  IF app_owner <> current_user THEN RAISE EXCEPTION '0052: run as the app table owner (%), not %', app_owner, current_user; END IF;
  IF to_regclass('paylink_migrations.applied') IS NULL THEN RAISE EXCEPTION '0052: migration ledger paylink_migrations.applied missing'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'paypal_subscription_id') THEN
    RAISE EXCEPTION '0052: apply 0046 (PayPal billing columns) first';
  END IF;
END $$;

ALTER TABLE companies ADD COLUMN IF NOT EXISTS paypal_pending_quantity INTEGER;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS paypal_revision_approve_url TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS paypal_seat_synced_at TIMESTAMP;

INSERT INTO paylink_migrations.applied (version, name)
VALUES ('0052', 'paypal_seat_sync')
ON CONFLICT (version) DO NOTHING;

COMMIT;
