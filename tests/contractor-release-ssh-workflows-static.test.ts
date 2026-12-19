import fs from "node:fs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// appleboy/ssh-action's script_stop injects this guard after every script line.
const stopGuard = "DRONE_SSH_PREV_COMMAND_EXIT_CODE=$? ; if [ $DRONE_SSH_PREV_COMMAND_EXIT_CODE -ne 0 ]; then exit $DRONE_SSH_PREV_COMMAND_EXIT_CODE; fi;";
const inject = (script: string) =>
  script.split("\n").flatMap((line) => (line.trim() ? [line, stopGuard] : [line])).join("\n");
const run = (script: string) => spawnSync("bash", ["-c", script], { encoding: "utf8" });

// Regression proof: with the guard, a multi-line else branch exits 1 before any output.
const sample = 'set -Eeuo pipefail\nT="staging"\nif [ "$T" = "production" ]; then\n  P=a\nelse\n  P=b\nfi\necho "reached $P"';
assert.equal(run(sample).stdout.trim(), "reached b");
const injected = run(inject(sample));
assert.equal(injected.status, 1);
assert.equal(injected.stdout, "", "script_stop silently exits inside the else branch");

for (const file of [
  ".github/workflows/rehearse-contractor-workflow.yml",
  ".github/workflows/apply-contractor-workflow-migrations.yml",
]) {
  const workflow = fs.readFileSync(file, "utf8");
  assert.match(workflow, /appleboy\/ssh-action@/, `${file} uses ssh-action`);
  assert.match(workflow, /^\s+script_stop: false$/m, `${file} must not use script_stop (it has multi-line else branches)`);
  assert.doesNotMatch(workflow, /^\s+script_stop: true$/m);
  assert.match(workflow, /script: \|\n\s+set -Eeuo pipefail\n/, `${file} script must start with set -Eeuo pipefail`);
}

// 0037-0040 never record themselves (no environment's ledger lists them): the
// apply workflow applies (IF NOT EXISTS) and records them only after the verified backup.
const apply = fs.readFileSync(".github/workflows/apply-contractor-workflow-migrations.yml", "utf8");
const backfill = apply.indexOf("for v in 0037 0038 0039 0040; do\n              HAS \"$v\" && continue");
assert.ok(backfill > 0, "0037-0040 backfill loop present");
assert.ok(backfill > apply.indexOf("backup verified"), "0037-0040 backfill runs after the verified backup");
assert.ok(backfill < apply.indexOf("for v in 0041 0042"), "0037-0040 recorded before 0041 (which requires 0037)");
for (const v of ["0037", "0038", "0039", "0040"]) {
  const sql = fs.readFileSync(fs.readdirSync("migrations").map((f) => `migrations/${f}`).find((f) => f.startsWith(`migrations/${v}_`))!, "utf8");
  const stmts = sql.replace(/--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean);
  for (const stmt of stmts) assert.match(stmt, /IF NOT EXISTS/i, `${v} must stay idempotent: ${stmt.slice(0, 60)}`);
}
// 0051-0054 (contractor tax forms, PayPal seat sync, trial reminder log, background job
// health) are applied only after the verified backup, only when the tag carries them,
// and only once. The app never applies them at startup.
const lateLoop = apply.indexOf("for v in 0051 0052 0053 0054; do");
assert.ok(lateLoop > apply.indexOf("backup verified"), "0051-0054 run after the verified backup");
assert.match(apply, /grep -q "\^migrations\/\$\{v\}_"; then HAS "\$v" \|\| apply "\$v"; fi/);
assert.match(apply, /0051 contractor_tax_documents/);
assert.match(apply, /0052 companies\.paypal_pending_quantity/);
assert.match(apply, /0053 trial_reminder_log/);
assert.match(apply, /0054 background_job_health/);
const startup = fs.readFileSync("server/index.ts", "utf8");
for (const obj of ["contractor_tax_documents", "paypal_pending_quantity", "paypal_revision_approve_url", "paypal_seat_synced_at", "trial_reminder_log", "background_job_health"]) {
  assert.equal(startup.includes(obj), false, `server/index.ts must not create ${obj}; the migration workflow applies it after its backup`);
}
assert.match(apply, /0041 blocker, duplicate \(company_id, employee_number\) pairs/);

console.log("PASS: contractor release SSH workflows do not use script_stop; 0037-0040 backfill is idempotent and backup-gated");
