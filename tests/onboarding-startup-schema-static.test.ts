/**
 * Schema drift guard. Production's onboarding tables came from server startup,
 * which lacked onboarding_steps.completed_at, so accepting a setup invitation
 * failed there while every database built from shared/schema.ts worked.
 * Covers the checker's rules and that both deploys run it at the right moment.
 */
import fs from "node:fs";
import { expectedColumns, filledAtStartup, findGaps, judge, startupColumns } from "../scripts/check-schema-drift";

let failed = 0, passed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { if (ok) { passed++; console.log(`  ✓  ${name}`); } else { failed++; console.error(`  ✗  ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`); } };

const expected = expectedColumns();
const index = fs.readFileSync("server/index.ts", "utf8");
const startup = startupColumns(index);
for (const t of ["worker_onboarding", "onboarding_steps", "worker_onboarding_documents", "onboarding_audit_log"]) {
  const missing = [...expected.get(t)!.keys()].filter((c) => !startup.get(t)?.has(c));
  check(`${t}: every schema column is created at startup`, missing.length === 0, missing);
}

const full = () => new Map([...expected].map(([t, c]) => [t, new Set(c.keys())]));
check("a complete database has no gaps", findGaps(expected, full()).length === 0);
const db = full(); db.get("onboarding_steps")!.delete("completed_at"); db.delete("companies");
const gaps = findGaps(expected, db);
check("a missing column and a missing table are both found", JSON.stringify(gaps) === JSON.stringify(["companies", "onboarding_steps.completed_at"]), gaps);

const G = "onboarding_steps.completed_at";
const old = startupColumns(index.replace(/^.*ALTER TABLE onboarding_steps ADD COLUMN.*$/m, ""));
check("the 2026-12 incident: startup would not fill the gap → deploy stopped before the switch",
  judge([G], {}, (g) => filledAtStartup(g, expected, old), "before").blocking.includes(G));
const now = (g: string) => filledAtStartup(g, expected, startup);
check("a gap startup fills does not stop the deploy beforehand", judge([G], {}, now, "before").blocking.length === 0);
check("…but fails it afterwards if startup did not fill it", judge([G], {}, now, "after").blocking.includes(G));
check("a known gap is accepted; a new one beside it is not", JSON.stringify(judge(["teams", G], { teams: "known" }, now, "after").blocking) === JSON.stringify([G]));
const baseline = JSON.parse(fs.readFileSync("scripts/schema-drift-baseline.json", "utf8")) as Record<string, string>;
check("baseline entries name real schema objects and give a reason", Object.entries(baseline).every(([k, v]) => { const [t, c] = k.split("."); return expected.has(t) && (!c || expected.get(t)!.has(c)) && v.length > 10; }));

for (const f of ["deploy-production.yml", "deploy-app.yml"]) {
  const y = fs.readFileSync(`.github/workflows/${f}`, "utf8");
  const at = (s: string) => y.indexOf(s);
  check(`${f}: checked before the build and the switch, and again once healthy`,
    at("schema-drift-gate.sh before") > 0 && at("schema-drift-gate.sh before") < at("rm -rf dist/") && at("rm -rf dist/") < at("pm2 delete") && at("pm2 delete") < at("schema-drift-gate.sh after"));
}
console.log(`schema drift static: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
