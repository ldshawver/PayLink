/**
 * Contractor onboarding — PR 6: verified Documenso completion.
 *
 * A webhook is only a TRIGGER. It must carry the shared secret, be recent
 * (createdAt within the window), and not have been seen before (SHA-256 of the
 * raw body, migration 0044). Nothing in its payload is trusted or stored.
 *
 * Completion itself always re-reads the document FROM DOCUMENSO and requires:
 *   - the request is one of ours (onboarding document types, live, in a company)
 *   - Documenso's document id == the one we created
 *   - status COMPLETED
 *   - created from the template recorded at send time
 *   - signed by THIS contractor (recipient email == worker email, status SIGNED)
 *   - the signed PDF downloads and is a PDF
 *   - the private store accepts it (encrypted; kind signed_*)
 * Then, in ONE transaction: request → completed (+ private document id), step →
 * completed, onboarding document → signed, audit. A claim ('completing')
 * makes it exactly-once under concurrent webhooks / refreshes.
 * A rejected document frees the step for a new send. Anything unverifiable
 * leaves the step open and is reported with a reason code — never completed.
 */
import { notifyStaffWhenReadySafe } from "./completion";
import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { getDocumensoDocument, getDocumensoDocumentFields, downloadCompletedDocumensoPdf, verifyWebhookSecret } from "../services/documenso";
import { storePrivateDocument, privateDocsUnavailable, type PrivateDocKind } from "../private-documents/service";
import { ESIGN_KINDS, type EsignKind, isEsignSendingEnabled, reconcileUncertainSend, requestIdFromExternalId, ESIGN_CREATING_STALE_MS } from "./esign";
import { validateDocumensoConfig } from "../services/documenso";
import { authorityCoveredSignature } from "./signing-authority";
import { captureCompletedFields, type FieldsClient } from "./capture";

export const WEBHOOK_MAX_AGE_MS = 15 * 60 * 1000;
export const WEBHOOK_MAX_SKEW_MS = 2 * 60 * 1000;
export const COMPLETING_STALE_MS = 5 * 60 * 1000;
const HANDLED_EVENTS = new Set(["DOCUMENT_COMPLETED", "DOCUMENT_SIGNED", "DOCUMENT_RECIPIENT_COMPLETED", "DOCUMENT_REJECTED"]);
const SIGNED_KIND: Record<EsignKind, PrivateDocKind> = { contractor_agreement: "signed_contractor_agreement", w9: "signed_w9" };
const SYSTEM_ACTOR = { id: "system:documenso", role: "system", companyId: null, workerId: null };

export type RemoteDoc = { id: string; status: string; templateId: string | null; recipients: Array<{ id?: string | null; email: string; status: string; signedAt?: string | null }> };
export type CompletionClient = {
  get(documentId: string): Promise<RemoteDoc>; downloadPdf(documentId: string): Promise<Buffer | null>;
  /** Labelled field values of the completed document (structured capture). Optional: absent → nothing captured. */
  fields?: FieldsClient["fields"];
};
export const realCompletionClient: CompletionClient = {
  async get(id) {
    const d = await getDocumensoDocument(id);
    const raw: any = d.rawResponse || {};
    const tpl = raw.templateId ?? raw.template?.id ?? null;
    return {
      id: String(d.id), status: String(raw.status ?? d.status ?? "").toUpperCase(),
      templateId: tpl == null ? null : String(tpl),
      recipients: (raw.recipients || []).map((r: any) => ({
        id: r.id != null ? String(r.id) : null, email: String(r.email || ""), status: String(r.signingStatus ?? r.status ?? "").toUpperCase(), signedAt: r.signedAt ?? null,
      })),
    };
  },
  downloadPdf: downloadCompletedDocumensoPdf,
  fields: getDocumensoDocumentFields,
};

const firstRow = <T>(r: any): T | undefined => (Array.isArray(r) ? r[0] : r?.rows?.[0]);
const kindOf = (documentType: string): EsignKind | null =>
  (Object.keys(ESIGN_KINDS) as EsignKind[]).find((k) => ESIGN_KINDS[k].documentType === documentType) ?? null;

export type CompletionOutcome =
  | "completed" | "already_completed" | "not_completed" | "declined" | "not_ours"
  | "in_progress" | "verification_failed" | "pdf_unavailable" | "store_unavailable" | "documenso_unreachable";

async function audit(tx: any, step: any, eventType: string, after: Record<string, unknown>) {
  await tx.execute(sql`
    INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, step_id, actor_user_id, actor_type, event_type, after_json)
    VALUES (${step.company_id}, ${step.worker_id}, ${step.onboarding_id}, ${step.id}, NULL, 'system', ${eventType}, ${JSON.stringify(after)})`);
}

/** Verify against Documenso and complete one signature request. Exactly-once. */
export async function completeOnboardingSignature(args: { requestId: string; client?: CompletionClient; now?: () => number }): Promise<{ outcome: CompletionOutcome; reason?: string }> {
  const client = args.client ?? realCompletionClient;
  const now = args.now ?? Date.now;

  // 1) Claim.
  const claim = firstRow<any>(await db.execute(sql`
    UPDATE documenso_signature_requests SET status = 'completing', updated_at = NOW()
     WHERE id = ${args.requestId}
       AND document_type IN ('contractor_onboarding_agreement','contractor_onboarding_w9')
       AND documenso_document_id IS NOT NULL
       AND (status = 'sent_for_signature' OR (status = 'completing' AND updated_at < ${new Date(now() - COMPLETING_STALE_MS)}))
    RETURNING id, company_id, related_record_id, document_type, documenso_document_id`));
  if (!claim) {
    const cur = firstRow<any>(await db.execute(sql`SELECT status FROM documenso_signature_requests WHERE id = ${args.requestId}
      AND document_type IN ('contractor_onboarding_agreement','contractor_onboarding_w9')`));
    if (!cur) return { outcome: "not_ours" };
    if (cur.status === "completed") return { outcome: "already_completed" };
    if (cur.status === "completing") return { outcome: "in_progress" };
    return { outcome: "not_ours", reason: `status_${cur.status}` };
  }
  const release = (status = "sent_for_signature") =>
    db.execute(sql`UPDATE documenso_signature_requests SET status = ${status}, updated_at = NOW() WHERE id = ${claim.id} AND status = 'completing'`);
  const kind = kindOf(claim.document_type)!;

  // 2) Our side of the record, company-bound.
  const step = firstRow<any>(await db.execute(sql`
    SELECT s.id, s.company_id, s.worker_id, s.onboarding_id, s.status, w.email AS worker_email,
           (SELECT d.metadata_json FROM worker_onboarding_documents d WHERE d.step_id = s.id AND d.company_id = s.company_id
              AND d.metadata_json::jsonb ->> 'signatureRequestId' = ${claim.id} ORDER BY d.created_at DESC LIMIT 1) AS meta,
           (SELECT t.template_id FROM worker_onboarding_documents d JOIN contractor_onboarding_esign_templates t ON t.id = d.template_id
             WHERE d.step_id = s.id AND d.company_id = s.company_id ORDER BY d.created_at DESC LIMIT 1) AS mapping_template_id
      FROM onboarding_steps s JOIN workers w ON w.id = s.worker_id AND w.company_id = s.company_id
     WHERE s.id = ${claim.related_record_id} AND s.company_id = ${claim.company_id} AND s.step_key = ${ESIGN_KINDS[kind].stepKey}`));
  if (!step) { await release("error"); return { outcome: "verification_failed", reason: "step_not_found" }; }
  let expectedTemplate: string | null = null;
  let countersignerUserId: string | null = null;
  let signingAuthorityId: string | null = null;
  try {
    const meta = step.meta ? JSON.parse(step.meta) : null;
    expectedTemplate = meta ? String(meta.templateId ?? "") || null : null;
    countersignerUserId = meta?.countersignerUserId ? String(meta.countersignerUserId) : null;
    signingAuthorityId = meta?.signingAuthorityId ? String(meta.signingAuthorityId) : null;
  } catch { expectedTemplate = null; }
  expectedTemplate ??= step.mapping_template_id ?? null;

  const fail = async (reason: string) => {
    await db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE documenso_signature_requests SET status = 'error', updated_at = NOW() WHERE id = ${claim.id} AND status = 'completing'`);
      await audit(tx, step, "esign_verification_failed", { kind, requestId: claim.id, reason });
    });
    console.warn(`[contractor-onboarding] signature verification failed (kind=${kind}, reason=${reason})`);
    return { outcome: "verification_failed" as const, reason };
  };

  // 3) Ask Documenso.
  let doc: RemoteDoc;
  try { doc = await client.get(claim.documenso_document_id); }
  catch (e: any) {
    await release();
    console.warn(`[contractor-onboarding] Documenso lookup failed (kind=${kind}, status=${e?.status ?? "n/a"})`);
    return { outcome: "documenso_unreachable" };
  }
  if (String(doc.id) !== String(claim.documenso_document_id)) return fail("document_mismatch");
  if (doc.status === "REJECTED") {
    await db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE documenso_signature_requests SET status = 'declined', declined_at = NOW(), updated_at = NOW() WHERE id = ${claim.id}`);
      await tx.execute(sql`UPDATE onboarding_steps SET status = 'not_started', updated_at = NOW() WHERE id = ${step.id} AND status <> 'completed'`);
      await tx.execute(sql`UPDATE worker_onboarding_documents SET document_status = 'declined', updated_at = NOW() WHERE step_id = ${step.id} AND metadata_json::jsonb ->> 'signatureRequestId' = ${claim.id}`);
      await audit(tx, step, "esign_declined", { kind, requestId: claim.id });
    });
    return { outcome: "declined" };
  }
  if (doc.status !== "COMPLETED") {
    // Record who has signed so far (roles only), so the page can say whose signature is awaited.
    await recordProgress(step.id, claim.id, doc, String(step.worker_email || "").toLowerCase(), countersignerUserId).catch(() => {});
    await release();
    return { outcome: "not_completed" };
  }
  if (!expectedTemplate || doc.templateId !== String(expectedTemplate)) return fail("template_mismatch");
  const email = String(step.worker_email || "").toLowerCase();
  const signedBy = (addr: string) => doc.recipients.some((r) => r.email.toLowerCase() === addr && (r.status === "SIGNED" || r.status === "COMPLETED"));
  if (!email || !signedBy(email)) return fail("recipient_mismatch");
  if (countersignerUserId) {
    // The company representative recorded at send time must also have signed.
    const rep = firstRow<any>(await db.execute(sql`SELECT email FROM users WHERE id = ${countersignerUserId}`));
    const repEmail = String(rep?.email || "").toLowerCase();
    if (!repEmail || !signedBy(repEmail)) return fail("countersigner_mismatch");
    // Their signing authority must have been in force when they signed (agreements sent before 2026-12 carry none).
    if (signingAuthorityId) {
      const at = doc.recipients.find((r) => r.email.toLowerCase() === repEmail)?.signedAt;
      if (!(await authorityCoveredSignature(signingAuthorityId, step.company_id, countersignerUserId, at ? new Date(at) : null))) return fail("signer_authority_revoked");
    }
  }

  // 4) The signed PDF must exist, be a PDF, and be stored privately.
  if (await privateDocsUnavailable()) { await release(); return { outcome: "store_unavailable" }; }
  let pdf: Buffer | null;
  try { pdf = await client.downloadPdf(claim.documenso_document_id); }
  catch (e: any) {
    await release();
    console.warn(`[contractor-onboarding] signed PDF download failed (kind=${kind})`);
    return { outcome: "pdf_unavailable" };
  }
  if (!pdf || pdf.length < 8 || pdf.subarray(0, 5).toString("latin1") !== "%PDF-") { await release(); return { outcome: "pdf_unavailable" }; }
  const stored = await storePrivateDocument({
    actor: SYSTEM_ACTOR, companyId: step.company_id, workerId: step.worker_id, kind: SIGNED_KIND[kind], file: pdf, onboardingId: step.onboarding_id,
  });
  if (!stored.ok) { await release(); return { outcome: "store_unavailable", reason: stored.code }; }

  // 5) Finish in one transaction (only while we still hold the claim).
  const done = await db.transaction(async (tx) => {
    const upd = firstRow<any>(await tx.execute(sql`
      UPDATE documenso_signature_requests
         SET status = 'completed', completed_at = NOW(), signed_at = COALESCE(signed_at, NOW()),
             completed_pdf_file_id = ${stored.document.id}, updated_at = NOW()
       WHERE id = ${claim.id} AND status = 'completing' RETURNING id`));
    if (!upd) return false;
    await tx.execute(sql`UPDATE onboarding_steps SET status = 'completed', completed_at = COALESCE(completed_at, NOW()), updated_at = NOW() WHERE id = ${step.id}`);
    await tx.execute(sql`
      UPDATE worker_onboarding_documents SET document_status = 'signed', signature_completed_at = NOW(), updated_at = NOW()
       WHERE step_id = ${step.id} AND metadata_json::jsonb ->> 'signatureRequestId' = ${claim.id}`);
    await audit(tx, step, "esign_completed", { kind, requestId: claim.id, privateDocumentId: stored.document.id });
    return true;
  });
  if (done && client.fields) {
    // Structured values → employee record (conflicts go to review). Never undoes the completion.
    try {
      await captureCompletedFields({
        requestId: claim.id, kind, documentId: claim.documenso_document_id, contractorEmail: email,
        step: { id: step.id, company_id: step.company_id, worker_id: step.worker_id, onboarding_id: step.onboarding_id },
        documentRecipients: doc.recipients.map((r) => ({ id: r.id ?? null, email: r.email })),
        client: { fields: client.fields },
      });
    } catch {
      console.warn(`[contractor-onboarding] field capture failed (kind=${kind})`);
    }
  }
  if (done) await notifyStaffWhenReadySafe(step.onboarding_id);
  return { outcome: done ? "completed" : "already_completed" };
}

async function recordProgress(stepId: string, requestId: string, doc: RemoteDoc, contractorEmail: string, countersignerUserId: string | null) {
  const signedBy = (addr: string) => !!addr && doc.recipients.some((r) => r.email.toLowerCase() === addr && (r.status === "SIGNED" || r.status === "COMPLETED"));
  const signed: string[] = [];
  if (countersignerUserId) {
    const rep = firstRow<any>(await db.execute(sql`SELECT email FROM users WHERE id = ${countersignerUserId}`));
    if (signedBy(String(rep?.email || "").toLowerCase())) signed.push("company");
  }
  if (signedBy(contractorEmail)) signed.push("contractor");
  await db.execute(sql`
    UPDATE worker_onboarding_documents
       SET metadata_json = jsonb_set(metadata_json::jsonb, '{progress,signed}', ${JSON.stringify(signed)}::jsonb, true)::text, updated_at = NOW()
     WHERE step_id = ${stepId} AND metadata_json::jsonb ->> 'signatureRequestId' = ${requestId}
       AND metadata_json::jsonb ? 'progress'`);
}

/**
 * Which onboarding request a Documenso webhook body is about: by our externalId
 * first, then by the document id (numeric or envelope). null = not onboarding.
 */
export async function onboardingRequestForEvent(parsed: any): Promise<string | null> {
  const p = parsed?.payload ?? {};
  const byRef = requestIdFromExternalId(p?.externalId);
  const ids = [p?.envelopeId, p?.id].filter((x) => x != null && String(x).length > 0 && String(x).length <= 128).map(String);
  const r = firstRow<any>(await db.execute(sql`
    SELECT id FROM documenso_signature_requests
     WHERE document_type IN ('contractor_onboarding_agreement','contractor_onboarding_w9')
       AND (id = ${byRef ?? ""} OR documenso_document_id = ANY(${ids.length ? sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::text[]` : sql`ARRAY[]::text[]`}))
     ORDER BY (id = ${byRef ?? ""}) DESC, created_at DESC LIMIT 1`));
  return r?.id ?? null;
}

/**
 * Periodic sync, so completion never depends on the webhook alone: settles
 * sends whose outcome is unknown, and re-checks documents out for signature
 * (oldest check first). Same exactly-once paths as the webhook and the
 * administrator's "Check status".
 */
export async function sweepOnboardingSignatures(args: { limit?: number; client?: CompletionClient; now?: () => number } = {}): Promise<{ reconciled: number; checked: number; completed: number }> {
  const out = { reconciled: 0, checked: 0, completed: 0 };
  if (!isEsignSendingEnabled() || !validateDocumensoConfig().ok || !(await completionTablesReady())) return out;
  const now = args.now ?? Date.now;
  const due = (await db.execute(sql`
    SELECT id, status FROM documenso_signature_requests
     WHERE document_type IN ('contractor_onboarding_agreement','contractor_onboarding_w9')
       AND (status = 'uncertain'
            OR (status = 'creating' AND updated_at < ${new Date(now() - ESIGN_CREATING_STALE_MS)})
            OR (status = 'sent_for_signature' AND documenso_document_id IS NOT NULL AND updated_at < ${new Date(now() - 5 * 60 * 1000)}))
     ORDER BY updated_at ASC LIMIT ${args.limit ?? 25}`)) as any;
  for (const r of (Array.isArray(due) ? due : due?.rows ?? []) as Array<{ id: string; status: string }>) {
    try {
      if (r.status === "sent_for_signature") {
        out.checked++;
        const c = await completeOnboardingSignature({ requestId: r.id, client: args.client, now });
        if (c.outcome === "completed") out.completed++;
      } else if ((await reconcileUncertainSend({ requestId: r.id, now })) !== "still_unknown") out.reconciled++;
    } catch {
      console.warn("[contractor-onboarding] signature sweep item failed");
    }
  }
  return out;
}

let readyCache = false;
export async function completionTablesReady(): Promise<boolean> {
  if (readyCache) return true;
  const r = firstRow<{ ok: boolean }>(await db.execute(sql`
    SELECT (to_regclass('public.contractor_onboarding_esign_events') IS NOT NULL
            AND EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0044')) AS ok`).catch(() => ({ rows: [{ ok: false }] })));
  readyCache = !!r?.ok;
  return readyCache;
}

export type WebhookResult = { status: number; body: Record<string, unknown> };

/** Documenso → us. Authenticate, check freshness, de-duplicate, then verify by pulling from Documenso. */
export async function handleOnboardingWebhook(args: {
  headers: Record<string, string | string[] | undefined>; rawBody: Buffer; client?: CompletionClient; now?: () => number;
}): Promise<WebhookResult> {
  const now = args.now ?? Date.now;
  if (!verifyWebhookSecret(args.headers, args.rawBody)) return { status: 401, body: { error: "invalid signature" } };
  if (!(await completionTablesReady())) return { status: 503, body: { error: "not ready" } };
  let parsed: any;
  try { parsed = JSON.parse(args.rawBody.toString("utf8")); } catch { return { status: 400, body: { error: "invalid body" } }; }
  const createdAt = Date.parse(parsed?.createdAt ?? "");
  if (!Number.isFinite(createdAt)) return { status: 400, body: { error: "missing createdAt" } };
  if (now() - createdAt > WEBHOOK_MAX_AGE_MS || createdAt - now() > WEBHOOK_MAX_SKEW_MS) return { status: 400, body: { error: "stale or future event" } };
  const event = String(parsed?.event ?? "");
  const docId = parsed?.payload?.id != null ? String(parsed.payload.id) : null;
  const sha = crypto.createHash("sha256").update(args.rawBody).digest("hex");

  // Replay protection: first delivery wins; a previous transient failure may be retried.
  const inserted = firstRow<any>(await db.execute(sql`
    INSERT INTO contractor_onboarding_esign_events (body_sha256, event_type, documenso_document_id, outcome)
    VALUES (${sha}, ${event.slice(0, 64)}, ${docId ? docId.slice(0, 128) : null}, 'received')
    ON CONFLICT (body_sha256) DO UPDATE SET outcome = 'received', received_at = NOW()
      WHERE contractor_onboarding_esign_events.outcome IN ('documenso_unreachable','pdf_unavailable','store_unavailable','in_progress')
    RETURNING id`));
  if (!inserted) return { status: 200, body: { duplicate: true } };
  const record = (outcome: string) => db.execute(sql`UPDATE contractor_onboarding_esign_events SET outcome = ${outcome}, processed_at = NOW() WHERE id = ${inserted.id}`);

  if (!HANDLED_EVENTS.has(event) || !docId) { await record("ignored"); return { status: 200, body: { ignored: true } }; }
  const reqId = await onboardingRequestForEvent(parsed);
  if (!reqId) { await record("not_ours"); return { status: 200, body: { ignored: true } }; }
  const r = await completeOnboardingSignature({ requestId: reqId, client: args.client, now });
  await record(r.outcome);
  return { status: 200, body: { outcome: r.outcome } };
}

/** For the admin "check status" action: the live request of one step, company-bound. */
export async function liveRequestForStep(companyId: string, onboardingId: string, kind: EsignKind): Promise<string | null> {
  const r = firstRow<any>(await db.execute(sql`
    SELECT r.id FROM documenso_signature_requests r
      JOIN onboarding_steps s ON s.id = r.related_record_id AND s.company_id = r.company_id
     WHERE r.company_id = ${companyId} AND s.onboarding_id = ${onboardingId} AND s.step_key = ${ESIGN_KINDS[kind].stepKey}
       AND r.document_type = ${ESIGN_KINDS[kind].documentType} AND r.status NOT IN ('error','voided','declined','expired')
     ORDER BY r.created_at DESC LIMIT 1`));
  return r?.id ?? null;
}
