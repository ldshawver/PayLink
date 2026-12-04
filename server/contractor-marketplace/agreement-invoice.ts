/**
 * Cross-company contractor workflow — invoices generated from a SIGNED agreement.
 *
 * The posting company (contract.company_id) owns the invoice, its payments and
 * its audit trail; the contractor (contract.contractor_id) may belong to a
 * sibling company in the same tenant. Amounts come only from stored, agreed
 * terms — never from the request, except the hours an administrator of the
 * paying company approves for an hourly period:
 *
 *   fixed / custom / legacy  → the agreed total (contract.total_value, else proposal.amount), once per agreement
 *   hourly                   → approved hours × agreed proposal.hourly_rate, once per billing period
 *   recurring                → agreed per-period proposal.amount, once per billing period
 *
 * The agreement must have finished the existing verified signing flow
 * (contract status fully_signed / active / completed with fully_signed_at).
 * A later posting-restriction change never blocks invoicing of an agreement
 * that is already signed.
 *
 * Exactly once: the contract and proposal rows are locked; each invoice carries
 * agreement_invoice_key = "<contract>:agreement" or "<contract>:<start>:<end>",
 * backed by the partial UNIQUE index from migration 0049. A retry returns the
 * existing invoice (replayed: true). Overlapping periods are refused.
 */
import type { Pool, PoolClient } from "pg";

type Q = Pool | PoolClient;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SIGNED_STATUSES = new Set(["fully_signed", "active", "completed"]);
const DEAD_INVOICE_STATUSES = ["voided", "voided_duplicate", "rejected_duplicate", "rejected", "void"];

export interface MarketplaceActor {
  userId: string;
  /** Administrator/manager WITH access to that company (fail closed). */
  canManageCompany(companyId: string): Promise<boolean>;
}

export type Outcome<T> = { ok: true; status: number; body: T } | { ok: false; status: number; message: string };

class Stop extends Error { constructor(public status: number, message: string) { super(message); } }
const stop = (status: number, message: string): never => { throw new Stop(status, message); };

export interface PeriodInput { periodStart?: unknown; periodEnd?: unknown; approvedHours?: unknown }

export type InvoicePlan =
  | { ok: true; pricing: "fixed" | "hourly" | "recurring"; amount: string; key: string; periodStart: string | null; periodEnd: string | null; approvedHours: string | null }
  | { ok: false; status: number; message: string };

function validDate(v: unknown): string | null {
  if (typeof v !== "string" || !DATE_RE.test(v)) return null;
  const d = new Date(v + "T00:00:00Z");
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v;
}

const cents = (n: number) => Math.round(n * 100);

/** Pure: what invoice the stored agreed terms allow for this request. */
export function planAgreementInvoice(
  contract: { id: string; total_value?: unknown },
  proposal: { amount?: unknown; pricing_type?: string | null; hourly_rate?: unknown },
  input: PeriodInput,
): InvoicePlan {
  const pricing = proposal.pricing_type === "hourly" || proposal.pricing_type === "recurring" ? proposal.pricing_type : "fixed";
  if (pricing === "fixed") {
    const total = Number(contract.total_value ?? proposal.amount);
    if (!Number.isFinite(total) || total <= 0) return { ok: false, status: 409, message: "The agreement has no agreed amount to invoice" };
    return { ok: true, pricing, amount: (cents(total) / 100).toFixed(2), key: `${contract.id}:agreement`, periodStart: null, periodEnd: null, approvedHours: null };
  }
  const start = validDate(input.periodStart), end = validDate(input.periodEnd);
  if (!start || !end) return { ok: false, status: 400, message: "Enter the billing period start and end dates (YYYY-MM-DD)" };
  if (start > end) return { ok: false, status: 400, message: "The billing period ends before it starts" };
  const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
  if (days > 366) return { ok: false, status: 400, message: "A billing period cannot be longer than a year" };
  const key = `${contract.id}:${start}:${end}`;
  if (pricing === "hourly") {
    const rate = Number(proposal.hourly_rate);
    if (!Number.isFinite(rate) || rate <= 0) return { ok: false, status: 409, message: "The agreement has no agreed hourly rate" };
    const raw = typeof input.approvedHours === "number" ? input.approvedHours : typeof input.approvedHours === "string" && /^\d+(\.\d{1,2})?$/.test(input.approvedHours.trim()) ? Number(input.approvedHours) : NaN;
    if (!Number.isFinite(raw) || raw <= 0 || raw > days * 24) {
      return { ok: false, status: 400, message: "Enter the approved hours for this period (up to 2 decimals, no more than the hours in the period)" };
    }
    const hours = cents(raw) / 100;
    // Integer cents: hours×100 × rate×100 / 100, rounded half-up to the cent.
    const amountCents = Math.round((cents(hours) * cents(rate)) / 100);
    if (amountCents <= 0) return { ok: false, status: 409, message: "The approved hours produce no amount" };
    return { ok: true, pricing, amount: (amountCents / 100).toFixed(2), key, periodStart: start, periodEnd: end, approvedHours: hours.toFixed(2) };
  }
  const per = Number(proposal.amount);
  if (!Number.isFinite(per) || per <= 0) return { ok: false, status: 409, message: "The agreement has no agreed amount per billing period" };
  return { ok: true, pricing, amount: (cents(per) / 100).toFixed(2), key, periodStart: start, periodEnd: end, approvedHours: null };
}

async function columnsReady(q: Q): Promise<boolean> {
  const r = await q.query(
    `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND (
       (table_name = 'contractor_invoices' AND column_name IN ('agreement_invoice_key','billing_period_start','billing_period_end','approved_hours'))
       OR (table_name = 'contractor_proposals' AND column_name IN ('pricing_type','hourly_rate')))`);
  return r.rows[0]?.n === 6;
}

/**
 * Create (or return) the invoice a signed agreement allows. Only an
 * administrator of the agreement's (posting/paying) company may do this.
 */
export async function createAgreementInvoice(
  pool: Pool, actor: MarketplaceActor, contractId: string, input: PeriodInput, now: Date = new Date(),
): Promise<Outcome<{ replayed: boolean; invoice: any }>> {
  try {
    if (!UUID_RE.test(String(contractId))) stop(404, "Agreement not found");
    if (!(await columnsReady(pool))) stop(503, "Agreement invoicing is not enabled yet (migration 0049)");
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const contract = (await c.query(`SELECT * FROM contractor_contracts WHERE id = $1 FOR UPDATE`, [contractId])).rows[0];
      if (!contract || !contract.company_id) stop(404, "Agreement not found");
      let allowed = false;
      try { allowed = await actor.canManageCompany(contract.company_id); } catch { allowed = false; }
      if (!allowed) stop(404, "Agreement not found");
      if (!SIGNED_STATUSES.has(String(contract.status)) || !contract.fully_signed_at) {
        stop(409, "The agreement must be fully signed before it can be invoiced");
      }
      const proposal = (await c.query(
        `SELECT * FROM contractor_proposals WHERE id = $1 AND company_id = $2 AND contractor_id = $3 FOR UPDATE`,
        [contract.proposal_id, contract.company_id, contract.contractor_id])).rows[0];
      if (!proposal) stop(409, "This agreement is not linked to an approved proposal");

      const plan = planAgreementInvoice(contract, proposal, input);
      if (!plan.ok) stop(plan.status, plan.message);
      const p = plan as Extract<InvoicePlan, { ok: true }>;

      // Retry of the same agreement/period → the existing invoice.
      const byKey = (await c.query(
        `SELECT * FROM contractor_invoices WHERE company_id = $1 AND agreement_invoice_key = $2`, [contract.company_id, p.key])).rows[0];
      if (byKey) { await c.query("COMMIT"); return { ok: true, status: 200, body: { replayed: true, invoice: byKey } }; }
      if (p.pricing === "fixed") {
        // The signing-completion auto-invoice (documenso key) or a manual conversion already covers it.
        const prior = (await c.query(
          `SELECT * FROM contractor_invoices WHERE company_id = $1 AND (contract_id = $2 OR proposal_id = $3 OR id = $4)
              AND COALESCE(status,'') <> ALL($5::text[]) ORDER BY created_at ASC LIMIT 1`,
          [contract.company_id, contract.id, proposal.id, proposal.converted_to_invoice_id ?? null, DEAD_INVOICE_STATUSES])).rows[0];
        if (prior) { await c.query("COMMIT"); return { ok: true, status: 200, body: { replayed: true, invoice: prior } }; }
      } else {
        const overlap = (await c.query(
          `SELECT 1 FROM contractor_invoices
            WHERE company_id = $1 AND contract_id = $2 AND billing_period_start IS NOT NULL
              AND COALESCE(status,'') <> ALL($5::text[])
              AND daterange(billing_period_start, billing_period_end, '[]') && daterange($3::date, $4::date, '[]')
            LIMIT 1`,
          [contract.company_id, contract.id, p.periodStart, p.periodEnd, DEAD_INVOICE_STATUSES])).rows[0];
        if (overlap) stop(409, "An invoice already covers part of this billing period");
      }

      const count = Number((await c.query(`SELECT count(*)::int AS n FROM contractor_invoices WHERE contractor_id = $1`, [contract.contractor_id])).rows[0]?.n ?? 0);
      const invoiceNumber = `INV-${String(contract.contractor_id).slice(-4).toUpperCase()}-${String(count + 1).padStart(4, "0")}`;
      const periodLabel = p.periodStart ? ` (${p.periodStart} to ${p.periodEnd}${p.approvedHours ? `, ${p.approvedHours} approved hours` : ""})` : "";
      const ins = await c.query(
        `INSERT INTO contractor_invoices (company_id, contractor_id, invoice_number, invoice_date, amount, description, proposal_id, contract_id,
            proposal_reference, status, is_1099_reportable, job_id, cost_center_id, branding_id,
            billing_period_start, billing_period_end, approved_hours, agreement_invoice_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'submitted',TRUE,$10,$11,$12,$13,$14,$15,$16)
         ON CONFLICT (company_id, agreement_invoice_key) WHERE agreement_invoice_key IS NOT NULL DO NOTHING
         RETURNING *`,
        [contract.company_id, contract.contractor_id, invoiceNumber, now.toISOString().slice(0, 10), p.amount,
          `${proposal.title || contract.title || "Agreement"}${periodLabel}`, proposal.id, contract.id, proposal.proposal_number ?? null,
          proposal.job_id ?? null, proposal.cost_center_id ?? null, proposal.branding_id ?? null,
          p.periodStart, p.periodEnd, p.approvedHours, p.key]);
      let invoice = ins.rows[0];
      let replayed = false;
      if (!invoice) {
        invoice = (await c.query(`SELECT * FROM contractor_invoices WHERE company_id = $1 AND agreement_invoice_key = $2`, [contract.company_id, p.key])).rows[0];
        replayed = true;
      } else {
        if (p.pricing === "fixed") {
          await c.query(`UPDATE contractor_proposals SET converted_to_invoice_id = $2, updated_at = now() WHERE id = $1 AND converted_to_invoice_id IS NULL`, [proposal.id, invoice.id]);
        }
        await c.query(
          `INSERT INTO proposal_approval_events (proposal_id, event_type, old_status, new_status, actor_user_id, notes)
           VALUES ($1, 'agreement_invoice_created', $2, $2, $3, $4)`,
          [proposal.id, proposal.status, actor.userId, `Invoice ${invoice.invoice_number} for ${p.amount} (${p.pricing}${periodLabel})`]);
      }
      await c.query("COMMIT");
      return { ok: true, status: replayed ? 200 : 201, body: { replayed, invoice } };
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  } catch (e) {
    if (e instanceof Stop) return { ok: false, status: e.status, message: e.message };
    throw e;
  }
}
