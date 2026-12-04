/**
 * Contractor onboarding — structured values from completed Documenso documents
 * into the employee record.
 *
 * Runs only AFTER a signature request has been verified and completed
 * (esign-complete.ts). Reads Documenso's own structured field values (fields
 * labelled `paylink.<key>`, see field-labels.ts) — no OCR, no AI, no PDF text.
 * For each value:
 *   - the worker column is empty            → applied (written to the worker)
 *   - it equals the worker column            → matched
 *   - no worker column exists for that key   → recorded (kept on the capture row)
 *   - it differs from the worker column      → conflict: the worker record is
 *     NOT changed; ADI raises a review item and a person decides.
 * A missing value is simply not captured; ADI reports required ones as missing.
 *
 * Never captured, stored or logged: TIN/SSN/EIN (labels are refused by
 * isTaxIdLabel), signatures, or any value in logs/audit (audit carries keys and
 * outcomes only).
 */
import { sql } from "drizzle-orm";
import { db } from "../db";
import { getDocumensoDocumentFields, type DocumensoLabelledField } from "../services/documenso";
import { CAPTURE_KEYS, keyOfLabel, type CaptureKey } from "./field-labels";
import type { EsignKind } from "./esign";

const firstRow = <T>(r: any): T | undefined => (Array.isArray(r) ? r[0] : r?.rows?.[0]);

/** Worker column for each key that has one. */
const WORKER_COLUMN: Partial<Record<CaptureKey, "address" | "address_2" | "city" | "state" | "zip" | "phone">> = {
  address: "address", address2: "address_2", city: "city", state: "state", zip: "zip", phone: "phone",
};
export const CAPTURE_LABEL: Record<CaptureKey, string> = {
  legal_name: "Legal name", business_name: "Business name", tax_classification: "Federal tax classification",
  address: "Street address", address2: "Address line 2", city: "City", state: "State", zip: "ZIP code", phone: "Phone",
};

const MAX_LEN = 300;
export function normalizeCaptured(key: CaptureKey, raw: string): string | null {
  let v = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!v) return null;
  if (key === "state") v = v.toUpperCase();
  if (key === "zip") { const m = /^(\d{5})(?:-?(\d{4}))?$/.exec(v.replace(/\s/g, "")); if (!m) return v.slice(0, MAX_LEN); v = m[2] ? `${m[1]}-${m[2]}` : m[1]; }
  return v.slice(0, MAX_LEN);
}
const comparable = (key: CaptureKey, v: string | null | undefined) => {
  const s = String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return key === "phone" ? s.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "") : s.replace(/[.,]/g, "");
};

export type CaptureOutcome = "applied" | "matched" | "recorded" | "conflict";
export interface CaptureDecision { key: CaptureKey; value: string; outcome: CaptureOutcome }

/**
 * Pure: decide what to do with each labelled value given the worker's current
 * values. Only fields filled by the CONTRACTOR count when a contractor
 * recipient id is given (the company rep's fields never overwrite the
 * contractor's record). First value wins when a key appears twice.
 */
export function decideCaptures(
  fields: DocumensoLabelledField[],
  worker: Record<string, string | null | undefined> & { first_name?: string | null; last_name?: string | null },
  contractorRecipientIds: Set<string> | null,
): CaptureDecision[] {
  const out: CaptureDecision[] = [];
  const seen = new Set<CaptureKey>();
  for (const f of fields) {
    const key = keyOfLabel(f.label, CAPTURE_KEYS);
    if (!key || seen.has(key) || !f.value) continue;
    if (contractorRecipientIds && (!f.recipientId || !contractorRecipientIds.has(f.recipientId))) continue;
    const value = normalizeCaptured(key, f.value);
    if (!value) continue;
    seen.add(key);
    const col = WORKER_COLUMN[key];
    if (key === "legal_name") {
      const current = [worker.first_name, worker.last_name].filter(Boolean).join(" ");
      out.push({ key, value, outcome: comparable(key, current) === comparable(key, value) ? "matched" : "conflict" });
    } else if (!col) {
      out.push({ key, value, outcome: "recorded" });
    } else if (!String(worker[col] ?? "").trim()) {
      out.push({ key, value, outcome: "applied" });
    } else {
      out.push({ key, value, outcome: comparable(key, worker[col]) === comparable(key, value) ? "matched" : "conflict" });
    }
  }
  return out;
}

export type FieldsClient = { fields(documentId: string): Promise<DocumensoLabelledField[]>; recipients?(documentId: string): Promise<Array<{ id: string | null; email: string }>> };
export const realFieldsClient: FieldsClient = { fields: getDocumensoDocumentFields };

let readyCache = false;
export async function captureTablesReady(): Promise<boolean> {
  if (readyCache) return true;
  const r = firstRow<{ ok: boolean }>(await db.execute(sql`
    SELECT (to_regclass('public.contractor_onboarding_field_captures') IS NOT NULL
            AND to_regclass('paylink_migrations.applied') IS NOT NULL
            AND EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0048')) AS ok`).catch(() => ({ rows: [{ ok: false }] })));
  readyCache = !!r?.ok;
  return readyCache;
}

/**
 * Capture once per signature request (unique (request, key)). Best effort: a
 * failure here never undoes a verified completion; it is audited by outcome
 * and can be re-run from the refresh action.
 */
export async function captureCompletedFields(args: {
  requestId: string; kind: EsignKind; documentId: string; contractorEmail: string;
  step: { id: string; company_id: string; worker_id: string; onboarding_id: string };
  documentRecipients: Array<{ id: string | null; email: string }>;
  client?: FieldsClient;
}): Promise<{ ok: boolean; counts: Record<CaptureOutcome, number> }> {
  const counts: Record<CaptureOutcome, number> = { applied: 0, matched: 0, recorded: 0, conflict: 0 };
  if (!(await captureTablesReady())) return { ok: false, counts };
  const client = args.client ?? realFieldsClient;
  let fields: DocumensoLabelledField[];
  try { fields = await client.fields(args.documentId); }
  catch (e: any) {
    console.warn(`[contractor-onboarding] field capture lookup failed (kind=${args.kind}, status=${e?.status ?? "n/a"})`);
    return { ok: false, counts };
  }
  const email = args.contractorEmail.toLowerCase();
  const ids = new Set(args.documentRecipients.filter((r) => r.id && r.email.toLowerCase() === email).map((r) => r.id!));
  const { step } = args;
  await db.transaction(async (tx) => {
    const w = firstRow<any>(await tx.execute(sql`
      SELECT first_name, last_name, address, address_2, city, state, zip, phone FROM workers
       WHERE id = ${step.worker_id} AND company_id = ${step.company_id} FOR UPDATE`));
    if (!w) return;
    const already = firstRow<any>(await tx.execute(sql`
      SELECT 1 AS x FROM contractor_onboarding_field_captures WHERE signature_request_id = ${args.requestId} LIMIT 1`));
    if (already) return;
    const decisions = decideCaptures(fields, w, ids.size ? ids : null);
    for (const d of decisions) {
      counts[d.outcome]++;
      if (d.outcome === "applied") {
        const col = WORKER_COLUMN[d.key]!;
        // Column names come from the fixed WORKER_COLUMN map, never from input.
        await tx.execute(sql`UPDATE workers SET ${sql.raw(col)} = ${d.value}
                              WHERE id = ${step.worker_id} AND company_id = ${step.company_id}
                                AND COALESCE(TRIM(${sql.raw(col)}), '') = ''`);
      }
      await tx.execute(sql`
        INSERT INTO contractor_onboarding_field_captures
               (company_id, worker_id, onboarding_id, signature_request_id, document_kind, field_key, proposed_value, outcome)
        VALUES (${step.company_id}, ${step.worker_id}, ${step.onboarding_id}, ${args.requestId}, ${args.kind}, ${d.key}, ${d.value}, ${d.outcome})
        ON CONFLICT (signature_request_id, field_key) DO NOTHING`);
    }
    await tx.execute(sql`
      INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, step_id, actor_user_id, actor_type, event_type, after_json)
      VALUES (${step.company_id}, ${step.worker_id}, ${step.onboarding_id}, ${step.id}, NULL, 'system', 'esign_fields_captured',
              ${JSON.stringify({ kind: args.kind, requestId: args.requestId, keys: decisions.map((d) => ({ key: d.key, outcome: d.outcome })) })})`);
  });
  return { ok: true, counts };
}

export interface CaptureRow { id: string; kind: EsignKind; key: CaptureKey; label: string; value: string | null; current: string | null; outcome: string }

/** Company-bound list for the admin review panel (values shown to same-company admins only). */
export async function listCaptures(companyId: string, onboardingId: string): Promise<CaptureRow[]> {
  if (!(await captureTablesReady())) return [];
  const r: any = await db.execute(sql`
    SELECT c.id, c.document_kind, c.field_key, c.proposed_value, c.outcome,
           w.first_name, w.last_name, w.address, w.address_2, w.city, w.state, w.zip, w.phone
      FROM contractor_onboarding_field_captures c JOIN workers w ON w.id = c.worker_id AND w.company_id = c.company_id
     WHERE c.company_id = ${companyId} AND c.onboarding_id = ${onboardingId}
     ORDER BY c.created_at, c.field_key`);
  const rows: any[] = Array.isArray(r) ? r : r.rows;
  return rows.map((x) => {
    const key = x.field_key as CaptureKey;
    const col = WORKER_COLUMN[key];
    const current = key === "legal_name" ? [x.first_name, x.last_name].filter(Boolean).join(" ") : col ? x[col] ?? null : null;
    return { id: x.id, kind: x.document_kind, key, label: CAPTURE_LABEL[key], value: x.proposed_value, current, outcome: x.outcome };
  });
}

/**
 * A person resolves a conflict: accept (write the document's value to the
 * worker record) or reject (keep the record). Admin only, company-bound,
 * audited without values. legal_name is never auto-written — accepting it only
 * records the decision; renaming a worker stays a deliberate edit.
 */
export async function resolveCapture(args: { companyId: string; captureId: string; actorUserId: string; decision: "accept" | "reject" }):
  Promise<{ ok: true; outcome: "accepted" | "rejected" } | { ok: false; status: number; message: string }> {
  if (!(await captureTablesReady())) return { ok: false, status: 503, message: "Captured fields are not available yet: database migration 0048 has not been applied." };
  return db.transaction(async (tx) => {
    const c = firstRow<any>(await tx.execute(sql`
      SELECT id, worker_id, onboarding_id, field_key, proposed_value, outcome FROM contractor_onboarding_field_captures
       WHERE id = ${args.captureId} AND company_id = ${args.companyId} FOR UPDATE`));
    if (!c) return { ok: false as const, status: 404, message: "Not found." };
    if (c.outcome !== "conflict") return { ok: false as const, status: 409, message: "This value has already been resolved." };
    const outcome = args.decision === "accept" ? "accepted" as const : "rejected" as const;
    const col = WORKER_COLUMN[c.field_key as CaptureKey];
    if (outcome === "accepted" && col) {
      await tx.execute(sql`UPDATE workers SET ${sql.raw(col)} = ${c.proposed_value} WHERE id = ${c.worker_id} AND company_id = ${args.companyId}`);
    }
    await tx.execute(sql`UPDATE contractor_onboarding_field_captures SET outcome = ${outcome}, resolved_by_user_id = ${args.actorUserId}, resolved_at = NOW() WHERE id = ${c.id}`);
    await tx.execute(sql`
      INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, actor_user_id, actor_type, event_type, after_json)
      VALUES (${args.companyId}, ${c.worker_id}, ${c.onboarding_id}, ${args.actorUserId}, 'admin', 'esign_field_conflict_resolved',
              ${JSON.stringify({ key: c.field_key, outcome })})`);
    return { ok: true as const, outcome };
  });
}
