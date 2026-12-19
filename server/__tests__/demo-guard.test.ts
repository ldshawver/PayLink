/**
 * Demo outbound guard: demo sessions never reach email, SMS, e-signature or
 * payment providers. No network, no database.
 * Run: npx tsx server/__tests__/demo-guard.test.ts
 */
import assert from "node:assert/strict";
import { DemoOutboundBlockedError, assertNotDemo, demoContextMiddleware, isDemoContext, runWithDemoContext } from "../demo-guard.js";
import { paypalRequest, type PaypalConfig } from "../paypal-client.js";
import { getTransporter, sendViaTwilio } from "../notifications.js";

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); console.log(`  ✓  ${name}`); passed++; }
  catch (err: any) { console.error(`  ✗  ${name}\n       ${err?.message || err}`); failed++; }
}

const config: PaypalConfig = { clientId: "id", clientSecret: "s", apiBase: "https://api-m.sandbox.paypal.com", webhookId: null, planId: "P", live: false };

async function run() {
  await test("outside a request there is no demo context", () => {
    assert.equal(isDemoContext(), false);
    assert.doesNotThrow(() => assertNotDemo("x"));
  });

  await test("the context follows async work inside a demo request", async () => {
    await runWithDemoContext(true, async () => {
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(isDemoContext(), true);
      assert.throws(() => assertNotDemo("PayPal billing"), DemoOutboundBlockedError);
    });
    assert.equal(isDemoContext(), false);
  });

  await test("middleware sets the context from session.isDemo only", async () => {
    const seen: boolean[] = [];
    for (const session of [{ isDemo: true }, { isDemo: false }, undefined]) {
      await new Promise<void>((resolve) => {
        demoContextMiddleware({ session } as any, {} as any, () => { seen.push(isDemoContext()); resolve(); });
      });
    }
    assert.deepEqual(seen, [true, false, false]);
  });

  await test("PayPal requests are refused in a demo before any network call", async () => {
    let calls = 0;
    const fetchImpl = (async () => { calls++; return new Response("{}", { status: 200 }); }) as typeof fetch;
    await runWithDemoContext(true, async () => {
      await assert.rejects(paypalRequest("/v1/billing/subscriptions", { method: "POST", body: {} }, { config, fetchImpl }), DemoOutboundBlockedError);
    });
    assert.equal(calls, 0);
  });

  await test("email in a demo goes to a transport that delivers nothing", async () => {
    await runWithDemoContext(true, async () => {
      const smtp = await getTransporter();
      assert.ok(smtp);
      const info = await smtp!.transporter.sendMail({ from: smtp!.fromAddress, to: "someone@example.com", subject: "s", text: "t" });
      assert.equal(typeof (info as any).message, "string", "JSON transport returns the message instead of sending it");
    });
  });

  await test("SMS in a demo returns without sending", async () => {
    await runWithDemoContext(true, async () => {
      await sendViaTwilio("+15555550123", "Your shift starts at 9");
    });
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}
run();
