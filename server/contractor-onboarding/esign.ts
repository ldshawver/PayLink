/**
 * Contractor onboarding — PR 3: independent contractor agreement and W-9 via
 * Documenso TEMPLATES configured per company.
 *
 * Fail closed, in this order (each with an administrator-readable message):
 *   1. migration 0042 not applied                     → 503 esign_not_configured
 *   2. CONTRACTOR_ONBOARDING_ESIGN_ENABLED != "true"  → 503 esign_disabled
 *      (real Documenso delivery is OFF by default)
 *   3. Documenso URL / API key missing                → 503 esign_not_configured
 *   4. onboarding not in the caller's company (or not the caller's own, for a
 *      contractor)                                     → 404, non-revealing
 *   5. account setup not completed                    → 409 step_blocked
 *   6. no enabled + approved template for that kind   → 409 template_not_configured
 *
 * Idempotent: the step row is locked, then the active request is read in a
 * separate statement (see invite.ts for why). A partial unique index (0042)
 * allows only one live request per step, so a race can never produce two
 * Documenso documents for the same step. Every send carries our externalId
 * (paylink-onboarding:<request id>). Documenso refusing it (4xx) marks the
 * request 'error' (retryable). No answer, a timeout or a 5xx marks it
 * 'uncertain': it stays live, and the next attempt (or the periodic sweep)
 * first asks Documenso for a document with that externalId: found → it is the
 * live document; still absent after ESIGN_UNCERTAIN_SETTLE_MS → 'error'. So a
 * lost answer never produces a second document.
 *
 * Outcomes are kept on the record (request status, document row, audit codes)
 * and derived for the administrator by listDeliveryStatus(); full onboarding
 * checks checkDeliveryReadiness() before it creates anything.
 *
 * What leaves the server: template id, template recipient slot, the signer's
 * name and email — to Documenso only. Never stored: Documenso's raw response
 * or signing tokens. Never logged or audited: names, emails, URLs, field values.
 */
import { sql } from "drizzle-orm";
import { COUNTERSIGN_GRANT_ROLES, COUNTERSIGN_HOME_ROLES, roleList } from "./roles";
import { db } from "../db";
import { CONTRACTOR_ONBOARDING_PACKAGE } from "./create";
import {
  createDocumentFromDocumensoTemplate, findDocumensoDocumentByExternalId, getDocumensoDocument, getDocumensoTemplateFields,
  getDocumensoTemplateSetup, validateDocumensoConfig,
  type DocumensoTemplateSetup, type TemplateDocumentRequest, type TemplateDocumentResult,
} from "../services/documenso";
import { buildPrefillFields, prefillValues } from "./field-labels";
import { captureTablesReady } from "./capture";

export const ESIGN_KINDS = {
  contractor_agreement: { stepKey: "contractor_agreement", documentType: "contractor_onboarding_agreement", label: "Independent contractor agreement" },
  w9: { stepKey: "w9", documentType: "contractor_onboarding_w9", label: "Form W-9" },
} as const;
export type EsignKind = keyof typeof ESIGN_KINDS;
export const isEsignKind = (k: unknown): k is EsignKind => typeof k === "string" && Object.prototype.hasOwnProperty.call(ESIGN_KINDS, k);

export const ESIGN_CREATING_STALE_MS = 2 * 60 * 1000;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export type DocumensoTemplateClient = {
  create(req: TemplateDocumentRequest): Promise<TemplateDocumentResult>;
  get(documentId: string): Promise<{ recipients: Array<{ email: string; signingUrl?: string; status?: string }> }>;
  /** Labelled fields of the template, used to place `paylink.*` prefill values. */
  templateFields?(templateId: string): Promise<Array<{ id: string; type: string; label: string }>>;
  /** The template's signing setup (sequential order, recipient slots), to check a mapping before use. */
  templateSetup?(templateId: string): Promise<DocumensoTemplateSetup>;
  /** Find the document an earlier send created, by our externalId. null = Documenso has none. */
  find?(args: { templateId: string; externalId: string; since: Date }): Promise<{ documentId: string } | null>;
};
const realClient: DocumensoTemplateClient = {
  create: createDocumentFromDocumensoTemplate,
  get: async (id) => getDocumensoDocument(id),
  templateFields: getDocumensoTemplateFields,
  templateSetup: getDocumensoTemplateSetup,
  find: findDocumensoDocumentByExternalId,
};

/** Our reference on every onboarding document, so a send whose answer was lost can be found instead of repeated. */
export const ESIGN_EXTERNAL_PREFIX = "paylink-onboarding:";
export const externalIdForRequest = (requestId: string) => `${ESIGN_EXTERNAL_PREFIX}${requestId}`;
export const requestIdFromExternalId = (x: unknown): string | null =>
  typeof x === "string" && x.startsWith(ESIGN_EXTERNAL_PREFIX) && /^[A-Za-z0-9-]{1,64}$/.test(x.slice(ESIGN_EXTERNAL_PREFIX.length))
    ? x.slice(ESIGN_EXTERNAL_PREFIX.length) : null;

/**
 * Did Documenso possibly create the document even though the call failed?
 * No HTTP answer (network error, timeout), a 5xx, or a 2xx without a document
 * id: the outcome is unknown, so the request must be reconciled before any new
 * send. A 4xx (bad template, recipient, key) means nothing was created.
 */
export function isUncertainProviderError(e: any): boolean {
  const status = Number(e?.status);
  if (!Number.isFinite(status) || status <= 0) return true;
  return status >= 500 || status === 408;
}
/** How long a request whose outcome is unknown stays blocked when Documenso has no matching document yet. */
export const ESIGN_UNCERTAIN_SETTLE_MS = 2 * 60 * 1000;

/** Onboardings created by the "Full (new relationship + docs)" flow send documents before account setup. */
export const FULL_FLOW = "full";

const firstRow = <T>(r: any): T | undefined => (Array.isArray(r) ? r[0] : r?.rows?.[0]);
const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);

export function isEsignSendingEnabled(): boolean {
  return String(process.env.CONTRACTOR_ONBOARDING_ESIGN_ENABLED || "").trim().toLowerCase() === "true";
}

let tablesReadyCache = false;
export async function esignTablesReady(): Promise<boolean> {
  if (tablesReadyCache) return true;
  const r = firstRow<{ ok: boolean }>(await db.execute(sql`
    SELECT (to_regclass('public.contractor_onboarding_esign_templates') IS NOT NULL
            AND to_regclass('paylink_migrations.applied') IS NOT NULL
            AND EXISTS (SELECT 1 FROM paylink_migrations.applied WHERE version = '0042')) AS ok`));
  tablesReadyCache = !!r?.ok;
  return tablesReadyCache;
}

export type Fail = { ok: false; status: number; code: string; message: string };
const fail = (status: number, code: string, message: string): Fail => ({ ok: false, status, code, message });
const NOT_FOUND = fail(404, "not_found", "Onboarding record not found.");

export interface EsignServerStatus { tablesReady: boolean; sendingEnabled: boolean; documensoConfigured: boolean }
export async function esignServerStatus(): Promise<EsignServerStatus> {
  return { tablesReady: await esignTablesReady(), sendingEnabled: isEsignSendingEnabled(), documensoConfigured: validateDocumensoConfig().ok };
}

// ── Template mappings (administrator) ────────────────────────────────────────
export interface TemplateMapping {
  kind: EsignKind; label: string; templateId: string | null; templateRecipientId: string | null;
  /** Agreement only (0048): the company signer's template slot. The signer is whoever created the onboarding. */
  countersignerRecipientId: string | null;
  enabled: boolean; approvedAt: string | null; updatedAt: string | null;
}
export async function listTemplateMappings(companyId: string): Promise<TemplateMapping[]> {
  const rows = (await esignTablesReady())
    ? rowsOf<any>(await db.execute(sql`SELECT * FROM contractor_onboarding_esign_templates WHERE company_id = ${companyId}`))
    : [];
  return (Object.keys(ESIGN_KINDS) as EsignKind[]).map((kind) => {
    const r = rows.find((x) => x.document_kind === kind);
    return {
      kind, label: ESIGN_KINDS[kind].label, templateId: r?.template_id ?? null, templateRecipientId: r?.template_recipient_id ?? null,
      countersignerRecipientId: r?.countersigner_recipient_id ?? null,
      enabled: !!r?.enabled, approvedAt: r?.approved_at ? new Date(r.approved_at).toISOString() : null,
      updatedAt: r?.updated_at ? new Date(r.updated_at).toISOString() : null,
    };
  });
}

export type SetMappingInput = {
  templateId: string; templateRecipientId: string | null; enabled: boolean;
  /** Agreement only; undefined = leave unchanged. */
  countersignerRecipientId?: string | null;
};
export function normalizeMappingInput(body: unknown): { ok: true; value: SetMappingInput } | { ok: false; message: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const templateId = typeof b.templateId === "string" ? b.templateId.trim() : typeof b.templateId === "number" ? String(b.templateId) : "";
  const rid = b.templateRecipientId;
  const templateRecipientId = rid == null || rid === "" ? null : typeof rid === "string" || typeof rid === "number" ? String(rid).trim() : "\u0000";
  if (!ID_RE.test(templateId)) return { ok: false, message: "Enter the Documenso template ID (letters, numbers, - or _)." };
  if (templateRecipientId !== null && !ID_RE.test(templateRecipientId)) return { ok: false, message: "The template recipient ID may contain only letters, numbers, - or _." };
  if (typeof b.enabled !== "boolean") return { ok: false, message: "Choose whether this template is enabled." };
  const value: SetMappingInput = { templateId, templateRecipientId, enabled: b.enabled };
  if ("countersignerRecipientId" in b) {
    const c = b.countersignerRecipientId;
    const v = c == null || c === "" ? null : typeof c === "string" || typeof c === "number" ? String(c).trim() : "\u0000";
    if (v !== null && !ID_RE.test(v)) return { ok: false, message: "The company signer's recipient ID may contain only letters, numbers, - or _." };
    if (v !== null && v === templateRecipientId) return { ok: false, message: "The company signer and the contractor must be different template recipients." };
    value.countersignerRecipientId = v;
  }
  return { ok: true, value };
}

/** Upsert one mapping. Enabling it records the acting administrator's approval. */
export async function setTemplateMapping(args: { companyId: string; actorUserId: string; kind: EsignKind; input: SetMappingInput; client?: DocumensoTemplateClient }): Promise<{ ok: true; mapping: TemplateMapping } | Fail> {
  if (!(await esignTablesReady())) return fail(503, "esign_not_configured", "E-signature templates are not available yet: database migration 0042 has not been applied.");
  const { companyId, actorUserId, kind, input } = args;
  if (input.enabled) {
    // Enabling = approving automated delivery: the template must exist in Documenso with these slots.
    const problem = await checkMappingInDocumenso(companyId, kind, input, args.client ?? realClient);
    if (problem) return problem;
  }
  try {
  await db.transaction(async (tx) => {
    const before = firstRow<any>(await tx.execute(sql`
      SELECT template_id, template_recipient_id, enabled FROM contractor_onboarding_esign_templates
       WHERE company_id = ${companyId} AND document_kind = ${kind} FOR UPDATE`));
    const changedTemplate = !before || before.template_id !== input.templateId || (before.template_recipient_id ?? null) !== input.templateRecipientId;
    await tx.execute(sql`
      INSERT INTO contractor_onboarding_esign_templates
             (company_id, document_kind, template_id, template_recipient_id, enabled, approved_by_user_id, approved_at, updated_by_user_id)
      VALUES (${companyId}, ${kind}, ${input.templateId}, ${input.templateRecipientId}, ${input.enabled},
              ${input.enabled ? actorUserId : null}, ${input.enabled ? sql`NOW()` : null}, ${actorUserId})
      ON CONFLICT (company_id, document_kind) DO UPDATE SET
             template_id = EXCLUDED.template_id, template_recipient_id = EXCLUDED.template_recipient_id,
             enabled = EXCLUDED.enabled,
             approved_by_user_id = CASE WHEN EXCLUDED.enabled AND (${changedTemplate} OR NOT contractor_onboarding_esign_templates.enabled)
                                        THEN EXCLUDED.approved_by_user_id
                                        WHEN EXCLUDED.enabled THEN contractor_onboarding_esign_templates.approved_by_user_id ELSE NULL END,
             approved_at = CASE WHEN EXCLUDED.enabled AND (${changedTemplate} OR NOT contractor_onboarding_esign_templates.enabled)
                                THEN NOW()
                                WHEN EXCLUDED.enabled THEN contractor_onboarding_esign_templates.approved_at ELSE NULL END,
             updated_by_user_id = EXCLUDED.updated_by_user_id, updated_at = NOW()`);
    if (kind === "contractor_agreement" && input.countersignerRecipientId !== undefined) {
      if (!(await captureTablesReady())) throw new MappingError(503, "esign_not_configured", "The company signer can be set once database migration 0048 has been applied.");
      await tx.execute(sql`
        UPDATE contractor_onboarding_esign_templates SET countersigner_recipient_id = ${input.countersignerRecipientId}
         WHERE company_id = ${companyId} AND document_kind = 'contractor_agreement'`);
    }
    await tx.execute(sql`
      INSERT INTO authorization_audit_log (actor_user_id, target_resource, change_type, before_value, after_value, company_id)
      VALUES (${actorUserId}, 'contractor_onboarding_esign_templates', 'contractor_onboarding_esign_template_set',
              ${before ? JSON.stringify({ kind, templateId: before.template_id, templateRecipientId: before.template_recipient_id, enabled: before.enabled }) : null},
              ${JSON.stringify({ kind, ...input })}, ${companyId})`);
  });
  } catch (e) {
    if (e instanceof MappingError) return fail(e.status, e.code, e.message);
    throw e;
  }
  const mapping = (await listTemplateMappings(companyId)).find((m) => m.kind === kind)!;
  return { ok: true, mapping };
}

async function checkMappingInDocumenso(companyId: string, kind: EsignKind, input: SetMappingInput, client: DocumensoTemplateClient): Promise<Fail | null> {
  const label = ESIGN_KINDS[kind].label.toLowerCase();
  if (!validateDocumensoConfig().ok || !client.templateSetup) {
    return fail(409, "documenso_not_configured", "Documenso is not configured on this server, so the template cannot be checked. Save it turned off until Documenso is set up.");
  }
  if (!input.templateRecipientId) return fail(400, "recipient_not_configured", `Enter the contractor's recipient ID from the ${label} template before turning it on.`);
  let companySlot: string | null = input.countersignerRecipientId ?? null;
  if (kind === "contractor_agreement" && input.countersignerRecipientId === undefined && (await captureTablesReady())) {
    const cur = firstRow<any>(await db.execute(sql`
      SELECT countersigner_recipient_id FROM contractor_onboarding_esign_templates WHERE company_id = ${companyId} AND document_kind = 'contractor_agreement'`));
    companySlot = cur?.countersigner_recipient_id ?? null;
  }
  let setup: DocumensoTemplateSetup;
  try { setup = await client.templateSetup(input.templateId); }
  catch (e: any) {
    const status = Number(e?.status);
    console.warn(`[contractor-onboarding] Documenso template check failed (kind=${kind}, status=${e?.status ?? "n/a"})`);
    return status === 404 || status === 400
      ? fail(409, "template_unavailable", `Documenso has no template with that ID (or this server's API key cannot see it), so the ${label} was not turned on.`)
      : fail(502, "documenso_unreachable", "Could not reach Documenso to check the template. Try again shortly.");
  }
  const problem = templateSetupProblem(kind, setup, input.templateRecipientId, kind === "contractor_agreement" ? companySlot : null, { requireCompanySigner: false });
  return problem ? fail(409, problem.code!, problem.message!) : null;
}

class MappingError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }

// ── Countersigner + readiness ────────────────────────────────────────────────
/**
 * The company representative who signs the agreement first: an active user of
 * the company (home admin/manager role, or an admin/manager grant for it) with
 * an email address. Same rule for the readiness check and the send.
 */
export async function findCountersigner(q: { execute: (x: any) => Promise<any> }, userId: string | null, companyId: string): Promise<{ userId: string; name: string; email: string } | null> {
  if (!userId) return null;
  const rep = firstRow<any>(await q.execute(sql`
    SELECT u.id, u.email, u.first_name, u.last_name, u.username FROM users u
     WHERE u.id = ${userId} AND COALESCE(u.is_active, true) AND u.email IS NOT NULL
       AND ((u.company_id = ${companyId} AND u.role IN (${roleList(COUNTERSIGN_HOME_ROLES)}))
            OR EXISTS (SELECT 1 FROM company_user_access a WHERE a.user_id = u.id AND a.company_id = ${companyId}
                         AND a.is_active AND a.role IN (${roleList(COUNTERSIGN_GRANT_ROLES)})))`));
  if (!rep) return null;
  return { userId: rep.id, email: rep.email, name: [rep.first_name, rep.last_name].filter(Boolean).join(" ") || rep.username || rep.email };
}

export type DocReadiness = { ready: boolean; code: string | null; message: string | null };
export type DeliveryReadiness = { ready: boolean; documents: Record<EsignKind, DocReadiness> };
const READY: DocReadiness = { ready: true, code: null, message: null };
const notReady = (code: string, message: string): DocReadiness => ({ ready: false, code, message });

/** Check a template's live setup in Documenso against the mapping. null = fine. */
export function templateSetupProblem(kind: EsignKind, setup: DocumensoTemplateSetup, contractorSlot: string | null, companySlot: string | null,
  opts: { requireCompanySigner?: boolean } = { requireCompanySigner: true }): DocReadiness | null {
  const label = ESIGN_KINDS[kind].label;
  const slot = (id: string | null) => (id ? setup.recipients.find((r) => r.id === String(id)) : undefined);
  const contractor = slot(contractorSlot);
  if (!contractorSlot || !contractor) return notReady("recipient_not_in_template", `The contractor's recipient ID for the ${label.toLowerCase()} does not exist in the Documenso template.`);
  if (contractor.role && contractor.role !== "SIGNER") return notReady("recipient_not_signer", `The contractor's recipient in the ${label.toLowerCase()} template must be a signer.`);
  if (kind === "contractor_agreement" && (companySlot || opts.requireCompanySigner)) {
    const company = slot(companySlot);
    if (!companySlot || !company) return notReady("countersigner_not_in_template", "The company signer's recipient ID does not exist in the agreement template.");
    if (company.role && company.role !== "SIGNER") return notReady("recipient_not_signer", "The company signer in the agreement template must be a signer.");
    if (setup.signingOrder !== "SEQUENTIAL") return notReady("signing_order_not_sequential", "Turn on sequential signing in the agreement template so the company representative signs before the contractor.");
    if (company.signingOrder == null || contractor.signingOrder == null || !(company.signingOrder < contractor.signingOrder)) {
      return notReady("signing_order_wrong", "In the agreement template, the company signer must come before the contractor in the signing order.");
    }
  }
  return null;
}

/**
 * Can both onboarding documents be sent for this company right now?
 * Checked before a full onboarding creates anything, and shown to
 * administrators. `representativeUserId` is who would countersign the
 * agreement (the person creating the onboarding). With `live`, each template is
 * also checked in Documenso (exists, recipient slots, sequential order).
 */
export async function checkDeliveryReadiness(args: {
  companyId: string; representativeUserId: string | null; live?: boolean; client?: DocumensoTemplateClient;
}): Promise<DeliveryReadiness> {
  const client = args.client ?? realClient;
  const all = (d: DocReadiness): DeliveryReadiness => ({ ready: false, documents: { w9: d, contractor_agreement: d } });
  if (!(await esignTablesReady())) return all(notReady("esign_not_configured", "Electronic signing is not available yet: database migration 0042 has not been applied."));
  if (!isEsignSendingEnabled()) return all(notReady("esign_disabled", "Electronic signing for onboarding is turned off on this server. A platform administrator must enable it after the Documenso templates are approved."));
  if (!validateDocumensoConfig().ok) return all(notReady("esign_not_configured", "Documenso is not configured on this server (URL or API key missing)."));
  const has0048 = await captureTablesReady();
  const rows = rowsOf<any>(await db.execute(sql`
    SELECT document_kind, template_id, template_recipient_id, enabled, approved_at,
           ${has0048 ? sql`countersigner_recipient_id` : sql`NULL::text AS countersigner_recipient_id`}
      FROM contractor_onboarding_esign_templates WHERE company_id = ${args.companyId}`));
  const documents = {} as Record<EsignKind, DocReadiness>;
  for (const kind of Object.keys(ESIGN_KINDS) as EsignKind[]) {
    const label = ESIGN_KINDS[kind].label;
    const m = rows.find((r) => r.document_kind === kind);
    if (!m || !m.enabled || !m.approved_at) { documents[kind] = notReady("template_not_configured", `No approved Documenso template is set for the ${label.toLowerCase()}. An administrator must add and enable it in onboarding settings.`); continue; }
    if (!m.template_recipient_id) { documents[kind] = notReady("recipient_not_configured", `Set the contractor's recipient ID for the ${label.toLowerCase()} template.`); continue; }
    if (kind === "contractor_agreement") {
      if (!has0048 || !m.countersigner_recipient_id) { documents[kind] = notReady("countersigner_slot_missing", "Set the company signer's recipient ID for the agreement template, so the company representative signs first."); continue; }
      if (!(await findCountersigner(db, args.representativeUserId, args.companyId))) {
        documents[kind] = notReady("countersigner_not_configured", "The person who creates this onboarding signs the agreement first for the company, so they must be an active administrator or manager of this company with an email address. A platform administrator needs an admin grant for the company to countersign.");
        continue;
      }
    }
    if (args.live && client.templateSetup) {
      let setup: DocumensoTemplateSetup;
      try { setup = await client.templateSetup(m.template_id); }
      catch (e: any) {
        const status = Number(e?.status);
        documents[kind] = status === 404 || status === 400
          ? notReady("template_unavailable", `Documenso has no template with the ID set for the ${label.toLowerCase()} (or this server's API key cannot see it).`)
          : notReady("documenso_unreachable", "Could not reach Documenso to check the template. Try again shortly.");
        console.warn(`[contractor-onboarding] Documenso template check failed (kind=${kind}, status=${e?.status ?? "n/a"})`);
        continue;
      }
      const problem = templateSetupProblem(kind, setup, m.template_recipient_id, m.countersigner_recipient_id);
      if (problem) { documents[kind] = problem; continue; }
    }
    documents[kind] = READY;
  }
  return { ready: documents.w9.ready && documents.contractor_agreement.ready, documents };
}

// ── Sending ──────────────────────────────────────────────────────────────────
export type EsignActor = { type: "admin"; userId: string } | { type: "worker"; userId: string; workerId: string };
export type StartOutcome =
  | { ok: true; outcome: "sent" | "already_sent" | "in_progress"; requestId: string | null }
  | Fail;

async function audit(tx: any, o: { company_id: string; worker_id: string; id: string }, stepId: string, actor: EsignActor, eventType: string, after: Record<string, unknown>) {
  await tx.execute(sql`
    INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, step_id, actor_user_id, actor_type, event_type, after_json)
    VALUES (${o.company_id}, ${o.worker_id}, ${o.id}, ${stepId}, ${actor.userId}, ${actor.type}, ${eventType}, ${JSON.stringify(after)})`);
}

/** Not-sent outcomes worth keeping on the record (the onboarding page shows the latest). */
const RECORDED_NOT_SENT = new Set([
  "esign_not_configured", "esign_disabled", "step_blocked", "no_email", "template_not_configured",
  "countersigner_not_configured", "countersigner_is_contractor",
]);

export async function startOnboardingSignature(args: {
  companyId: string; onboardingId: string; kind: EsignKind; actor: EsignActor; client?: DocumensoTemplateClient; now?: () => number;
}): Promise<StartOutcome> {
  const r = await sendOnboardingSignature(args);
  if (!r.ok && RECORDED_NOT_SENT.has(r.code)) {
    // Keep the outcome on the record (code only), so it is not just a toast.
    await recordNotSent(args, r.code).catch(() => console.warn(`[contractor-onboarding] could not record not-sent outcome (kind=${args.kind})`));
  }
  return r;
}

async function recordNotSent(args: { companyId: string; onboardingId: string; kind: EsignKind; actor: EsignActor }, code: string) {
  const o = firstRow<any>(await db.execute(sql`
    SELECT o.id, o.company_id, o.worker_id, s.id AS step_id FROM worker_onboarding o
      JOIN onboarding_steps s ON s.onboarding_id = o.id AND s.company_id = o.company_id AND s.step_key = ${ESIGN_KINDS[args.kind].stepKey}
     WHERE o.id = ${args.onboardingId} AND o.company_id = ${args.companyId} AND o.package_key = ${CONTRACTOR_ONBOARDING_PACKAGE}`));
  if (!o || (args.actor.type === "worker" && o.worker_id !== args.actor.workerId)) return;
  await audit(db, o, o.step_id, args.actor, "esign_not_sent", { kind: args.kind, code });
}

async function sendOnboardingSignature(args: {
  companyId: string; onboardingId: string; kind: EsignKind; actor: EsignActor; client?: DocumensoTemplateClient; now?: () => number;
}): Promise<StartOutcome> {
  const client = args.client ?? realClient;
  const now = args.now ?? Date.now;
  const k = ESIGN_KINDS[args.kind];
  if (!(await esignTablesReady())) return fail(503, "esign_not_configured", "Electronic signing is not available yet: database migration 0042 has not been applied.");
  if (!isEsignSendingEnabled()) return fail(503, "esign_disabled", "Electronic signing for onboarding is turned off on this server. A platform administrator must enable it after the Documenso templates are approved.");
  if (!validateDocumensoConfig().ok) return fail(503, "esign_not_configured", "Documenso is not configured on this server (URL or API key missing).");

  // An earlier send whose outcome is unknown is settled with Documenso first, never sent again blindly.
  const pending = firstRow<any>(await db.execute(sql`
    SELECT r.id FROM documenso_signature_requests r
      JOIN onboarding_steps s ON s.id = r.related_record_id AND s.company_id = r.company_id
     WHERE s.onboarding_id = ${args.onboardingId} AND r.company_id = ${args.companyId} AND s.step_key = ${k.stepKey}
       AND r.document_type = ${k.documentType}
       AND (r.status = 'uncertain' OR (r.status = 'creating' AND r.updated_at < ${new Date(now() - ESIGN_CREATING_STALE_MS)}))`));
  if (pending) await reconcileUncertainSend({ requestId: pending.id, client, now });

  const claim = await db.transaction(async (tx) => {
    const o = firstRow<any>(await tx.execute(sql`
      SELECT o.id, o.company_id, o.worker_id, w.email, w.first_name, w.last_name, w.phone, w.employee_number,
             c.name AS company_name, c.legal_name AS company_legal_name, c.address AS company_address,
             c.city AS company_city, c.state AS company_state, c.zip AS company_zip, c.email AS company_email,
             (SELECT a.actor_user_id FROM onboarding_audit_log a WHERE a.onboarding_id = o.id AND a.event_type = 'contractor_created'
               ORDER BY a.created_at LIMIT 1) AS created_by_user_id,
             EXISTS (SELECT 1 FROM onboarding_audit_log a WHERE a.onboarding_id = o.id AND a.event_type = 'contractor_created'
                       AND a.after_json::jsonb ->> 'flow' = ${FULL_FLOW}) AS full_flow
        FROM worker_onboarding o JOIN workers w ON w.id = o.worker_id AND w.company_id = o.company_id
        JOIN companies c ON c.id = o.company_id
       WHERE o.id = ${args.onboardingId} AND o.company_id = ${args.companyId} AND o.package_key = ${CONTRACTOR_ONBOARDING_PACKAGE}`));
    if (!o || (args.actor.type === "worker" && o.worker_id !== args.actor.workerId)) return { done: NOT_FOUND };
    // Lock the step first; read everything else in later statements (fresh snapshot, lock held).
    const step = firstRow<any>(await tx.execute(sql`
      SELECT id, status FROM onboarding_steps WHERE onboarding_id = ${o.id} AND company_id = ${o.company_id} AND step_key = ${k.stepKey} FOR UPDATE`));
    if (!step) return { done: NOT_FOUND };
    if (step.status === "completed") return { done: fail(409, "already_completed", `${k.label} is already complete.`) };
    const setup = firstRow<any>(await tx.execute(sql`
      SELECT status FROM onboarding_steps WHERE onboarding_id = ${o.id} AND step_key = 'account_setup'`));
    if (setup?.status !== "completed" && !o.full_flow) return { done: fail(409, "step_blocked", "The contractor must set up their account before signing documents.") };
    if (!o.email) return { done: fail(409, "no_email", "Add an email address for this contractor first.") };
    const tpl = firstRow<any>(await tx.execute(sql`
      SELECT id, template_id, template_recipient_id FROM contractor_onboarding_esign_templates
       WHERE company_id = ${o.company_id} AND document_kind = ${args.kind} AND enabled AND approved_at IS NOT NULL`));
    if (!tpl) return { done: fail(409, "template_not_configured", `No approved Documenso template is set for the ${k.label.toLowerCase()}. An administrator must add and enable it in onboarding settings.`) };
    // Agreement countersigning (0048): the company representative signs first.
    let countersigner: { userId: string; name: string; email: string } | null = null;
    if (args.kind === "contractor_agreement" && (await captureTablesReady())) {
      const cs = firstRow<any>(await tx.execute(sql`
        SELECT countersigner_recipient_id FROM contractor_onboarding_esign_templates WHERE id = ${tpl.id}`));
      if (cs?.countersigner_recipient_id) {
        // The company representative is whoever created the onboarding (owner decision); an admin re-send falls back to that admin.
        const repId: string | null = o.created_by_user_id || (args.actor.type === "admin" ? args.actor.userId : null);
        const rep = await findCountersigner(tx, repId, o.company_id);
        if (!rep) return { done: fail(409, "countersigner_not_configured", "The person who created this onboarding signs the agreement first for the company, so they must be an active administrator or manager of this company with an email address. A platform administrator needs an admin grant for the company to countersign.") };
        if (String(rep.email).toLowerCase() === String(o.email || "").toLowerCase()) {
          return { done: fail(409, "countersigner_is_contractor", "The company representative and the contractor cannot be the same person.") };
        }
        countersigner = rep;
        tpl.countersigner_recipient_id = cs.countersigner_recipient_id;
      }
    }
    const active = firstRow<any>(await tx.execute(sql`
      SELECT id, status, updated_at FROM documenso_signature_requests
       WHERE related_record_id = ${step.id} AND document_type = ${k.documentType}
         AND status NOT IN ('error','voided','declined','expired')`));
    if (active) {
      if (active.status === "uncertain") return { done: fail(409, "provider_uncertain", UNCERTAIN_MESSAGE(k.label)) };
      if (active.status !== "creating") return { done: { ok: true as const, outcome: "already_sent" as const, requestId: active.id as string } };
      if (now() - new Date(active.updated_at).getTime() < ESIGN_CREATING_STALE_MS) return { done: { ok: true as const, outcome: "in_progress" as const, requestId: active.id as string } };
      // A send that never finished may still have reached Documenso: settle it first (next attempt reconciles).
      await tx.execute(sql`UPDATE documenso_signature_requests SET status = 'uncertain', updated_at = NOW() WHERE id = ${active.id} AND status = 'creating'`);
      return { done: fail(409, "provider_uncertain", UNCERTAIN_MESSAGE(k.label)) };
    }
    const req = firstRow<{ id: string }>(await tx.execute(sql`
      INSERT INTO documenso_signature_requests (document_type, related_record_id, company_id, status, created_by_user_id)
      VALUES (${k.documentType}, ${step.id}, ${o.company_id}, 'creating', ${args.actor.userId})
      RETURNING id`))!;
    // The document row exists from the start, so a lost answer can still be matched up later.
    const roles = countersigner ? ["company", "contractor"] : ["contractor"];
    await tx.execute(sql`
      INSERT INTO worker_onboarding_documents (company_id, worker_id, onboarding_id, step_id, document_type, document_status, template_id, metadata_json)
      VALUES (${o.company_id}, ${o.worker_id}, ${o.id}, ${step.id}, ${args.kind}, 'pending', ${tpl.id},
              ${JSON.stringify({ signatureRequestId: req.id, templateId: tpl.template_id, ...(countersigner ? { countersignerUserId: countersigner.userId } : {}), progress: { roles, signed: [] } })})`);
    return { o, stepId: step.id as string, tpl, requestId: req.id, countersigner };
  });
  if ("done" in claim) return claim.done as StartOutcome;
  const { o, stepId, tpl, requestId, countersigner } = claim;

  let result: TemplateDocumentResult;
  let prefilledCount = 0, prefillSkipped = false;
  try {
    // Prefill `paylink.*` labelled template fields (company + contact values only; never a TIN).
    let prefillFields: TemplateDocumentRequest["prefillFields"] = [];
    if (client.templateFields) {
      const values = prefillValues(
        { name: o.company_name, legalName: o.company_legal_name, address: o.company_address, city: o.company_city, state: o.company_state, zip: o.company_zip, email: o.company_email },
        { firstName: o.first_name, lastName: o.last_name, email: o.email, phone: o.phone, employeeNumber: o.employee_number },
        { repName: countersigner?.name ?? null, repEmail: countersigner?.email ?? null, now: new Date(now()) },
      );
      // The requester box is optional on the IRS form, so a failed lookup sends without prefill (audited) rather than not at all.
      try {
        prefillFields = buildPrefillFields(await client.templateFields(tpl.template_id), values);
      } catch (e: any) {
        prefillSkipped = true;
        console.warn(`[contractor-onboarding] Documenso template field lookup failed (kind=${args.kind}, status=${e?.status ?? "n/a"})`);
      }
      prefilledCount = prefillFields.length;
    }
    const contractor = { templateRecipientId: tpl.template_recipient_id, name: `${o.first_name} ${o.last_name}`.trim(), email: o.email };
    result = await client.create({
      templateId: tpl.template_id,
      externalId: externalIdForRequest(requestId),
      recipients: countersigner
        ? [
            { templateRecipientId: tpl.countersigner_recipient_id, name: countersigner.name, email: countersigner.email, signingOrder: 1 },
            { ...contractor, signingOrder: 2 },
          ]
        : [contractor],
      distribute: true,
      ...(prefillFields.length ? { prefillFields } : {}),
    });
  } catch (e: any) {
    // Status code only — the error body may echo the signer's details.
    console.warn(`[contractor-onboarding] Documenso template send failed (kind=${args.kind}, status=${e?.status ?? "n/a"})`);
    const httpStatus = Number.isFinite(Number(e?.status)) && Number(e?.status) > 0 ? Number(e.status) : null;
    if (isUncertainProviderError(e)) {
      // Documenso may have created it: keep the request live (blocks a second send) until reconciled.
      await db.transaction(async (tx) => {
        await tx.execute(sql`UPDATE documenso_signature_requests SET status = 'uncertain', updated_at = NOW() WHERE id = ${requestId}`);
        await audit(tx, o, stepId, args.actor, "esign_send_uncertain", { kind: args.kind, requestId, httpStatus });
      });
      return fail(502, "provider_uncertain", UNCERTAIN_MESSAGE(ESIGN_KINDS[args.kind].label));
    }
    await db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE documenso_signature_requests SET status = 'error', updated_at = NOW() WHERE id = ${requestId}`);
      await tx.execute(sql`UPDATE worker_onboarding_documents SET document_status = 'failed', updated_at = NOW()
                            WHERE step_id = ${stepId} AND metadata_json::jsonb ->> 'signatureRequestId' = ${requestId}`);
      await audit(tx, o, stepId, args.actor, "esign_send_failed", { kind: args.kind, requestId, httpStatus, code: "provider_rejected" });
    });
    return fail(502, "provider_rejected", `Documenso refused the request${httpStatus ? ` (HTTP ${httpStatus})` : ""}, so nothing was sent. Check the template ID, recipient IDs and API key, then send it again.`);
  }

  await markDistributed({ o, stepId, requestId, kind: args.kind, documentId: result.documentId, actor: args.actor,
    audit: { event: "esign_sent", extra: { countersigned: !!countersigner, prefilledFields: prefilledCount, ...(prefillSkipped ? { prefillSkipped: true } : {}) } } });
  return { ok: true, outcome: "sent", requestId };
}

const UNCERTAIN_MESSAGE = (label: string) =>
  `Documenso did not confirm whether the ${label.toLowerCase()} was created. PayLink checks with Documenso before sending it again, so no duplicate is created. Try again in a few minutes.`;

/** Request → sent, document row → sent, step → in progress, audit. Only from 'creating' or 'uncertain'. */
async function markDistributed(a: {
  o: { company_id: string; worker_id: string; id: string }; stepId: string; requestId: string; kind: EsignKind; documentId: string;
  actor: EsignActor | null; audit: { event: string; extra: Record<string, unknown> };
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const upd = firstRow<any>(await tx.execute(sql`
      UPDATE documenso_signature_requests SET status = 'sent_for_signature', documenso_document_id = ${a.documentId},
             sent_at = NOW(), updated_at = NOW() WHERE id = ${a.requestId} AND status IN ('creating','uncertain') RETURNING id`));
    if (!upd) return false;
    await tx.execute(sql`
      UPDATE worker_onboarding_documents SET document_status = 'sent', updated_at = NOW()
       WHERE step_id = ${a.stepId} AND metadata_json::jsonb ->> 'signatureRequestId' = ${a.requestId}`);
    await tx.execute(sql`UPDATE onboarding_steps SET status = 'in_progress', updated_at = NOW() WHERE id = ${a.stepId} AND status <> 'completed'`);
    await audit(tx, a.o, a.stepId, a.actor ?? SYSTEM_ESIGN_ACTOR, a.audit.event, { kind: a.kind, requestId: a.requestId, ...a.audit.extra });
    return true;
  });
}
const SYSTEM_ESIGN_ACTOR = { type: "system", userId: null } as unknown as EsignActor;

export type ReconcileOutcome = "found" | "not_created" | "still_unknown" | "not_applicable";
/**
 * Settle a send whose outcome is unknown (Documenso timed out, answered 5xx,
 * or the process stopped mid-call) by asking Documenso for a document with
 * our externalId. Found → it becomes the live document (no second send). Not
 * found after the settle window → marked failed, so a new send is allowed.
 * Documenso unreachable → left as is. Concurrency-safe: every write is
 * conditional on the status read.
 */
export async function reconcileUncertainSend(args: { requestId: string; client?: DocumensoTemplateClient; now?: () => number }): Promise<ReconcileOutcome> {
  const client = args.client ?? realClient;
  const now = args.now ?? Date.now;
  const r = firstRow<any>(await db.execute(sql`
    SELECT r.id, r.status, r.document_type, r.created_at, r.updated_at, s.id AS step_id, s.onboarding_id, s.company_id, s.worker_id,
           (SELECT d.metadata_json FROM worker_onboarding_documents d WHERE d.step_id = s.id AND d.company_id = s.company_id
              AND d.metadata_json::jsonb ->> 'signatureRequestId' = r.id LIMIT 1) AS meta
      FROM documenso_signature_requests r
      JOIN onboarding_steps s ON s.id = r.related_record_id AND s.company_id = r.company_id
     WHERE r.id = ${args.requestId} AND r.document_type IN ('contractor_onboarding_agreement','contractor_onboarding_w9')`));
  if (!r) return "not_applicable";
  const stale = now() - new Date(r.updated_at).getTime() >= ESIGN_CREATING_STALE_MS;
  if (!(r.status === "uncertain" || (r.status === "creating" && stale))) return "not_applicable";
  const kind = (Object.keys(ESIGN_KINDS) as EsignKind[]).find((x) => ESIGN_KINDS[x].documentType === r.document_type)!;
  let templateId: string | null = null;
  try { templateId = r.meta ? String(JSON.parse(r.meta).templateId ?? "") || null : null; } catch { templateId = null; }
  const o = { company_id: r.company_id, worker_id: r.worker_id, id: r.onboarding_id };
  let found: { documentId: string } | null = null;
  if (templateId && client.find) {
    try { found = await client.find({ templateId, externalId: externalIdForRequest(r.id), since: new Date(r.created_at) }); }
    catch (e: any) {
      console.warn(`[contractor-onboarding] Documenso reconcile lookup failed (kind=${kind}, status=${e?.status ?? "n/a"})`);
      return "still_unknown";
    }
  } else if (!templateId) {
    // A request from before document rows were written up front: nothing to match against.
    found = null;
  } else {
    return "still_unknown";
  }
  if (found) {
    const ok = await markDistributed({ o, stepId: r.step_id, requestId: r.id, kind, documentId: found.documentId, actor: null,
      audit: { event: "esign_reconciled", extra: { result: "found" } } });
    return ok ? "found" : "not_applicable";
  }
  // Give Documenso time to settle before concluding nothing was created.
  if (now() - new Date(r.updated_at).getTime() < ESIGN_UNCERTAIN_SETTLE_MS) return "still_unknown";
  const closed = await db.transaction(async (tx) => {
    const upd = firstRow<any>(await tx.execute(sql`
      UPDATE documenso_signature_requests SET status = 'error', updated_at = NOW()
       WHERE id = ${r.id} AND status = ${r.status} RETURNING id`));
    if (!upd) return false;
    await tx.execute(sql`UPDATE worker_onboarding_documents SET document_status = 'failed', updated_at = NOW()
                          WHERE step_id = ${r.step_id} AND metadata_json::jsonb ->> 'signatureRequestId' = ${r.id}`);
    await audit(tx, o, r.step_id, SYSTEM_ESIGN_ACTOR, "esign_reconciled", { kind, requestId: r.id, result: "not_created", code: "provider_not_created" });
    return true;
  });
  return closed ? "not_created" : "not_applicable";
}

/**
 * The signer's live signing link, fetched from Documenso on demand (never
 * stored). Only for the contractor themself; matched on their own email.
 */
export async function getOwnSigningLink(args: {
  companyId: string; workerId: string; kind: EsignKind; client?: DocumensoTemplateClient;
}): Promise<{ ok: true; signingUrl: string } | Fail> {
  const client = args.client ?? realClient;
  const k = ESIGN_KINDS[args.kind];
  if (!(await esignTablesReady()) || !isEsignSendingEnabled()) return fail(503, "esign_disabled", "Electronic signing is not available right now.");
  const r = firstRow<any>(await db.execute(sql`
    SELECT r.documenso_document_id, w.email
      FROM documenso_signature_requests r
      JOIN onboarding_steps s ON s.id = r.related_record_id AND s.company_id = r.company_id
      JOIN worker_onboarding o ON o.id = s.onboarding_id AND o.package_key = ${CONTRACTOR_ONBOARDING_PACKAGE}
      JOIN workers w ON w.id = o.worker_id AND w.company_id = o.company_id
     WHERE r.company_id = ${args.companyId} AND o.worker_id = ${args.workerId} AND r.document_type = ${k.documentType}
       AND r.status = 'sent_for_signature' AND r.documenso_document_id IS NOT NULL
     ORDER BY r.created_at DESC LIMIT 1`));
  if (!r) return fail(404, "not_found", "There is no document waiting for your signature.");
  try {
    const doc = await client.get(r.documenso_document_id);
    const mine = doc.recipients.find((x) => x.email && String(x.email).toLowerCase() === String(r.email || "").toLowerCase());
    if (!mine?.signingUrl) return fail(404, "not_found", "There is no document waiting for your signature.");
    return { ok: true, signingUrl: mine.signingUrl };
  } catch (e: any) {
    console.warn(`[contractor-onboarding] Documenso lookup failed (kind=${args.kind}, status=${e?.status ?? "n/a"})`);
    return fail(502, "lookup_failed", "Could not reach the signing service. Please try again shortly.");
  }
}

/**
 * Delivery status of each onboarding document, for the administrator's page:
 * derived from stored records only (request, document row, step, audit codes).
 * No Documenso ids, URLs, names or emails.
 */
export type DeliveryState =
  | "not_sent" | "pending_creation" | "distributed" | "awaiting_company_signature" | "awaiting_contractor_signature"
  | "verifying" | "completed" | "failed";
export interface DeliveryStatus {
  state: DeliveryState; code: string | null; message: string | null;
  sentAt: string | null; updatedAt: string | null;
  /** A send (or re-send after a failure) is allowed now. */
  canSend: boolean;
  /** Documenso can be asked for the latest signing status now. */
  canCheck: boolean;
}
const FAILURE_TEXT: Record<string, string> = {
  esign_disabled: "Electronic signing is turned off on this server.",
  esign_not_configured: "Documenso is not configured on this server.",
  template_not_configured: "No approved Documenso template is set for this document.",
  countersigner_not_configured: "The person who created this onboarding cannot sign for this company. They need an admin or manager role (or an admin grant) for it.",
  countersigner_is_contractor: "The company representative and the contractor are the same person.",
  no_email: "The contractor has no email address.",
  step_blocked: "The contractor must set up their account first.",
  provider_rejected: "Documenso refused the request, so nothing was sent. Check the template mapping and send it again.",
  provider_not_created: "Documenso did not create the document. Send it again.",
  declined: "The signer declined. Send it again.",
};
const failureText = (code: string) =>
  FAILURE_TEXT[code] ?? (code.endsWith("_mismatch") || code === "step_not_found"
    ? "The signed document did not match what was sent, so it was not accepted. Send it again."
    : "The document was not sent. Send it again.");

export function deriveDeliveryStatus(row: {
  step_status: string; setup_done: boolean; full_flow: boolean;
  req_status: string | null; sent_at: Date | string | null; req_updated_at: Date | string | null; req_created_at: Date | string | null; meta: string | null;
  last_event: string | null; last_event_json: string | null; last_event_at: Date | string | null;
}): DeliveryStatus {
  const iso = (d: any) => (d ? new Date(d).toISOString() : null);
  const base = { sentAt: iso(row.sent_at), updatedAt: iso(row.req_updated_at), canSend: false, canCheck: false };
  const sendable = row.setup_done || row.full_flow;
  if (row.step_status === "completed") return { ...base, state: "completed", code: null, message: null };
  const live = row.req_status && !["error", "voided", "declined", "expired"].includes(row.req_status) ? row.req_status : null;
  if (live === "creating") return { ...base, state: "pending_creation", code: null, message: "Being created in Documenso." };
  if (live === "uncertain") return { ...base, state: "pending_creation", code: "provider_uncertain", message: "Documenso did not confirm this send. PayLink checks with Documenso before any new send, so no duplicate is created." };
  if (live === "completed") return { ...base, state: "completed", code: null, message: null };
  if (live === "completing") return { ...base, state: "verifying", code: null, message: "Signed. The signed copy is being verified and stored." };
  if (live === "sent_for_signature") {
    let roles: string[] | null = null, signed: string[] = [];
    try {
      const p = row.meta ? JSON.parse(row.meta)?.progress : null;
      if (p && Array.isArray(p.roles)) { roles = p.roles.map(String); signed = Array.isArray(p.signed) ? p.signed.map(String) : []; }
    } catch { roles = null; }
    const st: DeliveryStatus = { ...base, state: "distributed", code: null, message: "Sent through Documenso.", canCheck: true };
    if (!roles) return st;
    if (roles.includes("company") && !signed.includes("company")) return { ...st, state: "awaiting_company_signature", message: "Waiting for the company representative to sign first." };
    if (roles.includes("contractor") && !signed.includes("contractor")) return { ...st, state: "awaiting_contractor_signature", message: "Waiting for the contractor to sign." };
    return { ...st, state: "verifying", message: "Signed. Waiting for Documenso to complete the document." };
  }
  // Nothing live: the latest recorded failure (newer than the last request), if any.
  const lastEventAt = row.last_event_at ? new Date(row.last_event_at).getTime() : 0;
  const lastReqAt = row.req_created_at ? new Date(row.req_created_at).getTime() : 0;
  if (row.last_event && lastEventAt >= lastReqAt) {
    let j: any = {};
    try { j = row.last_event_json ? JSON.parse(row.last_event_json) : {}; } catch { j = {}; }
    const code = row.last_event === "esign_declined" ? "declined"
      : row.last_event === "esign_verification_failed" ? String(j.reason || "verification_failed")
      : String(j.code || "provider_rejected");
    return { ...base, state: "failed", code, message: failureText(code), canSend: sendable };
  }
  if (row.req_status === "error" || row.req_status === "declined" || row.req_status === "expired") {
    const code = row.req_status === "declined" ? "declined" : "provider_rejected";
    return { ...base, state: "failed", code, message: failureText(code), canSend: sendable };
  }
  return { ...base, state: "not_sent", code: null, message: sendable ? null : "Sent after the contractor sets up their account.", canSend: sendable };
}

export async function listDeliveryStatus(companyId: string): Promise<Record<string, Record<EsignKind, DeliveryStatus>>> {
  if (!(await esignTablesReady())) return {};
  const rows = rowsOf<any>(await db.execute(sql`
    SELECT o.id AS onboarding_id, s.step_key, s.status AS step_status,
           EXISTS (SELECT 1 FROM onboarding_steps x WHERE x.onboarding_id = o.id AND x.company_id = o.company_id
                     AND x.step_key = 'account_setup' AND x.status = 'completed') AS setup_done,
           EXISTS (SELECT 1 FROM onboarding_audit_log a WHERE a.onboarding_id = o.id AND a.event_type = 'contractor_created'
                     AND a.after_json::jsonb ->> 'flow' = ${FULL_FLOW}) AS full_flow,
           r.status AS req_status, r.sent_at, r.updated_at AS req_updated_at, r.created_at AS req_created_at,
           (SELECT d.metadata_json FROM worker_onboarding_documents d WHERE d.step_id = s.id AND d.company_id = s.company_id
              AND d.metadata_json::jsonb ->> 'signatureRequestId' = r.id LIMIT 1) AS meta,
           ev.event_type AS last_event, ev.after_json AS last_event_json, ev.created_at AS last_event_at
      FROM worker_onboarding o
      JOIN onboarding_steps s ON s.onboarding_id = o.id AND s.company_id = o.company_id AND s.step_key IN ('w9','contractor_agreement')
      LEFT JOIN LATERAL (
        SELECT r.id, r.status, r.sent_at, r.updated_at, r.created_at FROM documenso_signature_requests r
         WHERE r.related_record_id = s.id AND r.company_id = s.company_id
           AND r.document_type IN ('contractor_onboarding_agreement','contractor_onboarding_w9')
         ORDER BY r.created_at DESC LIMIT 1) r ON true
      LEFT JOIN LATERAL (
        SELECT a.event_type, a.after_json, a.created_at FROM onboarding_audit_log a
         WHERE a.onboarding_id = o.id AND a.step_id = s.id
           AND (a.event_type IN ('esign_not_sent','esign_send_failed','esign_verification_failed','esign_declined')
                OR (a.event_type = 'esign_reconciled' AND a.after_json::jsonb ->> 'result' = 'not_created'))
         ORDER BY a.created_at DESC LIMIT 1) ev ON true
     WHERE o.company_id = ${companyId} AND o.package_key = ${CONTRACTOR_ONBOARDING_PACKAGE}`));
  const out: Record<string, Record<EsignKind, DeliveryStatus>> = {};
  for (const r of rows) {
    const kind = r.step_key as EsignKind;
    (out[r.onboarding_id] ??= {} as Record<EsignKind, DeliveryStatus>)[kind] = deriveDeliveryStatus(r);
  }
  return out;
}

/** The contractor's own onboarding id (same company, same worker), or null. */
export async function findOwnContractorOnboardingId(companyId: string, workerId: string): Promise<string | null> {
  const r = firstRow<{ id: string }>(await db.execute(sql`
    SELECT id FROM worker_onboarding WHERE company_id = ${companyId} AND worker_id = ${workerId} AND package_key = ${CONTRACTOR_ONBOARDING_PACKAGE}
     ORDER BY created_at DESC LIMIT 1`));
  return r?.id ?? null;
}
