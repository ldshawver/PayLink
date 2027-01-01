/**
 * Contractor onboarding — automatic delivery.
 *
 * Starting onboarding sends everything the contractor needs without a further
 * administrator step: the account-setup invitation, the W-9 and the agreement.
 * Each item is tracked on its own, a failure never undoes the worker or the
 * other items, and every outcome is stored where the onboarding page shows it
 * with a retry (invite.ts: 'invite_failed'; esign.ts: 'esign_not_sent' /
 * 'esign_send_failed').
 *
 * Runs again when the contractor finishes account setup, to send whatever is
 * still outstanding. Both senders are idempotent: a document or invitation
 * already out is never sent twice. Nothing is sent for a demo company.
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import { CONTRACTOR_ONBOARDING_PACKAGE } from "./create";
import { startOnboardingSignature, type DocumensoTemplateClient, type EsignActor, type EsignKind, type StartOutcome } from "./esign";
import { sendSetupInvite, type Mailer } from "./invite";
import { openOnboarding } from "./worker-lifecycle";

const firstRow = <T>(r: any): T | undefined => (Array.isArray(r) ? r : r?.rows ?? [])[0];

export type ItemResult =
  | { outcome: "sent" | "already_sent" | "in_progress" | "not_needed" }
  | { outcome: "not_sent"; code: string; message: string };
export interface Delivery { invite: ItemResult; documents: Record<EsignKind, ItemResult> }

const notSent = (code: string, message: string): ItemResult => ({ outcome: "not_sent", code, message });
const docResult = (r: StartOutcome): ItemResult =>
  r.ok ? { outcome: r.outcome } : r.code === "already_completed" ? { outcome: "not_needed" } : notSent(r.code, r.message);

async function sendDocument(a: { companyId: string; onboardingId: string; kind: EsignKind; actor: EsignActor; client?: DocumensoTemplateClient }): Promise<ItemResult> {
  try {
    return docResult(await startOnboardingSignature(a));
  } catch {
    console.warn(`[contractor-onboarding] automatic send failed (kind=${a.kind})`);
    return notSent("send_failed", "The document could not be sent. Send it again from the onboarding page.");
  }
}

/** Invitation (unless the account exists or was just invited), then W-9, then agreement. Never throws. */
export async function deliverOnboarding(args: {
  companyId: string; onboardingId: string; actor: EsignActor; baseUrl: string | null;
  /** The caller already invited this contractor (one-step account provisioning). */
  alreadyInvited?: boolean;
  client?: DocumensoTemplateClient; mailer?: Mailer;
}): Promise<Delivery> {
  const { companyId, onboardingId, actor } = args;
  const all = (r: ItemResult): Delivery => ({ invite: r, documents: { w9: r, contractor_agreement: r } });
  try {
    const o = firstRow<any>(await db.execute(sql`
      SELECT COALESCE(c.is_demo, false) AS is_demo, o.status,
             EXISTS (SELECT 1 FROM onboarding_steps s WHERE s.onboarding_id = o.id AND s.step_key = 'account_setup' AND s.status = 'completed') AS setup_done
        FROM worker_onboarding o JOIN companies c ON c.id = o.company_id
       WHERE o.id = ${onboardingId} AND o.company_id = ${companyId} AND o.package_key = ${CONTRACTOR_ONBOARDING_PACKAGE} AND ${openOnboarding("o")}`));
    if (!o) return all(notSent("not_found", "Onboarding record not found."));
    if (o.is_demo) return all(notSent("demo_company", "Demo companies do not send real emails."));
    if (o.status === "verified") return all({ outcome: "not_needed" });

    let invite: ItemResult = { outcome: "not_needed" };
    if (args.alreadyInvited) invite = { outcome: "already_sent" };
    else if (!o.setup_done && actor.type === "admin") {
      try {
        const r = await sendSetupInvite({ companyId, onboardingId, actorUserId: actor.userId, baseUrl: args.baseUrl, mailer: args.mailer });
        invite = r.ok ? { outcome: r.outcome } : r.code === "already_set_up" ? { outcome: "not_needed" } : notSent(r.code, r.message);
      } catch {
        invite = notSent("send_failed", "The account setup invitation could not be sent. Send it again from the onboarding page.");
      }
    }
    const w9 = await sendDocument({ companyId, onboardingId, kind: "w9", actor, client: args.client });
    const contractor_agreement = await sendDocument({ companyId, onboardingId, kind: "contractor_agreement", actor, client: args.client });
    return { invite, documents: { w9, contractor_agreement } };
  } catch (e) {
    console.error("[contractor-onboarding] automatic delivery failed:", (e as Error)?.message);
    return all(notSent("send_failed", "Could not send automatically. Send it again from the onboarding page."));
  }
}

/** After a contractor finishes account setup: send any document still outstanding. Never throws. */
export async function deliverAfterAccountSetup(args: { companyId: string | null; workerId: string | null; userId: string; client?: DocumensoTemplateClient }): Promise<void> {
  if (!args.companyId || !args.workerId) return;
  try {
    const o = firstRow<{ id: string }>(await db.execute(sql`
      SELECT o.id FROM worker_onboarding o
       WHERE o.company_id = ${args.companyId} AND o.worker_id = ${args.workerId} AND o.package_key = ${CONTRACTOR_ONBOARDING_PACKAGE} AND ${openOnboarding("o")}
       ORDER BY o.created_at DESC LIMIT 1`));
    if (!o) return;
    await deliverOnboarding({ companyId: args.companyId, onboardingId: o.id, baseUrl: null, client: args.client,
      actor: { type: "worker", userId: args.userId, workerId: args.workerId } });
  } catch (e) {
    console.error("[contractor-onboarding] delivery after account setup failed:", (e as Error)?.message);
  }
}
