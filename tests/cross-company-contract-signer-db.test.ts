/**
 * Cross-company contractor as a contract signer (CP-1C6B-0012).
 * Real server + DISPOSABLE database. No email/SMS/e-sign leaves the machine.
 *
 * A contractor whose profile lives in "Inc" is awarded work by sibling company
 * "Properties" (same tenant). Properties' contract names him as contractor;
 * adding him as the signer failed with "Signer worker does not belong to this
 * company", and his email (held on his login, not the worker row) was not found
 * because the identity lookup was scoped to Properties. People of ANOTHER tenant
 * must still be refused, so this contract's notifications never reach them.
 *
 *   TEST_DATABASE_URL=<disposable db> npx tsx tests/cross-company-contract-signer-db.test.ts
 */
import { Pool } from "pg";
import crypto from "node:crypto";
import bcrypt from "bcrypt";
import { startTestServer } from "../scripts/cross-tenant-negative-tests/server-harness";
import { cascadeDelete, verifyZeroResidue } from "../scripts/cross-tenant-negative-tests/cascade-cleanup";

const FORBIDDEN = [/staging/i, /production/i, /^prod$/i, /apppaylinkstaging/i, /apppaylinkmain/i, /paylinkapp/i];
let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`  ✓  ${name}`); }
  else { failed++; console.error(`  ✗  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ""}`); }
}

class Device {
  jar = new Map<string, string>();
  constructor(public base: string) {}
  absorb(res: Response) {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";"); const i = pair.indexOf("=");
      const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim();
      if (v === "") this.jar.delete(k); else this.jar.set(k, v);
    }
  }
  async req(method: string, p: string, body?: unknown, opts: { csrf?: boolean } = {}) {
    const headers: Record<string, string> = {};
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body !== undefined) headers["content-type"] = "application/json";
    const csrf = this.jar.get("csrf_token");
    if (opts.csrf !== false && method !== "GET" && csrf) headers["x-csrf-token"] = decodeURIComponent(csrf);
    const res = await fetch(`${this.base}${p}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: "manual" });
    this.absorb(res);
    const text = await res.text();
    let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, body: json, text };
  }
}


async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping cross-company contract signer DB tests (0 run)."); return; }
  for (const p of FORBIDDEN) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL equals DATABASE_URL. Refusing.");
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SENDGRID_API_KEY", "RESEND_API_KEY", "DOCUMENSO_API_KEY", "MYPAYLINK_DOCUMENSO_API_KEY"]) delete process.env[k];
  const pool = new Pool({ connectionString: url, max: 4 });
  const dbName = (await pool.query("SELECT current_database() n")).rows[0].n as string;
  if (FORBIDDEN.some((p) => p.test(dbName))) throw new Error("protected database name");

  const sfx = crypto.randomBytes(3).toString("hex");
  const pw = `Pw-${sfx}-sig`; const pwHash = await bcrypt.hash(pw, 10);
  const companyIds: string[] = [], tenantIds: string[] = [], userIds: string[] = [], workerIds: string[] = [];
  const co: Record<string, string> = {}, U: Record<string, string> = {}, UID: Record<string, string> = {}, W: Record<string, string> = {};
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  let contractId = "";
  const tenant = async (key: string) => {
    const t = (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-sig-${key}-${sfx}`])).rows[0].id;
    tenantIds.push(t); return t as string;
  };
  const mkCompany = async (key: string, t: string) => {
    const c = crypto.randomUUID(); co[key] = c; companyIds.push(c);
    await pool.query(`INSERT INTO companies (id, name, subscription_status) VALUES ($1,$2,'active')`, [c, `ZZ SIG ${key} ${sfx}`]);
    await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,$3)`, [t, c, key !== "props"]);
  };
  const mkWorker = async (key: string, company: string, email: string | null) => {
    const w = crypto.randomUUID(); W[key] = w; workerIds.push(w);
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, email, worker_type, status, is_active) VALUES ($1,$2,$3,'Signer',$4,'contractor','active',true)`,
      [w, company, key, email]);
  };
  const mkUser = async (key: string, role: string, company: string, workerId: string | null = null) => {
    const u = crypto.randomUUID(); U[key] = `zz_sig_${key}_${sfx}`; UID[key] = u; userIds.push(u);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, worker_id, is_active, email, first_name, last_name) VALUES ($1,$2,$3,$4,$5,$6,true,$7,$8,'Sig')`,
      [u, U[key], pwHash, role, company, workerId, `${key.toLowerCase()}-${sfx}@example.test`, key]);
  };
  const login = async (key: string) => {
    const d = new Device(server!.baseUrl);
    const r = await d.req("POST", "/api/auth/login", { username: U[key], password: pw });
    if (r.status !== 200) throw new Error(`login ${key} ${r.status}`);
    await d.req("GET", "/api/auth/me"); return d;
  };

  try {
    const t1 = await tenant("t1"), t2 = await tenant("t2");
    await mkCompany("inc", t1); await mkCompany("props", t1); await mkCompany("outside", t2);
    await mkWorker("alan", co.inc, null);                 // email lives on his login only
    await mkUser("alanUser", "contractor", co.inc, W.alan);
    await mkWorker("stranger", co.outside, `stranger-${sfx}@example.test`);
    await mkUser("adminProps", "admin", co.props);
    await mkUser("adminInc", "admin", co.inc);
    await mkUser("adminOutside", "admin", co.outside);
    contractId = (await pool.query(`INSERT INTO contractor_contracts (company_id, contractor_id, title, status) VALUES ($1,$2,$3,'draft') RETURNING id`,
      [co.props, W.alan, `ZZ SIG awarded work ${sfx}`])).rows[0].id;
    server = await startTestServer(url);
    const admin = await login("adminProps");
    const path = `/api/contractor-contracts/${contractId}/signers`;

    console.log("\n— the contract's own contractor (profile in a sibling company) —");
    let r = await admin.req("POST", path, { role: "contractor", workerId: W.alan });
    check("Properties adds Alan (Inc profile) as the contractor signer → 201 (was 403 'does not belong')", r.status === 201, r);
    check("…his email is found on his login account (lookup no longer scoped to Properties)", r.body?.email === `alanuser-${sfx}@example.test`, r.body?.email);
    check("…the signer row belongs to Properties' contract", r.body?.company_id === co.props && r.body?.worker_id === W.alan, r.body);

    console.log("\n— same tenant: a sibling company's administrator —");
    r = await admin.req("POST", path, { role: "company_rep", name: "Inc Admin", email: `admininc-${sfx}@example.test`, userId: UID.adminInc });
    check("sibling-company (same tenant) user as company representative → 201", r.status === 201, r);

    console.log("\n— another tenant stays out —");
    r = await admin.req("POST", path, { role: "witness", name: "Stranger", email: `stranger-${sfx}@example.test`, workerId: W.stranger });
    check("worker of another tenant → 403", r.status === 403 && /does not belong/.test(r.body?.message ?? ""), r);
    r = await admin.req("POST", path, { role: "witness", name: "Outside Admin", email: `adminoutside-${sfx}@example.test`, userId: UID.adminOutside });
    check("user of another tenant → 403", r.status === 403 && /does not belong/.test(r.body?.message ?? ""), r);
    r = await admin.req("POST", path, { role: "contractor", workerId: W.stranger });
    check("contractor role cannot point at anyone but the contract's contractor", r.status >= 400 && r.status !== 201, r.status);
    const outsider = await login("adminOutside");
    r = await outsider.req("POST", path, { role: "witness", name: "X", email: `x-${sfx}@example.test` });
    check("another tenant's admin cannot add signers to this contract → 403", r.status === 403, r.status);
    const n = (await pool.query(`SELECT count(*)::int n FROM contract_signers WHERE contract_id=$1`, [contractId])).rows[0].n;
    check("exactly the two allowed signers were stored", n === 2, n);
  } finally {
    if (server) await server.stop();
    if (contractId) {
      await pool.query(`DELETE FROM contract_signers WHERE contract_id=$1`, [contractId]).catch(() => {});
      await pool.query(`DELETE FROM contract_events WHERE contract_id=$1`, [contractId]).catch(() => {});
      await cascadeDelete(pool, "contractor_contracts", [contractId]).catch(() => {});
    }
    await pool.query(`DELETE FROM session WHERE sess->>'userId' = ANY($1)`, [userIds]).catch(() => {});
    await pool.query(`DELETE FROM authorization_audit_log WHERE company_id = ANY($1) OR actor_user_id = ANY($2)`, [companyIds, userIds]).catch(() => {});
    if (userIds.length) await cascadeDelete(pool, "users", userIds);
    if (workerIds.length) await cascadeDelete(pool, "workers", workerIds);
    await pool.query(`DELETE FROM tenant_companies WHERE company_id = ANY($1)`, [companyIds]);
    if (companyIds.length) await cascadeDelete(pool, "companies", companyIds);
    if (tenantIds.length) await cascadeDelete(pool, "tenants", tenantIds);
    const residue = [
      ...await verifyZeroResidue(pool, "companies", companyIds), ...await verifyZeroResidue(pool, "users", userIds),
      ...await verifyZeroResidue(pool, "workers", workerIds), ...await verifyZeroResidue(pool, "tenants", tenantIds),
    ];
    check("zero fixture residue", residue.length === 0, residue);
    await pool.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
