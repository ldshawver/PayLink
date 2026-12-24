/**
 * Company scope for new invoices and invoice templates. No database.
 * Run: npx tsx server/__tests__/create-company-scope.test.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decideCreateCompanyScope, referenceBelongsToCompany } from "../auth/create-company-scope.js";

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓  ${name}`); passed++; }
  catch (err: any) { console.error(`  ✗  ${name}\n       ${err?.message || err}`); failed++; }
}

test("tenant user creates in their own company when the body names none", () => {
  const d = decideCreateCompanyScope({ isPlatformUser: false, userCompanyId: "c1", bodyCompanyId: undefined, noun: "an invoice" });
  assert.deepEqual(d, { ok: true, companyId: "c1", platformActing: false });
});
test("tenant user naming their own company is fine", () => {
  const d = decideCreateCompanyScope({ isPlatformUser: false, userCompanyId: "c1", bodyCompanyId: "c1", noun: "an invoice" });
  assert.equal(d.ok, true);
});
test("tenant user naming another company is refused, never honored", () => {
  const d = decideCreateCompanyScope({ isPlatformUser: false, userCompanyId: "c1", bodyCompanyId: "c2", noun: "an invoice" });
  assert.equal(d.ok, false);
  if (!d.ok) { assert.equal(d.status, 403); assert.equal(d.error, "COMPANY_MISMATCH"); }
});
test("tenant user with no company is refused", () => {
  const d = decideCreateCompanyScope({ isPlatformUser: false, userCompanyId: null, bodyCompanyId: "c2", noun: "an invoice" });
  assert.equal(d.ok, false);
  if (!d.ok) assert.equal(d.status, 400);
});
test("platform user must name a company", () => {
  const none = decideCreateCompanyScope({ isPlatformUser: true, userCompanyId: null, bodyCompanyId: "  ", noun: "an invoice" });
  assert.equal(none.ok, false);
  const named = decideCreateCompanyScope({ isPlatformUser: true, userCompanyId: null, bodyCompanyId: "c9", noun: "an invoice" });
  assert.deepEqual(named, { ok: true, companyId: "c9", platformActing: true });
});
test("non-string body companyId is ignored", () => {
  const d = decideCreateCompanyScope({ isPlatformUser: false, userCompanyId: "c1", bodyCompanyId: { id: "c2" }, noun: "an invoice" });
  assert.deepEqual(d, { ok: true, companyId: "c1", platformActing: false });
});
test("references must be in the same company", () => {
  assert.equal(referenceBelongsToCompany(undefined, undefined, "c1"), true);
  assert.equal(referenceBelongsToCompany("", null, "c1"), true);
  assert.equal(referenceBelongsToCompany("cust1", { companyId: "c1" }, "c1"), true);
  assert.equal(referenceBelongsToCompany("cust1", { companyId: "c2" }, "c1"), false);
  assert.equal(referenceBelongsToCompany("cust1", undefined, "c1"), false);
});

const routes = fs.readFileSync(path.resolve(process.cwd(), "server/routes.ts"), "utf8");
function handler(method: string, route: string): string {
  const start = routes.indexOf(`app.${method}("${route}"`);
  assert.ok(start >= 0, `${method.toUpperCase()} ${route} not found`);
  const next = routes.indexOf("\n  app.", start + 10);
  return routes.slice(start, next < 0 ? undefined : next);
}
test("POST /api/invoices resolves its company server-side and checks references", () => {
  const h = handler("post", "/api/invoices");
  assert.match(h, /resolveCreateCompanyId\(req, res, "an invoice"/);
  assert.match(h, /invoiceReferencesValid\(res, invoiceData, companyId\)/);
  assert.match(h, /createInvoice\(\{ \.\.\.invoiceData, companyId \}/);
  assert.doesNotMatch(h, /createInvoice\(invoiceData\)/);
});
test("PATCH /api/invoices/:id cannot move an invoice or point it at another company", () => {
  const h = handler("patch", "/api/invoices/:id");
  assert.match(h, /stripOwnershipFields\(rawInvoiceData/);
  assert.match(h, /invoiceReferencesValid\(res, invoiceData, existing\.companyId\)/);
});
test("POST /api/invoice-templates resolves its company server-side", () => {
  const h = handler("post", "/api/invoice-templates");
  assert.match(h, /resolveCreateCompanyId\(req, res, "an invoice template"/);
  assert.doesNotMatch(h, /createInvoiceTemplate\(req\.body\)/);
});

console.log(`\n  ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
