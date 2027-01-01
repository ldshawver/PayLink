/** Contractor onboarding: which roles may onboard contractors and countersign the agreement. */
import { sql } from "drizzle-orm";
import { PLATFORM_ORG_ADMIN_ROLES } from "../auth/org-ownership-guard";

/**
 * Tenant roles that administer their home company. Mirrors the "admin" aliases
 * of expandRoleForGuard() in routes.ts, so everyone requireRole("admin") lets
 * into this route also sees their own company.
 */
export const ONBOARDING_ADMIN_ROLES = [
  "admin", "owner", "system_admin",
  "tenant_owner", "tenant_admin", "tenant_hr_admin", "tenant_payroll_admin", "tenant_finance_admin",
] as const;
/** Roles on a company_user_access grant that let the holder onboard into that company. */
export const ONBOARDING_GRANT_ROLES = ["admin", "owner", "tenant_owner", "tenant_admin", "tenant_hr_admin"] as const;
/**
 * Platform roles whose administrative scope is every company (the same roles
 * expandRoleForGuard() aliases to "admin", and the PLATFORM_ORG_ADMIN_ROLES set
 * canAccessCompany() already lets through). platform_support / _sales /
 * _implementation / _billing / _auditor get no admin alias, so they never
 * reach these routes.
 */
export const ONBOARDING_PLATFORM_ROLES: ReadonlySet<string> = PLATFORM_ORG_ADMIN_ROLES;
export const isOnboardingPlatformRole = (role: string | null | undefined) => !!role && ONBOARDING_PLATFORM_ROLES.has(role);
export const roleList = (roles: readonly string[]) => sql.join(roles.map((r) => sql`${r}`), sql`, `);
/**
 * Home-company roles that may be GIVEN signing authority (signing-authority.ts):
 * the admin roles plus managers. The role alone never lets anyone sign.
 */
export const COUNTERSIGN_HOME_ROLES = [...ONBOARDING_ADMIN_ROLES, "manager", "tenant_manager"] as const;
/** Grant roles that may be given signing authority. */
export const COUNTERSIGN_GRANT_ROLES = [...ONBOARDING_GRANT_ROLES, "manager"] as const;
/** Who may assign and revoke company signing authority (home role or grant). Never a platform role. */
export const SIGNING_OWNER_ROLES = ["owner", "tenant_owner"] as const;
/**
 * Read access to a company's onboarding records and private personnel
 * documents (signed W-9, signed agreement, government ID): company admins,
 * delegated HR admins and managers — at home, or through an active grant.
 */
export const ONBOARDING_VIEW_HOME_ROLES = COUNTERSIGN_HOME_ROLES;
export const ONBOARDING_VIEW_GRANT_ROLES = COUNTERSIGN_GRANT_ROLES;
