/**
 * Which login a worker-number + PIN sign-in opens.
 *
 * A worker can be linked to more than one users row (for example a company
 * login and a platform administrator account). storage.getUserByWorkerId()
 * returns an arbitrary one, so a PIN sign-in could open a platform account,
 * and password confirmation then checked that account's password, not the
 * PIN.
 *
 * Rule: a PIN never opens a platform or system account (those sign in with
 * username and password). Among the worker's other logins, prefer the active
 * login in the worker's own company, then the oldest.
 */
import { sql } from "drizzle-orm";

type Exec = { execute: (x: any) => Promise<any> };
const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);

export const PIN_BLOCKED_ROLE_SQL = sql.raw(`(role LIKE 'platform\\_%' OR role IN ('system_admin', 'super_admin'))`);

export type PinLoginChoice =
  | { kind: "user"; userId: string }
  | { kind: "none" }
  | { kind: "platform_only" };

export async function choosePinLoginUser(exec: Exec, worker: { id: string; companyId: string | null }): Promise<PinLoginChoice> {
  const rows = rowsOf<{ id: string; blocked: boolean }>(await exec.execute(sql`
    SELECT id, ${PIN_BLOCKED_ROLE_SQL} AS blocked FROM users
     WHERE worker_id = ${worker.id}
     ORDER BY ${PIN_BLOCKED_ROLE_SQL}, (company_id IS NOT DISTINCT FROM ${worker.companyId}) DESC,
              (is_active IS NOT FALSE) DESC, created_at NULLS LAST, id`));
  if (!rows.length) return { kind: "none" };
  const pick = rows.find((r) => !r.blocked);
  return pick ? { kind: "user", userId: pick.id } : { kind: "platform_only" };
}
