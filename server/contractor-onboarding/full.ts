/**
 * Contractor onboarding — "Full (new relationship + docs)".
 *
 * One administrator action, from Contractor Hub → Onboarding → New Onboarding:
 *   1. creates the contractor (first/last name, email, phone, hourly or
 *      invoice type) in the CHOSEN company — which must be one the
 *      administrator administers (home company with role admin, or an active
 *      company_user_access grant as admin/owner). No number yet: the
 *      contractor number and PIN are issued when the onboarding is approved
 *      (review.ts);
 *   2. sends the W-9 through Documenso to the contractor's email, with the
 *      company's name and address prefilled in the requester box;
 *   3. sends the independent contractor agreement: the company representative
 *      signs first (signing order 1), then the contractor (signing order 2).
 * The contractor also gets the government-ID upload step on their checklist.
 *
 * The contractor is created even when a document cannot be sent (e.g. e-sign
 * is switched off or a template isn't configured): each document reports its
 * own outcome and can be sent again from the onboarding page — nothing is
 * half-sent, and the send itself is idempotent (esign.ts).
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import { createContractorForOnboarding, normalizeCreateInput, CONTRACTOR_KINDS, type ContractorKind, type CreateContractorInput, type CreateOutcome } from "./create";
import { ONBOARDING_ADMIN_ROLES, ONBOARDING_GRANT_ROLES, roleList } from "./roles";
import { startOnboardingSignature, type DocumensoTemplateClient, type EsignKind, type StartOutcome, FULL_FLOW } from "./esign";

const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);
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
 * Companies this user may onboard contractors into: their home company when
 * their role administers it, plus companies where they hold an active
 * admin/owner grant. The home company falls back to the user's linked worker
 * record when users.company_id is empty (same rule as resolveTenantCompanyId).
 */
export async function listOnboardingCompanies(user: OnboardingActor): Promise<CompanyOption[]> {
  const homeAdmin = (ONBOARDING_ADMIN_ROLES as readonly string[]).includes(String(user.role ?? ""));
  const rows = rowsOf<any>(await db.execute(sql`
    SELECT c.id, COALESCE(NULLIF(TRIM(c.legal_name), ''), c.name) AS name,
           (COALESCE(TRIM(c.address), '') <> '' AND COALESCE(TRIM(c.city), '') <> '') AS has_address
      FROM companies c
     WHERE (${homeAdmin} AND c.id = COALESCE(${user.companyId ?? null}::varchar,
                                            (SELECT w.company_id FROM workers w WHERE w.id = ${user.workerId ?? null}::varchar)))
        OR EXISTS (SELECT 1 FROM company_user_access a WHERE a.user_id = ${user.id} AND a.company_id = c.id
                     AND a.is_active AND a.role IN (${roleList(ONBOARDING_GRANT_ROLES)}))
     ORDER BY 2`));
  return rows.map((r) => ({ id: r.id, name: r.name, hasAddress: !!r.has_address }));
}

export type InviteResult = { outcome: "sent" | "already_sent" | "in_progress" } | { outcome: "not_sent"; code: string; message: string };
export type DocResult = { outcome: "sent" | "already_sent" | "in_progress" } | { outcome: "not_sent"; code: string; message: string };
export type FullOutcome =
  | { ok: true; workerId: string; onboardingId: string; employeeNumber: string | null; companyId: string; documents: Record<EsignKind, DocResult>; invite: InviteResult | null }
  | Exclude<CreateOutcome, { ok: true }>
  | { ok: false; status: 404; code: "company_not_allowed"; message: string };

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

  const created = await createContractorForOnboarding({
    companyId: input.companyId, actorUserId: user.id, flow: FULL_FLOW,
    contractorKind: input.contractorKind, deferNumber: true,
    input: { firstName: input.firstName, lastName: input.lastName, email: input.email, phone: input.phone },
  });
  if (!created.ok) return created;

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
