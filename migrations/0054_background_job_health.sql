-- 0054 — Background job health.
--
--   background_job_health   one row per scheduled background job, updated after
--                           every run by server/workers/job-health.ts. After three
--                           failures in a row the job opens (or bumps) one App
--                           Doctor report with fingerprint 'job:<name>'.
--
-- Additive only. No DROP / no DELETE / no backfill. Versioning: records '0054'.
-- NOT applied at app startup: apply it with the "Apply Contractor Workflow
-- Migrations" workflow, which takes a verified pg_dump backup first. Until it is
-- applied, job runs are not recorded and the platform card says so.
-- Rollback: code that predates this ignores the table; it can stay.
--
-- Back up first. Apply AS THE ROLE THAT OWNS THE APP TABLES:
--   psql "<app DATABASE_URL>" -v ON_ERROR_STOP=1 -f migrations/0054_background_job_health.sql
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
DECLARE app_owner text;
BEGIN
  SELECT tableowner INTO app_owner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'companies';
  IF app_owner IS NULL THEN RAISE EXCEPTION '0054: public.companies not found — wrong database?'; END IF;
  IF app_owner <> current_user THEN RAISE EXCEPTION '0054: run as the app table owner (%), not %', app_owner, current_user; END IF;
  IF to_regclass('paylink_migrations.applied') IS NULL THEN RAISE EXCEPTION '0054: migration ledger paylink_migrations.applied missing'; END IF;
END $$;

CREATE TABLE IF NOT EXISTS background_job_health (
  job_name             TEXT PRIMARY KEY,
  interval_ms          BIGINT,
  last_started_at      TIMESTAMP,
  last_finished_at     TIMESTAMP,
  last_success_at      TIMESTAMP,
  last_error           TEXT,
  last_error_at        TIMESTAMP,
  last_duration_ms     INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  total_runs           INTEGER NOT NULL DEFAULT 0,
  total_failures       INTEGER NOT NULL DEFAULT 0,
  updated_at           TIMESTAMP NOT NULL DEFAULT NOW()
);

INSERT INTO paylink_migrations.applied (version, name)
VALUES ('0054', 'background_job_health')
ON CONFLICT (version) DO NOTHING;

COMMIT;
