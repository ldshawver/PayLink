/**
 * Trial reminder timing and copy. No network, no database.
 * Run: npx tsx server/__tests__/trial-reminders.test.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { escapeHtml, trialReminderCopy, trialReminderStage } from "../trial-reminders.js";

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓  ${name}`); passed++; }
  catch (err: any) { console.error(`  ✗  ${name}\n       ${err?.message || err}`); failed++; }
}

const now = new Date("2026-12-17T12:00:00Z");
const inDays = (d: number) => new Date(now.getTime() + d * 24 * 60 * 60 * 1000);

test("more than 7 days left sends nothing", () => {
  assert.equal(trialReminderStage(inDays(10), now), null);
  assert.equal(trialReminderStage(inDays(7.5), now), null);
});
test("7, 3 and 1 day stages", () => {
  assert.equal(trialReminderStage(inDays(7), now), 7);
  assert.equal(trialReminderStage(inDays(5), now), 7);
  assert.equal(trialReminderStage(inDays(3), now), 3);
  assert.equal(trialReminderStage(inDays(2.5), now), 3);
  assert.equal(trialReminderStage(inDays(2), now), 3);
  assert.equal(trialReminderStage(inDays(1), now), 1);
  assert.equal(trialReminderStage(inDays(0.2), now), 1);
});
test("ended, missing or invalid trial end sends nothing", () => {
  assert.equal(trialReminderStage(inDays(-1), now), null);
  assert.equal(trialReminderStage(now, now), null);
  assert.equal(trialReminderStage(null, now), null);
  assert.equal(trialReminderStage("not a date", now), null);
});
test("copy names the date, the price and escapes the company name", () => {
  const copy = trialReminderCopy(3, "<b>Acme</b> & Co", new Date("2026-12-20T00:00:00Z"));
  assert.equal(copy.title, "Your MyPayLink trial ends in 3 days");
  assert.match(copy.body, /&lt;b&gt;Acme&lt;\/b&gt; &amp; Co/);
  assert.match(copy.body, /December 20, 2026/);
  assert.match(copy.body, /\$29 a month plus \$4 per active employee/);
  assert.equal(trialReminderCopy(1, "Acme", new Date("2026-12-18T00:00:00Z")).title, "Your MyPayLink trial ends tomorrow");
});
test("escapeHtml covers quotes", () => {
  assert.equal(escapeHtml(`"x' `), "&quot;x&#39; ");
});

test("0053 is applied only by the migration workflow, never at app startup", () => {
  const index = fs.readFileSync("server/index.ts", "utf8");
  assert.equal(index.includes("trial_reminder_log"), false, "server/index.ts must not create trial_reminder_log");
  const migration = fs.readFileSync("migrations/0053_trial_reminder_log.sql", "utf8");
  assert.match(migration, /^BEGIN;$/m);
  assert.match(migration, /run as the app table owner/);
  assert.match(migration, /INSERT INTO paylink_migrations\.applied \(version, name\)\s+VALUES \('0053'/);
  assert.doesNotMatch(migration.replace(/--.*$/gm, ""), /\b(DROP|TRUNCATE|DELETE)\b/i);
});
test("the reminder run checks the 0053 ledger row before touching any table", () => {
  const src = fs.readFileSync("server/trial-reminders.ts", "utf8");
  const body = src.slice(src.indexOf("export async function runTrialReminders"));
  const guard = body.indexOf("trialRemindersReady()");
  assert.ok(guard > 0 && guard < body.indexOf("db.execute"), "runTrialReminders must check trialRemindersReady() first");
  assert.match(src, /version = '0053'/);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
