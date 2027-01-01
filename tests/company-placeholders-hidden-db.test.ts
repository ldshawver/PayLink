/**
 * Real-HTTP test: integrity-repair "Demo Company" placeholders (PR #106) are
 * hidden from company lists and company pickers, and nothing else changes.
 *
 * Fixtures (all synthetic, all removed in finally):
 *   Tenant T1: home company H, active granted company G, three placeholders
 *              P1..P3 named "Demo Company" carrying the integrity-repair marker,
 *              and a genuine demo company D also named "Demo Company" (is_demo,
 *              no marker). Tenant admin `admin` is homed in H with grants to
 *              G, P1..P3 and D.
 *   Tenant T2: company X with its own admin and its own placeholder PX.
 *   A user homed in placeholder P1 (home-company exception).
 *   A platform super admin; a contractor worker user for the proposals picker.
 *
 * Asserts:
 *   - GET /api/companies hides P1..P3/PX for the tenant admin and the platform
 *     admin; H, G, D (same display name!) and X stay; T2's list is unchanged.
 *   - GET /api/contractor-onboarding/companies (onboarding picker) hides
 *     placeholders; H and G stay. The picker equals listOnboardingCompanies (the
 *     authorization set used on create) minus placeholders: permissions unchanged.
 *   - GET /api/contractor-proposals/companies hides placeholders, keeps D.
 *   - GET /api/companies/:id still returns a placeholder (historical lookup).
 *   - A user homed in a placeholder still sees their own company.
 *   - Placeholder rows, grants and tenant links are byte-identical afterwards.
 *
 * Run: TEST_DATABASE_URL=postgresql://user@host/disposable_db npx tsx tests/company-placeholders-hidden-db.test.ts
 */
import { Pool } from "pg";
import crypto from "node:crypto";
import bcrypt from "bcrypt";
import { startTestServer, login, apiRequest, type TestServer } from "../scripts/cross-tenant-negative-tests/server-harness";
import { cascadeDelete, verifyZeroResidue } from "../scripts/cross-tenant-negative-tests/cascade-cleanup";

const FORBIDDEN_PATTERNS = [/staging/i, /production/i, /^prod$/i, /apppaylinkstaging/i, /apppaylinkmain/i];

let passed = 0, failed = 0;
const check = (name: string, ok: boolean, detail?: string) => {
  if (ok) { console.log(`  ✓  ${name}`); passed++; }
  else { console.error(`  ✗  ${name}${detail ? ` — ${detail}` : ""}`); failed++; }
};

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    console.log("TEST_DATABASE_URL not set — skipping company placeholder visibility tests (0 run).");
    return;
  }
  for (const p of FORBIDDEN_PATTERNS) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing to run.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL is identical to DATABASE_URL. Refusing.");

  const pool = new Pool({ connectionString: url, max: 4 });
  const q = (s: string, p: any[] = []) => pool.query(s, p);
  const dbName = (await q("SELECT current_database() AS n")).rows[0]?.n as string;
  if (FORBIDDEN_PATTERNS.some((p) => p.test(dbName))) throw new Error(`current_database()="${dbName}" looks protected. Refusing.`);
  // The server adds this column at boot; make fixture inserts independent of boot order.
  await q(`ALTER TABLE companies ADD COLUMN IF NOT EXISTS gate_override_reason TEXT`);

  const sfx = crypto.randomBytes(4).toString("hex");
  const uid = () => crypto.randomUUID();
  const [H, G, P1, P2, P3, D, X, PX] = [uid(), uid(), uid(), uid(), uid(), uid(), uid(), uid()];
  const companyIds = [H, G, P1, P2, P3, D, X, PX];
  const placeholders = [P1, P2, P3, PX];
  const [T1, T2] = [uid(), uid()];
  const W = uid();
  const users = { admin: uid(), adminX: uid(), psa: uid(), homedInP: uid(), contractor: uid() };
  const userIds = Object.values(users);
  let server: TestServer | undefined;
  const ids = (b: unknown) => (Array.isArray(b) ? (b as any[]).map((c) => c.id as string) : []);
  const snapshot = async () => JSON.stringify((await q(
    `SELECT c.*, (SELECT json_agg(a ORDER BY a.user_id) FROM company_user_access a WHERE a.company_id = c.id) AS grants,
            (SELECT json_agg(t ORDER BY t.tenant_id) FROM tenant_companies t WHERE t.company_id = c.id) AS tenants
       FROM companies c WHERE c.id = ANY($1::varchar[]) ORDER BY c.id`, [placeholders])).rows);

  try {
    await q(`INSERT INTO tenants (id,name,slug,status) VALUES ($1,$2,$2,'active'),($3,$4,$4,'active')`,
      [T1, `zzph-t1-${sfx}`, T2, `zzph-t2-${sfx}`]);
    const mkCo = (id: string, name: string, opts: { demo?: boolean; reason?: string | null } = {}) =>
      q(`INSERT INTO companies (id,name,subscription_status,is_demo,gate_override_reason) VALUES ($1,$2,'active_paid',$3,$4)`,
        [id, name, opts.demo ?? false, opts.reason ?? null]);
    await mkCo(H, `ZZPH Home ${sfx}`);
    await mkCo(G, `ZZPH Granted ${sfx}`);
    for (const p of [P1, P2, P3, PX]) await mkCo(p, "Demo Company", { demo: true, reason: "integrity-repair: restored parent (test fixture)" });
    await mkCo(D, "Demo Company", { demo: true }); // genuine demo, same display name, no marker
    await mkCo(X, `ZZPH Foreign ${sfx}`);
    for (const c of [H, G, P1, P2, P3, D]) await q(`INSERT INTO tenant_companies (tenant_id,company_id,is_primary) VALUES ($1,$2,$3)`, [T1, c, c === H]);
    for (const c of [X, PX]) await q(`INSERT INTO tenant_companies (tenant_id,company_id,is_primary) VALUES ($1,$2,$3)`, [T2, c, c === X]);

    await q(`INSERT INTO workers (id,company_id,first_name,last_name,worker_type,pay_rate,pay_type,ssn,employee_number,is_active)
             VALUES ($1,$2,'ZZPH','Contractor','contractor','20.00','hourly','000-00-0000',$3,true)`, [W, H, `ZZPH${sfx}`]);
    const pw = await bcrypt.hash("Zzph!Synthetic", 10);
    await q(`INSERT INTO users (id,username,password,role,company_id,worker_id,is_active) VALUES
      ($1,$2,$11,'admin',$3,NULL,true),
      ($4,$5,$11,'admin',$6,NULL,true),
      ($7,$8,$11,'platform_super_admin',NULL,NULL,true),
      ($9,$10,$11,'admin',$12,NULL,true),
      ($13,$14,$11,'contractor',$3,$15,true)`,
      [users.admin, `zzph_admin_${sfx}`, H, users.adminX, `zzph_adminx_${sfx}`, X, users.psa, `zzph_psa_${sfx}`,
       users.homedInP, `zzph_homedp_${sfx}`, pw, P1, users.contractor, `zzph_contractor_${sfx}`, W]);
    for (const c of [G, P1, P2, P3, D]) {
      await q(`INSERT INTO company_user_access (user_id,company_id,role,is_default_company,is_active,worker_type) VALUES ($1,$2,'admin',false,true,'manager')`, [users.admin, c]);
    }
    server = await startTestServer(url);
    const base = server.baseUrl;
    // Snapshot after boot: startup schema guards may add columns to companies.
    const before = await snapshot();
    const admin = await login(base, `zzph_admin_${sfx}`, "Zzph!Synthetic");
    const adminX = await login(base, `zzph_adminx_${sfx}`, "Zzph!Synthetic");
    const psa = await login(base, `zzph_psa_${sfx}`, "Zzph!Synthetic");
    const homedP = await login(base, `zzph_homedp_${sfx}`, "Zzph!Synthetic");
    const contractor = await login(base, `zzph_contractor_${sfx}`, "Zzph!Synthetic");

    console.log("\nCompany Structure list (GET /api/companies)");
    const a = await apiRequest(base, "GET", "/api/companies", admin);
    const aIds = ids(a.body);
    check("tenant admin: 200", a.status === 200, String(a.status));
    check("tenant admin: placeholders hidden", placeholders.every((p) => !aIds.includes(p)), aIds.join(","));
    check("tenant admin: home, granted and genuine 'Demo Company' still listed", [H, G, D].every((c) => aIds.includes(c)));
    check("tenant admin: other tenant not listed", !aIds.includes(X));

    const x = await apiRequest(base, "GET", "/api/companies", adminX);
    check("other tenant admin: list unchanged (own company only)", JSON.stringify(ids(x.body)) === JSON.stringify([X]), ids(x.body).join(","));

    const p = await apiRequest(base, "GET", "/api/companies", psa);
    const pIds = ids(p.body);
    check("platform admin: placeholders hidden", p.status === 200 && placeholders.every((c) => !pIds.includes(c)));
    check("platform admin: live companies of both tenants and genuine demo still listed", [H, G, D, X].every((c) => pIds.includes(c)));

    const hp = await apiRequest(base, "GET", "/api/companies", homedP);
    check("user homed in a placeholder still sees their own company", hp.status === 200 && ids(hp.body).includes(P1), `${hp.status} ${ids(hp.body).join(",")}`);

    console.log("\nHistorical lookup (GET /api/companies/:id)");
    const one = await apiRequest(base, "GET", `/api/companies/${P2}`, admin);
    check("granted admin can still read a placeholder by id", one.status === 200 && (one.body as any)?.id === P2, String(one.status));
    const foreign = await apiRequest(base, "GET", `/api/companies/${PX}`, admin);
    check("other tenant's placeholder still refused by id (403)", foreign.status === 403, String(foreign.status));

    console.log("\nOnboarding company picker (GET /api/contractor-onboarding/companies)");
    const ob = await apiRequest(base, "GET", "/api/contractor-onboarding/companies", admin);
    const obIds = ids(ob.body);
    check("onboarding picker: placeholders hidden", ob.status === 200 && placeholders.every((c) => !obIds.includes(c)), obIds.join(","));
    check("onboarding picker: home and granted companies listed", [H, G].every((c) => obIds.includes(c)));
    process.env.DATABASE_URL = url;
    const { listOnboardingCompanies } = await import("../server/contractor-onboarding/full");
    const authz = (await listOnboardingCompanies({ id: users.admin, role: "admin", companyId: H, workerId: null } as any)).map((c) => c.id);
    // The authorization set is whatever listOnboardingCompanies decides (since #301 it
    // excludes is_demo companies itself). This PR only filters the picker output, so
    // the picker must equal that set minus placeholders, nothing more.
    const expectedPicker = authz.filter((c) => !placeholders.includes(c)).sort();
    check("onboarding picker = authorization set minus placeholders (authorization unchanged)",
      JSON.stringify([...obIds].sort()) === JSON.stringify(expectedPicker), `${obIds.join(",")} vs ${expectedPicker.join(",")}`);

    console.log("\nEmployee company selector (GET /api/workers/admin-companies + /api/companies)");
    const ac = await apiRequest(base, "GET", "/api/workers/admin-companies", admin);
    const acIds: string[] = (ac.body as any)?.companyIds ?? [];
    check("employee-admin company set unchanged (grants still count)", [H, G, P1].every((c) => acIds.includes(c)), acIds.join(","));
    const selector = aIds.filter((c) => acIds.includes(c));
    check("selector options (list ∩ admin set) exclude placeholders, keep H and G", [H, G].every((c) => selector.includes(c)) && placeholders.every((c) => !selector.includes(c)));

    console.log("\nProposal company picker (GET /api/contractor-proposals/companies)");
    const pr = await apiRequest(base, "GET", "/api/contractor-proposals/companies", contractor);
    const prIds = ids(pr.body);
    check("proposal picker: placeholders hidden, genuine demo kept", pr.status === 200 && placeholders.every((c) => !prIds.includes(c)) && prIds.includes(D) && prIds.includes(H), `${pr.status}`);

    console.log("\nNo data changed");
    const after = await snapshot();
    if (after !== before) {
      const [b, a2] = [JSON.parse(before), JSON.parse(after)];
      for (let i = 0; i < b.length; i++) for (const k of Object.keys(b[i])) {
        if (JSON.stringify(b[i][k]) !== JSON.stringify(a2[i]?.[k])) console.error(`    changed: row ${i} column ${k}`);
      }
    }
    check("placeholder rows, grants and tenant links unchanged", after === before);
  } finally {
    if (server) await server.stop().catch(() => {});
    try {
      await q(`DELETE FROM session WHERE sess->>'userId' = ANY($1::varchar[])`, [userIds]).catch(() => {});
      await q(`DELETE FROM company_user_access WHERE user_id = ANY($1::varchar[]) OR company_id = ANY($2::varchar[])`, [userIds, companyIds]);
      await q(`DELETE FROM authorization_audit_log WHERE company_id = ANY($1::varchar[]) OR actor_user_id = ANY($2::varchar[])`, [companyIds, userIds]).catch(() => {});
      await q(`DELETE FROM users WHERE id = ANY($1::varchar[])`, [userIds]);
      await cascadeDelete(pool, "companies", companyIds);
      await q(`DELETE FROM tenants WHERE id = ANY($1::varchar[])`, [[T1, T2]]);
      const residue = await verifyZeroResidue(pool, "companies", companyIds);
      if (residue.length) { console.error("CLEANUP RESIDUE:", residue.join("; ")); failed++; }
      else console.log("\ncleanup: zero residue confirmed");
    } catch (e) {
      console.error("cleanup error:", (e as Error).message);
      failed++;
    }
    await pool.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
