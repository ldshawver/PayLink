/**
 * Contractor onboarding — completion.
 *
 * 1. notifyStaffWhenReady: once the contractor has finished every step that is
 *    theirs (account, agreement, W-9, ID, emergency contact), the staff member
 *    who started the onboarding gets ONE in-app notification that it is ready
 *    for approval. Idempotent: an audit row ('staff_notified_ready') marks it
 *    sent, under a row lock on the onboarding.
 * 2. issueNumberAndPin: on approval (review.ts, same transaction) the
 *    contractor gets their number — the organization-wide YYNN sequence shared
 *    with employees (server/employee-numbers.ts) — and a 4-digit PIN when
 *    they have none, and the worker becomes active.
 *
 * Notification text and audit metadata carry the contractor's display name
 * only in the notification (shown to staff of that company) and ids in the
 * audit — never email, phone, tax or ID details.
 */
import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { CONTRACTOR_ONBOARDING_PACKAGE } from "./create";
import { allocateEmployeeNumber } from "../employee-numbers";

type Exec = { execute: (q: any) => Promise<any> };
const firstRow = <T>(r: any): T | undefined => (Array.isArray(r) ? r[0] : r?.rows?.[0]);
const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);

export const READY_NOTIFICATION_TYPE = "contractor_onboarding_ready";
/** Contractor steps whose status must be submitted/completed before staff are told. */
const DONE = new Set(["submitted", "completed"]);

export type ReadyOutcome = "notified" | "already_notified" | "not_ready" | "no_recipient" | "not_found";

export async function notifyStaffWhenReady(onboardingId: string): Promise<ReadyOutcome> {
  return db.transaction(async (tx) => {
    const ob = firstRow<any>(await tx.execute(sql`
      SELECT o.id, o.company_id, o.worker_id, o.status, w.first_name, w.last_name
        FROM worker_onboarding o JOIN workers w ON w.id = o.worker_id AND w.company_id = o.company_id
       WHERE o.id = ${onboardingId} AND o.package_key = ${CONTRACTOR_ONBOARDING_PACKAGE} FOR UPDATE OF o`));
    if (!ob) return "not_found";
    if (ob.status === "verified") return "already_notified";
    const steps = rowsOf<{ step_key: string; status: string }>(await tx.execute(sql`
      SELECT step_key, status FROM onboarding_steps WHERE onboarding_id = ${onboardingId} AND company_id = ${ob.company_id} AND assigned_to_role = 'worker'`));
    if (steps.length === 0 || steps.some((s) => !DONE.has(s.status))) return "not_ready";
    const already = firstRow(await tx.execute(sql`
      SELECT 1 FROM onboarding_audit_log WHERE onboarding_id = ${onboardingId} AND event_type = 'staff_notified_ready' LIMIT 1`));
    if (already) return "already_notified";
    const creator = firstRow<{ actor_user_id: string | null }>(await tx.execute(sql`
      SELECT actor_user_id FROM onboarding_audit_log
       WHERE onboarding_id = ${onboardingId} AND event_type IN ('contractor_created', 'existing_contractor_onboarding_started') ORDER BY created_at LIMIT 1`));
    const recipient = creator?.actor_user_id
      ? firstRow<{ id: string }>(await tx.execute(sql`SELECT id FROM users WHERE id = ${creator.actor_user_id} AND is_active IS NOT FALSE`))
      : undefined;
    if (!recipient) return "no_recipient";
    const name = `${ob.first_name ?? ""} ${ob.last_name ?? ""}`.trim() || "A contractor";
    await tx.execute(sql`
      INSERT INTO notifications (company_id, user_id, type, title, message, action_url, is_read)
      VALUES (${ob.company_id}, ${recipient.id}, ${READY_NOTIFICATION_TYPE}, 'Contractor onboarding completed',
              ${`${name} finished their onboarding. Review and approve it to issue their contractor number and sign-in.`},
              '/contractor-hub?section=onboarding', false)`);
    await tx.execute(sql`
      INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, actor_user_id, actor_type, event_type, after_json)
      VALUES (${ob.company_id}, ${ob.worker_id}, ${onboardingId}, NULL, 'system', 'staff_notified_ready', ${JSON.stringify({ recipientUserId: recipient.id })})`);
    return "notified";
  });
}

/** Fire-and-forget wrapper for request handlers: never fails the caller's request. */
export async function notifyStaffWhenReadySafe(onboardingId: string | null | undefined): Promise<void> {
  if (!onboardingId) return;
  try { await notifyStaffWhenReady(onboardingId); }
  catch { console.warn("[contractor-onboarding] ready notification failed"); }
}

/** A random 4-digit PIN (1000–9999). */
export function generatePin(): string {
  return String(crypto.randomInt(1000, 10000));
}

/**
 * Inside the approval transaction: give the worker a number (if they have
 * none) and a PIN (if they have none), and activate them.
 */
export async function issueNumberAndPin(tx: Exec, companyId: string, workerId: string): Promise<{ employeeNumber: string; pinIssued: boolean }> {
  const w = firstRow<{ employee_number: string | null; pin: string | null }>(await tx.execute(sql`
    SELECT employee_number, pin FROM workers WHERE id = ${workerId} AND company_id = ${companyId} FOR UPDATE`));
  if (!w) throw new Error("worker not found");
  const employeeNumber = w.employee_number || await allocateEmployeeNumber(tx, companyId);
  const pinIssued = !w.pin;
  await tx.execute(sql`
    UPDATE workers SET employee_number = ${employeeNumber}, pin = COALESCE(pin, ${pinIssued ? generatePin() : null}),
           status = 'active', is_active = true
     WHERE id = ${workerId} AND company_id = ${companyId}`);
  return { employeeNumber, pinIssued };
}
