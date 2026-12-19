-- 0050 — Keep existing contractors working when the onboarding gate ships.
--
-- Records every contractor who, at the moment this runs, is active and has NOT
-- started Contractor Hub onboarding (package contractor_hub_v2). The gate then
-- waives the onboarding steps for them only; worker status, company and tenant
-- checks still apply. Contractors added after this runs must finish onboarding.
-- An exemption stops mattering once the contractor starts onboarding, and an
-- administrator can revoke it (revoked_at).
--
-- Owner decision required before applying (grandfather vs block).
-- Versioning: records '0050'. Rerun: inserts nothing new for already-recorded workers,
-- but WOULD add contractors activated since the first run — do not rerun casually.
-- Rollback: UPDATE contractor_gate_legacy_exemptions SET revoked_at = now() WHERE source = '0050';
--
-- Take and verify a database backup before applying. Apply AS THE ROLE THAT OWNS THE APP TABLES.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0049') THEN
    RAISE EXCEPTION '0050: apply 0049 first';
  END IF;
  IF EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0050') THEN
    RAISE NOTICE '0050 already applied — nothing to do';
  END IF;
END $$;

INSERT INTO contractor_gate_legacy_exemptions (worker_id, company_id, source)
SELECT w.id, w.company_id, '0050'
  FROM workers w
 WHERE w.worker_type = 'contractor'
   AND w.status::text = 'active'
   AND COALESCE(w.is_active, TRUE)
   AND w.company_id IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0050')
   AND NOT EXISTS (SELECT 1 FROM worker_onboarding o WHERE o.worker_id = w.id AND o.package_key = 'contractor_hub_v2')
ON CONFLICT (worker_id) DO NOTHING;

INSERT INTO paylink_migrations.applied (version, name)
VALUES ('0050', 'contractor_gate_legacy_exemptions')
ON CONFLICT (version) DO NOTHING;

COMMIT;
