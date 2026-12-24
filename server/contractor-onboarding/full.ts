/**
 * Contractor onboarding — "Full (new relationship + docs)".
 *
 * One administrator action, from Contractor Hub → Onboarding → New Onboarding:
 *   1. creates the contractor (first/last name, email, phone, hourly or
 *      invoice type) in the CHOSEN company — which must be one the
 *      administrator administers (home company with an admin role, an active
 *      company_user_access grant as admin/owner/HR admin, or — for a platform
 *      administrator — any active non-demo company). No number yet: the
 *      contractor number and PIN are issued when the onboarding is approved
 *      (review.ts);
 *   2. sends the W-9 through Documenso to the contractor's email, with the
 *      company's name and address prefilled in the requester box;
 *   3. sends the independent contractor agreement: the company representative
 *      signs first (signing order 1), then the contractor (signing order 2).
 * The contractor also gets the government-ID upload step on their checklist.
 *
 * Readiness is checked first (esign.ts checkDeliveryReadiness, including each
 * template's setup in Documenso): when either document cannot be sent, nothing
 * is created and the reason is returned per document. If a send still fails
 * after creation (Documenso refuses or does not answer), the contractor is
 * kept: each document's outcome is stored and shown on the onboarding page,
 * where it can be sent again — idempotently, and only after an unanswered send
 * has been reconciled with Documenso (esign.ts).
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import { createContractorForOnboarding, findExistingWorkerByEmail, DUPLICATE_EMAIL_MESSAGE, normalizeCreateInput, CONTRACTOR_KINDS, type ContractorKind, type CreateContractorInput, type CreateOutcome } from "./create";
import { ONBOARDING_ADMIN_ROLES, ONBOARDING_GRANT_ROLES, isOnboardingPlatformRole, roleList } from "./roles";
import { checkDeliveryReadiness, startOnboardingSignature, type DeliveryReadiness, type DocumensoTemplateClient, type EsignKind, type StartOutcome, FULL_FLOW } from "./esign";

const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);
const firstRow = <T>(r: any): T | undefined => rowsOf<T>(r)[0];
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type FullInput = CreateContractorInput & { companyId: string; contractorKind: ContractorKind };
export function normalizeFullInput(body: unknown): { ok: true; value: FullInput } | { ok: false; message: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const base = normalizeCreateInput(b);
  if (!base.ok) return base;
  if (!base.value.phone) return { ok: false, message: "Enter the contractor's phone number." };
  const companyId = typeof b.companyId === "string" ? b.companyId.trim() : "";
  if (!ID_RE.test(companyId)) return { ok: false, message: "Choose the company the contractor will work for." };
  // Older clients send no type: they always created invoice contractors.
  const contractorKind = b.contractorKind === undefined || b.contractorKind === null || b.contractorKind === "" ? "invoice" : b.contractorKind;
  if (!(CONTRACTOR_KINDS as readonly unknown[]).includes(contractorKind)) return { ok: false, message: "Choose the contractor type (hourly or invoice)." };
  return { ok: true, value: { ...base.value, companyId, contractorKind: contractorKind as ContractorKind } };
}

export interface CompanyOption { id: string; name: string; hasAddress: boolean }

export type OnboardingActor = { id: string; companyId?: string | null; workerId?: string | null; role?: string | null };

/**
 * Companies this user may onboard contractors into — the single authorization
 * set for the Full flow (dropdown AND create):
 *   - their home company when their role administers it (the home company falls
 *     back to the user's linked worker record when users.company_id is empty —
 *     same rule as resolveTenantCompanyId);
 *   - companies where they hold an active admin/owner/HR-admin grant in
 *     company_user_access;
 *   - for a platform administrator (platform_super_admin / platform_admin /
 *     platform_owner): every company that is not suspended or cancelled.
 *     Previously platform accounts without a grant got an empty list
 *     ("doesn't administer any company yet").
 * Demo companies are never in the set, for anyone: onboarding sends real
 * Documenso emails (W-9, agreement) and an account invitation, and a demo
 * admin who signed in with a password has no demo session flag for
 * blockDemoWrites to catch.
 */
export async function listOnboardingCompanies(user: OnboardingActor): Promise<CompanyOption[]> {
  const homeAdmin = (ONBOARDING_ADMIN_ROLES as readonly string[]).includes(String(user.role ?? ""));
  const platform = isOnboardingPlatformRole(user.role);
  const rows = rowsOf<any>(await db.execute(sql`
    SELECT c.id, COALESCE(NULLIF(TRIM(c.legal_name), ''), c.name) AS name,
           (COALESCE(TRIM(c.address), '') <> '' AND COALESCE(TRIM(c.city), '') <> '') AS has_address
      FROM companies c
     WHERE NOT COALESCE(c.is_demo, false)
       AND ((${homeAdmin} AND c.id = COALESCE(${user.companyId ?? null}::varchar,
                                             (SELECT w.company_id FROM workers w WHERE w.id = ${user.workerId ?? null}::varchar)))
         OR EXISTS (SELECT 1 FROM company_user_access a WHERE a.user_id = ${user.id} AND a.company_id = c.id
                      AND a.is_active AND a.role IN (${roleList(ONBOARDING_GRANT_ROLES)}))
         OR (${platform} AND lower(COALESCE(c.subscription_status, '')) NOT IN ('cancelled', 'canceled', 'suspended')))
     ORDER BY 2`));
  return rows.map((r) => ({ id: r.id, name: r.name, hasAddress: !!r.has_address }));
}

export type OnboardingAccessBasis = "home_admin" | "company_grant" | "platform_admin";

/** users.company_id, else the linked worker's company (resolveTenantCompanyId's rule). */
export async function onboardingHomeCompanyId(user: OnboardingActor): Promise<string | null> {
  if (user.companyId) return user.companyId;
  if (!user.workerId) return null;
  const w = firstRow<{ company_id: string | null }>(await db.execute(sql`SELECT company_id FROM workers WHERE id = ${user.workerId}`));
  return w?.company_id ?? null;
}

/** Why the user may onboard into `companyId` — recorded in the audit trail. */
export async function onboardingAccessBasis(user: OnboardingActor, companyId: string): Promise<OnboardingAccessBasis | null> {
  if ((ONBOARDING_ADMIN_ROLES as readonly string[]).includes(String(user.role ?? "")) && (await onboardingHomeCompanyId(user)) === companyId) return "home_admin";
  const g = firstRow(await db.execute(sql`
    SELECT 1 FROM company_user_access WHERE user_id = ${user.id} AND company_id = ${companyId} AND is_active
       AND role IN (${roleList(ONBOARDING_GRANT_ROLES)}) LIMIT 1`));
  if (g) return "company_grant";
  return isOnboardingPlatformRole(user.role) ? "platform_admin" : null;
}

export type InviteResult = { outcome: "sent" | "already_sent" | "in_progress" } | { outcome: "not_sent"; code: string; message: string };
export type DocResult = { outcome: "sent" | "already_sent" | "in_progress" } | { outcome: "not_sent"; code: string; message: string };
export type FullOutcome =
  | { ok: true; workerId: string; onboardingId: string; employeeNumber: string | null; companyId: string; documents: Record<EsignKind, DocResult>; invite: InviteResult | null }
  | Exclude<CreateOutcome, { ok: true }>
  | { ok: false; status: 404; code: "company_not_allowed"; message: string }
  | { ok: false; status: 409; code: "documents_not_ready"; message: string; documents: DeliveryReadiness["documents"] };

const toDocResult = (r: StartOutcome): DocResult => (r.ok ? { outcome: r.outcome } : { outcome: "not_sent", code: r.code, message: r.message });

export async function createFullContractorOnboarding(args: {
  user: OnboardingActor;
  input: FullInput; client?: DocumensoTemplateClient;
  /** Sends the expiring account-setup invitation (so the contractor can upload their ID). */
  sendInvite?: (a: { companyId: string; onboardingId: string; actorUserId: string }) => Promise<{ ok: true; outcome: "sent" | "already_sent" | "in_progress" } | { ok: false; code: string; message: string }>;
}): Promise<FullOutcome> {
  const { user, input } = args;
  const allowed = (await listOnboardingCompanies(user)).some((c) => c.id === input.companyId);
  // Same answer for "doesn't exist" and "not yours": never reveal other companies.
  if (!allowed) return { ok: false, status: 404, code: "company_not_allowed", message: "Choose a company you administer." };

  // Both documents must be able to go out (switch on, Documenso configured, templates
  // approved and correct in Documenso, this admin able to sign for the company)
  // BEFORE anything is created: no contractor record or number for a send that cannot happen.
  // An existing worker comes first: offer their onboarding instead of a Documenso readiness error.
  const existing = await findExistingWorkerByEmail(db, input.companyId, input.email);
  if (existing) {
    return { ok: false, status: 409, code: "duplicate_email", message: DUPLICATE_EMAIL_MESSAGE, workerId: existing.workerId, onboardingId: existing.onboardingId, existingWorker: existing };
  }
  const readiness = await checkDeliveryReadiness({ companyId: input.companyId, representativeUserId: user.id, live: true, client: args.client });
  if (!readiness.ready) {
    const first = readiness.documents.w9.ready ? readiness.documents.contractor_agreement : readiness.documents.w9;
    return { ok: false, status: 409, code: "documents_not_ready", documents: readiness.documents,
      message: `The W-9 and agreement cannot be sent for this company yet, so the contractor was not added. ${first.message ?? ""}`.trim() };
  }

  const created = await createContractorForOnboarding({
    companyId: input.companyId, actorUserId: user.id, flow: FULL_FLOW,
    contractorKind: input.contractorKind, deferNumber: true,
    input: { firstName: input.firstName, lastName: input.lastName, email: input.email, phone: input.phone },
  });
  if (!created.ok) return created;
  // Who authorized the company: home admin, company grant, or platform administrator.
  // Ids and the basis only — no names, emails, phone numbers or tax data.
  const basis = await onboardingAccessBasis(user, input.companyId);
  await db.execute(sql`
    INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, actor_user_id, actor_type, event_type, after_json)
    VALUES (${input.companyId}, ${created.workerId}, ${created.onboardingId}, ${user.id}, 'admin', 'company_access_authorized',
            ${JSON.stringify({ basis, actorRole: String(user.role ?? "") })})`);

  const actor = { type: "admin" as const, userId: user.id };
  const send = async (kind: EsignKind): Promise<DocResult> => {
    try {
      return toDocResult(await startOnboardingSignature({ companyId: input.companyId, onboardingId: created.onboardingId, kind, actor, client: args.client }));
    } catch (e) {
      console.warn(`[contractor-onboarding] full flow send failed (kind=${kind})`);
      return { outcome: "not_sent", code: "send_failed", message: "The document could not be sent. Send it again from the onboarding page." };
    }
  };
  // W-9 first (to the contractor), then the agreement (company representative first).
  const w9 = await send("w9");
  const contractor_agreement = await send("contractor_agreement");
  let invite: InviteResult | null = null;
  if (args.sendInvite) {
    try {
      const r = await args.sendInvite({ companyId: input.companyId, onboardingId: created.onboardingId, actorUserId: user.id });
      invite = r.ok ? { outcome: r.outcome } : { outcome: "not_sent", code: r.code, message: r.message };
    } catch {
      invite = { outcome: "not_sent", code: "send_failed", message: "The account setup invitation could not be sent. Send it again from the onboarding page." };
    }
  }
  return { ok: true, workerId: created.workerId, onboardingId: created.onboardingId, employeeNumber: created.employeeNumber, companyId: input.companyId,
    documents: { w9, contractor_agreement }, invite };
}
