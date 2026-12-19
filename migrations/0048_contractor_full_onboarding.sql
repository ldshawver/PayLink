-- 0048 — Contractor "Full (new relationship + docs)" onboarding.
--
-- Additive only:
--   contractor_onboarding_esign_templates
--     + countersigner_recipient_id  the agreement template's COMPANY signer slot
--         (Documenso template recipient id, signing order 1). The existing
--         template_recipient_id stays the CONTRACTOR slot (signing order 2).
--     The company representative who signs first is always the administrator
--     who created the onboarding (owner decision, 2026-12-03).
--   contractor_onboarding_field_captures
--     Structured values read from completed Documenso fields that are labelled
--     `paylink.<key>`, and what happened to each one: applied to the worker
--     record, matched it already, or a CONFLICT that waits for a person.
--     Only the whitelisted, non-tax keys below can ever be stored; a TIN, SSN or
--     EIN is never captured (it stays inside the encrypted signed W-9 only).
--
-- Versioning: records '0048' in paylink_migrations.applied. Rerun: a no-op.
-- Requires 0044. Renumber if a later migration takes 0048 before this merges.
-- Rollback: the application treats a missing column/table as "not configured":
-- the agreement is sent to the contractor only (previous behaviour) and no
-- values are captured. Columns/table can stay.
--
-- Take and verify a database backup before applying. Apply AS THE ROLE THAT OWNS THE APP TABLES:
--   psql "<app DATABASE_URL>" -v ON_ERROR_STOP=1 -f migrations/0048_contractor_full_onboarding.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
DECLARE app_owner text;
BEGIN
  SELECT tableowner INTO app_owner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'companies';
  IF app_owner IS NULL THEN RAISE EXCEPTION '0048: public.companies not found — wrong database?'; END IF;
  IF app_owner <> current_user THEN RAISE EXCEPTION '0048: run as the app table owner (%), not %', app_owner, current_user; END IF;
  IF to_regclass('paylink_migrations.applied') IS NULL OR NOT EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0044') THEN
    RAISE EXCEPTION '0048: apply 0044 first';
  END IF;
END $$;

ALTER TABLE contractor_onboarding_esign_templates ADD COLUMN IF NOT EXISTS countersigner_recipient_id TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ck_coet_countersigner_recipient_id') THEN
    ALTER TABLE contractor_onboarding_esign_templates ADD CONSTRAINT ck_coet_countersigner_recipient_id
      CHECK (countersigner_recipient_id IS NULL OR countersigner_recipient_id ~ '^[A-Za-z0-9_-]{1,64}$');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS contractor_onboarding_field_captures (
  id                  VARCHAR PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          VARCHAR NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  worker_id           VARCHAR NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  onboarding_id       VARCHAR NOT NULL REFERENCES worker_onboarding(id) ON DELETE CASCADE,
  signature_request_id VARCHAR NOT NULL,
  document_kind       TEXT NOT NULL,
  field_key           TEXT NOT NULL,
  proposed_value      TEXT,
  outcome             TEXT NOT NULL,
  resolved_by_user_id VARCHAR,
  resolved_at         TIMESTAMP,
  created_at          TIMESTAMP NOT NULL DEFAULT now(),
  CONSTRAINT ck_cofc_kind CHECK (document_kind IN ('contractor_agreement','w9')),
  CONSTRAINT ck_cofc_key CHECK (field_key IN ('legal_name','business_name','tax_classification','address','address2','city','state','zip','phone')),
  CONSTRAINT ck_cofc_outcome CHECK (outcome IN ('applied','matched','recorded','conflict','accepted','rejected')),
  CONSTRAINT ck_cofc_value_len CHECK (proposed_value IS NULL OR length(proposed_value) <= 300)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_cofc_request_key ON contractor_onboarding_field_captures (signature_request_id, field_key);
CREATE INDEX IF NOT EXISTS ix_cofc_onboarding ON contractor_onboarding_field_captures (company_id, onboarding_id);

INSERT INTO paylink_migrations.applied (version, name)
VALUES ('0048', 'contractor_full_onboarding')
ON CONFLICT (version) DO NOTHING;

COMMIT;
