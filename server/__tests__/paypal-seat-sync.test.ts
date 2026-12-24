/**
 * PayPal seat sync decisions and the revise call. No network, no database.
 * Run: npx tsx server/__tests__/paypal-seat-sync.test.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { isPaypalHostedUrl, planSeatRevision, revisePaypalQuantity } from "../paypal-seat-sync.js";
import type { PaypalConfig } from "../paypal-client.js";

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓  ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`  ✗  ${name}`);
    console.error(`       ${err?.message || err}`);
    failed++;
  }
}

const config: PaypalConfig = {
  clientId: "id",
  clientSecret: "secret",
  apiBase: "https://api-m.sandbox.paypal.com",
  webhookId: null,
  planId: "P-1",
  live: false,
};

function fakePaypal(reviseBody: unknown, seen: Array<{ url: string; body?: string }>): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    seen.push({ url: String(url), body: init?.body as string | undefined });
    if (String(url).endsWith("/v1/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
    }
    return new Response(JSON.stringify(reviseBody), { status: 200 });
  }) as typeof fetch;
}

async function run() {
  const base = { subscriptionId: "I-ABC", subscriptionStatus: "active_paid", currentQuantity: 69, pendingQuantity: null };

  await test("no subscription means nothing to revise", () => {
    const plan = planSeatRevision({ ...base, subscriptionId: null, activeEmployees: 12 });
    assert.equal(plan.action, "none");
    assert.equal(plan.action === "none" && plan.reason, "no_subscription");
  });

  await test("trial, suspended and cancelled companies are left alone", () => {
    for (const status of ["trial_active", "suspended", "cancelled", "trial_expired", ""]) {
      const plan = planSeatRevision({ ...base, subscriptionStatus: status, activeEmployees: 12 });
      assert.equal(plan.action, "none", status);
    }
  });

  await test("matching quantity is in sync", () => {
    const plan = planSeatRevision({ ...base, activeEmployees: 10 });
    assert.deepEqual(plan, { action: "none", reason: "in_sync", desiredQuantity: 69 });
  });

  await test("a roster change revises to $29 + $4 per active employee", () => {
    assert.deepEqual(planSeatRevision({ ...base, activeEmployees: 12 }), { action: "revise", desiredQuantity: 77 });
    assert.deepEqual(planSeatRevision({ ...base, activeEmployees: 3 }), { action: "revise", desiredQuantity: 41 });
    assert.deepEqual(planSeatRevision({ ...base, subscriptionStatus: "grace_period", activeEmployees: 0 }), { action: "revise", desiredQuantity: 29 });
  });

  await test("a revision already waiting on approval is not sent again", () => {
    const plan = planSeatRevision({ ...base, pendingQuantity: 77, activeEmployees: 12 });
    assert.deepEqual(plan, { action: "none", reason: "awaiting_approval", desiredQuantity: 77 });
    assert.equal(planSeatRevision({ ...base, pendingQuantity: 77, activeEmployees: 13 }).action, "revise");
  });

  await test("revise posts the quantity to the sandbox and returns the approval link", async () => {
    const seen: Array<{ url: string; body?: string }> = [];
    const result = await revisePaypalQuantity("I-ABC", 77, {
      config,
      fetchImpl: fakePaypal({ links: [{ rel: "approve", href: "https://www.sandbox.paypal.com/webapps/billing/subscriptions/update?ba_token=X" }] }, seen),
    });
    assert.equal(result.approveUrl, "https://www.sandbox.paypal.com/webapps/billing/subscriptions/update?ba_token=X");
    const call = seen.find((s) => s.url.includes("/revise"));
    assert.ok(call, "revise endpoint called");
    assert.match(call!.url, /^https:\/\/api-m\.sandbox\.paypal\.com\/v1\/billing\/subscriptions\/I-ABC\/revise$/);
    assert.deepEqual(JSON.parse(call!.body || "{}"), { quantity: "77" });
  });

  await test("revise without an approval link applies directly", async () => {
    const result = await revisePaypalQuantity("I-ABC", 41, { config, fetchImpl: fakePaypal({ plan_overridden: false }, []) });
    assert.equal(result.approveUrl, null);
  });

  await test("only PayPal https hosts are kept as approval links", () => {
    assert.equal(isPaypalHostedUrl("https://www.paypal.com/x"), true);
    assert.equal(isPaypalHostedUrl("https://www.sandbox.paypal.com/x"), true);
    assert.equal(isPaypalHostedUrl("http://www.paypal.com/x"), false);
    assert.equal(isPaypalHostedUrl("https://paypal.com.evil.example/x"), false);
    assert.equal(isPaypalHostedUrl("javascript:alert(1)"), false);
    assert.equal(isPaypalHostedUrl(null), false);
  });

  await test("a foreign approval link fails the revision instead of being trusted or ignored", async () => {
    await assert.rejects(revisePaypalQuantity("I-ABC", 77, {
      config,
      fetchImpl: fakePaypal({ links: [{ rel: "approve", href: "https://evil.example/approve" }] }, []),
    }), /outside paypal\.com/);
  });

  await test("0052 is applied only by the migration workflow, never at app startup", () => {
    const index = fs.readFileSync("server/index.ts", "utf8");
    for (const col of ["paypal_pending_quantity", "paypal_revision_approve_url", "paypal_seat_synced_at"]) {
      assert.equal(index.includes(col), false, `server/index.ts must not create ${col}`);
    }
    const migration = fs.readFileSync("migrations/0052_paypal_seat_sync.sql", "utf8");
    assert.match(migration, /^BEGIN;$/m);
    assert.match(migration, /run as the app table owner/);
    assert.match(migration, /INSERT INTO paylink_migrations\.applied \(version, name\)\s+VALUES \('0052'/);
    const statements = migration.replace(/--.*$/gm, "");
    assert.doesNotMatch(statements, /\b(DROP|TRUNCATE|DELETE)\b/i);
  });

  await test("the drizzle companies table does not map the 0052 columns (unmigrated databases keep working)", () => {
    const schema = fs.readFileSync("shared/schema.ts", "utf8");
    assert.doesNotMatch(schema, /integer\("paypal_pending_quantity"\)|text\("paypal_revision_approve_url"\)|timestamp\("paypal_seat_synced_at"\)/);
  });

  await test("billing route and webhook read the 0052 columns only behind the readiness check", () => {
    const routes = fs.readFileSync("server/routes.ts", "utf8");
    assert.equal(routes.includes("paypal_pending_quantity"), false);
    assert.equal(routes.includes("paypal_revision_approve_url"), false);
    const src = fs.readFileSync("server/paypal-seat-sync.ts", "utf8");
    for (const fn of ["runPaypalSeatSync", "recordPaypalQuantityFromWebhook", "readPaypalRevision"]) {
      const body = src.slice(src.indexOf(`export async function ${fn}`));
      const firstQuery = body.indexOf("db.execute");
      const guard = body.indexOf("paypalSeatSyncReady()");
      assert.ok(guard > 0 && guard < firstQuery, `${fn} must check paypalSeatSyncReady() before querying`);
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

run();
