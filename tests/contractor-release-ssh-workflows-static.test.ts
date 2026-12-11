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

// 0037-0040 never record themselves: production must already have them in its
// ledger; only staging may apply (IF NOT EXISTS) and record them.
const apply = fs.readFileSync(".github/workflows/apply-contractor-workflow-migrations.yml", "utf8");
assert.match(apply, /if \[ "\$TARGET" = "production" \]; then\n\s+for v in 0037 0038 0039 0040; do HAS "\$v" \|\| \{ echo "ERROR/);
assert.match(apply, /if \[ "\$TARGET" = "staging" \]; then\n\s+for v in 0037 0038 0039 0040; do/);
assert.ok(apply.indexOf('if [ "$TARGET" = "staging" ]; then') > apply.indexOf("backup verified"), "staging ledger backfill runs after the verified backup");
const rehearse = fs.readFileSync(".github/workflows/rehearse-contractor-workflow.yml", "utf8");
assert.match(rehearse, /\|\| fail "\$v missing from the source ledger"/);

console.log("PASS: contractor release SSH workflows do not use script_stop; only staging backfills 0037-0040");
