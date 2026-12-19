/**
 * Integrity-repair placeholder companies — list/selector visibility.
 *
 * PR #106 introduced a protected class of companies: inert parents restored by
 * an integrity repair so that historical child rows (document folders,
 * documents, onboarding packets, portal tokens) keep a valid company_id. They
 * are marked by companies.gate_override_reason beginning with
 * "integrity-repair" (a reserved marker: license/gate-override writes refuse to
 * set or clear it). They are typically named "Demo Company", which is why the
 * Company Structure page showed several identical "Demo Company" rows.
 *
 * This module only hides those rows from *pickers and lists*:
 *   - Identification is by the reserved marker, never by display name, so a
 *     genuine demo session company or a live company named "Demo Company" is
 *     unaffected.
 *   - Nothing is written: no delete, archive, rename, reassignment or
 *     deactivation. Single-company lookups (GET /api/companies/:id), audit
 *     records, the Platform Console and every access check are unchanged.
 *   - The caller's own home company is never hidden, so a session that lives in
 *     such a company still sees itself.
 *   - If the marker column cannot be read (an older database without it), the
 *     helper returns an empty set and lists behave exactly as before.
 */
import { sql } from "drizzle-orm";
import { db } from "./db";
import { INTEGRITY_REPAIR_MARKER } from "./workers/demo-cleanup";

export type SqlExecutor = (query: ReturnType<typeof sql>) => Promise<{ rows?: unknown[] } | unknown>;

/** True when a raw gate_override_reason carries the reserved integrity-repair marker. */
export function isIntegrityRepairReason(reason: string | null | undefined): boolean {
  return typeof reason === "string" && reason.startsWith(INTEGRITY_REPAIR_MARKER);
}

/** Ids of every protected integrity-repair placeholder company. */
export async function loadProtectedPlaceholderCompanyIds(
  exec: SqlExecutor = (q) => db.execute(q),
): Promise<Set<string>> {
  try {
    const res: any = await exec(sql`
      SELECT id FROM companies
       WHERE gate_override_reason LIKE ${INTEGRITY_REPAIR_MARKER + "%"}
    `);
    const rows: any[] = Array.isArray(res) ? res : (res?.rows ?? []);
    return new Set(rows.map((r) => String(r.id)));
  } catch (e) {
    console.warn("[company-placeholders] marker lookup failed; lists left unfiltered:", (e as Error)?.message);
    return new Set();
  }
}

/**
 * Drop protected placeholders from a company list. `keepIds` (normally the
 * caller's home company) are never removed.
 */
export function hideProtectedPlaceholders<T extends { id: string }>(
  companies: T[],
  protectedIds: ReadonlySet<string>,
  keepIds: Iterable<string | null | undefined> = [],
): T[] {
  if (protectedIds.size === 0) return companies;
  const keep = new Set<string>();
  for (const k of keepIds) if (k) keep.add(k);
  return companies.filter((c) => keep.has(c.id) || !protectedIds.has(c.id));
}
