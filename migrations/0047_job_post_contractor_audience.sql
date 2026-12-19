-- Take and verify a database backup before applying this migration.
-- Existing contractor postings retain the current tenant-wide discovery behavior.
ALTER TABLE job_posts
  ADD COLUMN IF NOT EXISTS contractor_audience text NOT NULL DEFAULT 'tenant'
    CHECK (contractor_audience IN ('company', 'tenant'));
