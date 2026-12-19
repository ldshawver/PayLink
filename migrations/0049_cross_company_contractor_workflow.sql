-- 0049 — Cross-company contractor workflow (same tenant, posting company pays).
--
-- Additive only:
--   contractor_proposals
--     + pricing_type        fixed | hourly | recurring | custom (NULL = legacy proposal, priced by amount)
--     + hourly_rate         agreed rate for hourly work
--     + billing_frequency   agreed billing period for recurring work (weekly | biweekly | monthly | quarterly | annually)
--   contractor_invoices
--     + billing_period_start / billing_period_end   the period an hourly or recurring invoice covers
--     + approved_hours                               hours the posting company approved for an hourly invoice
--     + agreement_invoice_key                        "<contract id>:<period start>:<period end>" for invoices
--                                                    generated from a signed agreement; a partial UNIQUE index on
--                                                    (company_id, agreement_invoice_key) makes retries return the
--                                                    existing invoice instead of creating a duplicate
--   contractor_gate_legacy_exemptions
--     Contractors that existed before the onboarding gate shipped. Created EMPTY
--     here; 0050 (separate, owner-approved) fills it.
--
-- No existing row is changed. No column is dropped or renamed.
-- Versioning: records '0049' in paylink_migrations.applied. Rerun: a no-op.
-- Requires 0048.
-- Rollback: the application treats missing columns/table as "not configured"
-- (agreement invoices fall back to the signed amount, no exemptions). Columns can stay.
--
-- Take and verify a database backup before applying. Apply AS THE ROLE THAT OWNS THE APP TABLES:
--   psql "<app DATABASE_URL>" -v ON_ERROR_STOP=1 -f migrations/0049_cross_company_contractor_workflow.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
DECLARE app_owner text;
BEGIN
  SELECT tableowner INTO app_owner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'companies';
  IF app_owner IS NULL THEN RAISE EXCEPTION '0049: public.companies not found — wrong database?'; END IF;
  IF app_owner <> current_user THEN RAISE EXCEPTION '0049: run as the app table owner (%), not %', app_owner, current_user; END IF;
  IF to_regclass('paylink_migrations.applied') IS NULL OR NOT EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0048') THEN
    RAISE EXCEPTION '0049: apply 0048 first';
  END IF;
END $$;

ALTER TABLE contractor_proposals ADD COLUMN IF NOT EXISTS pricing_type TEXT;
ALTER TABLE contractor_proposals ADD COLUMN IF NOT EXISTS hourly_rate NUMERIC(12,2);
ALTER TABLE contractor_proposals ADD COLUMN IF NOT EXISTS billing_frequency TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_contractor_proposals_pricing_type') THEN
    ALTER TABLE contractor_proposals ADD CONSTRAINT ck_contractor_proposals_pricing_type
      CHECK (pricing_type IS NULL OR pricing_type IN ('fixed','hourly','recurring','custom')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_contractor_proposals_billing_frequency') THEN
    ALTER TABLE contractor_proposals ADD CONSTRAINT ck_contractor_proposals_billing_frequency
      CHECK (billing_frequency IS NULL OR billing_frequency IN ('weekly','biweekly','monthly','quarterly','annually')) NOT VALID;
  END IF;
END $$;

ALTER TABLE contractor_invoices ADD COLUMN IF NOT EXISTS billing_period_start DATE;
ALTER TABLE contractor_invoices ADD COLUMN IF NOT EXISTS billing_period_end DATE;
ALTER TABLE contractor_invoices ADD COLUMN IF NOT EXISTS approved_hours NUMERIC(10,2);
ALTER TABLE contractor_invoices ADD COLUMN IF NOT EXISTS agreement_invoice_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_contractor_invoices_agreement_invoice_key
  ON contractor_invoices (company_id, agreement_invoice_key)
  WHERE agreement_invoice_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS contractor_gate_legacy_exemptions (
  worker_id   VARCHAR PRIMARY KEY REFERENCES workers(id) ON DELETE CASCADE,
  company_id  VARCHAR NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  exempted_at TIMESTAMP NOT NULL DEFAULT now(),
  source      TEXT NOT NULL,
  revoked_at  TIMESTAMP,
  revoked_by_user_id VARCHAR
);

INSERT INTO paylink_migrations.applied (version, name)
VALUES ('0049', 'cross_company_contractor_workflow')
ON CONFLICT (version) DO NOTHING;

COMMIT;
