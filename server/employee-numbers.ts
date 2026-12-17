/**
 * Employee numbers (YYNN), one sequence per organization.
 *
 * Employees and contractors share the sequence, and so do all companies in
 * the same tenant (tenant_companies), so no two people in an organization get
 * the same number — PIN sign-in looks numbers up across companies.
 *
 * Extracted from the unmerged company-scoped sign-in work so worker creation
 * can allocate numbers without that PR's PIN hashing or sign-in codes.
 * Existing numbers are never renumbered. A supplied number is stored as-is;
 * the unique index from migration 0041 rejects a duplicate in the same company.
 *
 * Call this inside the same transaction as the worker insert. A
 * transaction-scoped advisory lock serializes allocation for the whole
 * organization; the company's counter row (migration 0041) is also locked
 * (SELECT … FOR UPDATE). The value never goes below the highest counter or
 * existing number in the organization for that year. Numbers already taken
 * (for example entered manually) are skipped. Exhaustion (YY99) raises and
 * numbers are never reused.
 */
import { sql } from "drizzle-orm";

type Exec = { execute: (q: any) => Promise<any> };
const first = <T,>(r: any): T | undefined => (Array.isArray(r) ? r[0] : r?.rows?.[0]);

/** Highest sequence in a year: YY01…YY99 (employee_number_counters allows 0–99). */
export const MAX_SEQUENCE = 99;

export class EmployeeNumberExhaustedError extends Error {
  status = 409;
  constructor(yy: string) {
    super(`All employee numbers for 20${yy} are in use (${yy}01–${yy}${MAX_SEQUENCE}). Enter an employee number manually or contact support.`);
  }
}

export async function allocateEmployeeNumber(tx: Exec, companyId: string, now: Date = new Date()): Promise<string> {
  const yy = String(now.getUTCFullYear() % 100).padStart(2, "0");
  // YY + a 2-digit sequence (2601…2699).
  const pattern = `^${yy}\\d{2}$`;
  // One sequence per organization: every company in the same tenant shares it, so an
  // employee and a contractor (in any of its companies) never get the same number.
  // A company with no tenant row is its own scope.
  const scopeRow = first<{ tenant_id: string | null; ids: string[] }>(await tx.execute(sql`
    SELECT t.tenant_id,
           COALESCE((SELECT array_agg(DISTINCT tc.company_id) FROM tenant_companies tc WHERE tc.tenant_id = t.tenant_id), ARRAY[]::varchar[]) AS ids
      FROM (SELECT (SELECT tc.tenant_id FROM tenant_companies tc WHERE tc.company_id = ${companyId} ORDER BY tc.tenant_id LIMIT 1) AS tenant_id) t`));
  const scopeIds = Array.from(new Set([companyId, ...((scopeRow?.ids ?? []) as string[])]));
  const scopeKey = scopeRow?.tenant_id ? `tenant:${scopeRow.tenant_id}` : companyId;
  const inScope = sql`company_id IN (${sql.join(scopeIds.map((id) => sql`${id}`), sql`, `)})`;
  // Serialize allocation for the whole scope (all its companies), not just this company.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"employee-number:" + scopeKey}))`);
  const hasCounters = first<{ ok: boolean }>(await tx.execute(sql`SELECT to_regclass('public.employee_number_counters') IS NOT NULL AS ok`))?.ok;
  if (hasCounters) {
    await tx.execute(sql`
      INSERT INTO employee_number_counters (company_id, year_prefix, last_value)
      VALUES (${companyId}, ${yy}, 0) ON CONFLICT (company_id, year_prefix) DO NOTHING`);
    await tx.execute(sql`SELECT last_value FROM employee_number_counters WHERE company_id = ${companyId} AND year_prefix = ${yy} FOR UPDATE`);
  }
  const counterMax = hasCounters
    ? first<{ m: number | null }>(await tx.execute(sql`
        SELECT max(last_value) AS m FROM employee_number_counters WHERE ${inScope} AND year_prefix = ${yy}`))?.m ?? 0
    : 0;
  const maxExisting = first<{ m: number | null }>(await tx.execute(sql`
    SELECT max(substr(employee_number, 3, 2)::int) AS m FROM workers
     WHERE ${inScope} AND employee_number ~ ${pattern}`))?.m ?? 0;
  let next = Math.max(Number(counterMax) || 0, Number(maxExisting) || 0) + 1;
  while (next <= MAX_SEQUENCE) {
    const candidate = `${yy}${String(next).padStart(2, "0")}`;
    const taken = first(await tx.execute(sql`SELECT 1 FROM workers WHERE ${inScope} AND employee_number = ${candidate} LIMIT 1`));
    if (!taken) {
      if (hasCounters) {
        await tx.execute(sql`UPDATE employee_number_counters SET last_value = ${next}, updated_at = now() WHERE company_id = ${companyId} AND year_prefix = ${yy}`);
      }
      return candidate;
    }
    next++;
  }
  throw new EmployeeNumberExhaustedError(yy);
}

/** Postgres unique violation on the per-company employee-number index. */
export function isEmployeeNumberConflict(e: unknown): boolean {
  const err = e as { code?: string; constraint?: string; message?: string; cause?: any };
  const c = err?.code ?? err?.cause?.code;
  const name = err?.constraint ?? err?.cause?.constraint ?? "";
  return c === "23505" && (name === "uq_workers_company_employee_number" || /uq_workers_company_employee_number/.test(String(err?.message ?? err?.cause?.message ?? "")));
}

export const EMPLOYEE_NUMBER_CONFLICT_MESSAGE = "That employee number is already in use in this company.";
