/**
 * Background job health: every scheduled run is recorded, and a job that keeps
 * failing opens an App Doctor report on its own.
 *
 * Why: a failing job used to leave only a console warning, so a broken
 * reminder, purge or sweep could go unnoticed for days. Now:
 *   - each run updates one row per job in background_job_health (migration 0054);
 *   - after JOB_FAILURE_THRESHOLD failures in a row, one App Doctor report is
 *     opened (source 'background_job', fingerprint 'job:<name>'), or the open
 *     one is bumped, so it enters the existing triage → repair ticket → draft
 *     PR workflow;
 *   - platform admins can read the table through GET /api/platform/job-health.
 *
 * Needs migration 0054, which the app never applies itself: the migration
 * workflow applies it after a verified backup. Until 0054 is recorded in the
 * ledger, runs are not recorded and the platform read reports migrationApplied=false.
 *
 * The table is deliberately not mapped in shared/schema.ts: the deploy's schema
 * drift gate refuses a mapped table that is missing, and this one exists only
 * after the migration workflow has run.
 *
 * Recording never throws: a broken health table must not stop the job itself.
 * `nextJobHealth` and `jobHealthView` are pure so they can be tested directly.
 */
import { sql } from "drizzle-orm";
import { db } from "../db";

export const JOB_FAILURE_THRESHOLD = 3;

export interface JobHealthState {
  consecutiveFailures: number;
  totalRuns: number;
  totalFailures: number;
  lastSuccessAt: Date | null;
  lastError: string | null;
  lastErrorAt: Date | null;
}

export type JobOutcome = { ok: true } | { ok: false; error: string };

export const EMPTY_JOB_HEALTH: JobHealthState = {
  consecutiveFailures: 0, totalRuns: 0, totalFailures: 0,
  lastSuccessAt: null, lastError: null, lastErrorAt: null,
};

/** Error text kept short and free of connection strings. */
export function sanitizeJobError(message: string): string {
  return message
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "postgres://[redacted]")
    .replace(/(password|secret|token|key)=([^\s&]+)/gi, "$1=[redacted]")
    .slice(0, 500);
}

export function nextJobHealth(prev: JobHealthState, outcome: JobOutcome, now: Date): {
  state: JobHealthState;
  openIncident: boolean;
  recovered: boolean;
} {
  if (outcome.ok) {
    return {
      state: { ...prev, consecutiveFailures: 0, totalRuns: prev.totalRuns + 1, lastSuccessAt: now },
      openIncident: false,
      recovered: prev.consecutiveFailures >= JOB_FAILURE_THRESHOLD,
    };
  }
  const consecutiveFailures = prev.consecutiveFailures + 1;
  return {
    state: {
      ...prev,
      consecutiveFailures,
      totalRuns: prev.totalRuns + 1,
      totalFailures: prev.totalFailures + 1,
      lastError: sanitizeJobError(outcome.error),
      lastErrorAt: now,
    },
    // Exactly once per failure streak.
    openIncident: consecutiveFailures === JOB_FAILURE_THRESHOLD,
    recovered: false,
  };
}

export interface JobHealthRow {
  jobName: string;
  intervalMs: number | null;
  lastStartedAt: Date | null;
  lastFinishedAt: Date | null;
  lastSuccessAt: Date | null;
  lastError: string | null;
  lastErrorAt: Date | null;
  lastDurationMs: number | null;
  consecutiveFailures: number;
  totalRuns: number;
  totalFailures: number;
}

export type JobStatus = "healthy" | "failing" | "overdue" | "not_run_yet";

/** Status a platform admin sees. A job is overdue when it has not finished
 * a run for three of its intervals (it may be hung or the process restarted). */
export function jobHealthView(row: JobHealthRow, now: Date): JobHealthRow & { status: JobStatus } {
  let status: JobStatus = "healthy";
  if (!row.lastFinishedAt) status = "not_run_yet";
  else if (row.consecutiveFailures >= JOB_FAILURE_THRESHOLD) status = "failing";
  else if (row.intervalMs && now.getTime() - row.lastFinishedAt.getTime() > 3 * row.intervalMs) status = "overdue";
  return { ...row, status };
}

// ── Persistence (best effort) ────────────────────────────────────────────────

let readyCache = false;
/**
 * True once migration 0054 is applied and recorded. Only a positive answer is
 * cached, so recording starts without a restart after the workflow runs.
 */
export async function jobHealthReady(): Promise<boolean> {
  if (readyCache) return true;
  try {
    const r = await db.execute(sql`
      SELECT (to_regclass('public.background_job_health') IS NOT NULL
              AND to_regclass('paylink_migrations.applied') IS NOT NULL
              AND EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0054')) AS ok
    `);
    readyCache = !!(r.rows[0] as { ok?: boolean } | undefined)?.ok;
  } catch {
    readyCache = false;
  }
  return readyCache;
}

function toDate(v: unknown): Date | null {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

async function loadState(jobName: string): Promise<JobHealthState> {
  const r = await db.execute(sql`
    SELECT consecutive_failures, total_runs, total_failures, last_success_at, last_error, last_error_at
    FROM background_job_health WHERE job_name = ${jobName}
  `);
  const row = r.rows[0] as any;
  if (!row) return { ...EMPTY_JOB_HEALTH };
  return {
    consecutiveFailures: Number(row.consecutive_failures) || 0,
    totalRuns: Number(row.total_runs) || 0,
    totalFailures: Number(row.total_failures) || 0,
    lastSuccessAt: toDate(row.last_success_at),
    lastError: row.last_error ?? null,
    lastErrorAt: toDate(row.last_error_at),
  };
}

async function openJobIncident(jobName: string, state: JobHealthState): Promise<void> {
  const fingerprint = `job:${jobName}`;
  const message = state.lastError ?? "unknown error";
  const bumped = await db.execute(sql`
    UPDATE app_doctor_reports
    SET occurrence_count = occurrence_count + 1,
        error_message = ${message},
        last_seen_at = NOW(),
        updated_at = NOW()
    WHERE fingerprint = ${fingerprint} AND status = 'open' AND archived_at IS NULL
    RETURNING id
  `);
  if (bumped.rows.length) return;
  await db.execute(sql`
    INSERT INTO app_doctor_reports
      (company_id, source, severity, severity_class, status, title, error_message, route,
       context_json, fingerprint, issue_category, required_approver_role, last_seen_at)
    VALUES
      (NULL, 'background_job', 'high', 'major', 'open',
       ${`Background job ${jobName} failed ${state.consecutiveFailures} times in a row`},
       ${message}, NULL,
       ${JSON.stringify({ jobName, consecutiveFailures: state.consecutiveFailures, totalFailures: state.totalFailures, lastSuccessAt: state.lastSuccessAt })},
       ${fingerprint}, 'other', 'global_admin', NOW())
  `);
}

/** Record one finished run. Never throws. */
export async function recordJobRun(
  jobName: string,
  intervalMs: number,
  startedAt: Date,
  outcome: JobOutcome,
  finishedAt: Date = new Date(),
): Promise<void> {
  try {
    if (!(await jobHealthReady())) return;
    const prev = await loadState(jobName);
    const { state, openIncident, recovered } = nextJobHealth(prev, outcome, finishedAt);
    const duration = Math.max(0, finishedAt.getTime() - startedAt.getTime());
    await db.execute(sql`
      INSERT INTO background_job_health
        (job_name, interval_ms, last_started_at, last_finished_at, last_success_at, last_error, last_error_at,
         last_duration_ms, consecutive_failures, total_runs, total_failures, updated_at)
      VALUES
        (${jobName}, ${intervalMs}, ${startedAt.toISOString()}, ${finishedAt.toISOString()},
         ${state.lastSuccessAt ? state.lastSuccessAt.toISOString() : null}, ${state.lastError},
         ${state.lastErrorAt ? state.lastErrorAt.toISOString() : null}, ${duration},
         ${state.consecutiveFailures}, ${state.totalRuns}, ${state.totalFailures}, NOW())
      ON CONFLICT (job_name) DO UPDATE SET
        interval_ms = EXCLUDED.interval_ms,
        last_started_at = EXCLUDED.last_started_at,
        last_finished_at = EXCLUDED.last_finished_at,
        last_success_at = EXCLUDED.last_success_at,
        last_error = EXCLUDED.last_error,
        last_error_at = EXCLUDED.last_error_at,
        last_duration_ms = EXCLUDED.last_duration_ms,
        consecutive_failures = EXCLUDED.consecutive_failures,
        total_runs = EXCLUDED.total_runs,
        total_failures = EXCLUDED.total_failures,
        updated_at = NOW()
    `);
    if (openIncident) {
      console.error(`[JobHealth] ${jobName} failed ${state.consecutiveFailures} times in a row; opening App Doctor report.`);
      await openJobIncident(jobName, state);
    }
    if (recovered) console.log(`[JobHealth] ${jobName} recovered after a failure streak.`);
  } catch (e) {
    console.warn(`[JobHealth] could not record run of ${jobName}:`, e instanceof Error ? e.message : String(e));
  }
}

/** Platform-wide read for GET /api/platform/job-health. */
export async function listJobHealth(now: Date = new Date()): Promise<Array<JobHealthRow & { status: JobStatus }>> {
  if (!(await jobHealthReady())) return [];
  const r = await db.execute(sql`
    SELECT job_name, interval_ms, last_started_at, last_finished_at, last_success_at, last_error, last_error_at,
           last_duration_ms, consecutive_failures, total_runs, total_failures
    FROM background_job_health
    ORDER BY job_name
  `);
  return (r.rows as any[]).map((row) => jobHealthView({
    jobName: String(row.job_name),
    intervalMs: row.interval_ms == null ? null : Number(row.interval_ms),
    lastStartedAt: toDate(row.last_started_at),
    lastFinishedAt: toDate(row.last_finished_at),
    lastSuccessAt: toDate(row.last_success_at),
    lastError: row.last_error ?? null,
    lastErrorAt: toDate(row.last_error_at),
    lastDurationMs: row.last_duration_ms == null ? null : Number(row.last_duration_ms),
    consecutiveFailures: Number(row.consecutive_failures) || 0,
    totalRuns: Number(row.total_runs) || 0,
    totalFailures: Number(row.total_failures) || 0,
  }, now));
}
