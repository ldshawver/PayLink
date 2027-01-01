/**
 * Trial-ending reminder emails to a trial company's admins, 7, 3 and 1 days
 * before trial_end. Each (company, stage) is sent at most once, recorded in
 * trial_reminder_log (migration 0053). Demo companies never get one.
 *
 * Scheduled only when TRIAL_REMINDER_EMAILS_ENABLED=true, so no environment
 * sends real email by accident. Needs SMTP and APP_BASE_URL.
 *
 * Needs migration 0053, which the app never applies itself: the migration
 * workflow applies it after a verified backup. Until 0053 is recorded in the
 * ledger, runTrialReminders sends nothing (see trialRemindersReady).
 */
import { sql } from "drizzle-orm";
import { db } from "./db";
import { sendGenericNotificationEmail } from "./notifications";

export const TRIAL_REMINDER_STAGES = [7, 3, 1] as const;
export type TrialReminderStage = (typeof TRIAL_REMINDER_STAGES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

let readyCache = false;
let notReadyLogged = false;
/**
 * True once migration 0053 is applied and recorded. Only a positive answer is
 * cached, so reminders start without a restart after the workflow runs.
 */
export async function trialRemindersReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const r = await db.execute(sql`
      SELECT (to_regclass('public.trial_reminder_log') IS NOT NULL
              AND to_regclass('paylink_migrations.applied') IS NOT NULL
              AND EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0053')) AS ok
    `);
    readyCache = !!(r.rows[0] as { ok?: boolean } | undefined)?.ok;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

/**
 * Which reminder is due now, if any. Days left are rounded up, so a trial
 * ending in 2.5 days is "3 days left". Returns the smallest stage that is at
 * or above the days left, so a company first seen with 2 days left gets the
 * 3-day reminder, never the 7-day one late.
 */
export function trialReminderStage(
  trialEnd: Date | string | null | undefined,
  now: Date = new Date(),
): TrialReminderStage | null {
  if (!trialEnd) return null;
  const end = trialEnd instanceof Date ? trialEnd : new Date(trialEnd);
  if (Number.isNaN(end.getTime())) return null;
  const msLeft = end.getTime() - now.getTime();
  if (msLeft <= 0) return null;
  const daysLeft = Math.ceil(msLeft / DAY_MS);
  const due = [...TRIAL_REMINDER_STAGES].sort((a, b) => a - b).find((stage) => daysLeft <= stage);
  return due ?? null;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function trialReminderCopy(stage: TrialReminderStage, companyName: string, trialEnd: Date): { title: string; body: string } {
  const when = stage === 1 ? "tomorrow" : `in ${stage} days`;
  const date = trialEnd.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  return {
    title: `Your MyPayLink trial ends ${when}`,
    body:
      `The free trial for ${escapeHtml(companyName)} ends on ${date}. ` +
      `To keep running payroll, time clock and billing without a break, add a subscription from the Billing page. ` +
      `It's $29 a month plus $4 per active employee.`,
  };
}

interface DueRow { id: string; name: string | null; trial_end: string | Date }
interface AdminRow { email: string; first_name: string | null; username: string | null }

export interface TrialReminderDeps {
  send?: typeof sendGenericNotificationEmail;
  now?: Date;
  baseUrl?: string | null;
}

export async function runTrialReminders(deps: TrialReminderDeps = {}): Promise<{ sent: number; skipped: number; failed: number }> {
  const send = deps.send ?? sendGenericNotificationEmail;
  const now = deps.now ?? new Date();
  const baseUrl = (deps.baseUrl ?? process.env.APP_BASE_URL ?? "").replace(/\/+$/, "");
  const totals = { sent: 0, skipped: 0, failed: 0 };
  if (!(await trialRemindersReady())) {
    if (!notReadyLogged) console.warn("[TrialReminders] migration 0053 not applied yet; no reminders are sent.");
    notReadyLogged = true;
    return totals;
  }

  const due = await db.execute(sql`
    SELECT id, name, trial_end FROM companies
    WHERE subscription_status IN ('trial_active', 'trialing', 'trial')
      AND COALESCE(is_demo, FALSE) = FALSE
      AND trial_end IS NOT NULL
      AND trial_end > ${now}
      AND trial_end <= ${new Date(now.getTime() + 8 * DAY_MS)}
  `);

  for (const company of due.rows as unknown as DueRow[]) {
    const stage = trialReminderStage(company.trial_end, now);
    if (!stage) { totals.skipped++; continue; }

    // Claim the (company, stage) row. A claim whose send never finished is
    // retried after an hour; a sent row is never claimed again.
    const claimed = await db.execute(sql`
      INSERT INTO trial_reminder_log (company_id, stage, claimed_at)
      VALUES (${company.id}, ${stage}, NOW())
      ON CONFLICT (company_id, stage) DO UPDATE SET claimed_at = NOW()
        WHERE trial_reminder_log.sent_at IS NULL
          AND trial_reminder_log.claimed_at < NOW() - INTERVAL '1 hour'
      RETURNING company_id
    `);
    if (!claimed.rows.length) { totals.skipped++; continue; }

    const admins = await db.execute(sql`
      SELECT email, first_name, username FROM users
      WHERE company_id = ${company.id}
        AND role IN ('admin', 'tenant_admin', 'owner')
        AND COALESCE(is_active, TRUE) = TRUE
        AND email IS NOT NULL AND email <> ''
        AND (COALESCE(email_verification_required, FALSE) = FALSE OR email_verified_at IS NOT NULL)
    `);
    const recipients = admins.rows as unknown as AdminRow[];
    const trialEnd = company.trial_end instanceof Date ? company.trial_end : new Date(company.trial_end);
    const copy = trialReminderCopy(stage, company.name || "your company", trialEnd);

    let anySent = false;
    for (const admin of recipients) {
      const result = await send({
        recipientName: escapeHtml(admin.first_name || admin.username || "there"),
        email: admin.email,
        title: copy.title,
        body: copy.body,
        actionUrl: baseUrl ? `${baseUrl}/app/billing` : undefined,
      });
      if (result.sent) anySent = true;
    }

    if (anySent) {
      await db.execute(sql`
        UPDATE trial_reminder_log SET sent_at = NOW(), recipients = ${recipients.length}
        WHERE company_id = ${company.id} AND stage = ${stage}
      `);
      totals.sent++;
    } else if (recipients.length) {
      totals.failed++; // left unsent; retried after the claim ages out
    } else {
      totals.skipped++;
    }
  }
  return totals;
}
