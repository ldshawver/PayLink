/**
 * Platform business metrics (MRR, trials, conversion, churn). No network, no database.
 * Run: npx tsx server/__tests__/saas-metrics.test.ts
 */
import assert from "node:assert/strict";
import { computeSaasMetrics, customerMrrCents, type MetricsCompany } from "../saas-metrics.js";

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓  ${name}`); passed++; }
  catch (err: any) { console.error(`  ✗  ${name}\n       ${err?.message || err}`); failed++; }
}

const now = new Date("2026-12-17T12:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 24 * 60 * 60 * 1000);
const inDays = (d: number) => new Date(now.getTime() + d * 24 * 60 * 60 * 1000);

function co(p: Partial<MetricsCompany> & { id: string }): MetricsCompany {
  return {
    status: "active_paid", isDemo: false, billingActive: true, paypalSubscriptionId: null,
    paypalQuantity: null, activeEmployees: 0, trialEnd: null, createdAt: daysAgo(400), ...p,
  };
}

test("customer MRR uses the PayPal quantity, else list price", () => {
  assert.equal(customerMrrCents({ paypalQuantity: 45, activeEmployees: 99 }), 4500);
  assert.equal(customerMrrCents({ paypalQuantity: null, activeEmployees: 4 }), 2900 + 4 * 400);
  assert.equal(customerMrrCents({ paypalQuantity: 0, activeEmployees: 0 }), 2900);
});

test("MRR counts billed active companies and skips demo and unbilled ones", () => {
  const m = computeSaasMetrics([
    co({ id: "a", paypalQuantity: 37 }),
    co({ id: "b", billingActive: false, paypalSubscriptionId: "I-1", activeEmployees: 1 }),
    co({ id: "c", billingActive: false }),
    co({ id: "d", isDemo: true, paypalQuantity: 1000 }),
  ], [], now);
  assert.equal(m.payingCustomers, 2);
  assert.equal(m.mrrCents, 3700 + 3300);
  assert.equal(m.arrCents, (3700 + 3300) * 12);
  assert.equal(m.activeNotBilled, 1);
  assert.equal(m.averageRevenuePerCustomerCents, 3500);
});

test("past due and grace period count as at-risk revenue, not MRR", () => {
  const m = computeSaasMetrics([
    co({ id: "a", status: "past_due", paypalQuantity: 33 }),
    co({ id: "b", status: "grace_period", activeEmployees: 0 }),
  ], [], now);
  assert.equal(m.mrrCents, 0);
  assert.equal(m.pastDueCustomers, 2);
  assert.equal(m.atRiskMrrCents, 3300 + 2900);
});

test("active trials and trials ending within 7 days", () => {
  const m = computeSaasMetrics([
    co({ id: "a", status: "trial_active", trialEnd: inDays(3) }),
    co({ id: "b", status: "trialing", trialEnd: inDays(20) }),
    co({ id: "c", status: "trial", trialEnd: daysAgo(1) }),
    co({ id: "d", status: "trial_active", trialEnd: inDays(2), isDemo: true }),
  ], [], now);
  assert.equal(m.activeTrials, 2);
  assert.equal(m.trialsEndingIn7Days, 1);
});

test("trial conversion uses trials that ended in the last 90 days", () => {
  const m = computeSaasMetrics([
    co({ id: "a", trialEnd: daysAgo(10) }),
    co({ id: "b", status: "trial_expired", trialEnd: daysAgo(20) }),
    co({ id: "c", status: "trial_expired", trialEnd: daysAgo(200) }),
    co({ id: "d", status: "cancelled", trialEnd: daysAgo(5) }),
  ], [], now);
  assert.equal(m.trialCohort90d, 3);
  assert.equal(m.trialConverted90d, 1);
  assert.equal(m.trialConversionRate90d, 0.333);
});

test("churn counts paying-to-cancelled transitions in the last 30 days, once per company", () => {
  const m = computeSaasMetrics([
    co({ id: "a" }),
    co({ id: "b", status: "cancelled" }),
    co({ id: "c", status: "suspended" }),
    co({ id: "d", status: "cancelled" }),
    co({ id: "e" }),
    co({ id: "f", status: "trial_expired" }),
  ], [
    { companyId: "b", before: "active_paid", after: "cancelled", at: daysAgo(3) },
    { companyId: "b", before: "past_due", after: "canceled", at: daysAgo(2) },
    { companyId: "c", before: "grace_period", after: "suspended", at: daysAgo(10) },
    { companyId: "d", before: "active_paid", after: "cancelled", at: daysAgo(45) },
    { companyId: "e", before: "active_paid", after: "suspended", at: daysAgo(5) },
    { companyId: "f", before: "trial_active", after: "trial_expired", at: daysAgo(1) },
    { companyId: "zz", before: "active_paid", after: "cancelled", at: daysAgo(1) },
  ], now);
  // b and c churned; d is too old; e came back and pays now; f was never paying; zz is unknown.
  assert.equal(m.churned30d, 2);
  assert.equal(m.payingCustomers, 2);
  assert.equal(m.churnRate30d, 0.5);
});

test("empty platform gives zeros and no rates", () => {
  const m = computeSaasMetrics([], [], now);
  assert.equal(m.mrrCents, 0);
  assert.equal(m.trialConversionRate90d, null);
  assert.equal(m.churnRate30d, null);
  assert.equal(m.averageRevenuePerCustomerCents, null);
});

console.log(`\n  ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
