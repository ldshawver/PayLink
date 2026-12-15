/**
 * Contractor tax forms (Form 1099-NEC Copy B) posted to the contractor's login.
 *
 * - An administrator of the PAYING company prepares the form in the Tax Wizard
 *   (amounts reconciled and reviewed there) and posts it. The route authorizes
 *   the payer and contractor before calling issueTaxForm().
 * - The PDF is encrypted with the private document store (store.ts) and bound
 *   to (document id, payer company, contractor, form kind), so a file copied
 *   onto another record does not decrypt.
 * - Only the contractor themself lists and opens their forms here. A re-post
 *   supersedes the previous form for the same payer/year (kept, not deleted).
 * - Every upload, view and download is written to private_document_access_log.
 *
 * Nothing here logs file contents, amounts, names or tax IDs.
 */
import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { detectType, readAndOpen, sealAndWrite, discard, storeStatus, STORE_STATUS_MESSAGE } from "./store";

const firstRow = <T>(r: any): T | undefined => (Array.isArray(r) ? r[0] : r?.rows?.[0]);
const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);

export const TAX_FORM_MAX_BYTES = 10 * 1024 * 1024;
export const TAX_FORM_TYPES = ["1099_nec"] as const;
export type TaxFormType = typeof TAX_FORM_TYPES[number];
const FORM_LABEL: Record<TaxFormType, string> = { "1099_nec": "Form 1099-NEC" };
const KIND = (t: TaxFormType) => `tax_form_${t}`;

type Fail = { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });
const NOT_FOUND = "Document not found.";

let readyCache = false;
export async function taxFormsReady(): Promise<boolean> {
  if (readyCache) return true;
  const r = firstRow<{ ok: boolean }>(await db.execute(sql`
    SELECT (to_regclass('public.contractor_tax_documents') IS NOT NULL
            AND to_regclass('public.private_document_access_log') IS NOT NULL
            AND to_regclass('paylink_migrations.applied') IS NOT NULL
            AND EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0051')) AS ok`));
  readyCache = !!r?.ok;
  return readyCache;
}

async function unavailable(): Promise<Fail | null> {
  if (!(await taxFormsReady())) return fail(503, "tax_forms_not_configured", "Posting tax forms to contractors is not available yet: database migration 0051 has not been applied.");
  const s = storeStatus();
  if (!s.ok) return fail(503, "tax_forms_not_configured", STORE_STATUS_MESSAGE[s.reason]);
  return null;
}

type Actor = { id: string; role: string };
async function logAccess(tx: any, d: { id: string; payer_company_id: string; worker_id: string }, actor: Actor, action: "upload" | "view" | "download", outcome: "allowed" | "denied") {
  await tx.execute(sql`
    INSERT INTO private_document_access_log (document_id, company_id, worker_id, actor_user_id, actor_role, action, outcome)
    VALUES (${d.id}, ${d.payer_company_id}, ${d.worker_id}, ${actor.id}, ${actor.role}, ${action}, ${outcome})`);
}

export type TaxFormMeta = { id: string; formType: TaxFormType; label: string; taxYear: number; payerCompanyId: string; payerName: string; postedAt: string };
const toMeta = (r: any): TaxFormMeta => ({
  id: r.id, formType: r.form_type, label: FORM_LABEL[r.form_type as TaxFormType] ?? r.form_type, taxYear: Number(r.tax_year),
  payerCompanyId: r.payer_company_id, payerName: r.payer_name ?? "", postedAt: new Date(r.created_at).toISOString(),
});

/**
 * Store one posted form. The CALLER must already have authorized the actor for
 * the paying company and confirmed the contractor was paid by it.
 */
export async function issueTaxForm(args: {
  actor: Actor; payerCompanyId: string; workerId: string; taxYear: number; formType: TaxFormType; file: Buffer;
}): Promise<{ ok: true; document: { id: string; taxYear: number; postedAt: string; replacedPrevious: boolean } } | Fail> {
  const u = await unavailable();
  if (u) return u;
  if (!args.file?.length) return fail(400, "empty_file", "The form PDF is missing.");
  if (args.file.length > TAX_FORM_MAX_BYTES) return fail(413, "too_large", "The form PDF is larger than 10 MB.");
  if (detectType(args.file)?.mime !== "application/pdf") return fail(415, "unsupported_type", "Only a PDF can be posted as a tax form.");

  const documentId = crypto.randomUUID();
  const sealed = sealAndWrite(args.file, { documentId, companyId: args.payerCompanyId, workerId: args.workerId, kind: KIND(args.formType) });
  try {
    const out = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ctd:${args.payerCompanyId}:${args.workerId}:${args.taxYear}:${args.formType}`}))`);
      const prev = rowsOf<any>(await tx.execute(sql`
        UPDATE contractor_tax_documents SET status = 'superseded', superseded_at = NOW()
         WHERE payer_company_id = ${args.payerCompanyId} AND worker_id = ${args.workerId}
           AND tax_year = ${args.taxYear} AND form_type = ${args.formType} AND status = 'active'
        RETURNING id`));
      const row = firstRow<any>(await tx.execute(sql`
        INSERT INTO contractor_tax_documents
               (id, payer_company_id, worker_id, tax_year, form_type, mime_type, byte_size, ciphertext_sha256, enc_key_id, enc_iv, enc_tag, issued_by_user_id)
        VALUES (${documentId}, ${args.payerCompanyId}, ${args.workerId}, ${args.taxYear}, ${args.formType}, 'application/pdf', ${sealed.size},
                ${sealed.ciphertextSha256}, ${sealed.keyId}, ${sealed.iv}, ${sealed.tag}, ${args.actor.id})
        RETURNING id, payer_company_id, worker_id, tax_year, created_at`))!;
      await logAccess(tx, row, args.actor, "upload", "allowed");
      return { id: row.id as string, taxYear: Number(row.tax_year), postedAt: new Date(row.created_at).toISOString(), replacedPrevious: prev.length > 0 };
    });
    return { ok: true, document: out };
  } catch (e) {
    discard(documentId);
    throw e;
  }
}

/** The contractor's own active forms, newest year first. Empty when the feature isn't set up. */
export async function listOwnTaxForms(workerId: string): Promise<TaxFormMeta[]> {
  if (!(await taxFormsReady())) return [];
  return rowsOf<any>(await db.execute(sql`
    SELECT d.id, d.form_type, d.tax_year, d.payer_company_id, d.created_at,
           COALESCE(NULLIF(TRIM(c.legal_name), ''), c.name) AS payer_name
      FROM contractor_tax_documents d JOIN companies c ON c.id = d.payer_company_id
     WHERE d.worker_id = ${workerId} AND d.status = 'active'
     ORDER BY d.tax_year DESC, payer_name`)).map(toMeta);
}

/** Open a form for its own contractor only. Every attempt on an existing form is logged; refusals are a plain 404. */
export async function openOwnTaxForm(args: { actor: Actor & { workerId: string | null }; documentId: string; disposition: "view" | "download" }):
  Promise<{ ok: true; body: Buffer; filename: string } | Fail> {
  const u = await unavailable();
  if (u) return u;
  if (!/^[0-9a-f-]{36}$/.test(args.documentId)) return fail(404, "not_found", NOT_FOUND);
  const d = firstRow<any>(await db.execute(sql`
    SELECT id, payer_company_id, worker_id, tax_year, form_type, status, ciphertext_sha256, enc_key_id, enc_iv, enc_tag
      FROM contractor_tax_documents WHERE id = ${args.documentId}`));
  if (!d) return fail(404, "not_found", NOT_FOUND);
  const allowed = !!args.actor.workerId && args.actor.workerId === d.worker_id && d.status === "active";
  await logAccess(db, d, args.actor, args.disposition, allowed ? "allowed" : "denied");
  if (!allowed) return fail(404, "not_found", NOT_FOUND);
  const body = readAndOpen(
    { documentId: d.id, companyId: d.payer_company_id, workerId: d.worker_id, kind: KIND(d.form_type) },
    { keyId: d.enc_key_id, iv: d.enc_iv, tag: d.enc_tag, ciphertextSha256: d.ciphertext_sha256 },
  );
  // Generic name: never anyone's name or tax ID.
  return { ok: true, body, filename: `${d.tax_year}-${String(d.form_type).replace(/_/g, "-").toUpperCase()}-copy-b.pdf` };
}
