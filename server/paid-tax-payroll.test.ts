import assert from "node:assert/strict";
import { test } from "node:test";
import { paidTaxRuns, paidTaxTotals } from "./paid-tax-payroll";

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
