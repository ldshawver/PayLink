type TaxRun = { periodEnd?: string | null; payDate?: string | null; status?: string | null; voidedAt?: unknown; reversedAt?: unknown };
type TaxItem = { workerId: string; grossPay?: string | null; deductions?: string | null; netPay?: string | null };

function inTaxPeriod(date: string | null | undefined, year: number, quarter?: string) {
  if (!date?.startsWith(`${year}-`)) return false;
  const month = Number(date.slice(5, 7));
  return month >= 1 && month <= 12 && (!quarter || Math.ceil(month / 3) === Number(quarter.slice(1)));
}

export function paidTaxRuns<T extends TaxRun>(runs: T[], year: number, quarter?: string) {
  return runs.filter(run =>
    run.status === "paid" && !run.voidedAt && !run.reversedAt && inTaxPeriod(run.payDate, year, quarter),
  );
}

export function contractorPreviewRuns<T extends TaxRun>(runs: T[], year: number, quarter?: string) {
  return runs.filter(run =>
    (run.status === "approved" || run.status === "processed" || run.status === "paid") &&
    !run.voidedAt && !run.reversedAt && inTaxPeriod(run.payDate ?? run.periodEnd, year, quarter),
  );
}

function cents(value: string | null | undefined) {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) throw new Error("Invalid recorded payroll amount");
  return Math.round(amount * 100);
}

export function paidTaxTotals(items: TaxItem[]) {
  const totals = new Map<string, { grossCents: number; deductionCents: number; netCents: number }>();
  for (const item of items) {
    const total = totals.get(item.workerId) ?? { grossCents: 0, deductionCents: 0, netCents: 0 };
    total.grossCents += cents(item.grossPay);
    total.deductionCents += cents(item.deductions);
    total.netCents += cents(item.netPay);
    totals.set(item.workerId, total);
  }
  return Array.from(totals, ([workerId, values]) => ({ workerId, ...values }));
}
