/**
 * Contractor worker lifecycle, as an administrator should see it.
 *
 * workers.status alone is misleading for contractors: a contractor created
 * through onboarding starts 'inactive_temporary' / is_active false until an
 * administrator approves onboarding (completion.ts activates them), and a
 * duplicate record retired by a merge is 'terminated'. This module tells those
 * apart, without ever changing them:
 *
 *   pending_onboarding — not active yet, onboarding not approved
 *   pending_activation — onboarding approved but the record is still inactive
 *   active             — status 'active' and is_active
 *   on_leave           — a leave_* status
 *   suspended          — status 'active' but is_active false
 *   terminated         — status 'terminated' (never reactivated automatically)
 *   archived_duplicate — retired by a merge; names the surviving record
 *
 * A record is CLOSED (terminated or archived_duplicate), and an onboarding is
 * closed when its status is 'cancelled' or its worker is closed. Nothing may be
 * sent, verified, approved or started for a closed record: approval would
 * otherwise reactivate it.
 *
 * A merge is recorded as onboarding_audit_log event 'worker_records_merged'
 * whose after_json names archivedWorkerId and survivorWorkerId.
 */
import { sql } from "drizzle-orm";

type Exec = { execute: (x: any) => Promise<any> };
const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);
const firstRow = <T>(r: any): T | undefined => rowsOf<T>(r)[0];

export const CLOSED_ONBOARDING_STATUSES = ["cancelled"] as const;
/** SQL fragment: onboarding row alias `o` is not closed by its own status. */
export const openOnboarding = (alias = "o") => sql.raw(`COALESCE(${alias}.status, '') NOT IN ('cancelled')`);

export type LifecycleState =
  | "pending_onboarding" | "pending_activation" | "active" | "on_leave" | "suspended" | "terminated" | "archived_duplicate";

export interface WorkerLifecycle {
  state: LifecycleState;
  label: string;
  closed: boolean;
  mergedInto: { workerId: string; employeeNumber: string | null } | null;
}

export async function mergedInto(exec: Exec, companyId: string, workerId: string): Promise<WorkerLifecycle["mergedInto"]> {
  const r = firstRow<any>(await exec.execute(sql`
    SELECT m.survivor_id, s.employee_number
      FROM (SELECT CASE WHEN a.event_type = 'worker_records_merged' THEN a.after_json::jsonb ->> 'survivorWorkerId' END AS survivor_id,
                   CASE WHEN a.event_type = 'worker_records_merged' THEN a.after_json::jsonb ->> 'archivedWorkerId' END AS archived_id,
                   a.created_at
              FROM onboarding_audit_log a
             WHERE a.company_id = ${companyId} AND a.worker_id = ${workerId} AND a.event_type = 'worker_records_merged') m
      LEFT JOIN workers s ON s.id::text = m.survivor_id AND s.company_id = ${companyId}
     WHERE m.archived_id = ${workerId}::text AND m.survivor_id IS NOT NULL AND m.survivor_id <> ${workerId}::text
     ORDER BY m.created_at DESC LIMIT 1`).catch(() => []));
  return r ? { workerId: String(r.survivor_id), employeeNumber: r.employee_number ?? null } : null;
}

export function describeLifecycle(w: { status: string | null; is_active: boolean | null }, onboardingStatus: string | null,
                                  merged: WorkerLifecycle["mergedInto"]): WorkerLifecycle {
  const make = (state: LifecycleState, label: string): WorkerLifecycle =>
    ({ state, label, closed: state === "terminated" || state === "archived_duplicate", mergedInto: merged });
  if (merged) return make("archived_duplicate", merged.employeeNumber
    ? `Archived duplicate — merged into worker #${merged.employeeNumber}`
    : "Archived duplicate — merged into another worker record");
  const status = w.status ?? "";
  if (status === "terminated") return make("terminated", "Terminated");
  if (status.startsWith("leave_")) return make("on_leave", "On leave");
  if (status === "active" && w.is_active !== false) return make("active", "Active");
  if (status === "active") return make("suspended", "Suspended (record deactivated)");
  return onboardingStatus === "verified"
    ? make("pending_activation", "Onboarding approved — activation pending")
    : make("pending_onboarding", "Pending onboarding — not active until onboarding is approved");
}

export async function workerLifecycle(exec: Exec, companyId: string, workerId: string, onboardingStatus: string | null): Promise<WorkerLifecycle | null> {
  const w = firstRow<any>(await exec.execute(sql`
    SELECT status::text AS status, is_active FROM workers WHERE id = ${workerId} AND company_id = ${companyId}`));
  if (!w) return null;
  return describeLifecycle(w, onboardingStatus, await mergedInto(exec, companyId, workerId));
}

/** Why no administrator action may be taken on this onboarding, or null when it is open. */
export async function closedOnboardingReason(exec: Exec, onboardingId: string): Promise<string | null> {
  const o = firstRow<any>(await exec.execute(sql`
    SELECT o.status, o.company_id, o.worker_id FROM worker_onboarding o WHERE o.id = ${onboardingId}`));
  if (!o) return null;
  if ((CLOSED_ONBOARDING_STATUSES as readonly string[]).includes(o.status)) return "This onboarding was cancelled. Open the contractor's current record instead.";
  const life = await workerLifecycle(exec, o.company_id, o.worker_id, o.status);
  if (life?.state === "archived_duplicate") return "This worker record was merged into another record. Open the surviving record instead.";
  if (life?.state === "terminated") return "This contractor is terminated. Reactivate the worker record before continuing onboarding.";
  return null;
}
