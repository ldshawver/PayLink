/**
 * The onboarding tables are created by server startup (server/index.ts), not by
 * a migration. Production was created that way and lacked
 * onboarding_steps.completed_at, so accepting a setup invitation failed there
 * while every database built from shared/schema.ts worked. Every column in the
 * schema must therefore also be created, or added, at startup.
 */
import fs from "node:fs";
import { getTableColumns, getTableName } from "drizzle-orm";
import { onboardingAuditLog, onboardingSteps, workerOnboarding, workerOnboardingDocuments } from "../shared/schema";

const src = fs.readFileSync("server/index.ts", "utf8");
let failed = 0, passed = 0;
for (const table of [workerOnboarding, onboardingSteps, workerOnboardingDocuments, onboardingAuditLog]) {
  const name = getTableName(table);
  const create = new RegExp(`CREATE TABLE IF NOT EXISTS ${name} \\(([\\s\\S]*?)\\n\\s*\\)\``).exec(src)?.[1] ?? "";
  const have = new Set([...create.matchAll(/^\s*([a-z_0-9]+)\s+[A-Z]/gm)].map((m) => m[1]));
  for (const m of src.matchAll(new RegExp(`ALTER TABLE ${name} ADD COLUMN IF NOT EXISTS ([a-z_0-9]+)`, "g"))) have.add(m[1]);
  const missing = Object.values(getTableColumns(table)).map((c) => c.name).filter((c) => !have.has(c));
  if (create && missing.length === 0) { passed++; console.log(`  ✓  ${name}: every schema column is created at startup`); }
  else { failed++; console.error(`  ✗  ${name}: ${create ? `missing at startup: ${missing.join(", ")}` : "CREATE TABLE not found"}`); }
}
console.log(`onboarding startup schema static: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
