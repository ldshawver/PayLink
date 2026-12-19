/**
 * Expense Cut Check funding error + dialog fit static guards.
 * Run: npx tsx tests/expense-cut-check-funding-and-dialog-fit-static.test.ts
 *
 * Proves, by reading source:
 *   - POST /api/expenses/:id/cut-check surfaces ExpenseRuleError thrown by
 *     resolveExpenseCheckContext (e.g. NO_FUNDING_ACCOUNT) with its own status +
 *     message, instead of a generic 500.
 *   - the funding error message points at Payroll → Remittance Sources.
 *   - the Cut Check dialog shows a no-funding notice that links straight to the
 *     Payroll "remittance-sources" tab (a tab id payroll.tsx actually defines),
 *     and disables Cut Check while it shows.
 *   - the shared Dialog / AlertDialog content never exceeds the viewport and
 *     scrolls internally.
 */
import fs from "node:fs";

const routes = fs.readFileSync("server/routes.ts", "utf8");
const client = fs.readFileSync("client/src/pages/expenses.tsx", "utf8");
const payroll = fs.readFileSync("client/src/pages/payroll.tsx", "utf8");
const dialog = fs.readFileSync("client/src/components/ui/dialog.tsx", "utf8");
const alertDialog = fs.readFileSync("client/src/components/ui/alert-dialog.tsx", "utf8");

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean) => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.error(`  ✗ ${name}`); }
};

const start = routes.indexOf('app.post("/api/expenses/:id/cut-check"');
const end = routes.indexOf('app.get("/api/expense-payments/:paymentId/check"', start);
const cutCheck = routes.slice(start, end);
const outerCatch = cutCheck.slice(cutCheck.lastIndexOf("} catch (e: any) {"));

ok("cut-check route found", start > 0 && end > start);
ok("cut-check outer catch maps ExpenseRuleError to its status + message",
  outerCatch.includes("e instanceof ExpenseRuleError") &&
  outerCatch.includes("res.status(e.httpStatus).json({ error: e.code, message: e.message })"));
ok("ExpenseRuleError is handled before the generic 500",
  outerCatch.indexOf("e instanceof ExpenseRuleError") < outerCatch.indexOf('"Failed to issue expense check"'));
ok("funding error message points at Payroll → Remittance Sources",
  routes.includes("Add one in Payroll, on the Remittance Sources tab.") &&
  !routes.includes("Configure a remittance source first."));

ok("payroll page defines the remittance-sources tab",
  payroll.includes('value: "remittance-sources"'));
ok("Cut Check dialog links to /app/payroll?tab=remittance-sources",
  client.includes('href="/app/payroll?tab=remittance-sources"') &&
  client.includes('data-testid="link-cut-check-remittance-sources"'));
ok("Cut Check dialog does not send users to Settings for remittance sources",
  !/notice-cut-check-no-funding[\s\S]{0,600}\/app\/settings/.test(client));
ok("Cut Check is disabled while the company has no funding account",
  client.includes("printCheckNeedsFunding || !printCheckForm.payeeName"));

for (const [name, src] of [["Dialog", dialog], ["AlertDialog", alertDialog]] as const) {
  ok(`${name} content caps height to the viewport`, src.includes("max-h-[calc(100dvh-2rem)]"));
  ok(`${name} content scrolls internally`, src.includes("overflow-y-auto"));
  ok(`${name} content keeps a side margin on phones`, src.includes("w-[calc(100%-1.5rem)] sm:w-full"));
}

console.log(`\n=== ${pass} passed, ${fail} failed ===`);
process.exit(fail === 0 ? 0 : 1);
