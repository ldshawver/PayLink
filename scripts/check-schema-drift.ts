/**
 * Schema drift check: does the database have every table and column that
 * shared/schema.ts (what the code queries) expects? READ-ONLY: it opens one
 * read-only transaction on information_schema and prints names, never data.
 *
 *   DATABASE_URL=… npx tsx scripts/check-schema-drift.ts --phase=before
 *   DATABASE_URL=… npx tsx scripts/check-schema-drift.ts --phase=after
 *
 * before: run by the deploy workflows before the new version replaces the
 *         running one. A gap the new version's own startup will fill
 *         (CREATE TABLE / ADD COLUMN IF NOT EXISTS) is allowed; any other gap
 *         stops the deploy while the old version is still serving.
 * after:  run once the new version is healthy. Any gap fails the deploy, which
 *         also catches a startup statement that failed and was only logged.
 *
 * Why: production lacked onboarding_steps.completed_at while staging and every
 * test database had it, so contractors could not finish account setup.
 * Known gaps live in scripts/schema-drift-baseline.json, each with a reason.
 * Remove an entry once every database has it; never add one to get past a deploy.
 */
import fs from "node:fs";
import path from "node:path";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../shared/schema";

export type Expected = Map<string, Map<string, string>>;
export function expectedColumns(mod: Record<string, unknown> = schema as any): Expected {
  const out: Expected = new Map();
  for (const t of Object.values(mod)) {
    if (!is(t, PgTable)) continue;
    const c = getTableConfig(t as PgTable);
    out.set(c.name, new Map(c.columns.map((x) => [x.name, x.getSQLType()])));
  }
  return out;
}

/** Tables and columns the app creates at startup, read from its additive SQL. */
export function startupColumns(source: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (t: string, c: string) => { if (!out.has(t)) out.set(t, new Set()); out.get(t)!.add(c); };
  for (const m of source.matchAll(/CREATE TABLE IF NOT EXISTS\s+"?(?:public\.)?(\w+)"?\s*\(([\s\S]*?)\n?\s*\)\s*(?:`|;)/gi)) {
    for (const part of splitTopLevel(m[2])) {
      const c = /^"?([a-z_][a-z_0-9]*)"?\s+[a-z]/i.exec(part.trim());
      if (c && !/^(primary|unique|constraint|foreign|check|exclude)$/i.test(c[1])) add(m[1], c[1].toLowerCase());
    }
  }
  for (const m of source.matchAll(/ALTER TABLE\s+(?:IF EXISTS\s+)?"?(?:public\.)?(\w+)"?\s+((?:ADD COLUMN IF NOT EXISTS[\s\S]*?)(?:`|;))/gi)) {
    for (const c of m[2].matchAll(/ADD COLUMN IF NOT EXISTS\s+"?(\w+)"?/gi)) add(m[1], c[1].toLowerCase());
  }
  return out;
}
function splitTopLevel(body: string): string[] {
  const parts: string[] = []; let depth = 0, cur = "";
  for (const ch of body.replace(/--.*$/gm, "")) {
    if (ch === "(") depth++; if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; } else cur += ch;
  }
  return [...parts, cur];
}

/** `table` (whole table missing) or `table.column`. */
export function findGaps(expected: Expected, actual: Map<string, Set<string>>): string[] {
  const gaps: string[] = [];
  for (const [t, cols] of expected) {
    const have = actual.get(t);
    if (!have) { gaps.push(t); continue; }
    for (const c of cols.keys()) if (!have.has(c)) gaps.push(`${t}.${c}`);
  }
  return gaps.sort();
}
export function filledAtStartup(gap: string, expected: Expected, startup: Map<string, Set<string>>): boolean {
  const [t, c] = gap.split(".");
  const made = startup.get(t);
  if (!made) return false;
  return c ? made.has(c) : [...expected.get(t)!.keys()].every((x) => made.has(x));
}
export function judge(gaps: string[], baseline: Record<string, string>, fillable: (gap: string) => boolean, phase: "before" | "after") {
  const open = gaps.filter((g) => !(g in baseline));
  return {
    blocking: phase === "before" ? open.filter((g) => !fillable(g)) : open,
    pending: phase === "before" ? open.filter(fillable) : [],
    stale: Object.keys(baseline).filter((g) => !gaps.includes(g)),
  };
}
function serverSource(dir = path.join(process.cwd(), "server")): string {
  return fs.readdirSync(dir, { withFileTypes: true }).map((e) =>
    e.isDirectory() ? serverSource(path.join(dir, e.name)) : /\.ts$/.test(e.name) ? fs.readFileSync(path.join(dir, e.name), "utf8") : "").join("\n");
}

async function main() {
  const phase = process.argv.includes("--phase=before") ? "before" : process.argv.includes("--phase=after") ? "after" : null;
  if (!phase || !process.env.DATABASE_URL) { console.error("usage: DATABASE_URL=… tsx scripts/check-schema-drift.ts --phase=before|after"); process.exit(2); }
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 15000, statement_timeout: 20000 });
  await client.connect();
  const actual = new Map<string, Set<string>>();
  try {
    await client.query("BEGIN READ ONLY");
    for (const r of (await client.query(`SELECT table_name t, column_name c FROM information_schema.columns WHERE table_schema = 'public'`)).rows) {
      if (!actual.has(r.t)) actual.set(r.t, new Set());
      actual.get(r.t)!.add(r.c);
    }
    await client.query("ROLLBACK");
  } finally { await client.end(); }
  if (!actual.size) { console.error("schema drift: the database shows no tables (wrong database or no access)"); process.exit(1); }
  const expected = expectedColumns();
  const startup = startupColumns(serverSource());
  const baseline = JSON.parse(fs.readFileSync(path.join(process.cwd(), "scripts/schema-drift-baseline.json"), "utf8"));
  const r = judge(findGaps(expected, actual), baseline, (g) => filledAtStartup(g, expected, startup), phase);
  for (const g of r.pending) console.log(`  will be created at startup: ${g}`);
  for (const g of r.stale) console.log(`  note: baseline entry is present in this database: ${g}`);
  for (const g of r.blocking) console.error(`  MISSING: ${g}`);
  console.log(`schema drift (${phase}): ${expected.size} tables checked, ${r.blocking.length} missing, ${r.pending.length} pending startup, ${Object.keys(baseline).length} accepted`);
  process.exit(r.blocking.length ? 1 : 0);
}
if (/check-schema-drift\.ts$/.test(process.argv[1] ?? "")) main().catch((e) => { console.error("schema drift check failed:", e?.code ?? e?.name ?? "error"); process.exit(1); });
