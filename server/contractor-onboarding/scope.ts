/**
 * Contractor onboarding — which company an administrator or manager acts in.
 *
 * One rule for every /api/contractor-onboarding route, built on the existing
 * membership model (users.company_id, company_user_access, platform roles) —
 * no separate permission table:
 *
 *   manage  (create, send, invite, review, template settings):
 *           exactly the companies listOnboardingCompanies() returns — home
 *           company with an admin role, an admin/owner/HR-admin grant, or any
 *           active non-demo company for a platform administrator.
 *   view    (lists, status, assessment, captured values, private documents):
 *           the manage set, plus the home company (the route's requireRole
 *           already limits who gets here) and companies where the user holds an
 *           admin/owner/HR-admin/manager grant. A platform administrator may
 *           view any company's onboarding records.
 *
 * Record routes resolve the company FROM THE RECORD and then authorize it, so
 * an administrator of companies A and C can work on C's onboardings, while a
 * record in a company outside the set answers exactly like a missing one (404).
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import { CONTRACTOR_ONBOARDING_PACKAGE } from "./create";
import { listOnboardingCompanies, onboardingHomeCompanyId, type OnboardingActor } from "./full";
export { onboardingHomeCompanyId, onboardingAccessBasis, type OnboardingAccessBasis } from "./full";
import { ONBOARDING_VIEW_GRANT_ROLES, isOnboardingPlatformRole, roleList } from "./roles";

export type OnboardingScopeMode = "manage" | "view";

const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);
const firstRow = <T>(r: any): T | undefined => rowsOf<T>(r)[0];
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

async function viewGrantCompanyIds(user: OnboardingActor): Promise<string[]> {
  return rowsOf<{ company_id: string }>(await db.execute(sql`
    SELECT DISTINCT company_id FROM company_user_access
     WHERE user_id = ${user.id} AND is_active AND role IN (${roleList(ONBOARDING_VIEW_GRANT_ROLES)})`)).map((r) => r.company_id);
}

/** Whether `user` may act on `companyId`'s contractor onboarding in `mode`. Server-side only. */
export async function onboardingCompanyAllowed(
  user: OnboardingActor | null | undefined, companyId: string | null | undefined, mode: OnboardingScopeMode,
): Promise<boolean> {
  if (!user?.id || !companyId || !ID_RE.test(companyId)) return false;
  if (mode === "view" && isOnboardingPlatformRole(user.role)) return true;
  if ((await listOnboardingCompanies(user)).some((c) => c.id === companyId)) return true;
  if (mode === "manage") return false;
  if ((await onboardingHomeCompanyId(user)) === companyId) return true;
  return (await viewGrantCompanyIds(user)).includes(companyId);
}

/** Company of one contractor onboarding record, when the user may act on it; else null (caller answers 404). */
export async function resolveOnboardingRecordCompany(
  user: OnboardingActor | null | undefined, onboardingId: string, mode: OnboardingScopeMode,
): Promise<string | null> {
  if (!user || !ID_RE.test(onboardingId)) return null;
  const o = firstRow<{ company_id: string }>(await db.execute(sql`
    SELECT company_id FROM worker_onboarding WHERE id = ${onboardingId} AND package_key = ${CONTRACTOR_ONBOARDING_PACKAGE}`));
  if (!o) return null;
  return (await onboardingCompanyAllowed(user, o.company_id, mode)) ? o.company_id : null;
}

/** Company of one captured document value, when the user may act on it; else null. */
export async function resolveCaptureCompany(
  user: OnboardingActor | null | undefined, captureId: string, mode: OnboardingScopeMode,
): Promise<string | null> {
  if (!user || !ID_RE.test(captureId)) return null;
  const c = firstRow<{ company_id: string }>(await db.execute(sql`
    SELECT company_id FROM contractor_onboarding_field_captures WHERE id = ${captureId}`).catch(() => [] as any));
  if (!c) return null;
  return (await onboardingCompanyAllowed(user, c.company_id, mode)) ? c.company_id : null;
}

/**
 * Company for a list/settings route. A requested ?companyId= must be in the
 * user's set (else `{ ok: false }` → 404, same as a company that doesn't
 * exist). Without one: the home company when allowed, else the only company in
 * the set, else none (an empty list — never "all companies").
 */
export async function resolveOnboardingListCompany(
  user: OnboardingActor | null | undefined, requested: unknown, mode: OnboardingScopeMode,
): Promise<{ ok: true; companyId: string | null } | { ok: false }> {
  if (!user) return { ok: true, companyId: null };
  const req = typeof requested === "string" ? requested.trim() : "";
  if (req) return (await onboardingCompanyAllowed(user, req, mode)) ? { ok: true, companyId: req } : { ok: false };
  const home = await onboardingHomeCompanyId(user);
  if (home && (await onboardingCompanyAllowed(user, home, mode))) return { ok: true, companyId: home };
  const ids = new Set((await listOnboardingCompanies(user)).map((c) => c.id));
  if (mode === "view") for (const id of await viewGrantCompanyIds(user)) ids.add(id);
  return { ok: true, companyId: ids.size === 1 ? [...ids][0] : null };
}
