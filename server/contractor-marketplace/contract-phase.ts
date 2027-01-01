/**
 * Approved proposal → contract phase.
 *
 * Every way a proposal becomes approved (job-board award, Hub approval, client
 * portal approval) and every repair path uses ensureContractForProposal(), so
 * one approved proposal has exactly one contract: the proposal row is locked,
 * an existing contract is re-linked, and only otherwise is a draft inserted
 * with the agreed scope, price and terms.
 *
 * Sending for signature stays in the existing /send-for-signature code. This
 * module only says what is missing before it may run automatically
 * (contractSendBlockers) and registers the two required signers
 * (ensureRequiredSigners). The company signer always comes from
 * company_signing_authority for the contract's own company; it is never
 * inferred from a role.
 *
 * No new statuses and no new tables: stage and responsible party are derived
 * from the stored proposal, contract, signer and invoice rows (attachWorkflow).
 */
import type { Pool, PoolClient } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { chooseSigner } from "../contractor-onboarding/signing-authority";

type Q = Pool | PoolClient;
export type Overrides = Partial<Record<"title" | "description" | "scopeOfWork" | "paymentTerms" | "totalValue" | "startDate" | "endDate" | "contractType" | "specialTerms" | "bodyMarkdown", any>>;

const text = (v: unknown) => String(v ?? "").trim();
const positive = (v: unknown) => Number.isFinite(Number(v)) && Number(v) > 0;

/** Agreed terms that have no contract column of their own, so the signed document still states them. */
export function agreedTermsText(p: Record<string, any>): string | null {
  const rate = p.pricing_type === "hourly" && positive(p.hourly_rate)
    ? `Hourly rate: ${Number(p.hourly_rate).toFixed(2)} ${p.currency || "USD"} per approved hour${positive(p.estimated_hours) ? ` (estimated ${Number(p.estimated_hours)} hours)` : ""}.`
    : p.pricing_type === "recurring" ? `The agreed amount is per billing period${p.billing_frequency ? ` (${p.billing_frequency})` : ""}.` : "";
  const part = (label: string, v: unknown) => (text(v) ? `${label}:\n${text(v)}` : "");
  return [rate, part("Schedule", p.schedule_notes), part("Assumptions", p.assumptions), part("Exclusions", p.exclusions), part("Allowances", p.allowances),
    part("Materials", p.materials), part("Warranty", p.warranty_notes), part("Change orders", p.change_order_terms), part("Terms", p.terms)].filter(Boolean).join("\n\n") || null;
}

/**
 * The one contract of an approved proposal: existing (re-linked) or a new draft.
 * Must run inside a transaction; the proposal row lock makes it exactly-once.
 */
export async function ensureContractForProposal(c: PoolClient, proposalId: string, opts: { actorUserId: string | null; numberPrefix?: string; overrides?: Overrides }): Promise<{ contract: any; created: boolean }> {
  const p = (await c.query(`SELECT * FROM contractor_proposals WHERE id = $1 FOR UPDATE`, [proposalId])).rows[0];
  if (!p) throw new Error("Proposal not found");
  const existing = (await c.query(
    `SELECT * FROM contractor_contracts WHERE proposal_id = $1 OR id = $2 ORDER BY (id = $2) DESC NULLS LAST, created_at LIMIT 1`, [p.id, p.converted_to_contract_id ?? null])).rows[0];
  if (existing) {
    if (!p.converted_to_contract_id) await c.query(`UPDATE contractor_proposals SET converted_to_contract_id = $2, updated_at = now() WHERE id = $1`, [p.id, existing.id]);
    return { contract: existing, created: false };
  }
  const o = opts.overrides ?? {};
  // The company's own contract template (its branding and wording) when it has one.
  const template = (await c.query(
    `SELECT id FROM contractor_templates WHERE company_id = $1 AND template_type = 'contract' ORDER BY is_default DESC NULLS LAST, created_at LIMIT 1`, [p.company_id])).rows[0];
  const contract = (await c.query(
    `INSERT INTO contractor_contracts (company_id, contractor_id, proposal_id, contract_number, title, description, scope_of_work, payment_terms, total_value, currency,
        payment_type, trade_details, trade_value, start_date, end_date, contract_type, special_terms, body_markdown, template_id, status, created_by_user_id, job_id, cost_center_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'draft',$20,$21,$22) RETURNING *`,
    [p.company_id, p.contractor_id, p.id, `${opts.numberPrefix ?? "CON"}-${Date.now()}-${String(p.id).slice(0, 6)}`,
      o.title || p.title || "Service Contract", o.description || p.description || null, o.scopeOfWork || p.scope_of_work || null,
      o.paymentTerms || p.payment_terms || null, o.totalValue || p.amount || null, p.currency || "USD", p.payment_type || "monetary",
      p.trade_offered || null, p.trade_value || null, o.startDate || p.issue_date || null, o.endDate || null, o.contractType || "service",
      o.specialTerms || agreedTermsText(p), o.bodyMarkdown || null, template?.id ?? null, opts.actorUserId, p.job_id || null, p.cost_center_id || null])).rows[0];
  await c.query(`UPDATE contractor_proposals SET converted_to_contract_id = $2, updated_at = now() WHERE id = $1`, [p.id, contract.id]);
  return { contract, created: true };
}

/** Run `fn` in one transaction on its own connection. */
export async function inTransaction<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally { c.release(); }
}

/** One send at a time per contract, across processes. Null = another send is running. */
export async function withContractSendLock<T>(pool: Pool, contractId: string, fn: () => Promise<T>): Promise<T | null> {
  const c = await pool.connect();
  const key = `contract-send:${contractId}`;
  let locked = false;
  try {
    locked = (await c.query(`SELECT pg_try_advisory_lock(hashtext($1)) AS ok`, [key])).rows[0].ok;
    return locked ? await fn() : null;
  } finally {
    if (locked) await c.query(`SELECT pg_advisory_unlock(hashtext($1))`, [key]).catch(() => {});
    c.release();
  }
}

// ── What is missing before a contract can be sent ───────────────────────────

const CONTRACTOR_EMAIL = `COALESCE(NULLIF(TRIM(w.email),''), NULLIF(TRIM(w.work_email),''), NULLIF(TRIM(w.home_email),''),
  (SELECT NULLIF(TRIM(u.email),'') FROM users u WHERE u.worker_id = w.id LIMIT 1), (SELECT NULLIF(TRIM(pe.email),'') FROM persons pe WHERE pe.id = w.person_id))`;

export interface Blocker { code: string; message: string }
const block = (code: string, message: string): Blocker => ({ code, message });
type Signer = { name: string; email: string; userId?: string };

async function signingContext(q: Q, contractId: string, preferredUserIds: Array<string | null | undefined>) {
  const c = (await q.query(
    `SELECT cc.*, co.name AS company_name, COALESCE(co.is_demo, false) AS is_demo, w.status AS worker_status,
            TRIM(COALESCE(w.first_name,'') || ' ' || COALESCE(w.last_name,'')) AS contractor_name, ${CONTRACTOR_EMAIL} AS contractor_email,
            p.pricing_type AS p_pricing_type, p.hourly_rate AS p_hourly_rate
       FROM contractor_contracts cc JOIN companies co ON co.id = cc.company_id LEFT JOIN workers w ON w.id = cc.contractor_id
       LEFT JOIN contractor_proposals p ON p.id = cc.proposal_id WHERE cc.id = $1`, [contractId])).rows[0];
  if (!c) return null;
  return { contract: c, companySigner: await chooseSigner(drizzle(q as any) as any, c.company_id, preferredUserIds) };
}

/**
 * Everything an administrator must fix before this contract can be sent
 * automatically. Plain messages naming the company, never another tenant's data.
 */
function blockersFor(c: any, companySigner: Signer | null, esignReady: boolean): Blocker[] {
  const out: Blocker[] = [];
  if (c.worker_status && c.worker_status !== "active") return [block("contractor_inactive", "This contractor is no longer active. Archive the proposal, or void the contract.")];
  if (c.is_demo) out.push(block("demo_company", "Demo companies do not send real signature requests."));
  if (!text(c.scope_of_work) && !text(c.description)) out.push(block("scope_missing", "Add the scope of work to the contract."));
  if (!positive(c.total_value) && !positive(c.trade_value) && !(c.p_pricing_type === "hourly" && positive(c.p_hourly_rate))) {
    out.push(block("price_missing", "Add the agreed price to the contract."));
  }
  if (!c.contractor_email) out.push(block("contractor_email_missing", "Add an email address to the contractor's profile."));
  if (!companySigner) out.push(block("company_signer_missing", `Choose who signs for ${c.company_name}. A company owner gives signing authority in Contractor Hub → Onboarding.`));
  else if (c.contractor_email && companySigner.email.trim().toLowerCase() === c.contractor_email.toLowerCase()) {
    out.push(block("same_signer", "The contractor and the company signer use the same email address. Each needs their own."));
  }
  if (!esignReady) out.push(block("esign_not_configured", "Electronic signing is not set up on this system. Ask the platform administrator to configure it."));
  return out;
}

export async function contractSendBlockers(q: Q, contractId: string, opts: { esignReady: boolean; preferredUserIds?: Array<string | null | undefined> }): Promise<Blocker[]> {
  const ctx = await signingContext(q, contractId, opts.preferredUserIds ?? []);
  return ctx ? blockersFor(ctx.contract, ctx.companySigner, opts.esignReady) : [block("contract_missing", "The contract could not be found.")];
}

/**
 * Register the contractor and the company's authorized signer on a contract that
 * has no signers yet. Signers an administrator already chose are left alone.
 */
export async function ensureRequiredSigners(pool: Pool, contractId: string, preferredUserIds: Array<string | null | undefined>): Promise<void> {
  await inTransaction(pool, async (c) => {
    const locked = await c.query(`SELECT id FROM contractor_contracts WHERE id = $1 AND status = 'draft' FOR UPDATE`, [contractId]);
    if (!locked.rows.length || (await c.query(`SELECT 1 FROM contract_signers WHERE contract_id = $1 LIMIT 1`, [contractId])).rows.length) return;
    const ctx = await signingContext(c, contractId, preferredUserIds);
    if (!ctx?.companySigner || !ctx.contract.contractor_email) return;
    const k = ctx.contract;
    const rows = [
      { role: "contractor", type: "contractor", worker: k.contractor_id, user: null, name: k.contractor_name || "Contractor", email: k.contractor_email },
      { role: "company_rep", type: "user", worker: null, user: ctx.companySigner.userId, name: ctx.companySigner.name, email: ctx.companySigner.email },
    ];
    for (const [i, s] of rows.entries()) {
      await c.query(
        `INSERT INTO contract_signers (contract_id, company_id, contractor_id, worker_id, user_id, name, email, role, signer_role, signer_type, is_required, status, "order", signing_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,true,'pending',$10,$10)`,
        [k.id, k.company_id, k.contractor_id, s.worker, s.user, s.name, s.email.trim().toLowerCase(), s.role, s.type, i + 1]);
    }
  });
}

// ── Stage and responsible party ─────────────────────────────────────────────

export type Responsible = "administrator" | "contractor" | "company_signer" | "none";
export interface Workflow { stage: "Proposal" | "Contract" | "Invoice" | "Complete" | "Closed"; responsible: Responsible; action: string; contractId: string | null; contractStatus: string | null }

const FINAL = ["approved", "accepted", "signed", "negotiated", "converted_to_contract"];
const WITH_CONTRACTOR = ["draft", "revision_requested", "countered", "counteroffer_pending"];
const DEAD_INVOICE = ["voided", "voided_duplicate", "rejected_duplicate", "rejected", "void"];
const OPEN_SIGNER = ["pending", "sent", "viewed", "unsent", "draft", "failed"];

/** Pure: the current stage and who acts next. `admin` false hides the company's internal setup details. */
export function describeWorkflow(x: { proposalStatus: string | null; contract: any | null; signers: any[]; invoice: any | null; sendError: string | null; blockers: Blocker[]; workerActive: boolean; admin: boolean }): Workflow {
  const k = x.contract;
  const w = (stage: Workflow["stage"], responsible: Responsible, action: string, contractorText?: string): Workflow =>
    ({ stage, responsible, action: x.admin ? action : contractorText ?? action, contractId: k?.id ?? null, contractStatus: k?.status ?? null });
  if (!k) {
    const s = x.proposalStatus ?? "draft";
    if (FINAL.includes(s)) {
      return x.workerActive ? w("Contract", "administrator", x.sendError || "Create the contract.", "The company is preparing your contract.")
        : w("Closed", "administrator", "This contractor is no longer active. Archive this proposal.", "No action needed.");
    }
    if (WITH_CONTRACTOR.includes(s)) return w("Proposal", "contractor", s === "draft" ? "Finish and submit the proposal." : "Revise and resubmit the proposal.");
    if (["rejected", "expired", "superseded", "voided", "cancelled", "archived", "archived_to_documents"].includes(s)) return w("Closed", "none", "No action needed.");
    return w("Proposal", "administrator", "Review the proposal.", "The company is reviewing your proposal.");
  }
  if (["void", "voided", "terminated", "cancelled"].includes(k.status)) return w("Closed", "none", `The contract is ${k.status}.`);
  if (k.status === "draft") {
    const action = x.blockers.length ? x.blockers.map((b) => b.message).join(" ") : x.sendError ? `Sending failed: ${x.sendError} Send it again.` : "Send the contract for signature.";
    return w("Contract", "administrator", action, "The company is preparing your contract. You will get an email when it is ready to sign.");
  }
  if (["sent", "pending", "awaiting_signatures", "partially_signed"].includes(k.status)) {
    const open = x.signers.filter((s) => s.is_required !== false && OPEN_SIGNER.includes(s.status));
    const declined = x.signers.find((s) => ["declined", "expired"].includes(s.status));
    if (declined) return w("Contract", "administrator", `${declined.name || "A signer"} ${declined.status === "declined" ? "declined to sign" : "did not sign in time"}. Review the contract.`, "The company is reviewing the contract.");
    if (!open.length) return w("Contract", "administrator", x.signers.length ? "All signatures are in. The contract is being finalized." : "Add the signers.", "The company is finalizing the contract.");
    const contractorTurn = open.some((s) => (s.role ?? s.signer_role) === "contractor");
    const names = open.map((s) => s.name).filter(Boolean).join(" and ");
    return w("Contract", contractorTurn ? "contractor" : "company_signer", `Waiting for ${names || "the signers"} to sign.`,
      contractorTurn ? "Sign the contract using the link in your email." : "You have signed. Waiting for the company to sign.");
  }
  const i = x.invoice;
  if (!i) return k.status === "fully_signed" ? w("Contract", "administrator", "All signatures are in. The contract is being finalized.", "The company is finalizing the contract.")
    : w("Invoice", "administrator", "Create the invoice for the signed contract.", "The contract is signed. The next step is the invoice.");
  if (i.status === "paid") return w("Complete", "none", "Paid in full.");
  if (i.status === "draft") return w("Invoice", "administrator", "Finalize the invoice.", "The company is preparing the invoice.");
  if (i.status === "submitted") return w("Invoice", "administrator", "Review and approve the invoice.", "The company is reviewing the invoice.");
  return w("Invoice", "administrator", "Record the payment.", "The invoice is approved. Payment is next.");
}

/** Add `workflow` to rows that name a proposal and/or a contract. Rows must already be authorized for the viewer. */
export async function attachWorkflow<T extends Record<string, any>>(q: Q, rows: T[], opts: { admin: boolean; esignReady: boolean; ids: (r: T) => { proposalId?: string | null; contractId?: string | null } }): Promise<Array<T & { workflow?: Workflow }>> {
  const refs = rows.map(opts.ids);
  const pids = Array.from(new Set(refs.map((r) => r.proposalId).filter(Boolean))) as string[];
  const cids = Array.from(new Set(refs.map((r) => r.contractId).filter(Boolean))) as string[];
  if (!pids.length && !cids.length) return rows;
  const contracts = (await q.query(
    `SELECT cc.*, co.name AS company_name, COALESCE(co.is_demo, false) AS is_demo, w.status AS worker_status, ${CONTRACTOR_EMAIL} AS contractor_email,
            p.pricing_type AS p_pricing_type, p.hourly_rate AS p_hourly_rate
       FROM contractor_contracts cc JOIN companies co ON co.id = cc.company_id LEFT JOIN workers w ON w.id = cc.contractor_id LEFT JOIN contractor_proposals p ON p.id = cc.proposal_id
      WHERE cc.proposal_id = ANY($1::varchar[]) OR cc.id = ANY($2::varchar[]) ORDER BY cc.created_at`, [pids, cids])).rows;
  const conIds = contracts.map((c: any) => c.id), propIds = Array.from(new Set([...pids, ...contracts.map((c: any) => c.proposal_id).filter(Boolean)]));
  const [signers, invoices, proposals, errors] = (await Promise.all([
    q.query(`SELECT contract_id, name, role, signer_role, status, is_required FROM contract_signers WHERE contract_id = ANY($1::varchar[]) ORDER BY "order"`, [conIds]),
    q.query(`SELECT contract_id, proposal_id, status FROM contractor_invoices WHERE (contract_id = ANY($1::varchar[]) OR proposal_id = ANY($2::varchar[])) AND status <> ALL($3::text[]) ORDER BY created_at DESC`, [conIds, propIds, DEAD_INVOICE]),
    q.query(`SELECT p.id, p.status, p.company_id, w.status AS worker_status FROM contractor_proposals p LEFT JOIN workers w ON w.id = p.contractor_id WHERE p.id = ANY($1::varchar[])`, [propIds]),
    // The latest contract-phase event; an error counts only until something later succeeds.
    q.query(`SELECT DISTINCT ON (proposal_id) proposal_id, event_type, notes FROM proposal_approval_events WHERE proposal_id = ANY($1::varchar[])
                AND event_type IN ('workflow_error','contract_creation_failed','contract_sent','contract_created','contract_repaired') ORDER BY proposal_id, created_at DESC, id DESC`, [propIds]),
  ])).map((r) => r.rows as any[]);
  const signerByCompany = new Map<string, Signer | null>();
  const dq = drizzle(q as any) as any;
  for (const c of contracts as any[]) if (opts.admin && c.status === "draft" && !signerByCompany.has(c.company_id)) signerByCompany.set(c.company_id, await chooseSigner(dq, c.company_id, []));
  return rows.map((r, n) => {
    const { proposalId, contractId } = refs[n];
    if (!proposalId && !contractId) return r;
    const k = contracts.find((c: any) => c.id === contractId) ?? contracts.find((c: any) => proposalId && c.proposal_id === proposalId) ?? null;
    const pid = proposalId ?? k?.proposal_id ?? null;
    const p = proposals.find((x) => x.id === pid);
    const ev = errors.find((e) => e.proposal_id === pid);
    const mine = k ? signers.filter((s) => s.contract_id === k.id) : [];
    // Signers an administrator already chose replace the automatic company signer.
    const blockers = k?.status === "draft" && opts.admin
      ? blockersFor(k, signerByCompany.get(k.company_id) ?? null, opts.esignReady).filter((b) => !mine.length || !["company_signer_missing", "same_signer"].includes(b.code)) : [];
    return { ...r, workflow: describeWorkflow({
      proposalStatus: p?.status ?? null, contract: k, signers: mine, blockers, admin: opts.admin,
      invoice: (k && invoices.find((i) => i.contract_id === k.id)) ?? invoices.find((i) => pid && i.proposal_id === pid) ?? null,
      sendError: ev && ["workflow_error", "contract_creation_failed"].includes(ev.event_type) ? ev.notes : null,
      workerActive: !p?.worker_status || p.worker_status === "active",
    }) };
  });
}
