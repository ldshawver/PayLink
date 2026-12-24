/**
 * Contractor eligibility — one read-only explanation of what a contractor may
 * do and why not, for the contractor themself and for their administrators.
 *
 * It separates the things the marketplace gate (gate.ts) folds together:
 *   activation      — the worker record is an active contractor
 *   account         — a login is linked to the worker in its company
 *   company         — the contractor's own company
 *   jobBoard.browse — an active contractor with a login sees the job board
 *   jobBoard.submit — proposals/bids, awards: the gate must pass
 *   invoicing.open  — the contractor invoicing pages open
 *   invoicing.create— new invoices: the gate must pass
 *   requirements    — each mandatory compliance item, met or outstanding, with
 *                     what the contractor or an administrator does next
 * The gate stays the ONLY authorization for gated actions; this module never
 * grants anything. It reads stored records only and returns no document
 * contents, tax values, ID values, emails or reviewer notes.
 *
 * Two administrator repairs live here because they exist for exactly the
 * contractors this explains:
 *   startExistingContractorOnboarding — a contractor added manually (Workers →
 *     Add, or before Contractor Onboarding existed, without a legacy exemption)
 *     has no Contractor Hub onboarding, so the gate answers
 *     onboarding_not_started forever. This creates the onboarding checklist for
 *     the EXISTING worker (never a new worker or login, number unchanged),
 *     recognising what is already on file (an active linked login → account
 *     setup; a stored emergency contact → that step).
 *   verifyExistingSignedDocument — an already-signed agreement or W-9 uploaded
 *     to the worker's Documents can be attached to its step: the file is copied
 *     into encrypted private storage and the step records the evidence and the
 *     verifying administrator (evidence.ts). Nothing is marked signed without a
 *     stored file; the W-9 still needs the normal approval review.
 */
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { describeLifecycle, mergedInto, openOnboarding, type WorkerLifecycle } from "./worker-lifecycle";
import { correctContractorLoginRole } from "./login-role";
import { db } from "../db";
import { CONTRACTOR_ONBOARDING_PACKAGE, CONTRACTOR_ONBOARDING_STEPS } from "./create";
import { evaluateContractorGate, GATE_GUIDANCE, type GateCode } from "./gate";
import { EXISTING_DOC_EVENT, STEP_DOC_KIND, type EvidenceStep, hasVerifiedExistingDocument, loadVerifiedCopyRecords } from "./evidence";
import { esignServerStatus, listDeliveryStatus, type DeliveryStatus } from "./esign";
import { storePrivateDocument, type Actor } from "../private-documents/service";

type Exec = { execute: (q: any) => Promise<any> };
const firstRow = <T>(r: any): T | undefined => (Array.isArray(r) ? r[0] : r?.rows?.[0]);
const rowsOf = <T>(r: any): T[] => (Array.isArray(r) ? r : r?.rows ?? []);
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export type RequirementCode = "account" | "contractor_agreement" | "w9" | "government_id" | "emergency_contact" | "admin_review";
export type RequirementState = "met" | "outstanding" | "submitted" | "changes_requested";
export interface Requirement {
  code: RequirementCode; label: string; state: RequirementState;
  /** Plain words: what is missing. Never a value. */
  detail: string | null;
  /** Who acts next. */
  owner: "contractor" | "administrator";
  /** Where the contractor completes it, when they can. */
  contractorLink: string | null;
}
export interface DocumentDelivery {
  kind: EvidenceStep; label: string;
  state: "not_sent" | "sent" | "signed" | "verified_existing_copy" | "failed" | "unavailable";
  message: string | null; canSend: boolean;
}
export interface ContractorEligibility {
  applicable: true;
  workerId: string; companyId: string; employeeNumber: string | null;
  classification: { workerType: string; contractorType: string | null; label: string };
  activation: { active: boolean; status: string | null };
  /** Lifecycle as an administrator should read it (worker-lifecycle.ts). closed = terminated or archived: no action allowed. */
  lifecycle: WorkerLifecycle;
  /** Identity shown on the panel: worker email (any of its fields), company name, and the login's username/email presence. */
  identity: { email: string | null; companyName: string | null; loginUsername: string | null; loginHasEmail: boolean; loginEmailMatchesWorker: boolean };
  /** loginRole "employee" on a contractor = misclassified; corrected to contractor when onboarding is verified. */
  account: { state: "active" | "disabled" | "none"; hasEmail: boolean; loginRole: string | null; roleMismatch: boolean };
  onboarding: { state: "not_started" | "legacy_exempt" | "in_progress" | "changes_requested" | "verified"; onboardingId: string | null; legacyExempt: boolean };
  requirements: Requirement[];
  deliveries: DocumentDelivery[];
  jobBoard: { canBrowse: boolean; canSubmitProposals: boolean; reason: string | null };
  invoicing: { canOpen: boolean; canCreate: boolean; reason: string | null };
  /** Gate codes when the gate denies; empty when it passes. */
  gateMissing: GateCode[];
  /** One sentence naming exactly why gated work is restricted, or null. */
  restrictionReason: string | null;
  /** What an administrator can do now (codes the UI turns into buttons). */
  adminActions: Array<"start_onboarding" | "send_documents" | "verify_existing_document" | "review_onboarding" | "add_email" | "open_surviving_record">;
}
export type EligibilityResult = ContractorEligibility | { applicable: false; workerId: string; reason: string };

const LABEL: Record<RequirementCode, string> = {
  account: "Sign-in account",
  contractor_agreement: "Independent contractor agreement",
  w9: "Form W-9",
  government_id: "Government-issued ID",
  emergency_contact: "Emergency contact",
  admin_review: "Administrator approval",
};
const MY_ONBOARDING = "/app/my-onboarding";

/** Explain one worker. `companyId` must be the worker's own company (callers check access first). */
export async function describeContractorEligibility(exec: Exec, workerId: string): Promise<EligibilityResult | null> {
  const w = firstRow<any>(await exec.execute(sql`
    SELECT w.id, w.company_id, w.worker_type, w.contractor_type, w.status::text AS status, w.is_active, w.employee_number,
           (COALESCE(w.email, w.work_email, w.home_email) IS NOT NULL) AS has_email,
           COALESCE(w.email, w.work_email, w.home_email) AS any_email, c.name AS company_name
      FROM workers w LEFT JOIN companies c ON c.id = w.company_id WHERE w.id = ${workerId}`));
  if (!w) return null;
  if (w.worker_type !== "contractor") {
    return { applicable: false, workerId, reason: "Employees use employee onboarding; contractor requirements do not apply." };
  }
  const companyId = w.company_id as string;
  const gate = await evaluateContractorGate(exec, { workerId, companyId });
  const login = firstRow<any>(await exec.execute(sql`
    SELECT bool_or(is_active IS NOT FALSE) AS any_active, count(*)::int AS n, bool_or(role = 'employee') AS any_employee_role,
           (array_agg(role ORDER BY (is_active IS NOT FALSE) DESC, created_at))[1] AS role,
           (array_agg(username ORDER BY (is_active IS NOT FALSE) DESC, created_at))[1] AS username,
           (array_agg(email ORDER BY (is_active IS NOT FALSE) DESC, created_at))[1] AS email
      FROM users WHERE worker_id = ${workerId} AND company_id = ${companyId}
       AND role IN ('contractor', 'employee')`));
  const accountState: ContractorEligibility["account"]["state"] = !login?.n ? "none" : login.any_active ? "active" : "disabled";
  const o = firstRow<any>(await exec.execute(sql`
    SELECT o.id, o.status FROM worker_onboarding o
     WHERE o.worker_id = ${workerId} AND o.company_id = ${companyId} AND o.package_key = ${CONTRACTOR_ONBOARDING_PACKAGE} AND ${openOnboarding("o")}
     ORDER BY o.created_at DESC LIMIT 1`));
  const steps = new Map<string, any>(o ? rowsOf<any>(await exec.execute(sql`
    SELECT step_key, status, reviewed_by FROM onboarding_steps WHERE onboarding_id = ${o.id} AND company_id = ${companyId}`))
    .map((s) => [s.step_key, s]) : []);
  const activeDocs = new Map<string, string>(o ? rowsOf<any>(await exec.execute(sql`
    SELECT id, document_kind FROM private_personnel_documents WHERE company_id = ${companyId} AND worker_id = ${workerId} AND status = 'active'`).catch(() => []))
    .map((d) => [d.document_kind, d.id]) : []);
  const copies = o ? await loadVerifiedCopyRecords(exec, o.id, companyId) : [];
  const verifiedCopy = (k: EvidenceStep) => hasVerifiedExistingDocument(k, copies, activeDocs);

  const active = w.status === "active" && w.is_active !== false;
  const lifecycle = describeLifecycle(w, o?.status ?? null, await mergedInto(exec, companyId, workerId));
  const onboardingState: ContractorEligibility["onboarding"]["state"] = !o
    ? (gate.legacyExempt ? "legacy_exempt" : "not_started")
    : o.status === "verified" ? "verified" : o.status === "changes_requested" ? "changes_requested" : "in_progress";

  // ── requirements ──────────────────────────────────────────────────────────
  const req: Requirement[] = [];
  const miss = new Set(gate.missing);
  const stepState = (k: string): RequirementState => {
    const s = steps.get(k)?.status;
    if (o?.status === "changes_requested" && s === "not_started" && steps.get(k)?.reviewed_by) return "changes_requested";
    return s === "submitted" ? "submitted" : "outstanding";
  };
  req.push({
    code: "account", label: LABEL.account, owner: "administrator", contractorLink: null,
    state: accountState === "active" ? "met" : "outstanding",
    detail: accountState === "active" ? null : accountState === "disabled" ? "The contractor's sign-in is disabled." : "No sign-in account is linked to this contractor.",
  });
  if (gate.legacyExempt) {
    // Recorded as an existing contractor by migration 0049: steps are waived until onboarding starts.
  } else {
    const docReq = (code: "contractor_agreement" | "w9", gateCode: GateCode) => {
      const met = !miss.has(gateCode);
      const signedButUnreviewed = code === "w9" && steps.get("w9")?.status === "completed" && !steps.get("w9")?.reviewed_by;
      req.push({
        code, label: LABEL[code], owner: signedButUnreviewed ? "administrator" : "contractor",
        contractorLink: met || signedButUnreviewed ? null : MY_ONBOARDING,
        state: met ? "met" : signedButUnreviewed ? "submitted" : stepState(code),
        detail: met ? (verifiedCopy(code) ? "An already-signed copy was verified by an administrator." : null)
          : !o ? "Not requested yet: contractor onboarding has not been started."
          : signedButUnreviewed ? "Signed; waiting for an administrator to review it during approval."
          : GATE_GUIDANCE[gateCode],
      });
    };
    docReq("contractor_agreement", "contractor_agreement");
    docReq("w9", "w9");
    const idMet = !miss.has("government_id");
    const idSubmitted = steps.get("government_id")?.status === "submitted";
    req.push({
      code: "government_id", label: LABEL.government_id, owner: idSubmitted ? "administrator" : "contractor",
      contractorLink: idMet || idSubmitted || !o ? null : MY_ONBOARDING,
      state: idMet ? "met" : idSubmitted ? "submitted" : stepState("government_id"),
      detail: idMet ? null : !o ? "Not requested yet: contractor onboarding has not been started." : idSubmitted ? "Uploaded; waiting for an administrator to check it." : GATE_GUIDANCE.government_id,
    });
    const ecMet = !miss.has("emergency_contact");
    req.push({
      code: "emergency_contact", label: LABEL.emergency_contact, owner: "contractor",
      contractorLink: ecMet || !o ? null : MY_ONBOARDING,
      state: ecMet ? "met" : stepState("emergency_contact"),
      detail: ecMet ? null : !o ? "Not requested yet: contractor onboarding has not been started." : GATE_GUIDANCE.emergency_contact,
    });
    const arMet = !miss.has("admin_review") && !miss.has("review_pending");
    req.push({
      code: "admin_review", label: LABEL.admin_review, owner: "administrator", contractorLink: null,
      state: arMet ? "met" : "outstanding",
      detail: arMet ? null : miss.has("review_pending") ? GATE_GUIDANCE.review_pending : GATE_GUIDANCE.admin_review,
    });
  }

  // ── document delivery ─────────────────────────────────────────────────────
  const deliveries: DocumentDelivery[] = [];
  if (!gate.legacyExempt) {
    const server = await esignServerStatus().catch(() => ({ tablesReady: false, sendingEnabled: false, documensoConfigured: false }));
    const live: Record<string, DeliveryStatus> | undefined = o ? (await listDeliveryStatus(companyId).catch(() => ({} as Record<string, any>)))[o.id] : undefined;
    for (const kind of ["contractor_agreement", "w9"] as EvidenceStep[]) {
      const d = live?.[kind];
      const label = LABEL[kind];
      if (verifiedCopy(kind) && steps.get(kind)?.status === "completed") {
        deliveries.push({ kind, label, state: "verified_existing_copy", message: "An already-signed copy on file was verified; nothing needs to be sent.", canSend: false });
      } else if (!o) {
        deliveries.push({ kind, label, state: "not_sent", message: "Never sent: contractor onboarding has not been started.", canSend: false });
      } else if (d?.state === "completed" || steps.get(kind)?.status === "completed") {
        deliveries.push({ kind, label, state: "signed", message: null, canSend: false });
      } else if (!server.sendingEnabled || !server.documensoConfigured || !server.tablesReady) {
        deliveries.push({ kind, label, state: "unavailable", canSend: false,
          message: "Electronic signing is not available on this server, so this document cannot be sent. If the contractor already signed a copy, upload it to their Documents and verify it here." });
      } else if (d && d.state === "failed") {
        deliveries.push({ kind, label, state: "failed", message: d.message, canSend: d.canSend });
      } else if (d && d.state !== "not_sent") {
        deliveries.push({ kind, label, state: "sent", message: d.message, canSend: false });
      } else {
        deliveries.push({ kind, label, state: "not_sent", message: d?.message ?? "Not sent yet.", canSend: !!d?.canSend });
      }
    }
  }

  // A document that cannot be delivered is not the contractor's to finish:
  // no link into an empty signing page, and the administrator owns the next step.
  for (const d of deliveries) {
    const r = req.find((x) => x.code === d.kind);
    if (r && r.state !== "met" && (d.state === "unavailable" || (d.state === "not_sent" && !d.canSend))) {
      r.contractorLink = null; r.owner = "administrator";
      r.detail = d.state === "unavailable"
        ? "Your company must send this document, or verify a signed copy you already gave them."
        : r.detail;
    }
  }

  // ── access ────────────────────────────────────────────────────────────────
  const canBrowse = active && accountState === "active";
  const browseReason = !active ? GATE_GUIDANCE.worker_status : accountState !== "active" ? "The contractor has no active sign-in." : null;
  const restrictionReason = gate.allowed ? null
    : miss.has("worker_status") ? GATE_GUIDANCE.worker_status
    : miss.has("onboarding_not_started") ? "Contractor onboarding was never started for this contractor, so no requirement can be completed yet. An administrator must start it."
    : `Outstanding: ${req.filter((r) => r.state !== "met" && r.code !== "account").map((r) => r.label).join(", ")}.`;

  const adminActions: ContractorEligibility["adminActions"] = [];
  if (lifecycle.mergedInto) adminActions.push("open_surviving_record");
  if (lifecycle.closed) { /* terminated or archived: nothing may be started, sent or approved */ }
  else {
  if (!o) adminActions.push("start_onboarding");
  if (o && deliveries.some((d) => d.canSend)) adminActions.push("send_documents");
  if (o && req.some((r) => (r.code === "contractor_agreement" || r.code === "w9") && r.state !== "met" && steps.get(r.code)?.status !== "completed")) adminActions.push("verify_existing_document");
  if (o && o.status !== "verified") adminActions.push("review_onboarding");
  if (!w.has_email) adminActions.push("add_email");
  }
  const deliveriesOut = lifecycle.closed ? deliveries.map((d) => ({ ...d, canSend: false })) : deliveries;
  const lowerEq = (a: unknown, b: unknown) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

  return {
    applicable: true, workerId, companyId, employeeNumber: w.employee_number ?? null,
    classification: { workerType: "contractor", contractorType: w.contractor_type ?? null,
      label: w.contractor_type === "hourly" ? "Hourly independent contractor" : "Invoice-based independent contractor" },
    activation: { active, status: w.status ?? null },
    lifecycle,
    identity: { email: w.any_email ?? null, companyName: w.company_name ?? null, loginUsername: login?.n ? (login.username ?? null) : null,
                loginHasEmail: !!login?.email, loginEmailMatchesWorker: lowerEq(login?.email, w.any_email) },
    account: { state: accountState, hasEmail: !!w.has_email, loginRole: login?.n ? (login.role ?? null) : null, roleMismatch: !!login?.any_employee_role },
    onboarding: { state: onboardingState, onboardingId: o?.id ?? null, legacyExempt: !!gate.legacyExempt },
    requirements: req, deliveries: deliveriesOut,
    jobBoard: { canBrowse, canSubmitProposals: canBrowse && gate.allowed, reason: !canBrowse ? browseReason : gate.allowed ? null : restrictionReason },
    invoicing: { canOpen: canBrowse, canCreate: canBrowse && gate.allowed, reason: !canBrowse ? browseReason : gate.allowed ? null : restrictionReason },
    gateMissing: gate.missing, restrictionReason, adminActions,
  };
}

// ── administrator repair: start onboarding for an existing contractor ───────

export type StartOutcome =
  | { ok: true; outcome: "started" | "already_started"; onboardingId: string }
  | { ok: false; status: number; code: string; message: string };

export async function startExistingContractorOnboarding(args: {
  companyId: string; workerId: string; actorUserId: string; confirmEndsLegacyExemption?: boolean;
}): Promise<StartOutcome> {
  const { companyId, workerId, actorUserId } = args;
  return db.transaction(async (tx) => {
    const w = firstRow<any>(await tx.execute(sql`
      SELECT id, worker_type, status::text AS status, is_active FROM workers WHERE id = ${workerId} AND company_id = ${companyId} FOR UPDATE`));
    if (!w) return { ok: false as const, status: 404, code: "not_found", message: "Contractor not found." };
    if (w.worker_type !== "contractor") return { ok: false as const, status: 409, code: "not_contractor", message: "This worker is an employee. Employees use employee onboarding." };
    const life = describeLifecycle(w, null, await mergedInto(tx, companyId, workerId));
    if (life.state === "archived_duplicate") return { ok: false as const, status: 409, code: "archived_duplicate", message: "This worker record was merged into another record. Start onboarding on the surviving record instead." };
    if (life.state === "terminated") return { ok: false as const, status: 409, code: "worker_terminated", message: "This contractor is terminated. Reactivate the worker record before starting onboarding." };
    const existing = firstRow<any>(await tx.execute(sql`
      SELECT o.id, o.status FROM worker_onboarding o WHERE o.worker_id = ${workerId} AND o.company_id = ${companyId} AND o.package_key = ${CONTRACTOR_ONBOARDING_PACKAGE}
         AND ${openOnboarding("o")}
       ORDER BY o.created_at DESC LIMIT 1`));
    if (existing) {
      if (existing.status === "verified") await correctContractorLoginRole(tx, { companyId, workerId, onboardingId: existing.id, actorUserId: args.actorUserId });
      return { ok: true as const, outcome: "already_started" as const, onboardingId: existing.id };
    }
    const hasExemptions = !!firstRow<any>(await tx.execute(sql`SELECT to_regclass('public.contractor_gate_legacy_exemptions') IS NOT NULL AS ok`))?.ok;
    const exempt = hasExemptions && !!firstRow<any>(await tx.execute(sql`
      SELECT 1 AS ok FROM contractor_gate_legacy_exemptions WHERE worker_id = ${workerId} AND company_id = ${companyId} AND revoked_at IS NULL`));
    if (exempt && args.confirmEndsLegacyExemption !== true) {
      return { ok: false as const, status: 409, code: "legacy_exemption_active",
        message: "This contractor is recorded as an existing contractor and may already bid and invoice. Starting onboarding ends that until onboarding is approved. Confirm to continue." };
    }
    // Recognise what is already on file — never anything that needs a document or a review.
    const login = !!firstRow<any>(await tx.execute(sql`
      SELECT 1 AS ok FROM users WHERE worker_id = ${workerId} AND company_id = ${companyId} AND role IN ('contractor', 'employee') AND is_active IS NOT FALSE LIMIT 1`));
    const contact = !!firstRow<any>(await tx.execute(sql`
      SELECT 1 AS ok FROM employee_contacts WHERE worker_id = ${workerId} AND contact_type = 'emergency' LIMIT 1`));
    const preDone = new Set<string>([...(login ? ["account_setup"] : []), ...(contact ? ["emergency_contact"] : [])]);
    const current = CONTRACTOR_ONBOARDING_STEPS.find((s) => !preDone.has(s.key))?.key ?? null;
    const o = firstRow<{ id: string }>(await tx.execute(sql`
      INSERT INTO worker_onboarding (company_id, worker_id, worker_type, package_key, status, current_step_key, completion_percent, started_at)
      VALUES (${companyId}, ${workerId}, 'contractor', ${CONTRACTOR_ONBOARDING_PACKAGE}, ${login ? "in_progress" : "invite_pending"}, ${current}, 0, NOW())
      RETURNING id`))!;
    for (const s of CONTRACTOR_ONBOARDING_STEPS) {
      const done = preDone.has(s.key);
      await tx.execute(sql`
        INSERT INTO onboarding_steps (onboarding_id, company_id, worker_id, step_key, step_type, title, sequence, required,
                                      status, assigned_to_role, depends_on_step_keys, completed_at)
        VALUES (${o.id}, ${companyId}, ${workerId}, ${s.key}, ${s.type}, ${s.title}, ${s.sequence}, true,
                ${done ? "completed" : "not_started"}, ${s.assignedToRole}, ${s.dependsOn ? JSON.stringify(s.dependsOn) : null}, ${done ? sql`NOW()` : null})`);
    }
    await tx.execute(sql`
      INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, actor_user_id, actor_type, event_type, after_json)
      VALUES (${companyId}, ${workerId}, ${o.id}, ${actorUserId}, 'admin', 'existing_contractor_onboarding_started',
              ${JSON.stringify({ package: CONTRACTOR_ONBOARDING_PACKAGE, recognized: [...preDone], endedLegacyExemption: exempt })})`);
    return { ok: true as const, outcome: "started" as const, onboardingId: o.id };
  });
}

// ── administrator repair: verify an already-signed document on file ─────────

export interface VerifyExistingInput { step: EvidenceStep; workerDocumentId: string; note: string; confirmSigned: boolean }
export function normalizeVerifyExistingInput(body: unknown): { ok: true; value: VerifyExistingInput } | { ok: false; message: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const step = String(b.step ?? "");
  if (step !== "contractor_agreement" && step !== "w9") return { ok: false, message: "Choose the agreement or the W-9." };
  const id = typeof b.workerDocumentId === "string" ? b.workerDocumentId : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, message: "Choose the document on file." };
  const note = typeof b.note === "string" ? b.note.trim() : "";
  if (!note || note.length > 500 || CONTROL_RE.test(note)) return { ok: false, message: "Add a note (up to 500 characters) saying what you checked." };
  if (b.confirmSigned !== true) return { ok: false, message: "Confirm that the document is complete and signed by the contractor." };
  return { ok: true, value: { step, workerDocumentId: id, note, confirmSigned: true } };
}

export type VerifyOutcome =
  | { ok: true; outcome: "verified" | "already_verified" }
  | { ok: false; status: number; code: string; message: string };

/** Resolve a legacy worker_documents file_url to a file inside the upload directory, or null. */
export function resolveLegacyUpload(fileUrl: unknown, uploadDir: string): string | null {
  if (typeof fileUrl !== "string" || !fileUrl.startsWith("/uploads/")) return null;
  const name = fileUrl.slice("/uploads/".length).split("?")[0];
  if (!name || name.includes("/") || name.includes("\\") || name.startsWith(".")) return null;
  const root = path.resolve(uploadDir);
  const full = path.resolve(root, name);
  if (path.dirname(full) !== root) return null;
  try { return fs.statSync(full).isFile() ? full : null; } catch { return null; }
}

export async function verifyExistingSignedDocument(args: {
  companyId: string; onboardingId: string; actor: Actor; input: VerifyExistingInput; uploadDir: string;
}): Promise<VerifyOutcome> {
  const { companyId, onboardingId, actor, input } = args;
  const o = firstRow<any>(await db.execute(sql`
    SELECT id, worker_id, status FROM worker_onboarding WHERE id = ${onboardingId} AND company_id = ${companyId} AND package_key = ${CONTRACTOR_ONBOARDING_PACKAGE}`));
  if (!o) return { ok: false, status: 404, code: "not_found", message: "Onboarding record not found." };
  if (o.status === "verified") return { ok: false, status: 409, code: "already_verified", message: "This onboarding is already approved." };
  const step = firstRow<any>(await db.execute(sql`
    SELECT id, status FROM onboarding_steps WHERE onboarding_id = ${onboardingId} AND company_id = ${companyId} AND step_key = ${input.step}`));
  if (!step) return { ok: false, status: 404, code: "not_found", message: "Onboarding record not found." };
  if (step.status === "completed") {
    const prior = firstRow<any>(await db.execute(sql`
      SELECT 1 AS ok FROM onboarding_audit_log WHERE onboarding_id = ${onboardingId} AND company_id = ${companyId} AND step_id = ${step.id}
         AND event_type = ${EXISTING_DOC_EVENT} AND after_json::jsonb ->> 'workerDocumentId' = ${input.workerDocumentId} LIMIT 1`));
    return prior?.ok
      ? { ok: true, outcome: "already_verified" }
      : { ok: false, status: 409, code: "already_completed", message: "This document is already complete." };
  }
  // The file must be this worker's own document on file.
  const doc = firstRow<any>(await db.execute(sql`
    SELECT d.id, d.file_url FROM worker_documents d JOIN workers w ON w.id = d.worker_id
     WHERE d.id = ${input.workerDocumentId} AND d.worker_id = ${o.worker_id} AND w.company_id = ${companyId}`));
  if (!doc) return { ok: false, status: 404, code: "document_not_found", message: "That document is not on file for this contractor." };
  const file = resolveLegacyUpload(doc.file_url, args.uploadDir);
  if (!file) return { ok: false, status: 409, code: "file_missing", message: "The file for that document could not be found. Upload the signed copy again." };
  const bytes = fs.readFileSync(file);
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") return { ok: false, status: 415, code: "not_pdf", message: "Only a signed PDF can be verified." };
  const kind = STEP_DOC_KIND[input.step];
  const stored = await storePrivateDocument({ actor, companyId, workerId: o.worker_id, kind, file: bytes, onboardingId });
  if (!stored.ok) return stored;
  return db.transaction(async (tx) => {
    const locked = firstRow<any>(await tx.execute(sql`
      SELECT status FROM worker_onboarding WHERE id = ${onboardingId} AND company_id = ${companyId} FOR UPDATE`));
    if (!locked || locked.status === "verified") return { ok: false as const, status: 409, code: "already_verified", message: "This onboarding is already approved." };
    const upd = firstRow<any>(await tx.execute(sql`
      UPDATE onboarding_steps SET status = 'completed', completed_at = NOW(), submitted_at = COALESCE(submitted_at, NOW()), updated_at = NOW()
       WHERE id = ${step.id} AND company_id = ${companyId} AND status <> 'completed' RETURNING id`));
    if (!upd) return { ok: false as const, status: 409, code: "already_completed", message: "This document is already complete." };
    // The verifying note is stored on the step (never in audit metadata), like reviewer notes.
    await tx.execute(sql`UPDATE onboarding_steps SET review_notes = ${input.note} WHERE id = ${step.id}`);
    if (locked.status === "changes_requested") {
      await tx.execute(sql`UPDATE worker_onboarding SET status = 'in_progress', updated_at = NOW() WHERE id = ${onboardingId} AND company_id = ${companyId}`);
    }
    await tx.execute(sql`
      INSERT INTO onboarding_audit_log (company_id, worker_id, onboarding_id, step_id, actor_user_id, actor_type, event_type, after_json)
      VALUES (${companyId}, ${o.worker_id}, ${onboardingId}, ${step.id}, ${actor.id}, 'admin', ${EXISTING_DOC_EVENT},
              ${JSON.stringify({ step: input.step, privateDocumentId: stored.document.id, workerDocumentId: input.workerDocumentId })})`);
    return { ok: true as const, outcome: "verified" as const };
  });
}

/** The worker's documents on file an administrator may verify (ids, titles, types, dates — no file paths). */
export async function listVerifiableDocuments(companyId: string, workerId: string) {
  return rowsOf<any>(await db.execute(sql`
    SELECT d.id, d.name, d.document_type, d.uploaded_at FROM worker_documents d JOIN workers w ON w.id = d.worker_id
     WHERE d.worker_id = ${workerId} AND w.company_id = ${companyId} AND d.file_url LIKE '/uploads/%' AND lower(d.file_url) LIKE '%.pdf'
     ORDER BY d.uploaded_at DESC NULLS LAST LIMIT 50`))
    .map((d) => ({ id: d.id as string, name: d.name as string, documentType: d.document_type as string | null, uploadedAt: d.uploaded_at ? new Date(d.uploaded_at).toISOString() : null }));
}
