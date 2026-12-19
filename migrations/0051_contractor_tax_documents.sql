-- 0051 — Contractor tax forms posted to the contractor's own login.
--
-- An administrator who prepares a contractor's annual Form 1099-NEC Copy B in
-- the Tax Wizard can post it to the contractor's portal. The PDF is encrypted
-- by the application (same AES-256-GCM private store as 0043) and written to the
-- private folder; this table holds only the metadata needed to find and decrypt
-- it. Never stored here: amounts, names, tax IDs, file names.
--
--   contractor_tax_documents   one row per posted form; a re-post keeps the old
--                              row as 'superseded' (never overwritten); one
--                              ACTIVE row per (payer, contractor, year, form)
-- Access (view/download/upload) is logged in private_document_access_log (0043).
--
-- Additive only. Versioning: records '0051'. Requires 0043.
-- Rollback: code that predates this ignores the table; it can stay.
--
-- Back up first. Apply AS THE ROLE THAT OWNS THE APP TABLES:
--   psql "<app DATABASE_URL>" -v ON_ERROR_STOP=1 -f migrations/0051_contractor_tax_documents.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
DECLARE app_owner text;
BEGIN
  SELECT tableowner INTO app_owner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'companies';
  IF app_owner IS NULL THEN RAISE EXCEPTION '0051: public.companies not found — wrong database?'; END IF;
  IF app_owner <> current_user THEN RAISE EXCEPTION '0051: run as the app table owner (%), not %', app_owner, current_user; END IF;
  IF to_regclass('paylink_migrations.applied') IS NULL OR NOT EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0043') THEN
    RAISE EXCEPTION '0051: apply 0043 first';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS contractor_tax_documents (
  id                   VARCHAR PRIMARY KEY,
  payer_company_id     VARCHAR NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  worker_id            VARCHAR NOT NULL REFERENCES workers(id) ON DELETE CASCADE,
  tax_year             INTEGER NOT NULL,
  form_type            TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'active',
  mime_type            TEXT NOT NULL,
  byte_size            INTEGER NOT NULL,
  ciphertext_sha256    TEXT NOT NULL,
  enc_key_id           TEXT NOT NULL,
  enc_iv               TEXT NOT NULL,
  enc_tag              TEXT NOT NULL,
  issued_by_user_id    VARCHAR NOT NULL,
  superseded_at        TIMESTAMP,
  created_at           TIMESTAMP NOT NULL DEFAULT now(),
  CONSTRAINT ck_ctd_form CHECK (form_type IN ('1099_nec')),
  CONSTRAINT ck_ctd_status CHECK (status IN ('active','superseded')),
  CONSTRAINT ck_ctd_mime CHECK (mime_type = 'application/pdf'),
  CONSTRAINT ck_ctd_size CHECK (byte_size > 0 AND byte_size <= 10485760),
  CONSTRAINT ck_ctd_year CHECK (tax_year BETWEEN 2000 AND 2100),
  CONSTRAINT ck_ctd_id CHECK (id ~ '^[0-9a-f-]{36}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ctd_active ON contractor_tax_documents (payer_company_id, worker_id, tax_year, form_type) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_ctd_worker ON contractor_tax_documents (worker_id, tax_year);

INSERT INTO paylink_migrations.applied (version, name)
VALUES ('0051', 'contractor_tax_documents')
ON CONFLICT (version) DO NOTHING;

COMMIT;
