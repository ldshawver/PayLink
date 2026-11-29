import assert from "node:assert/strict";
import { test } from "node:test";
import { contractorPreviewRuns, paidTaxRuns, paidTaxTotals } from "./paid-tax-payroll";

test("selects paid, unreversed runs by actual pay year and quarter", () => {
  const runs = [
    { id: "boundary", payDate: "2025-01-02", status: "paid", periodStart: "2024-12-01" },
    { id: "next-year", payDate: "2026-01-02", status: "paid" },
    { id: "unpaid", payDate: "2025-01-02", status: "processed" },
    { id: "void", payDate: "2025-01-02", status: "paid", voidedAt: new Date() },
    { id: "reversed", payDate: "2025-01-02", status: "paid", reversedAt: new Date() },
    { id: "q2", payDate: "2025-04-02", status: "paid" },
  ];
  assert.deepEqual(paidTaxRuns(runs, 2025).map(run => run.id), ["boundary", "q2"]);
  assert.deepEqual(paidTaxRuns(runs, 2025, "Q1").map(run => run.id), ["boundary"]);
});

test("adds recorded gross, deductions and net without consulting current pay rates", () => {
  assert.deepEqual(paidTaxTotals([
    { workerId: "one", grossPay: "123.45", deductions: "10.00", netPay: "113.45" },
    { workerId: "one", grossPay: "0.10", deductions: "0.02", netPay: "0.08" },
  ]), [{ workerId: "one", grossCents: 12355, deductionCents: 1002, netCents: 11353 }]);
});

test("previews approved contractor gross without treating it as paid", () => {
  const runs = [
    { id: "approved", status: "approved", periodEnd: "2025-03-31" },
    { id: "processed", status: "processed", payDate: "2025-03-31" },
    { id: "paid", status: "paid", payDate: "2025-03-31" },
    { id: "draft", status: "draft", periodEnd: "2025-03-31" },
    { id: "void", status: "approved", periodEnd: "2025-03-31", voidedAt: new Date() },
    { id: "reversed", status: "approved", periodEnd: "2025-03-31", reversedAt: new Date() },
    { id: "next-year", status: "approved", periodEnd: "2025-12-31", payDate: "2026-01-01" },
    { id: "q2", status: "approved", periodEnd: "2025-04-01" },
  ];
  assert.deepEqual(contractorPreviewRuns(runs, 2025, "Q1").map(run => run.id), ["approved", "processed", "paid"]);
  assert.deepEqual(contractorPreviewRuns(runs, 2025).map(run => run.id), ["approved", "processed", "paid", "q2"]);
  assert.deepEqual(paidTaxRuns(runs, 2025).map(run => run.id), ["paid"]);
});
