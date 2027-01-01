/**
 * Whole-company data export: masking and route wiring. No network, no database.
 * Run: npx tsx server/__tests__/company-data-export.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { maskExportValue, maskExportRow, shouldSkipTable } from "../company-data-export.js";

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓  ${name}`); passed++; }
  catch (err: any) { console.error(`  ✗  ${name}\n       ${err?.message || err}`); failed++; }
}

test("secrets are removed", () => {
  for (const col of ["password", "password_hash", "pin", "pin_hash", "api_key", "key_hash", "hmac_secret", "mfa_secret", "reset_token", "encrypted_ssn", "private_key", "file_data",
    "documenso_signing_url", "signature_url", "raw_response", "enc_iv", "enc_tag", "code_lookup_hash"]) {
    assert.equal(maskExportValue(col, "abc123456"), "[removed]", col);
  }
});

test("identity and bank numbers keep only the last 4", () => {
  assert.equal(maskExportValue("ssn", "123-45-6789"), "****6789");
  assert.equal(maskExportValue("account_number", "000123456789"), "****6789");
  assert.equal(maskExportValue("routing_number", "121000358"), "****0358");
  assert.equal(maskExportValue("bank_account", "000123456789"), "****6789");
  assert.equal(maskExportValue("bank_transit", "121000358"), "****0358");
  assert.equal(maskExportValue("bank_account_type", "checking"), "checking");
  assert.equal(maskExportValue("tax_id", "12 3456789"), "****6789");
  assert.equal(maskExportValue("ein", "123"), "****");
});

test("ordinary business data is left as is", () => {
  const row = { id: "w1", first_name: "Ana", email: "a@x.com", pay_rate: "25.00", company_id: "c1", hire_date: "2026-01-01", spinning: "yes", opinion: "ok" };
  assert.deepEqual(maskExportRow(row), row);
  assert.equal(maskExportValue("ssn", null), null);
});

test("session, token, credential and key tables are skipped whole", () => {
  for (const t of ["companies", "user_sessions", "password_reset_tokens", "product_api_keys", "provider_credentials", "company_webhook_configs", "mfa_backup_codes", "email_verification_tokens"]) {
    assert.ok(shouldSkipTable(t), t);
  }
  for (const t of ["workers", "invoices", "time_entries", "expenses", "customers", "payroll_runs"]) {
    assert.ok(!shouldSkipTable(t), t);
  }
});

test("route takes the company from the session, is owner/admin only, rate limited and logged", () => {
  const src = readFileSync(new URL("../routes.ts", import.meta.url), "utf8");
  const start = src.indexOf('app.get("/api/company/data-export"');
  assert.ok(start > 0, "route missing");
  const body = src.slice(start, start + 2000);
  assert.match(body, /requireAuth, requireRole\("admin", "tenant_owner"\), companyExportRateLimit/);
  assert.match(body, /buildCompanyExport\(user\.companyId\)/);
  assert.ok(!/req\.(query|body|params)/.test(body.split("res.send")[0]), "must not read company from the request");
  assert.match(body, /writePrivacyAuditLog\(/);
  assert.match(body, /changeType: "company_data_export"/);
});

test("export query is always filtered by company_id and uses a safe table identifier", () => {
  const src = readFileSync(new URL("../company-data-export.ts", import.meta.url), "utf8");
  assert.match(src, /WHERE company_id = \$\{companyId\} LIMIT/);
  assert.match(src, /\^\[a-z_\]\[a-z0-9_\]\*\$/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
