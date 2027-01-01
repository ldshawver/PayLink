/**
 * Contractor invoice lifecycle — the shared rules for the status transitions
 * administrators and contractors drive through the existing
 * /api/contractor-invoices/:id/* routes. No new statuses and no parallel
 * invoice store: the statuses are the existing ones
 *   draft → submitted → approved → (partially_paid →) paid
 *   submitted → draft            (returned for corrections)
 *   draft|submitted → rejected / voided / *_duplicate  (existing routes)
 *
 * Every transition is a single conditional UPDATE (… WHERE status IN (from))
 * so a double click or a concurrent request moves the invoice at most once,
 * and is recorded in expense_approval_actions (actor + time), the same audit
 * the invoice Audit Trail already reads. Invoice number, contract/proposal
 * links, line items and contractor are never touched by a transition.
 */
import { sql } from "drizzle-orm";

type Exec = { execute: (q: any) => Promise<any> };
const firstRow = <T>(r: any): T | undefined => (Array.isArray(r) ? r[0] : r?.rows?.[0]);

export interface InvoiceProblem { code: string; field: string | null; message: string }

/** Proposal statuses that may be billed: approved, or converted into a contract that is now active (signed). */
export async function proposalAllowsBilling(exec: Exec, proposalId: string | null | undefined, contractId: string | null | undefined): Promise<{ ok: boolean; status: string | null }> {
  if (!proposalId) return { ok: true, status: null };
  const p = firstRow<{ status: string }>(await exec.execute(sql`SELECT status FROM contractor_proposals WHERE id = ${proposalId}`));
  if (!p) return { ok: true, status: null };
  if (p.status === "approved") return { ok: true, status: p.status };
  if (p.status === "converted_to_contract") {
    const c = firstRow<{ ok: boolean }>(await exec.execute(sql`
      SELECT EXISTS (SELECT 1 FROM contractor_contracts WHERE proposal_id = ${proposalId} AND status = 'active'
                     AND (${contractId ?? null}::text IS NULL OR id = ${contractId ?? null})) AS ok`));
    return { ok: !!c?.ok, status: p.status };
  }
  return { ok: false, status: p.status };
}

const money = (v: unknown) => { const n = parseFloat(String(v ?? "")); return Number.isFinite(n) ? n : NaN; };

/**
 * Why this draft cannot be finalized (submitted) now. Empty = it can.
 * Plain, actionable messages; no values from other companies.
 */
export async function finalizeProblems(exec: Exec, inv: Record<string, any>): Promise<InvoiceProblem[]> {
  const out: InvoiceProblem[] = [];
  const amount = money(inv.amount);
  if (!Number.isFinite(amount) || amount <= 0) out.push({ code: "amount_required", field: "amount", message: "Enter an invoice amount greater than $0.00." });
  if (!inv.invoiceDate && !inv.invoice_date) out.push({ code: "invoice_date_required", field: "invoiceDate", message: "Enter the invoice date." });
  if (!(inv.invoiceNumber ?? inv.invoice_number)) out.push({ code: "invoice_number_missing", field: "invoiceNumber", message: "The invoice has no number." });
  const companyId = inv.companyId ?? inv.company_id;
  const contractorId = inv.contractorId ?? inv.contractor_id;
  const w = contractorId ? firstRow<{ company_id: string; worker_type: string }>(await exec.execute(sql`SELECT company_id, worker_type FROM workers WHERE id = ${contractorId}`)) : undefined;
  if (!w || w.worker_type !== "contractor") out.push({ code: "contractor_missing", field: "contractorId", message: "The invoice is not linked to a contractor." });
  const contractId = inv.contractId ?? inv.contract_id ?? null;
  if (contractId) {
    const c = firstRow<{ status: string; company_id: string }>(await exec.execute(sql`SELECT status, company_id FROM contractor_contracts WHERE id = ${contractId}`));
    if (!c || c.company_id !== companyId) out.push({ code: "contract_missing", field: "contractId", message: "The linked contract could not be found." });
    else if (["void", "voided", "cancelled", "terminated"].includes(c.status)) out.push({ code: "contract_void", field: "contractId", message: `The linked contract is ${c.status}. Void this invoice, or link it to an active contract.` });
  }
  const prop = await proposalAllowsBilling(exec, inv.proposalId ?? inv.proposal_id, contractId);
  if (!prop.ok) out.push({ code: "proposal_not_approved", field: "proposalId", message: `The linked proposal is "${prop.status}". It must be approved (or signed as a contract) before this invoice can be submitted.` });
  return out;
}

/** Why a submitted invoice may be approved without a manager override, or null. */
export async function approvalBasis(exec: Exec, inv: Record<string, any>): Promise<"proposal_reference" | "approved_proposal" | "active_contract" | null> {
  if (inv.proposalReference ?? inv.proposal_reference) return "proposal_reference";
  const proposalId = inv.proposalId ?? inv.proposal_id;
  const contractId = inv.contractId ?? inv.contract_id;
  if (proposalId) {
    const p = await proposalAllowsBilling(exec, proposalId, contractId);
    if (p.ok && p.status) return "approved_proposal";
  }
  if (contractId) {
    const c = firstRow<{ ok: boolean }>(await exec.execute(sql`
      SELECT EXISTS (SELECT 1 FROM contractor_contracts WHERE id = ${contractId} AND company_id = ${inv.companyId ?? inv.company_id} AND status = 'active') AS ok`));
    if (c?.ok) return "active_contract";
  }
  return null;
}

export type TransitionOutcome<T> = { ok: true; invoice: T; previous: string } | { ok: false; current: string | null };

/**
 * Move one invoice from one of `from` to `to` exactly once (row lock, then a
 * conditional UPDATE), and record who did it and the previous status. `set` is
 * a fixed SQL fragment of extra columns (never built from input). Run inside a
 * transaction.
 */
export async function transitionInvoice<T = any>(tx: Exec, a: {
  invoiceId: string; companyId: string; from: string[]; to: string; set?: any;
  actorUserId: string; actionType: string; notes?: string | null; metadata?: Record<string, unknown> | null;
}): Promise<TransitionOutcome<T>> {
  const cur = firstRow<{ status: string }>(await tx.execute(sql`
    SELECT status FROM contractor_invoices WHERE id = ${a.invoiceId} AND company_id = ${a.companyId} FOR UPDATE`));
  if (!cur || !a.from.includes(cur.status)) return { ok: false, current: cur?.status ?? null };
  const row = firstRow<any>(await tx.execute(sql`
    UPDATE contractor_invoices SET status = ${a.to}, updated_at = NOW()${a.set ? sql`, ${a.set}` : sql``}
     WHERE id = ${a.invoiceId} AND company_id = ${a.companyId} AND status = ${cur.status}
     RETURNING id`));
  if (!row) return { ok: false, current: cur.status };
  await tx.execute(sql`
    INSERT INTO expense_approval_actions (object_type, object_id, action_type, actor_user_id, company_id, previous_status, new_status, notes, metadata_json)
    VALUES ('contractor_invoice', ${a.invoiceId}, ${a.actionType}, ${a.actorUserId}, ${a.companyId}, ${cur.status}, ${a.to}, ${a.notes ?? null},
            ${a.metadata ? JSON.stringify(a.metadata) : null})`);
  return { ok: true, invoice: row as T, previous: cur.status };
}
