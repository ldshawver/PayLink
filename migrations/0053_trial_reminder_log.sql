-- 0053 — Trial-ending reminder log.
--
-- Additive only. One row per (company, stage) where stage is 7, 3 or 1 days
-- before trial_end. Applied at runtime via the startup DDL in server/index.ts.

CREATE TABLE IF NOT EXISTS trial_reminder_log (
  company_id  VARCHAR NOT NULL,
  stage       INTEGER NOT NULL,
  claimed_at  TIMESTAMP NOT NULL DEFAULT NOW(),
  sent_at     TIMESTAMP,
  recipients  INTEGER,
  PRIMARY KEY (company_id, stage)
);
