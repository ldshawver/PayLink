/**
 * Contractor totals BY PAYING COMPANY (the company that posted the work and
 * issued the payment). One contractor profile can be paid by several companies
 * of the same tenant; each payer reports only what IT paid, on its own
 * 1099-NEC, under its own identity.
 *
 * Year-end rules applied (IRS 2026 Instructions for Forms 1099-MISC and 1099-NEC):
 *  - Report nonemployee compensation in the year it was PAID (payment date,
 *    contractor_payments.paid_at / confirmed payroll pay_date) — not the
 *    invoice date and not the approval date.
 *  - Threshold: $600 for payments made through 2025; $2,000 for payments made
 *    after December 31, 2025 (One Big Beautiful Bill Act; indexed for inflation
 *    after 2026 — update NEC_THRESHOLD before tax year 2027 closes).
 *  - Payments made by payment card or third-party network (Stripe, PayPal…)
 *    are reported on Form 1099-K by the settlement entity, so they are
 *    excluded from 1099-NEC totals.
 *  - A voided payment was never paid: excluded. A reissue is its own payment.
 *  - Employee wages belong on W-2: only contractor payroll items count, and a
 *    payroll item and an invoice payment are separate records (no invoice is
 *    ever paid through payroll in PayLink), so the two sources are summed
 *    without double counting. Payroll that is approved but not confirmed paid,
 *    and invoices approved but unpaid, are reported separately as
 *    "approvedUnpaid" for reconciliation and never added to reportable totals.
 */
import type { Pool, PoolClient } from "pg";

type Q = Pool | PoolClient;

export function necThreshold(year: number): number {
  return year >= 2026 ? 2000 : 600;
}

/** Payment providers whose payments are reported on Form 1099-K, not 1099-NEC. */
export const CARD_NETWORK_PROVIDERS = ["stripe", "paypal", "square", "venmo"] as const;

export interface PayerTotals {
  companyId: string;
  companyName: string | null;
  invoicePayments: string;   // reportable invoice payments (completed, not void, not card/network)
  payroll: string;           // confirmed-paid contractor payroll gross
  reportable: string;        // invoicePayments + payroll
  approvedUnpaid: string;    // approved invoices' unpaid balance + approved-but-unconfirmed contractor payroll
  cardNetwork: string;       // paid through a card/network processor (1099-K, excluded)
  threshold: number;
  meetsThreshold: boolean;
}

const money = (v: unknown) => (Math.round(Number(v ?? 0) * 100) / 100).toFixed(2);

/**
 * Totals for one contractor in one calendar year, one row per paying company.
 * `payerIds` limits the result (the caller passes only companies the actor may
 * see; a contractor viewing their own totals passes null = every payer).
 */
export async function contractorTotalsByPayer(
  q: Q, workerId: string, year: number, payerIds: string[] | null,
): Promise<PayerTotals[]> {
  if (payerIds && payerIds.length === 0) return [];
  const start = `${year}-01-01`, end = `${year + 1}-01-01`;
  const r = await q.query(
    `WITH inv_pay AS (
       SELECT p.company_id,
              COALESCE(sum(p.amount) FILTER (WHERE lower(COALESCE(p.payment_provider,'')) <> ALL($5::text[])), 0) AS paid,
              COALESCE(sum(p.amount) FILTER (WHERE lower(COALESCE(p.payment_provider,'')) = ANY($5::text[])), 0) AS card
         FROM contractor_payments p
         JOIN contractor_invoices i ON i.id = p.invoice_id AND i.company_id = p.company_id AND i.contractor_id = p.contractor_id
        WHERE p.contractor_id = $1 AND i.is_1099_reportable = TRUE
          AND p.status = 'completed' AND p.voided_at IS NULL
          AND p.paid_at >= $2::date AND p.paid_at < $3::date
        GROUP BY p.company_id
     ), payroll AS (
       SELECT r.company_id,
              COALESCE(sum(i.gross_pay) FILTER (WHERE r.pay_date IS NOT NULL AND (r.status = 'paid' OR (
                r.status = 'approved' AND r.ach_status = 'settled' AND r.ach_settled_at IS NOT NULL
                AND i.payment_method IN ('ach','direct_deposit')))), 0) AS confirmed,
              COALESCE(sum(i.gross_pay) FILTER (WHERE NOT (r.pay_date IS NOT NULL AND (r.status = 'paid' OR (
                r.status = 'approved' AND r.ach_status = 'settled' AND r.ach_settled_at IS NOT NULL
                AND i.payment_method IN ('ach','direct_deposit'))))), 0) AS unconfirmed
         FROM payroll_items i JOIN payroll_runs r ON r.id = i.payroll_run_id
         JOIN workers w ON w.id = i.worker_id AND w.worker_type = 'contractor'
        WHERE i.worker_id = $1 AND r.status IN ('approved','processed','paid')
          AND r.voided_at IS NULL AND r.reversed_at IS NULL
          AND COALESCE(r.pay_date, r.period_end) >= $2::date AND COALESCE(r.pay_date, r.period_end) < $3::date
        GROUP BY r.company_id
     ), unpaid_inv AS (
       SELECT i.company_id,
              COALESCE(sum(GREATEST(i.amount - COALESCE((SELECT sum(p.amount) FROM contractor_payments p
                         WHERE p.invoice_id = i.id AND p.status = 'completed' AND p.voided_at IS NULL), 0), 0)), 0) AS open
         FROM contractor_invoices i
        WHERE i.contractor_id = $1 AND i.status = 'approved' AND i.is_1099_reportable = TRUE
          AND i.invoice_date >= $2::text AND i.invoice_date < $3::text
        GROUP BY i.company_id
     ), payers AS (
       SELECT company_id FROM inv_pay UNION SELECT company_id FROM payroll UNION SELECT company_id FROM unpaid_inv
     )
     SELECT y.company_id, c.name AS company_name,
            COALESCE(ip.paid,0) AS invoice_paid, COALESCE(ip.card,0) AS card,
            COALESCE(pr.confirmed,0) AS payroll_confirmed, COALESCE(pr.unconfirmed,0) AS payroll_unconfirmed,
            COALESCE(ui.open,0) AS invoice_open
       FROM payers y
       JOIN companies c ON c.id = y.company_id
       LEFT JOIN inv_pay ip ON ip.company_id = y.company_id
       LEFT JOIN payroll pr ON pr.company_id = y.company_id
       LEFT JOIN unpaid_inv ui ON ui.company_id = y.company_id
      WHERE ($4::varchar[] IS NULL OR y.company_id = ANY($4::varchar[]))
      ORDER BY c.name`,
    [workerId, start, end, payerIds, CARD_NETWORK_PROVIDERS as unknown as string[]],
  );
  const threshold = necThreshold(year);
  return r.rows.map((x: any) => {
    const reportable = Number(x.invoice_paid) + Number(x.payroll_confirmed);
    return {
      companyId: x.company_id,
      companyName: x.company_name ?? null,
      invoicePayments: money(x.invoice_paid),
      payroll: money(x.payroll_confirmed),
      reportable: money(reportable),
      approvedUnpaid: money(Number(x.invoice_open) + Number(x.payroll_unconfirmed)),
      cardNetwork: money(x.card),
      threshold,
      meetsThreshold: Math.round(reportable * 100) >= threshold * 100,
    };
  });
}

/**
 * Contractors a payer company paid (or owes) in a year, including contractors
 * whose primary company is a sibling in the same tenant. Used for the payer's
 * 1099 summaries and bulk exports.
 */
export async function contractorIdsPaidByCompany(q: Q, companyId: string, year: number): Promise<string[]> {
  const start = `${year}-01-01`, end = `${year + 1}-01-01`;
  const r = await q.query(
    `SELECT DISTINCT contractor_id AS id FROM contractor_payments
      WHERE company_id = $1 AND contractor_id IS NOT NULL AND status = 'completed' AND voided_at IS NULL
        AND paid_at >= $2::date AND paid_at < $3::date
     UNION
     SELECT DISTINCT i.worker_id FROM payroll_items i JOIN payroll_runs r ON r.id = i.payroll_run_id
       JOIN workers w ON w.id = i.worker_id AND w.worker_type = 'contractor'
      WHERE r.company_id = $1 AND r.status IN ('approved','processed','paid') AND r.voided_at IS NULL AND r.reversed_at IS NULL
        AND COALESCE(r.pay_date, r.period_end) >= $2::date AND COALESCE(r.pay_date, r.period_end) < $3::date
     UNION
     SELECT id FROM workers WHERE company_id = $1 AND worker_type = 'contractor'`,
    [companyId, start, end]);
  return r.rows.map((x: any) => x.id);
}
