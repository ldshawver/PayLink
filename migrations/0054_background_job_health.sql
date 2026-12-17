-- 0054 — Background job health.
--
-- Additive only. One row per scheduled background job, updated after every
-- run by server/workers/job-health.ts. After three failures in a row the job
-- opens (or bumps) one App Doctor report with fingerprint 'job:<name>'.
-- Applied at runtime via the startup DDL in server/index.ts.
-- Rollback: code that predates this ignores the table; it can stay.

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
