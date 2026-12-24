/**
 * Database-only (no network, no AI): used inside the approval transaction.
 */
import { sql } from "drizzle-orm";

type Exec = { execute: (q: any) => Promise<any> };
const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : (r?.rows ?? []));

/**
 * A contractor's sign-in was created with the employee role (Account Access
 * links logins as "employee" by default). Once the contractor is verified,
 * switch that login to "contractor" — only from "employee", only for a
 * contractor worker in the same company; never touches any other role.
 * Audited with ids only. Idempotent: returns the number of logins changed.
 */
export async function correctContractorLoginRole(exec: Exec, a: { companyId: string; workerId: string; onboardingId: string | null; actorUserId: string }): Promise<number> {
  const changed = rowsOf<{ id: string }>(await exec.execute(sql`
    UPDATE users u SET role = 'contractor'
     WHERE u.worker_id = ${a.workerId} AND u.company_id = ${a.companyId} AND u.role = 'employee'
       AND EXISTS (SELECT 1 FROM workers w WHERE w.id = u.worker_id AND w.company_id = u.company_id AND w.worker_type = 'contractor')
     RETURNING u.id`));
  if (changed.length) {
    await exec.execute(sql`
      INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, actor_user_id, actor_type, event_type, before_json, after_json)
      VALUES (${a.companyId}, ${a.workerId}, ${a.onboardingId}, ${a.actorUserId}, 'admin', 'login_role_corrected',
              ${JSON.stringify({ role: "employee" })}, ${JSON.stringify({ role: "contractor", userIds: changed.map((c) => c.id) })})`);
  }
  return changed.length;
}
