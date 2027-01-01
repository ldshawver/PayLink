/**
 * Demo "start over", demo-safe background reminders and which demo writes are open.
 * No network, no database.
 * Run: npx tsx server/__tests__/demo-playable.test.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); console.log(`  ✓  ${name}`); passed++; }
  catch (err: any) { console.error(`  ✗  ${name}\n       ${err?.message || err}`); failed++; }
}

const read = (p: string) => fs.readFileSync(path.resolve(process.cwd(), p), "utf8");
const routes = read("server/routes.ts");
function handler(method: string, route: string): string {
  const start = routes.indexOf(`app.${method}("${route}"`);
  assert.ok(start >= 0, `${method.toUpperCase()} ${route} not found`);
  const next = routes.indexOf("\n  app.", start + 10);
  return routes.slice(start, next < 0 ? undefined : next);
}

async function main() {
  await test("the only path that queues a welcome email is blocked in the demo", () => {
    assert.match(handler("post", "/api/contractor-onboarding/:id/review").split("async")[0], /blockDemoWrites/);
  });

  await test("contractor reminder scheduler runs demo companies in the demo context", () => {
    const src = read("server/contractor-scheduler.ts");
    assert.match(src, /SELECT id FROM companies WHERE is_demo = TRUE/);
    assert.match(src, /for \(const cid of allCompanies\) \{\s*await runWithDemoContext\(demoCompanyIds\.has\(cid\), async \(\) => \{/);
  });

  await test("POST /api/demo/restart is demo-only, rate limited and deletes nothing", () => {
    const h = handler("post", "/api/demo/restart");
    assert.match(h, /demoProvisionRateLimit, requireCsrfToken/);
    assert.match(h, /req\.session\?\.isDemo !== true/);
    assert.match(h, /status\(403\)/);
    assert.match(h, /WHERE id = \$\{user\.companyId\} AND is_demo = TRUE/);
    assert.doesNotMatch(h, /DELETE/i);
    assert.match(h, /startDemoSession\(req, res\)/);
  });

  await test("POST /api/demo/provision still uses the same session setup", () => {
    assert.match(handler("post", "/api/demo/provision"), /demoProvisionRateLimit, \(req, res\) => startDemoSession\(req, res\)/);
  });

  await test("demo visitors can add, edit and delete customers", () => {
    for (const [m, r] of [["post", "/api/customers"], ["patch", "/api/customers/:id"], ["delete", "/api/customers/:id"]] as const) {
      assert.doesNotMatch(handler(m, r).split("async")[0], /blockDemoWrites/, `${m} ${r}`);
    }
  });

  await test("sending, inviting, payments and vendor access stay blocked in the demo", () => {
    for (const [m, r] of [
      ["post", "/api/invoices/:id/send"], ["post", "/api/invoices/:id/send-reminder"], ["post", "/api/payments"],
      ["post", "/api/vendors"], ["post", "/api/vendors/:id/invite"], ["post", "/api/workers/:id/resend-invite"],
      ["post", "/api/webhook-configs"], ["post", "/api/job-posts"],
    ] as const) {
      assert.match(handler(m, r).split("async")[0], /blockDemoWrites/, `${m} ${r}`);
    }
  });

  await test("demo banner offers Start over and says nothing is sent", () => {
    const banner = read("client/src/components/trial-banner.tsx");
    assert.match(banner, /"\/api\/demo\/restart"/);
    assert.match(banner, /data-testid="button-demo-start-over"/);
    assert.match(banner, /Nothing is sent to real people/);
    assert.doesNotMatch(banner, /Changes won't be saved/);
  });

  console.log(`\n  ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main();
