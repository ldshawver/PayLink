/**
 * Account Access over real HTTP: every employee has a status, contractor
 * invitations count, a stored mismatch reads as a configuration error, a login
 * cannot be linked across companies, and an invited contractor can sign up, sign
 * in and reach only their own records.
 *
 * Run: TEST_DATABASE_URL=postgresql://user:pass@host:port/disposable_db npx tsx tests/worker-account-access-db.test.ts
 */
import { Pool } from "pg";
import crypto from "node:crypto";
import bcrypt from "bcrypt";
import { startTestServer, login, apiRequest as api, type TestServer } from "../scripts/cross-tenant-negative-tests/server-harness";
import { cascadeDelete, verifyZeroResidue } from "../scripts/cross-tenant-negative-tests/cascade-cleanup";

const FORBIDDEN = [/staging/i, /production/i, /^prod$/i, /apppaylinkstaging/i, /apppaylinkmain/i];
let passed = 0, failed = 0;
const check = (n: string, ok: boolean, d?: unknown) => { if (ok) { passed++; console.log(`  ✓  ${n}`); } else { failed++; console.error(`  ✗  ${n}${d !== undefined ? ` — ${JSON.stringify(d)?.slice(0, 400)}` : ""}`); } };

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping worker account access tests (0 run)."); return; }
  if (FORBIDDEN.some((p) => p.test(url)) || process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL looks protected. Refusing.");
  const pool = new Pool({ connectionString: url, max: 3 });
  const q = async (s: string, p: any[] = []) => (await pool.query(s, p)).rows;
  const x = crypto.randomBytes(4).toString("hex"), u = () => crypto.randomUUID();
  const A = u(), B = u(), companies = [A, B];
  const W = { none: u(), contractor: u(), expired: u(), active: u(), off: u(), dup: u(), cross: u(), platform: u(), foreign: u() };
  const U = { admin: u(), root: u(), active: u(), off: u(), dup1: u(), dup2: u(), cross: u(), plat: u() };
  const token = crypto.randomBytes(32).toString("base64url"), sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
  let server: TestServer | undefined;
  try {
    await q(`INSERT INTO companies (id,name,subscription_status,is_demo) VALUES ($1,$2,'active_paid',false),($3,$4,'active_paid',false)`, [A, `ZZACC A ${x}`, B, `ZZACC B ${x}`]);
    for (const [k, id] of Object.entries(W)) await q(`INSERT INTO workers (id,company_id,first_name,last_name,worker_type,pay_rate,employee_number,email,is_active) VALUES ($1,$2,'ZZACC',$3,$4,0,$5,$6,$7)`,
      [id, k === "foreign" ? B : A, `${k}-${x}`, k === "contractor" ? "contractor" : "employee", `ZA${k}${x}`, `${k}-${x}@example.test`, k !== "contractor"]);
    const pw = await bcrypt.hash("Zzacc!Synthetic1", 4);
    const mk = (id: string, n: string, role: string, co: string | null, w: string | null, on = true) =>
      q(`INSERT INTO users (id,username,password,role,company_id,worker_id,is_active) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, `${n}_${x}`, pw, role, co, w, on]);
    await mk(U.admin, "zzacc_admin", "admin", A, null); await mk(U.root, "zzacc_root", "platform_super_admin", null, null);
    await mk(U.active, "zzacc_active", "employee", A, W.active); await mk(U.off, "zzacc_off", "employee", A, W.off, false);
    await mk(U.dup1, "zzacc_dup1", "employee", A, W.dup); await mk(U.dup2, "zzacc_dup2", "employee", A, W.dup);
    await mk(U.cross, "zzacc_cross", "employee", B, W.cross); await mk(U.plat, "zzacc_plat", "platform_super_admin", null, W.platform);
    const inv = (w: string, kind: string, t: string, when: string) => q(`INSERT INTO account_invites (company_id,email,relationship_kind,relationship_id,role,token_hash,status,expires_at) VALUES ($1,$2,$3,$4,$3,$5,'pending',now()+$6::interval)`,
      [A, `${w}@example.test`, kind, w, sha(t), when]);
    await inv(W.contractor, "contractor", token, "7 days"); await inv(W.expired, "employee", u(), "-1 day");
    await q(`INSERT INTO employee_contacts (worker_id,contact_type,name) VALUES ($1,'emergency',$2)`, [W.foreign, `SECRET-${x}`]);

    server = await startTestServer(url); const b = server.baseUrl;
    const admin = await login(b, `zzacc_admin_${x}`, "Zzacc!Synthetic1"), root = await login(b, `zzacc_root_${x}`, "Zzacc!Synthetic1");

    console.log("\n── statuses ──");
    let r = await api(b, "GET", "/api/workers/accounts", admin); let m = r.body as any;
    const want: Record<string, string> = { none: "not_provisioned", contractor: "invitation_pending", expired: "invitation_expired", active: "active", off: "suspended", dup: "configuration_error", cross: "configuration_error", platform: "not_provisioned" };
    for (const [k, s] of Object.entries(want)) check(`${k} → ${s}`, m?.[(W as any)[k]]?.status === s, m?.[(W as any)[k]]);
    const listed = (await api(b, "GET", "/api/workers", admin)).body as any[];
    check("every listed employee has a status", listed.length >= 8 && listed.every((w) => !!m[w.id]?.status));
    check("other company's employee is absent", !m[W.foreign]);
    check("platform username is not disclosed to a tenant admin", !JSON.stringify(m).includes("zzacc_plat"));
    r = await api(b, "GET", `/api/workers/accounts?companyId=${B}`, admin); check("accounts for another company → 403", r.status === 403, r);
    r = await api(b, "GET", "/api/workers/accounts", root); m = r.body as any;
    check("platform admin, all companies → both companies present", m[W.none]?.status === "not_provisioned" && !!m[W.foreign], r.status);

    console.log("\n── linking a login ──");
    const body = (w: string, c: string, n: string) => ({ username: `${n}_${x}`, password: "Zzacc!Synthetic1", role: "employee", companyId: c, workerId: w });
    r = await api(b, "POST", "/api/users", admin, body(W.foreign, A, "zzacc_bad1")); check("tenant admin: employee of another company → 400", r.status === 400, r);
    r = await api(b, "POST", "/api/users", root, body(W.none, B, "zzacc_bad2")); check("platform admin: mismatched company → 400", r.status === 400, r);
    r = await api(b, "PATCH", `/api/users/${U.active}`, admin, { workerId: W.foreign }); check("re-link to another company's employee → 400", r.status === 400, r);
    check("refused requests changed nothing", !(await q(`SELECT 1 FROM users WHERE username LIKE 'zzacc_bad%' AND username LIKE $1`, [`%${x}`])).length && (await q(`SELECT worker_id FROM users WHERE id=$1`, [U.active]))[0].worker_id === W.active);
    r = await api(b, "PATCH", `/api/users/${U.cross}`, root, { isActive: false }); check("a mismatched login can still be disabled", r.status === 200, r);
    r = await api(b, "PATCH", `/api/users/${U.cross}`, root, { companyId: A, isActive: true }); check("and repaired", r.status === 200, r);

    console.log("\n── invite / disable ──");
    r = await api(b, "POST", `/api/workers/${W.none}/resend-invite`, admin, {});
    check("undelivered invitation → 502, not 'invited'", r.status === 502, r);
    check("undelivered invitation is not left pending", (await q(`SELECT status FROM account_invites WHERE relationship_id=$1`, [W.none]))[0]?.status === "revoked");
    r = await api(b, "POST", `/api/workers/${W.dup}/resend-invite`, admin, {}); check("no invitation over a configuration error → 409", r.status === 409, r);
    r = await api(b, "POST", `/api/workers/${W.foreign}/resend-invite`, admin, {}); check("inviting another company's employee → 403", r.status === 403, r);
    r = await api(b, "POST", `/api/workers/${W.dup}/account/enable`, admin, {}); check("enable refused on a configuration error", r.status === 409, r);
    r = await api(b, "POST", `/api/workers/${W.dup}/account/disable`, admin, {});
    check("disable turns off every duplicate login", r.status === 200 && (await q(`SELECT count(*)::int n FROM users WHERE worker_id=$1 AND is_active`, [W.dup]))[0].n === 0, r);

    console.log("\n── invited contractor signs up ──");
    const before = (await q(`SELECT count(*)::int n FROM workers WHERE company_id=$1`, [A]))[0].n, name = `zzacc.c.${x}`;
    r = await api(b, "POST", "/api/account-invites/accept", null, { token, username: name, password: "Chosen!Pass1" }); check("accept → 201", r.status === 201, r);
    r = await api(b, "POST", "/api/account-invites/accept", null, { token, username: `${name}2`, password: "Chosen!Pass1" }); check("link works once", r.status === 400 || r.status === 409, r);
    check("no duplicate employee; number kept", (await q(`SELECT count(*)::int n FROM workers WHERE company_id=$1`, [A]))[0].n === before && (await q(`SELECT employee_number e FROM workers WHERE id=$1`, [W.contractor]))[0].e === `ZAcontractor${x}`);
    const me = await login(b, name, "Chosen!Pass1"); check("signs in as contractor", me.role === "contractor");
    r = await api(b, "GET", "/api/my/worker", me); check("own portal", r.status === 200 && JSON.stringify(r.body).includes(W.contractor), r);
    for (const p of [`/api/workers/${W.foreign}`, `/api/workers/${W.active}`, "/api/users", "/api/workers/accounts"]) { r = await api(b, "GET", p, me); check(`${p.split("/").slice(0, 4).join("/")} → 403`, r.status === 403, r.status); }
    r = await api(b, "GET", `/api/employee-contacts?workerId=${W.foreign}`, me); check("another company's contacts not returned", !JSON.stringify(r.body ?? "").includes(`SECRET-${x}`), r);
    r = await api(b, "GET", "/api/workers/accounts", admin); check("status is now active", (r.body as any)[W.contractor]?.status === "active");
  } finally {
    if (server) await server.stop().catch(() => {});
    try {
      const ids = (await q(`SELECT id FROM users WHERE username LIKE $1 OR username LIKE $2`, [`zzacc%${x}`, `zzacc%${x}2`])).map((r) => r.id);
      await q(`DELETE FROM session WHERE sess->>'userId' = ANY($1::varchar[])`, [ids]).catch(() => {});
      await q(`DELETE FROM authorization_audit_log WHERE company_id = ANY($1::varchar[]) OR actor_user_id = ANY($2::varchar[])`, [companies, ids]);
      await q(`DELETE FROM company_user_access WHERE user_id = ANY($1::varchar[])`, [ids]);
      await q(`DELETE FROM account_invites WHERE company_id = ANY($1::varchar[])`, [companies]);
      await q(`DELETE FROM users WHERE id = ANY($1::varchar[])`, [ids]);
      await cascadeDelete(pool, "companies", companies);
      const residue = await verifyZeroResidue(pool, "companies", companies);
      if (residue.length) { failed++; console.error("CLEANUP RESIDUE:", residue.join("; ")); }
    } catch (e) { failed++; console.error("cleanup error:", (e as Error).message); }
    await pool.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`); if (failed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
