/**
 * Background job health: failure streaks, one incident per streak, status view.
 * No network, no database.
 * Run: npx tsx server/__tests__/job-health.test.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  EMPTY_JOB_HEALTH, JOB_FAILURE_THRESHOLD, jobHealthView, nextJobHealth, sanitizeJobError,
  type JobHealthRow,
} from "../workers/job-health.js";

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); console.log(`  ✓  ${name}`); passed++; }
  catch (err: any) { console.error(`  ✗  ${name}\n       ${err?.message || err}`); failed++; }
}

const now = new Date("2026-12-17T12:00:00Z");
const HOUR = 60 * 60 * 1000;

test("a success resets the failure streak", () => {
  const prev = { ...EMPTY_JOB_HEALTH, consecutiveFailures: 2, totalRuns: 5, totalFailures: 2 };
  const r = nextJobHealth(prev, { ok: true }, now);
  assert.equal(r.state.consecutiveFailures, 0);
  assert.equal(r.state.totalRuns, 6);
  assert.equal(r.state.lastSuccessAt, now);
  assert.equal(r.openIncident, false);
  assert.equal(r.recovered, false);
});

test("an incident opens exactly once, on the third failure in a row", () => {
  let state = { ...EMPTY_JOB_HEALTH };
  const opened: number[] = [];
  for (let i = 1; i <= 6; i++) {
    const r = nextJobHealth(state, { ok: false, error: "boom" }, now);
    state = r.state;
    if (r.openIncident) opened.push(i);
  }
  assert.deepEqual(opened, [JOB_FAILURE_THRESHOLD]);
  assert.equal(state.consecutiveFailures, 6);
  assert.equal(state.totalFailures, 6);
  assert.equal(state.lastError, "boom");
});

test("recovery after a streak is reported, and a new streak can open a new incident", () => {
  let state = { ...EMPTY_JOB_HEALTH, consecutiveFailures: JOB_FAILURE_THRESHOLD };
  const r = nextJobHealth(state, { ok: true }, now);
  assert.equal(r.recovered, true);
  state = r.state;
  let opened = 0;
  for (let i = 0; i < JOB_FAILURE_THRESHOLD; i++) {
    const f = nextJobHealth(state, { ok: false, error: "again" }, now);
    state = f.state;
    if (f.openIncident) opened++;
  }
  assert.equal(opened, 1);
});

test("error text hides connection strings and secrets and is capped", () => {
  const msg = sanitizeJobError("connect failed postgres://u:p@h:5432/db token=abc123 " + "x".repeat(900));
  assert.doesNotMatch(msg, /u:p@h/);
  assert.doesNotMatch(msg, /abc123/);
  assert.ok(msg.length <= 500);
});

function row(p: Partial<JobHealthRow>): JobHealthRow {
  return {
    jobName: "J", intervalMs: HOUR, lastStartedAt: null, lastFinishedAt: null, lastSuccessAt: null,
    lastError: null, lastErrorAt: null, lastDurationMs: null, consecutiveFailures: 0, totalRuns: 0, totalFailures: 0, ...p,
  };
}
test("status: not run yet, healthy, failing, overdue", () => {
  assert.equal(jobHealthView(row({}), now).status, "not_run_yet");
  assert.equal(jobHealthView(row({ lastFinishedAt: new Date(now.getTime() - HOUR) }), now).status, "healthy");
  assert.equal(jobHealthView(row({ lastFinishedAt: new Date(now.getTime() - HOUR), consecutiveFailures: 3 }), now).status, "failing");
  assert.equal(jobHealthView(row({ lastFinishedAt: new Date(now.getTime() - 4 * HOUR) }), now).status, "overdue");
});

test("every scheduled run is recorded, success or failure", () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), "server/workers/orchestrator.ts"), "utf8");
  assert.match(src, /recordJobRun\(name, intervalMs, startedAt, \{ ok: true \}\)/);
  assert.match(src, /recordJobRun\(name, intervalMs, startedAt, \{ ok: false, error: msg \}\)/);
});

test("job health is platform-admin only", () => {
  const routes = fs.readFileSync(path.resolve(process.cwd(), "server/routes.ts"), "utf8");
  assert.match(routes, /app\.get\("\/api\/platform\/job-health", requireAuth, requirePlatformAdminRole\(\)/);
});

test("0054 is applied only by the migration workflow, never at app startup", () => {
  const index = fs.readFileSync(path.resolve(process.cwd(), "server/index.ts"), "utf8");
  assert.equal(index.includes("background_job_health"), false, "server/index.ts must not create background_job_health");
  const migration = fs.readFileSync(path.resolve(process.cwd(), "migrations/0054_background_job_health.sql"), "utf8");
  assert.match(migration, /^BEGIN;$/m);
  assert.match(migration, /run as the app table owner/);
  assert.match(migration, /INSERT INTO paylink_migrations\.applied \(version, name\)\s+VALUES \('0054'/);
  assert.doesNotMatch(migration.replace(/--.*$/gm, ""), /\b(DROP|TRUNCATE|DELETE)\b/i);
});
test("recording and the platform read check the 0054 ledger row before touching the table", () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), "server/workers/job-health.ts"), "utf8");
  assert.match(src, /version = '0054'/);
  for (const fn of ["recordJobRun", "listJobHealth"]) {
    const body = src.slice(src.indexOf(`export async function ${fn}`));
    const guard = body.indexOf("jobHealthReady()");
    const firstUse = Math.min(...["db.execute", "loadState("].map((t) => body.indexOf(t)).filter((i) => i >= 0));
    assert.ok(guard > 0 && guard < firstUse, `${fn} must check jobHealthReady() first`);
  }
});

console.log(`\n  ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
