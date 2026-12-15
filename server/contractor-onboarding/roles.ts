/** Contractor onboarding: which roles may onboard contractors and countersign the agreement. */
import { sql } from "drizzle-orm";

/**
 * Tenant roles that administer their home company. Mirrors the "admin" aliases
 * of expandRoleForGuard() in routes.ts, so everyone requireRole("admin") lets
 * into this route also sees their own company. Platform roles are left out on
 * purpose: platform accounts onboard only through an explicit company grant.
 */
export const ONBOARDING_ADMIN_ROLES = [
  "admin", "owner", "system_admin",
  "tenant_owner", "tenant_admin", "tenant_hr_admin", "tenant_payroll_admin", "tenant_finance_admin",
] as const;
/** Roles on a company_user_access grant that let the holder onboard into that company. */
export const ONBOARDING_GRANT_ROLES = ["admin", "owner", "tenant_owner", "tenant_admin", "tenant_hr_admin"] as const;
export const roleList = (roles: readonly string[]) => sql.join(roles.map((r) => sql`${r}`), sql`, `);
/** Home-company roles that may countersign the agreement: the admin roles plus managers. */
export const COUNTERSIGN_HOME_ROLES = [...ONBOARDING_ADMIN_ROLES, "manager", "tenant_manager"] as const;
/** Grant roles that may countersign. */
export const COUNTERSIGN_GRANT_ROLES = [...ONBOARDING_GRANT_ROLES, "manager"] as const;
