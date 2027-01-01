/**
 * Platform business metrics: MRR, ARR, trials, trial conversion and churn.
 *
 * Read-only. `computeSaasMetrics` is pure so it can be tested without a
 * database; `loadSaasMetrics` gathers its input with three SELECTs.
 *
 * Definitions (kept deliberately simple and explainable):
 *  - Paying customer: non-demo company whose status is active_paid/active AND
 *    that is actually billed (billing_active = TRUE or a PayPal subscription
 *    id). Active companies with neither are counted as "active, not billed"
 *    (legacy or comped tenants) and add nothing to MRR.
 *  - MRR per paying customer: the PayPal quantity when known (one unit is one
 *    dollar of the monthly bill), otherwise the list price for its current
 *    active employee count ($29 + $4 per active employee).
 *  - At-risk MRR: the same figure for companies in past_due or grace_period.
 *  - Trial conversion (90 days): of non-demo companies whose trial ended in the
 *    last 90 days, the share that are paying now.
 *  - Churn (30 days): distinct companies with a recorded lifecycle transition
 *    from a paying state (active_paid, active, past_due, grace_period) to
 *    cancelled or suspended in the last 30 days, divided by paying customers
 *    now plus those churned.
 */
import { sql } from "drizzle-orm";
import { db } from "./db";
import { monthlyTotalCents, PAYPAL_UNIT_CENTS } from "./paypal-pricing";
import { normalizeSubscriptionStatus, TRIAL_SUBSCRIPTION_STATUSES } from "./subscription-status";

const DAY_MS = 24 * 60 * 60 * 1000;
const PAYING_STATUSES = new Set(["active_paid", "active"]);
const AT_RISK_STATUSES = new Set(["past_due", "grace_period", "grace"]);
const CHURN_FROM = new Set(["active_paid", "active", "past_due", "grace_period", "grace"]);
const CHURN_TO = new Set(["cancelled", "suspended"]);
const TRIAL_STATUSES = new Set<string>(TRIAL_SUBSCRIPTION_STATUSES);

export interface MetricsCompany {
  id: string;
  status: string | null;
  isDemo: boolean;
  billingActive: boolean;
  paypalSubscriptionId: string | null;
  paypalQuantity: number | null;
  activeEmployees: number;
  trialEnd: Date | null;
  createdAt: Date | null;
}

export interface MetricsTransition {
  companyId: string;
  before: string | null;
  after: string | null;
  at: Date;
}

export interface SaasMetrics {
  generatedAt: string;
  mrrCents: number;
  arrCents: number;
  payingCustomers: number;
  activeNotBilled: number;
  pastDueCustomers: number;
  atRiskMrrCents: number;
  activeTrials: number;
  trialsEndingIn7Days: number;
  newCompanies30d: number;
  trialCohort90d: number;
  trialConverted90d: number;
  trialConversionRate90d: number | null;
  churned30d: number;
  churnRate30d: number | null;
  averageRevenuePerCustomerCents: number | null;
}

export function customerMrrCents(c: Pick<MetricsCompany, "paypalQuantity" | "activeEmployees">): number {
  if (c.paypalQuantity != null && Number.isFinite(c.paypalQuantity) && c.paypalQuantity > 0) {
    return Math.round(c.paypalQuantity * PAYPAL_UNIT_CENTS);
  }
  return monthlyTotalCents(c.activeEmployees);
}

function isBilled(c: MetricsCompany): boolean {
  return c.billingActive || !!c.paypalSubscriptionId;
}

function ratio(n: number, d: number): number | null {
  return d > 0 ? Math.round((n / d) * 1000) / 1000 : null;
}

export function computeSaasMetrics(
  companies: MetricsCompany[],
  transitions: MetricsTransition[],
  now: Date = new Date(),
): SaasMetrics {
  const real = companies.filter((c) => !c.isDemo);
  const nowMs = now.getTime();

  let mrr = 0;
  let paying = 0;
  let activeNotBilled = 0;
  let pastDue = 0;
  let atRisk = 0;
  let activeTrials = 0;
  let endingSoon = 0;
  let newCompanies = 0;
  let cohort = 0;
  let converted = 0;
  const payingIds = new Set<string>();

  for (const c of real) {
    const status = normalizeSubscriptionStatus(c.status);
    if (PAYING_STATUSES.has(status)) {
      if (isBilled(c)) {
        paying += 1;
        payingIds.add(c.id);
        mrr += customerMrrCents(c);
      } else {
        activeNotBilled += 1;
      }
    } else if (AT_RISK_STATUSES.has(status)) {
      pastDue += 1;
      atRisk += customerMrrCents(c);
    } else if (TRIAL_STATUSES.has(status)) {
      const endMs = c.trialEnd ? c.trialEnd.getTime() : null;
      if (endMs == null || endMs > nowMs) {
        activeTrials += 1;
        if (endMs != null && endMs - nowMs <= 7 * DAY_MS) endingSoon += 1;
      }
    }
    if (c.createdAt && nowMs - c.createdAt.getTime() <= 30 * DAY_MS && c.createdAt.getTime() <= nowMs) {
      newCompanies += 1;
    }
    if (c.trialEnd) {
      const endMs = c.trialEnd.getTime();
      if (endMs <= nowMs && nowMs - endMs <= 90 * DAY_MS) {
        cohort += 1;
        if (payingIds.has(c.id)) converted += 1;
      }
    }
  }

  const realIds = new Set(real.map((c) => c.id));
  const churnedIds = new Set<string>();
  for (const t of transitions) {
    if (!realIds.has(t.companyId)) continue;
    const age = nowMs - t.at.getTime();
    if (age < 0 || age > 30 * DAY_MS) continue;
    const from = normalizeSubscriptionStatus(t.before);
    const to = normalizeSubscriptionStatus(t.after);
    if (CHURN_FROM.has(from) && CHURN_TO.has(to)) churnedIds.add(t.companyId);
  }
  // A company that churned and has since come back is not counted as churned.
  for (const id of payingIds) churnedIds.delete(id);
  const churned = churnedIds.size;

  return {
    generatedAt: now.toISOString(),
    mrrCents: mrr,
    arrCents: mrr * 12,
    payingCustomers: paying,
    activeNotBilled,
    pastDueCustomers: pastDue,
    atRiskMrrCents: atRisk,
    activeTrials,
    trialsEndingIn7Days: endingSoon,
    newCompanies30d: newCompanies,
    trialCohort90d: cohort,
    trialConverted90d: converted,
    trialConversionRate90d: ratio(converted, cohort),
    churned30d: churned,
    churnRate30d: ratio(churned, paying + churned),
    averageRevenuePerCustomerCents: paying > 0 ? Math.round(mrr / paying) : null,
  };
}

function toDate(v: unknown): Date | null {
  if (v == null) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Platform-wide (global admin) read. Never exposed to tenant users. */
export async function loadSaasMetrics(now: Date = new Date()): Promise<SaasMetrics> {
  const companiesRes = await db.execute(sql`
    SELECT c.id, c.subscription_status, c.is_demo, c.billing_active,
           c.paypal_subscription_id, c.paypal_quantity, c.trial_end, c.created_at,
           COALESCE(w.active_count, 0) AS active_employees
    FROM companies c
    LEFT JOIN (
      SELECT company_id, COUNT(*)::int AS active_count
      FROM workers
      WHERE status = 'active'
      GROUP BY company_id
    ) w ON w.company_id = c.id
  `);
  const transitionsRes = await db.execute(sql`
    SELECT company_id, before_value, after_value, created_at
    FROM authorization_audit_log
    WHERE change_type = 'lifecycle_transition'
      AND company_id IS NOT NULL
      AND created_at >= NOW() - INTERVAL '31 days'
  `);
  const companies: MetricsCompany[] = (companiesRes.rows as any[]).map((r) => ({
    id: String(r.id),
    status: r.subscription_status ?? null,
    isDemo: r.is_demo === true,
    billingActive: r.billing_active === true,
    paypalSubscriptionId: r.paypal_subscription_id ?? null,
    paypalQuantity: r.paypal_quantity == null ? null : Number(r.paypal_quantity),
    activeEmployees: Number(r.active_employees) || 0,
    trialEnd: toDate(r.trial_end),
    createdAt: toDate(r.created_at),
  }));
  const transitions: MetricsTransition[] = (transitionsRes.rows as any[])
    .map((r) => ({
      companyId: String(r.company_id),
      before: r.before_value ?? null,
      after: r.after_value ?? null,
      at: toDate(r.created_at),
    }))
    .filter((t): t is MetricsTransition => t.at != null);
  return computeSaasMetrics(companies, transitions, now);
}
