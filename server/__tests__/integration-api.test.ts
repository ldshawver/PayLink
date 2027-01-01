/**
 * Sister-product integration API (LUXit.app, MyOrder.fun). No network, no database.
 * Run: npx tsx server/__tests__/integration-api.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import crypto from "node:crypto";
import {
  evaluateIntegrationKey, extractIntegrationKey, hashIntegrationKey, parsePage,
  toIntegrationWorker, toIntegrationCustomer, toIntegrationInvoice,
  INTEGRATION_PAGE_MAX, INTEGRATION_PAGE_DEFAULT, type KeyRow,
} from "../integration-api.js";

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓  ${name}`); passed++; }
  catch (err: any) { console.error(`  ✗  ${name}\n       ${err?.message || err}`); failed++; }
}

const key = (p: Partial<KeyRow> = {}): KeyRow => ({
  id: "k1", companyId: "c1", productName: "LUXit", isActive: true, revokedAt: null, keyHash: "h", ...p,
});

test("reads the key from X-API-Key or a Bearer header, nothing else", () => {
  assert.equal(extractIntegrationKey({ "x-api-key": " pk_abc " }), "pk_abc");
  assert.equal(extractIntegrationKey({ authorization: "Bearer pk_xyz" }), "pk_xyz");
  assert.equal(extractIntegrationKey({ authorization: "Basic abc" }), null);
  assert.equal(extractIntegrationKey({}), null);
});

test("hash is sha256 hex, same as the product key creator", () => {
  assert.equal(hashIntegrationKey("pk_test"), crypto.createHash("sha256").update("pk_test").digest("hex"));
});

test("unknown, legacy (no hash), disabled and revoked keys are refused", () => {
  assert.deepEqual(evaluateIntegrationKey(undefined, "active_paid"), { ok: false, status: 401, code: "INVALID_KEY", message: "Invalid API key" });
  assert.equal((evaluateIntegrationKey(key({ keyHash: null }), "active_paid") as any).status, 401);
  assert.equal((evaluateIntegrationKey(key({ isActive: false }), "active_paid") as any).code, "KEY_DISABLED");
  assert.equal((evaluateIntegrationKey(key({ revokedAt: new Date() }), "active_paid") as any).code, "KEY_DISABLED");
});

test("active, trial, grace and past-due accounts can read; suspended, cancelled and expired cannot", () => {
  for (const s of ["active_paid", "active", "trial_active", "trialing", "grace_period", "past_due", null]) {
    assert.deepEqual(evaluateIntegrationKey(key(), s as any), { ok: true }, String(s));
  }
  for (const s of ["suspended", "cancelled", "canceled", "trial_expired"]) {
    assert.equal((evaluateIntegrationKey(key(), s) as any).code, "ACCOUNT_INACTIVE", s);
  }
});

test("page size defaults, caps and ignores junk", () => {
  assert.deepEqual(parsePage({}), { limit: INTEGRATION_PAGE_DEFAULT, offset: 0 });
  assert.deepEqual(parsePage({ limit: "5000", offset: "10" }), { limit: INTEGRATION_PAGE_MAX, offset: 10 });
  assert.deepEqual(parsePage({ limit: "-3", offset: "abc" }), { limit: INTEGRATION_PAGE_DEFAULT, offset: 0 });
  assert.deepEqual(parsePage({ limit: ["7", "9"] }), { limit: 7, offset: 0 });
});

test("worker projection never carries pay, SSN, birth date, address or PIN", () => {
  const out = toIntegrationWorker({
    id: "w1", firstName: "A", lastName: "B", email: "a@x.com", workEmail: "a@work.com", payRate: "55", ssn: "123-45-6789",
    birthDate: "1990-01-01", address: "1 Main", pin: "1234", jobTitle: "Cook", status: "active", homePhone: "555",
  });
  assert.equal(out.email, "a@work.com");
  const json = JSON.stringify(out);
  for (const bad of ["payRate", "ssn", "123-45-6789", "birthDate", "1 Main", "pin", "1234", "homePhone"]) {
    assert.ok(!json.includes(bad), `leaked ${bad}`);
  }
});

test("customer and invoice projections leave out tax ids, addresses and notes", () => {
  const c = JSON.stringify(toIntegrationCustomer({ id: "c", customerName: "N", taxId: "99-999", billingAddress: "2 Elm", notes: "secret" }));
  for (const bad of ["taxId", "99-999", "2 Elm", "secret"]) assert.ok(!c.includes(bad), `customer leaked ${bad}`);
  const i = toIntegrationInvoice({ id: "i", invoiceNumber: "INV-1", status: "sent", totalAmount: "10", internalNotes: "hush", notes: "n" });
  assert.equal(i.invoiceNumber, "INV-1");
  const ij = JSON.stringify(i);
  for (const bad of ["internalNotes", "hush"]) assert.ok(!ij.includes(bad), `invoice leaked ${bad}`);
});

test("every /api/v1/integration route is GET, rate limited and key-authenticated", () => {
  const src = readFileSync(new URL("../routes.ts", import.meta.url), "utf8");
  const lines = src.split("\n").filter((l) => l.includes('"/api/v1/integration/'));
  assert.ok(lines.length >= 4, "expected the integration routes");
  for (const l of lines) {
    assert.match(l, /app\.get\(/, l);
    assert.match(l, /integrationApiRateLimit, requireIntegrationKey,/, l);
  }
  assert.match(src, /req\.method === "GET" && req\.path\.startsWith\("\/v1\/integration\/"\)/);
});

test("integration queries all filter by company_id", () => {
  const src = readFileSync(new URL("../integration-api.ts", import.meta.url), "utf8");
  const selects = src.match(/db\.select\(\)\.from\((workers|customers|invoices)\)[^;]*/g) || [];
  assert.equal(selects.length, 3);
  for (const s of selects) assert.match(s, /companyId|where\)/);
  assert.match(src, /eq\(invoices\.companyId, companyId\)/);
  assert.ok(!/getProductApiKeyByKey/.test(src), "must not accept legacy raw keys");
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
