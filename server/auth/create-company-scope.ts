/**
 * Which company a newly created record belongs to.
 *
 * Mirrors the rule POST /api/customers already follows:
 *  - a tenant user always creates in the session user's own company; a body
 *    companyId that names another company is refused (403), never honored;
 *  - a platform user (global diagnostics role) must name the company in the
 *    body; the caller then checks the company exists and that the platform
 *    role may act for it, and writes an audit row.
 *
 * Pure: no database access, so it can be unit-tested directly.
 */
export type CreateScopeDecision =
  | { ok: true; companyId: string; platformActing: boolean }
  | { ok: false; status: 400 | 403; error: string; message: string };

export function decideCreateCompanyScope(input: {
  isPlatformUser: boolean;
  userCompanyId: string | null | undefined;
  bodyCompanyId: unknown;
  noun: string;
}): CreateScopeDecision {
  const body = typeof input.bodyCompanyId === "string" && input.bodyCompanyId.trim() ? input.bodyCompanyId.trim() : null;
  if (input.isPlatformUser) {
    if (!body) {
      return { ok: false, status: 400, error: "INVALID_COMPANY_CONTEXT", message: `Select a company before adding ${input.noun}.` };
    }
    return { ok: true, companyId: body, platformActing: true };
  }
  const own = input.userCompanyId || null;
  if (!own) {
    return {
      ok: false,
      status: 400,
      error: "INVALID_COMPANY_CONTEXT",
      message: "Your account is not associated with a company. Contact an administrator.",
    };
  }
  if (body && body !== own) {
    return { ok: false, status: 403, error: "COMPANY_MISMATCH", message: `You cannot create ${input.noun} for another company.` };
  }
  return { ok: true, companyId: own, platformActing: false };
}

/**
 * A reference (customer, template, …) given in a request body must belong to
 * the same company as the record it is attached to. A missing reference is
 * fine; an unknown one, or one in another company, is not.
 */
export function referenceBelongsToCompany(
  referenceId: unknown,
  referenced: { companyId?: string | null } | null | undefined,
  companyId: string,
): boolean {
  if (referenceId == null || referenceId === "") return true;
  return !!referenced && referenced.companyId === companyId;
}
