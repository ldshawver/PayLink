/**
 * Worker Orchestrator — single controlled entrypoint for all background jobs.
 *
 * Rules:
 *   - Only ONE instance of this module runs per process (imported by server/index.ts).
 *   - Every background job is registered here. No scattered setInterval calls elsewhere.
 *   - Jobs that are not yet implemented are DEFINED but NOT SCHEDULED (commented-out
 *     scheduleJob calls). Wire them when the real implementation exists.
 *   - shutdownOrchestrator() clears every timer — call it on SIGTERM / SIGINT.
 */

import { runContractorReminderScheduler } from "../contractor-scheduler";
import { db } from "../db";
import { sql } from "drizzle-orm";
import {
  runDemoCleanup,
  type DemoCleanupCandidate,
  type DemoCleanupThrottleState,
} from "./demo-cleanup";
import { purgeExpiredDemoCompanyInTransaction } from "./demo-tenant-purge";
import { mapSubscriptionStatusToTenantStatus } from "../tenant-context";
import { runJobBoardMaintenance } from "../job-board/service";
import { drainWelcomeOutbox, welcomeEmailEnabled } from "../contractor-onboarding/welcome";

const DAY_MS   = 24 * 60 * 60 * 1000;
const HOUR_MS  = 60 * 60 * 1000;
const MIN_MS   = 60 * 1000;

interface JobHandle {
  name:     string;
  interval: NodeJS.Timeout;
}

const activeJobs:    JobHandle[]       = [];
const pendingTimers: NodeJS.Timeout[]  = [];
let   orchestratorStarted              = false;

function scheduleJob(
  name:           string,
  handler:        () => Promise<void>,
  intervalMs:     number,
  initialDelayMs: number = 0,
): void {
  // Per-job overlap guard: if a previous invocation is still running when the
  // next interval fires (e.g. contractor reminders doing many DB writes), skip
  // the new invocation rather than running both concurrently and doubling work.
  let isRunning = false;

  const run = () => {
    if (isRunning) {
      console.warn(`[Orchestrator][${name}] Previous run still in progress — skipping interval.`);
      return;
    }
    isRunning = true;
    handler()
      .catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e);
        console.warn(`[Orchestrator][${name}] Error: ${msg}`);
      })
      .finally(() => { isRunning = false; });
  };

  const startJob = () => {
    run();
    const handle = setInterval(run, intervalMs);
    activeJobs.push({ name, interval: handle });
  };

  if (initialDelayMs > 0) {
    const t = setTimeout(startJob, initialDelayMs);
    pendingTimers.push(t);
  } else {
    startJob();
  }
}

/**
 * Contractor welcome email: deliver queued / retry failed rows of email_outbox
 * (kind contractor_welcome) with backoff. Scheduled only when
 * CONTRACTOR_WELCOME_EMAIL_ENABLED=true; needs APP_BASE_URL.
 */
async function jobContractorWelcomeEmail(): Promise<void> {
  const r = await drainWelcomeOutbox({ baseUrl: process.env.APP_BASE_URL ?? null });
  if (r.claimed || r.failed || r.dead) console.log(`[Orchestrator][ContractorWelcomeEmail] sent=${r.sent} failed=${r.failed} dead=${r.dead}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// ACTIVE JOBS — these run on every startup
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Contractor Reminders
 * Checks all companies for overdue contract signatures, expiring contracts,
 * and unpaid invoices. Creates in-app reminders and sends email notifications.
 * Deduplication: the scheduler itself prevents duplicate reminders within 24h.
 */
async function jobContractorReminders(): Promise<void> {
  const { created, errors } = await runContractorReminderScheduler();
  if (created > 0 || errors.length > 0) {
    console.log(`[Orchestrator][ContractorReminders] created=${created} errors=${errors.length}`);
  }
}

/**
 * Demo Tenant Cleanup
 * Removes ephemeral demo companies created by POST /api/demo/provision once
 * their trial_end has passed (with a 2-hour grace window so active sessions
 * can still finish). Protects named canonical demo companies from deletion.
 *
 * Base eligibility (the SQL predicate below): a company is a cleanup candidate
 * only where
 *   - is_demo = TRUE
 *   - trial_end IS NOT NULL (the singleton /api/demo/login company has no trial_end)
 *   - trial_end < NOW() - 2 hours
 *   - name is not one of the protected canonical names
 *
 * Companies whose gate_override_reason begins with "integrity-repair" are inert
 * historical parents restored by an integrity repair. They are excluded from
 * eligibility in runDemoCleanup() and are never deleted or mutated; their
 * dependent records and the NO ACTION foreign keys stay intact. Each remaining
 * candidate is purged in its own transaction so one refused company cannot
 * abort the others. See server/workers/demo-cleanup.ts and demo-tenant-purge.ts.
 */
const demoCleanupThrottle: DemoCleanupThrottleState = { lastProtectedSignature: null };

async function jobDemoCleanup(): Promise<void> {
  await runDemoCleanup({
    selectCandidates: async () => {
      const result = await db.execute(sql`
        SELECT id, name, gate_override_reason
        FROM   companies
        WHERE  is_demo    = TRUE
          AND  trial_end  IS NOT NULL
          AND  trial_end  < NOW() - INTERVAL '2 hours'
          AND  name NOT IN ('Demo Corp', '__demo_provision__')
      `);
      return ((result as any).rows ?? []) as DemoCleanupCandidate[];
    },
    // One transaction per company: the demo and every row that depends on it
    // are removed together, or nothing is (see server/workers/demo-tenant-purge.ts).
    deleteCompany: async (id: string) => {
      const result = await purgeExpiredDemoCompanyInTransaction(db, id);
      if (result.companiesRemoved > 0) {
        console.log(`[Orchestrator][DemoCleanup] Purged expired demo company ${id} (${result.rowsRemoved} rows).`);
      }
      return result.companiesRemoved;
    },
    log:  (message: string) => console.log(`[Orchestrator][DemoCleanup] ${message}`),
    warn: (message: string) => console.warn(`[Orchestrator][DemoCleanup] ${message}`),
    throttle: demoCleanupThrottle,
  });
}

/**
 * Tenant Status Mirror Reconcile
 *
 * companies.subscription_status is the single authoritative source for
 * tenant gating; tenants.status is a read-only mirror of it, kept in sync at
 * write time by mirrorTenantStatusFromCompany() (server/tenant-context.ts).
 * This job is the self-healing backstop for that mirror: it catches drift
 * from (a) the historical gap where tenants.status was set once at signup
 * and never touched again, and (b) any future write path that forgets to
 * call the mirror helper. Read-only scan + targeted UPDATE only on rows that
 * actually differ — safe to run every boot and on an interval.
 */
async function jobTenantStatusMirrorReconcile(): Promise<void> {
  const rows = await db.execute(sql`
    SELECT t.id AS tenant_id, t.status AS tenant_status,
           c.subscription_status, c.is_demo, c.trial_end
    FROM tenants t
    JOIN tenant_companies tc ON tc.tenant_id = t.id AND tc.is_primary = TRUE
    JOIN companies c ON c.id = tc.company_id
  `);

  let reconciled = 0;
  for (const row of (rows as any).rows as any[]) {
    const expected = mapSubscriptionStatusToTenantStatus(row.subscription_status, row.is_demo, row.trial_end);
    if (row.tenant_status !== expected) {
      await db.execute(sql`UPDATE tenants SET status = ${expected}, updated_at = NOW() WHERE id = ${row.tenant_id}`);
      reconciled++;
    }
  }
  if (reconciled > 0) {
    console.log(`[Orchestrator][TenantStatusMirrorReconcile] Reconciled ${reconciled} drifted tenants.status row(s).`);
  }
}

/**
 * Trial expiry and grace-period suspension. Idempotent: companies already
 * past these states are left alone. Logged every run, including a zero count.
 */
async function jobTrialGraceSweep(): Promise<void> {
  const { runTrialAndGraceSweep } = await import("../trial-lifecycle.js");
  const { trialsExpired, graceSuspended } = await runTrialAndGraceSweep();
  console.log(`[Orchestrator][TrialGraceSweep] trialsExpired=${trialsExpired} graceSuspended=${graceSuspended}`);
}

/**
 * PayPal seat sync: revise each live PayPal subscription's quantity to match
 * the active employee count. Charges nothing itself; PayPal bills on its own
 * cycle. Scheduled only when PAYPAL_SEAT_SYNC_ENABLED=true.
 */
async function jobPaypalSeatSync(): Promise<void> {
  const { runPaypalSeatSync } = await import("../paypal-seat-sync.js");
  const t = await runPaypalSeatSync();
  console.log(`[Orchestrator][PaypalSeatSync] revised=${t.revised} approvalRequired=${t.approval_required} failed=${t.failed} skipped=${t.skipped}`);
}

/**
 * Trial-ending reminder emails (7, 3 and 1 days left), once per company and
 * stage. Scheduled only when TRIAL_REMINDER_EMAILS_ENABLED=true.
 */
async function jobTrialReminders(): Promise<void> {
  const { runTrialReminders } = await import("../trial-reminders.js");
  const t = await runTrialReminders();
  if (t.sent || t.failed) console.log(`[Orchestrator][TrialReminders] sent=${t.sent} failed=${t.failed} skipped=${t.skipped}`);
}

/**
 * Contractor job board maintenance (migration 0029). Idempotent and row-scoped:
 * closes fixed-term recurring postings past their end date, links awarded bids
 * to the contract their proposal became, and sends one deadline reminder per
 * unsubmitted bid. A no-op until migration 0029 is applied.
 */
async function jobContractorJobBoardMaintenance(): Promise<void> {
  const r = await runJobBoardMaintenance((db as any).$client);
  if (r.expired || r.contractsLinked || r.awardsRecovered || r.deadlineReminders) {
    console.log(`[Orchestrator][ContractorJobBoard] closed=${r.expired} contractsLinked=${r.contractsLinked} awardsRecovered=${r.awardsRecovered} reminders=${r.deadlineReminders}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// STUB JOBS — defined but NOT yet scheduled.
// Uncomment the scheduleJob() call when the real implementation is ready.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Payroll Reminders (stub)
 * Future: query upcoming pay period end dates and send processing reminders
 * to tenant payroll admins so runs are not missed.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function jobPayrollReminders(): Promise<void> {
  // stub — implement when payroll reminder preference table is wired
}

/**
 * Notification Dispatch (stub)
 * Future: drain a notifications outbox table and send pending in-app,
 * email, and push notifications in batches.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function jobNotificationDispatch(): Promise<void> {
  // stub — implement when notifications outbox queue is wired
}

/**
 * Email Retry (stub)
 * Future: retry failed outbound emails that were logged to an email_outbox
 * table with status = 'failed' and retry_count < MAX_RETRIES.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function jobEmailRetry(): Promise<void> {
  // stub — implement when email outbox table is wired
}

/**
 * SMS Retry (stub)
 * Future: retry failed outbound SMS messages from an sms_outbox table.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function jobSmsRetry(): Promise<void> {
  // stub — implement when SMS outbox table is wired
}

/**
 * AI / Report Generation (stub)
 * Future: dequeue scheduled AI report jobs (e.g. weekly labor summaries,
 * automated payroll anomaly detection) from a job queue table.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function jobAiReportGeneration(): Promise<void> {
  // stub — implement when AI job queue table is wired
}

/**
 * Document Retention Cleanup
 * Runs daily: finds draft/rejected DAM documents older than each tenant's
 * configured retention period and marks them as archived (unless legal_hold=true).
 * Only operates when the tenant's auto_archive_enabled flag is true.
 * Never physically deletes — sets status='archived' + archived_at timestamp.
 */
async function jobDocumentRetentionCleanup(): Promise<void> {
  try {
    const { db } = await import("../db.js");
    const { sql } = await import("drizzle-orm");

    const policies = await db.execute(sql`
      SELECT * FROM tenant_data_retention_policies WHERE auto_archive_enabled = TRUE
    `);
    const rows = (policies as any).rows ?? policies;
    let totalArchived = 0;

    for (const policy of rows as any[]) {
      const companyId = policy.tenant_id;
      const cutoffFn = (days: number) => `NOW() - INTERVAL '${days} days'`;

      const archiveGroup = async (linkedType: string, retentionDays: number) => {
        const result = await db.execute(sql`
          UPDATE dam_documents
          SET status = 'archived', archived_at = NOW()
          WHERE company_id = ${companyId}
            AND linked_entity_type = ${linkedType}
            AND status IN ('draft', 'rejected', 'superseded')
            AND legal_hold = FALSE
            AND created_at < ${sql.raw(cutoffFn(retentionDays))}
          RETURNING id
        `);
        return ((result as any).rows ?? []).length;
      };

      totalArchived += await archiveGroup("proposal", policy.draft_proposal_retention_days ?? 365);
      totalArchived += await archiveGroup("contract", policy.draft_contract_retention_days ?? 365);
      totalArchived += await archiveGroup("invoice", policy.draft_invoice_retention_days ?? 365);
    }

    if (totalArchived > 0) {
      console.log(`[DocumentRetentionCleanup] Archived ${totalArchived} document(s) across ${rows.length} tenant(s).`);
    }
  } catch (e) {
    console.error("[DocumentRetentionCleanup] Error:", e);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Start all background jobs. Safe to call only once per process.
 * Call this inside the httpServer.listen() callback AFTER migrations complete.
 *
 * Initial delays are staggered so startup DB pressure is spread out:
 *   10s  — contractor reminders (needs contractor_workflow_settings table)
 *   15s  — demo cleanup (safe additive DELETE, low priority)
 *   20s  — document retention cleanup (archive-only, low priority)
 *   25s  — tenant status mirror reconcile (read-mostly scan, low priority)
 */
export function startWorkerOrchestrator(): void {
  if (orchestratorStarted) {
    console.warn("[Orchestrator] Already started — ignoring duplicate call.");
    return;
  }
  orchestratorStarted = true;

  console.log("[Orchestrator] Starting worker orchestrator...");

  // ── Active jobs ────────────────────────────────────────────────────────────
  scheduleJob("ContractorReminders",         jobContractorReminders,         DAY_MS, 10_000);
  scheduleJob("DemoCleanup",                 jobDemoCleanup,                 DAY_MS, 15_000);
  scheduleJob("DocumentRetentionCleanup",    jobDocumentRetentionCleanup,    DAY_MS, 20_000);
  scheduleJob("TenantStatusMirrorReconcile", jobTenantStatusMirrorReconcile, DAY_MS, 25_000);
  scheduleJob("ContractorJobBoard",          jobContractorJobBoardMaintenance, 15 * MIN_MS, 30_000);
  if (process.env.TRIAL_GRACE_SWEEP_ENABLED === "true") {
    scheduleJob("TrialGraceSweep", jobTrialGraceSweep, HOUR_MS, 40_000);
  }
  if (process.env.PAYPAL_SEAT_SYNC_ENABLED === "true") {
    scheduleJob("PaypalSeatSync", jobPaypalSeatSync, 6 * HOUR_MS, 45_000);
  }
  if (process.env.TRIAL_REMINDER_EMAILS_ENABLED === "true") {
    scheduleJob("TrialReminders", jobTrialReminders, HOUR_MS, 50_000);
  }
  // Contractor welcome email outbox (migration 0045). Off unless explicitly enabled,
  // so no environment sends real email by accident.
  if (welcomeEmailEnabled()) scheduleJob("ContractorWelcomeEmail", jobContractorWelcomeEmail, 2 * MIN_MS, 35_000);

  // ── Stub jobs (uncomment to activate) ─────────────────────────────────────
  // scheduleJob("PayrollReminders",     jobPayrollReminders,     DAY_MS,        30_000);
  // scheduleJob("NotificationDispatch", jobNotificationDispatch, MIN_MS,        20_000);
  // scheduleJob("EmailRetry",           jobEmailRetry,           5 * MIN_MS,    20_000);
  // scheduleJob("SmsRetry",             jobSmsRetry,             5 * MIN_MS,    20_000);
  // scheduleJob("AiReportGeneration",   jobAiReportGeneration,   15 * MIN_MS,   30_000);

  const scheduled = activeJobs.length + pendingTimers.length;
  console.log(`[Orchestrator] ${scheduled} job(s) scheduled (${activeJobs.length} immediate, ${pendingTimers.length} pending start).`);
}

/**
 * Gracefully stop all background jobs. Call on SIGTERM / SIGINT.
 * Clears every timer so the process can exit cleanly.
 */
export function shutdownOrchestrator(): void {
  if (!orchestratorStarted) return;
  console.log("[Orchestrator] Shutting down...");

  for (const t of pendingTimers) {
    clearTimeout(t);
  }
  pendingTimers.length = 0;

  for (const job of activeJobs) {
    clearInterval(job.interval);
    console.log(`[Orchestrator] Stopped: ${job.name}`);
  }
  activeJobs.length = 0;
  orchestratorStarted = false;
}

// ── Interval constants re-exported for use in ad-hoc API calls ────────────
export { DAY_MS, HOUR_MS, MIN_MS };
