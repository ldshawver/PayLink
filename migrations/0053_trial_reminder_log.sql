-- 0053 — Trial-ending reminder log.
--
--   trial_reminder_log   one row per (company, stage), stage = 7, 3 or 1 days
--                        before trial_end; a sent row is never sent again
--
-- Additive only. No DROP / no DELETE / no backfill. Versioning: records '0053'.
-- NOT applied at app startup: apply it with the "Apply Contractor Workflow
-- Migrations" workflow, which takes a verified pg_dump backup first. Until it is
-- applied, the reminder job sends nothing (see server/trial-reminders.ts).
-- Rollback: code that predates this ignores the table; it can stay.
--
-- Back up first. Apply AS THE ROLE THAT OWNS THE APP TABLES:
--   psql "<app DATABASE_URL>" -v ON_ERROR_STOP=1 -f migrations/0053_trial_reminder_log.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
DECLARE app_owner text;
BEGIN
  SELECT tableowner INTO app_owner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'companies';
  IF app_owner IS NULL THEN RAISE EXCEPTION '0053: public.companies not found — wrong database?'; END IF;
  IF app_owner <> current_user THEN RAISE EXCEPTION '0053: run as the app table owner (%), not %', app_owner, current_user; END IF;
  IF to_regclass('paylink_migrations.applied') IS NULL THEN RAISE EXCEPTION '0053: migration ledger paylink_migrations.applied missing'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS trial_reminder_log (
  company_id  VARCHAR NOT NULL,
  stage       INTEGER NOT NULL,
  claimed_at  TIMESTAMP NOT NULL DEFAULT NOW(),
  sent_at     TIMESTAMP,
  recipients  INTEGER,
  PRIMARY KEY (company_id, stage)
);

INSERT INTO paylink_migrations.applied (version, name)
VALUES ('0053', 'trial_reminder_log')
ON CONFLICT (version) DO NOTHING;

COMMIT;
