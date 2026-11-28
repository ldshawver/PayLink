type TaxRun = { payDate?: string | null; status?: string | null; voidedAt?: unknown; reversedAt?: unknown };
type TaxItem = { workerId: string; grossPay?: string | null; deductions?: string | null; netPay?: string | null };

export function paidTaxRuns<T extends TaxRun>(runs: T[], year: number, quarter?: string) {
  const quarterNumber = quarter ? Number(quarter.slice(1)) : 0;
  return runs.filter(run => {
    if (run.status !== "paid" || run.voidedAt || run.reversedAt || !run.payDate?.startsWith(`${year}-`)) return false;
    const month = Number(run.payDate.slice(5, 7));
    return month >= 1 && month <= 12 && (!quarterNumber || Math.ceil(month / 3) === quarterNumber);
  });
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
