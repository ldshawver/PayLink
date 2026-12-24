/**
 * Company signing authority: who may sign contractor agreements FOR a company.
 *
 * Signing authority is never implied. An administrator, manager or platform
 * role, or an access grant, does not confer it; it exists only as an active row
 * here, put there by an owner of that company.
 *
 *   assign / revoke: an owner of the company (home role owner/tenant_owner, or
 *                    an active owner grant). Platform accounts never can, not
 *                    even with an owner grant, so no one at the platform can give
 *                    themselves authority.
 *   who can hold it: an active user with an email who works for the company
 *                    (admin/manager role at home or by grant), or a platform
 *                    administrator the owner names by exact email.
 *   effective:       all of that is re-checked whenever an agreement is sent;
 *                    losing the role, the email or the account ends it.
 *   revoking:        takes effect at once for new agreements, and an agreement
 *                    already sent is refused at completion if the holder signed
 *                    it after the revocation (esign-complete.ts).
 *
 * Audit: rows are never deleted or reused — each assignment keeps who, when and
 * why for both ends — and every change is also written to
 * authorization_audit_log (ids and reason only; no names or emails).
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import { COUNTERSIGN_GRANT_ROLES, COUNTERSIGN_HOME_ROLES, ONBOARDING_PLATFORM_ROLES, SIGNING_OWNER_ROLES, isOnboardingPlatformRole, roleList } from "./roles";
import type { OnboardingActor } from "./full";

type Exec = { execute: (x: any) => Promise<any> };
const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);
const firstRow = <T>(r: any): T | undefined => rowsOf<T>(r)[0];
export type Fail = { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });

export async function canManageSigningAuthority(user: OnboardingActor | null | undefined, companyId: string): Promise<boolean> {
  if (!user?.id || !companyId || String(user.role ?? "").startsWith("platform_")) return false;
  return !!firstRow(await db.execute(sql`
    SELECT 1 FROM users u JOIN companies c ON c.id = ${companyId} AND NOT COALESCE(c.is_demo, false)
     WHERE u.id = ${user.id} AND COALESCE(u.is_active, true)
       AND ((u.company_id = c.id AND u.role IN (${roleList(SIGNING_OWNER_ROLES)}))
            OR EXISTS (SELECT 1 FROM company_user_access a WHERE a.user_id = u.id AND a.company_id = c.id
                         AND a.is_active AND a.role IN (${roleList(SIGNING_OWNER_ROLES)})))`));
}

/** SQL: may user `u` hold signing authority for the company (apart from having been given it)? */
const eligible = (companyId: string, includePlatform: boolean) => sql`
  COALESCE(u.is_active, true) AND COALESCE(TRIM(u.email), '') <> ''
  AND ((u.company_id = ${companyId} AND u.role IN (${roleList(COUNTERSIGN_HOME_ROLES)}))
       OR EXISTS (SELECT 1 FROM company_user_access a WHERE a.user_id = u.id AND a.company_id = ${companyId}
                    AND a.is_active AND a.role IN (${roleList(COUNTERSIGN_GRANT_ROLES)}))
       ${includePlatform ? sql`OR u.role IN (${roleList([...ONBOARDING_PLATFORM_ROLES])})` : sql``})`;

const displayName = (u: any): string => [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || u.email || "Former user";

export type Signer = { authorityId: string; userId: string; name: string; email: string };
/** Everyone who can sign for the company right now, or only `userId`. */
export async function activeSigners(q: Exec, companyId: string, userId?: string | null): Promise<Signer[]> {
  if (userId === null) return [];
  return rowsOf<any>(await q.execute(sql`
    SELECT s.id AS authority_id, u.id, u.email, u.first_name, u.last_name, u.username
      FROM company_signing_authority s JOIN users u ON u.id = s.user_id
     WHERE s.company_id = ${companyId} AND s.revoked_at IS NULL AND ${eligible(companyId, true)}
       ${userId ? sql`AND u.id = ${userId}` : sql``}
     ORDER BY s.granted_at, s.id`)).map((u) => ({ authorityId: u.authority_id, userId: u.id, email: u.email, name: displayName(u) }));
}

/**
 * Who signs this agreement for the company: the first of `preferred` (the
 * onboarding's creator, then the administrator sending it) who has authority;
 * otherwise the company's only authorized signer. With several and no match,
 * null: a person must choose by sending it themselves.
 */
export async function chooseSigner(q: Exec, companyId: string, preferred: Array<string | null | undefined>): Promise<Signer | null> {
  const all = await activeSigners(q, companyId);
  for (const id of preferred) { const hit = id ? all.find((s) => s.userId === id) : undefined; if (hit) return hit; }
  return all.length === 1 ? all[0] : null;
}
export const NO_SIGNER_MESSAGE =
  "No authorized signer can sign this agreement for the company. A company owner must give signing authority to an active person with an email address. If several people have it, one of them must send the agreement.";

/** Was the authority used for an agreement still in force when its holder signed? */
export async function authorityCoveredSignature(authorityId: string, companyId: string, userId: string, signedAt: Date | null): Promise<boolean> {
  const s = firstRow<any>(await db.execute(sql`
    SELECT revoked_at AT TIME ZONE 'UTC' AS revoked_at FROM company_signing_authority
     WHERE id = ${authorityId} AND company_id = ${companyId} AND user_id = ${userId}`));
  if (!s) return false;
  if (!s.revoked_at) return true;
  return !!signedAt && Number.isFinite(signedAt.getTime()) && signedAt.getTime() <= new Date(s.revoked_at).getTime();
}

export interface AuthorityRow {
  id: string; userId: string; name: string; email: string | null; grantedBy: string | null; grantedAt: string; grantReason: string;
  revokedBy: string | null; revokedAt: string | null; revokeReason: string | null;
  /** Held but not usable now (role, email or account gone). */
  effective: boolean;
}
export async function signingAuthorityOverview(companyId: string): Promise<{ authorities: AuthorityRow[]; candidates: Array<{ userId: string; name: string; email: string }> }> {
  const rows = rowsOf<any>(await db.execute(sql`
    SELECT s.*, s.granted_at AT TIME ZONE 'UTC' AS g_at, s.revoked_at AT TIME ZONE 'UTC' AS r_at,
           u.email, u.first_name, u.last_name, u.username, COALESCE(${eligible(companyId, true)}, false) AS usable,
           g.first_name AS g_first, g.last_name AS g_last, g.username AS g_user, r.first_name AS r_first, r.last_name AS r_last, r.username AS r_user
      FROM company_signing_authority s LEFT JOIN users u ON u.id = s.user_id
      LEFT JOIN users g ON g.id = s.granted_by_user_id LEFT JOIN users r ON r.id = s.revoked_by_user_id
     WHERE s.company_id = ${companyId} ORDER BY s.revoked_at IS NOT NULL, s.granted_at DESC`));
  const candidates = rowsOf<any>(await db.execute(sql`
    SELECT u.id, u.email, u.first_name, u.last_name, u.username FROM users u
     WHERE ${eligible(companyId, false)}
       AND NOT EXISTS (SELECT 1 FROM company_signing_authority s WHERE s.company_id = ${companyId} AND s.user_id = u.id AND s.revoked_at IS NULL)
     ORDER BY u.username`));
  return {
    authorities: rows.map((x) => ({
      id: x.id, userId: x.user_id, name: displayName(x), email: x.email ?? null,
      grantedBy: displayName({ first_name: x.g_first, last_name: x.g_last, username: x.g_user }), grantedAt: new Date(x.g_at).toISOString(), grantReason: x.grant_reason,
      revokedBy: x.r_at ? displayName({ first_name: x.r_first, last_name: x.r_last, username: x.r_user }) : null,
      revokedAt: x.r_at ? new Date(x.r_at).toISOString() : null, revokeReason: x.revoke_reason ?? null,
      effective: !x.r_at && !!x.usable,
    })),
    candidates: candidates.map((u) => ({ userId: u.id, name: displayName(u), email: u.email })),
  };
}

const cleanReason = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() : "";
  return s.length >= 5 && s.length <= 500 ? s : null;
};
const REASON_MESSAGE = "Write a short reason (5 to 500 characters).";

/** The caller must already have passed canManageSigningAuthority and re-entered their password. */
export async function assignSigningAuthority(args: { companyId: string; actorUserId: string; body: unknown }): Promise<{ ok: true; id: string; outcome: "assigned" | "already_assigned" } | Fail> {
  const b = (args.body && typeof args.body === "object" ? args.body : {}) as Record<string, unknown>;
  const reason = cleanReason(b.reason);
  if (!reason) return fail(400, "reason_required", REASON_MESSAGE);
  const userId = typeof b.userId === "string" ? b.userId : "", email = typeof b.email === "string" ? b.email.trim().toLowerCase() : "";
  if (!userId && !email) return fail(400, "person_required", "Choose a person.");
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`csa:${args.companyId}`}))`);
    // A platform administrator is never listed; the owner must name one by exact email.
    const matches = rowsOf<any>(await tx.execute(userId
      ? sql`SELECT u.id FROM users u WHERE u.id = ${userId} AND ${eligible(args.companyId, false)}`
      : sql`SELECT u.id FROM users u WHERE lower(u.email) = ${email} AND ${eligible(args.companyId, true)}`));
    if (matches.length !== 1) return fail(404, "person_not_eligible", "No single active administrator or manager of this company matches. They need an active account with an email address.");
    const target = matches[0].id as string;
    const active = firstRow<any>(await tx.execute(sql`SELECT id FROM company_signing_authority WHERE company_id = ${args.companyId} AND user_id = ${target} AND revoked_at IS NULL`));
    if (active) return { ok: true as const, id: active.id as string, outcome: "already_assigned" as const };
    const row = firstRow<any>(await tx.execute(sql`
      INSERT INTO company_signing_authority (company_id, user_id, granted_by_user_id, grant_reason)
      VALUES (${args.companyId}, ${target}, ${args.actorUserId}, ${reason}) RETURNING id`))!;
    await tx.execute(sql`
      INSERT INTO authorization_audit_log (actor_user_id, target_user_id, target_resource, change_type, before_value, after_value, note, company_id)
      VALUES (${args.actorUserId}, ${target}, 'company_signing_authority', 'signing_authority_assigned', NULL, ${JSON.stringify({ authorityId: row.id })}, ${reason}, ${args.companyId})`);
    return { ok: true as const, id: row.id as string, outcome: "assigned" as const };
  });
}

export async function revokeSigningAuthority(args: { companyId: string; actorUserId: string; authorityId: string; body: unknown }): Promise<{ ok: true; outcome: "revoked" | "already_revoked"; awaitingSignature: number } | Fail> {
  const reason = cleanReason((args.body as any)?.reason);
  if (!reason) return fail(400, "reason_required", REASON_MESSAGE);
  return db.transaction(async (tx) => {
    const cur = firstRow<any>(await tx.execute(sql`
      SELECT id, user_id, revoked_at FROM company_signing_authority WHERE id = ${args.authorityId} AND company_id = ${args.companyId} FOR UPDATE`));
    if (!cur) return fail(404, "not_found", "Signing authority not found.");
    if (cur.revoked_at) return { ok: true as const, outcome: "already_revoked" as const, awaitingSignature: 0 };
    await tx.execute(sql`
      UPDATE company_signing_authority SET revoked_by_user_id = ${args.actorUserId}, revoked_at = (NOW() AT TIME ZONE 'UTC'), revoke_reason = ${reason} WHERE id = ${cur.id}`);
    await tx.execute(sql`
      INSERT INTO authorization_audit_log (actor_user_id, target_user_id, target_resource, change_type, before_value, after_value, note, company_id)
      VALUES (${args.actorUserId}, ${cur.user_id}, 'company_signing_authority', 'signing_authority_revoked', ${JSON.stringify({ authorityId: cur.id })}, NULL, ${reason}, ${args.companyId})`);
    const n = firstRow<any>(await tx.execute(sql`
      SELECT COUNT(*)::int AS n FROM worker_onboarding_documents d JOIN documenso_signature_requests r ON r.id = d.metadata_json::jsonb ->> 'signatureRequestId'
       WHERE d.company_id = ${args.companyId} AND d.document_type = 'contractor_agreement' AND d.metadata_json::jsonb ->> 'signingAuthorityId' = ${cur.id}
         AND r.status NOT IN ('completed','error','voided','declined','expired')`));
    return { ok: true as const, outcome: "revoked" as const, awaitingSignature: n?.n ?? 0 };
  });
}
