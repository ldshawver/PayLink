/**
 * Company ownership: how a company gets an owner.
 *
 * An owner is the only person who can decide who signs for the company
 * (contractor-onboarding/signing-authority.ts), so ownership is never set
 * directly. It is offered by email and taken by the recipient:
 *
 *   offer  — a current owner of the company, or, while it has none, a platform
 *            administrator. Password re-entered by the caller's route.
 *   accept — opening the emailed link proves the address. Someone with an
 *            account signs in and re-enters their password: they get an owner
 *            grant for that one company, and the address is verified on their
 *            account. Someone without one creates it (identity-db.ts).
 *
 * Platform accounts can never accept. An account in another tenant cannot accept either. An offer made by
 * the platform dies as soon as the company has an owner. Every step is written
 * to authorization_audit_log (ids only; no addresses). Ownership of one
 * company never extends to another.
 */
import { sql } from "drizzle-orm";
import { db } from "./db";
import { createOrRefreshInvite, getLiveInviteByToken, revokeUndeliveredInvite, type InviteRow } from "./identity/identity-db";
import { COUNTERSIGN_HOME_ROLES, SIGNING_OWNER_ROLES, isOnboardingPlatformRole, roleList } from "./contractor-onboarding/roles";
import { canManageSigningAuthority } from "./contractor-onboarding/signing-authority";
import { escapeHtml, smtpMailer, type Mailer } from "./contractor-onboarding/invite";

export const OWNER_INVITE_KIND = "company_owner" as const;
export const OWNER_ROLE = "tenant_owner" as const;

type Exec = { execute: (q: any) => Promise<any> };
const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);
const firstRow = <T>(r: any): T | undefined => rowsOf<T>(r)[0];
export type Fail = { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });
const INVALID = fail(400, "invalid_link", "This link is invalid or has expired. Ask for a new one.");

const audit = (x: Exec, a: { actor: string; target?: string | null; change: string; companyId: string; after?: unknown }) => x.execute(sql`
  INSERT INTO authorization_audit_log (actor_user_id, target_user_id, target_resource, change_type, after_value, company_id)
  VALUES (${a.actor}, ${a.target ?? null}, 'company_ownership', ${a.change}, ${a.after ? JSON.stringify(a.after) : null}, ${a.companyId})`);

export interface Owner { userId: string; name: string; email: string | null; emailVerified: boolean }
/** Active, non-platform owners of the company (home role or grant) — the people signing-authority.ts accepts as owner. */
export async function companyOwners(q: Exec, companyId: string): Promise<Owner[]> {
  return rowsOf<any>(await q.execute(sql`
    SELECT u.id, u.username, u.first_name, u.last_name, u.email, u.email_verified_at FROM users u
     WHERE COALESCE(u.is_active, true) AND u.role NOT LIKE 'platform\\_%'
       AND ((u.company_id = ${companyId} AND u.role IN (${roleList(SIGNING_OWNER_ROLES)}))
            OR EXISTS (SELECT 1 FROM company_user_access a WHERE a.user_id = u.id AND a.company_id = ${companyId}
                         AND a.is_active AND a.role IN (${roleList(SIGNING_OWNER_ROLES)})))
     ORDER BY u.username`)).map((u) => ({
    userId: u.id, name: [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username, email: u.email ?? null, emailVerified: !!u.email_verified_at,
  }));
}

/** May this user offer ownership of the company now? */
export async function canOfferOwnership(user: { id: string; role?: string | null } | null | undefined, companyId: string): Promise<boolean> {
  if (!user) return false;
  if (await canManageSigningAuthority(user as any, companyId)) return true;
  return isOnboardingPlatformRole(user.role) && (await companyOwners(db, companyId)).length === 0;
}

export async function pendingOwnerInvite(companyId: string): Promise<{ sentAt: string; expiresAt: string } | null> {
  const r = firstRow<any>(await db.execute(sql`
    SELECT last_sent_at, expires_at FROM account_invites
     WHERE company_id = ${companyId} AND relationship_kind = ${OWNER_INVITE_KIND} AND status = 'pending' AND expires_at > NOW()
     ORDER BY created_at DESC LIMIT 1`));
  return r ? { sentAt: new Date(r.last_sent_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString() } : null;
}

/** The caller must already have passed canOfferOwnership and re-entered their password. */
export async function offerOwnership(args: { companyId: string; actorUserId: string; email: unknown; baseUrl: string | null; mailer?: Mailer }): Promise<{ ok: true; expiresAt: string } | Fail> {
  const email = typeof args.email === "string" ? args.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return fail(400, "email_required", "Enter a valid email address.");
  if (!args.baseUrl) return fail(503, "not_configured", "Invitations are not configured on this server (APP_BASE_URL is missing).");
  const company = firstRow<any>(await db.execute(sql`SELECT name, COALESCE(is_demo, false) AS is_demo FROM companies WHERE id = ${args.companyId}`));
  if (!company || company.is_demo) return fail(404, "not_found", "Company not found.");
  const inv = await createOrRefreshInvite({
    companyId: args.companyId, email, relationshipKind: OWNER_INVITE_KIND, relationshipId: args.companyId, role: OWNER_ROLE, invitedByUserId: args.actorUserId,
  });
  const link = `${args.baseUrl.replace(/\/+$/, "")}/accept-invite?token=${encodeURIComponent(inv.rawToken)}`;
  const lines = [
    `You have been asked to become an owner of ${company.name} in MyPayLink.`,
    `An owner decides who may sign agreements for the company. Ownership takes effect only when you open this link and confirm with your password.`,
    `The link works once and expires on ${inv.expiresAt.toUTCString()}. If you did not expect this, ignore it.`,
  ];
  const { sent } = await (args.mailer ?? smtpMailer)({
    to: email, subject: `Confirm ownership of ${String(company.name).replace(/[\r\n]+/g, " ")}`,
    text: [...lines, link].join("\n\n"),
    html: `${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("")}<p><a href="${escapeHtml(link)}">Review and confirm</a></p>`,
  }).catch(() => ({ sent: false }));
  if (!sent) await revokeUndeliveredInvite(inv.id);
  await audit(db, { actor: args.actorUserId, change: sent ? "company_ownership_offered" : "company_ownership_offer_failed", companyId: args.companyId, after: { inviteId: inv.id } });
  return sent ? { ok: true, expiresAt: inv.expiresAt.toISOString() } : fail(502, "send_failed", "The email could not be sent, so nothing was offered. Try again.");
}

/** An offer stands while whoever made it could still make it: a current owner, or the platform while there is no owner. */
export async function ownerInviteStands(x: Exec, invite: Pick<InviteRow, "id" | "companyId">): Promise<boolean> {
  const by = firstRow<any>(await x.execute(sql`
    SELECT u.id, u.role FROM account_invites i JOIN users u ON u.id = i.invited_by_user_id AND COALESCE(u.is_active, true) WHERE i.id = ${invite.id}`));
  if (!by || !invite.companyId) return false;
  const owners = await companyOwners(x, invite.companyId);
  return owners.some((o) => o.userId === by.id) || (owners.length === 0 && isOnboardingPlatformRole(by.role));
}

/** New account created through the offer (identity-db.ts acceptInviteWithUser, same transaction). */
export async function recordNewOwnerAccount(tx: Exec, a: { userId: string; companyId: string | null }): Promise<void> {
  if (a.companyId) await audit(tx, { actor: a.userId, target: a.userId, change: "company_ownership_accepted", companyId: a.companyId, after: { basis: "new_account" } });
}

/** An existing, signed-in account accepts. The caller must have re-entered their password. */
export async function acceptOwnership(args: { userId: string; rawToken: unknown }): Promise<{ ok: true; companyId: string; companyName: string } | Fail> {
  const invite = typeof args.rawToken === "string" ? await getLiveInviteByToken(args.rawToken) : null;
  if (!invite || invite.relationshipKind !== OWNER_INVITE_KIND || !invite.companyId) return INVALID;
  const companyId = invite.companyId;
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`company-owner:${companyId}`}))`);
    const live = firstRow(await tx.execute(sql`SELECT id FROM account_invites WHERE id = ${invite.id} AND status = 'pending' AND expires_at > NOW() FOR UPDATE`));
    if (!live || !(await ownerInviteStands(tx, invite))) return INVALID;
    const u = firstRow<any>(await tx.execute(sql`SELECT id, role, company_id, email FROM users WHERE id = ${args.userId} AND COALESCE(is_active, true) FOR UPDATE`));
    if (!u) return INVALID;
    if (String(u.role ?? "").startsWith("platform_")) return fail(403, "platform_account", "A platform account cannot own a company. Sign in with a company administrator account, or create one from the link.");
    if (!(COUNTERSIGN_HOME_ROLES as readonly string[]).includes(String(u.role ?? ""))) return fail(403, "not_administrator", "Sign in with a company administrator or manager account, or create one from the link.");
    const sameTenant = firstRow<any>(await tx.execute(sql`
      SELECT ${u.company_id ?? null}::varchar IS NULL OR ${u.company_id ?? null}::varchar = ${companyId}
             OR EXISTS (SELECT 1 FROM tenant_companies a JOIN tenant_companies b ON b.tenant_id = a.tenant_id
                         WHERE a.company_id = ${u.company_id ?? null}::varchar AND b.company_id = ${companyId}) AS ok`));
    if (!sameTenant?.ok) return fail(409, "other_organization", "This account belongs to another organization. Sign out and create an account for this company from the link.");
    const current = String(u.email ?? "").trim().toLowerCase();
    if (current && current !== invite.email) return fail(409, "different_email", "This link was sent to a different address than the one on your account. Ask for it to be sent to your account's address.");
    const taken = firstRow(await tx.execute(sql`SELECT id FROM users WHERE LOWER(email) = ${invite.email} AND id <> ${u.id} LIMIT 1`));
    if (taken) return fail(409, "email_in_use", "Another account already uses this address. Sign in with that account, or ask for the link to be sent to a different address.");
    await tx.execute(sql`UPDATE users SET email = ${invite.email}, email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = ${u.id}`);
    await tx.execute(sql`
      INSERT INTO company_user_access (user_id, company_id, role, is_active, granted_by_user_id)
      VALUES (${u.id}, ${companyId}, ${OWNER_ROLE}, true, (SELECT invited_by_user_id FROM account_invites WHERE id = ${invite.id}))
      ON CONFLICT (user_id, company_id) DO UPDATE SET role = EXCLUDED.role, is_active = true, granted_by_user_id = EXCLUDED.granted_by_user_id, updated_at = NOW()`);
    await tx.execute(sql`UPDATE account_invites SET status = 'accepted', accepted_at = NOW(), invited_user_id = ${u.id} WHERE id = ${invite.id}`);
    await audit(tx, { actor: u.id, target: u.id, change: "company_ownership_accepted", companyId, after: { inviteId: invite.id, basis: "existing_account", emailAdded: !current } });
    const c = firstRow<any>(await tx.execute(sql`SELECT name FROM companies WHERE id = ${companyId}`));
    return { ok: true as const, companyId, companyName: c?.name ?? "the company" };
  });
}
