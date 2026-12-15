/**
 * Contractor tax forms posted to the contractor's login (migration 0051).
 * Real server + DISPOSABLE database + temporary private folder. No email, no
 * external services. Synthetic data only: the PDFs carry no names or tax IDs.
 *
 * Covers: admin of the paying company posts a 1099-NEC Copy B; validation;
 * cross-tenant and role refusals; the contractor lists, views and downloads
 * only their own forms; re-posting supersedes; encryption at rest; access log;
 * the contractor's signed-documents list.
 *
 *   TEST_DATABASE_URL=<disposable db with 0043> npx tsx tests/contractor-tax-forms-db.test.ts
 */
import { Pool } from "pg";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcrypt";
import { startTestServer } from "../scripts/cross-tenant-negative-tests/server-harness";
import { cascadeDelete, verifyZeroResidue } from "../scripts/cross-tenant-negative-tests/cascade-cleanup";

const FORBIDDEN = [/staging/i, /production/i, /^prod$/i, /apppaylinkstaging/i, /apppaylinkmain/i, /paylinkapp/i];
let passed = 0, failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`  ✓  ${name}`); }
  else { failed++; console.error(`  ✗  ${name}${detail !== undefined ? ` — ${JSON.stringify(detail).slice(0, 400)}` : ""}`); }
}
const PDF = (tag: string) => Buffer.from(`%PDF-1.7\n% nec ${tag}\n${crypto.randomBytes(48).toString("hex")}\n%%EOF\n`);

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
  headers(method: string, csrf = true) {
    const h: Record<string, string> = {};
    if (this.jar.size) h.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const t = this.jar.get("csrf_token");
    if (csrf && method !== "GET" && t) h["x-csrf-token"] = decodeURIComponent(t);
    return h;
  }
  async req(method: string, p: string, body?: unknown) {
    const headers = this.headers(method);
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${this.base}${p}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: "manual" });
    this.absorb(res);
    const buf = Buffer.from(await res.arrayBuffer());
    let json: any; try { json = JSON.parse(buf.toString("utf8")); } catch { json = undefined; }
    return { status: res.status, body: json, buf, headers: res.headers };
  }
  async post(fields: Record<string, string>, file: Buffer | null, opts: { csrf?: boolean; type?: string } = {}) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    if (file) fd.append("file", new Blob([file], { type: opts.type ?? "application/pdf" }), "form.pdf");
    const res = await fetch(`${this.base}/api/tax-wizard/1099-nec/issue`, { method: "POST", headers: this.headers("POST", opts.csrf !== false), body: fd, redirect: "manual" });
    this.absorb(res);
    const text = await res.text(); let json: any; try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, body: json };
  }
}

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) { console.log("TEST_DATABASE_URL not set — skipping contractor tax forms DB tests (0 run)."); return; }
  for (const p of FORBIDDEN) if (p.test(url)) throw new Error("TEST_DATABASE_URL looks like staging/production. Refusing.");
  if (process.env.DATABASE_URL && process.env.DATABASE_URL === url) throw new Error("TEST_DATABASE_URL equals DATABASE_URL. Refusing.");
  const pool = new Pool({ connectionString: url, max: 4 });
  const dbName = (await pool.query("SELECT current_database() n")).rows[0].n as string;
  if (FORBIDDEN.some((p) => p.test(dbName))) throw new Error("protected database name");
  for (const m of ["0043_private_personnel_documents", "0051_contractor_tax_documents"]) {
    const sqlText = fs.readFileSync(path.join(process.cwd(), `migrations/${m}.sql`), "utf8").replace(/^\\set .*$/m, "");
    await pool.query(sqlText); await pool.query(sqlText);
  }
  check("0051 applied twice → one ledger row", (await pool.query(`SELECT count(*)::int n FROM paylink_migrations.applied WHERE version='0051'`)).rows[0].n === 1);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tax-forms-test-"));
  for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENAI_API_KEY", "XAI_API_KEY", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "SENDGRID_API_KEY", "RESEND_API_KEY"]) delete process.env[k];
  Object.assign(process.env, { PRIVATE_DOCUMENT_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"), PRIVATE_DOCUMENT_DIR: dir });

  const sfx = crypto.randomBytes(3).toString("hex");
  const companyIds: string[] = [], userIds: string[] = [], workerIds: string[] = [], tenantIds: string[] = [];
  const pw = `Pw-${sfx}-tax`; const pwHash = await bcrypt.hash(pw, 10);
  const co: Record<string, string> = {}, U: Record<string, string> = {}, W: Record<string, string> = {};
  let server: Awaited<ReturnType<typeof startTestServer>> | undefined;
  const mkCompany = async (key: string) => {
    const c = crypto.randomUUID(); co[key] = c; companyIds.push(c);
    await pool.query(`INSERT INTO companies (id, name, legal_name, subscription_status) VALUES ($1,$2,$3,'active')`, [c, `ZZ TAX ${key} ${sfx}`, `ZZ Tax ${key} LLC ${sfx}`]);
    const t = (await pool.query(`INSERT INTO tenants (name, slug, status) VALUES ($1,$1,'active') RETURNING id`, [`zz-tax-${key.toLowerCase()}-${sfx}`])).rows[0].id;
    tenantIds.push(t);
    await pool.query(`INSERT INTO tenant_companies (tenant_id, company_id, is_primary) VALUES ($1,$2,true)`, [t, c]);
  };
  const mkWorker = async (key: string, company: string) => {
    const id = crypto.randomUUID(); W[key] = id; workerIds.push(id);
    await pool.query(`INSERT INTO workers (id, company_id, first_name, last_name, worker_type, status) VALUES ($1,$2,'ZZ',$3,'contractor','active')`, [id, company, `${key}${sfx}`]);
  };
  const mkUser = async (key: string, role: string, company: string, workerId: string | null = null) => {
    const u = crypto.randomUUID(); U[key] = `zz_tax_${key}_${sfx}`; userIds.push(u);
    await pool.query(`INSERT INTO users (id, username, password, role, company_id, worker_id, is_active) VALUES ($1,$2,$3,$4,$5,$6,true)`, [u, U[key], pwHash, role, company, workerId]);
  };
  const login = async (key: string) => {
    const d = new Device(server!.baseUrl);
    const r = await d.req("POST", "/api/auth/login", { username: U[key], password: pw });
    if (r.status !== 200) throw new Error(`login ${key} ${r.status}`);
    await d.req("GET", "/api/auth/me"); return d;
  };

  try {
    await mkCompany("A"); await mkCompany("B");
    await mkWorker("conA", co.A); await mkWorker("conA2", co.A); await mkWorker("conB", co.B);
    await mkUser("adminA", "admin", co.A); await mkUser("adminB", "admin", co.B);
    await mkUser("conA", "contractor", co.A, W.conA); await mkUser("conA2", "contractor", co.A, W.conA2);
    server = await startTestServer(url);
    const adminA = await login("adminA"), adminB = await login("adminB"), conA = await login("conA"), conA2 = await login("conA2");
    const good = { companyId: co.A, workerId: W.conA, year: "2026" };

    console.log("\n— posting: validation + authorization —");
    let p = await adminA.post(good, PDF("x"), { csrf: false });
    check("no CSRF → 403", p.status === 403, p);
    p = await conA.post(good, PDF("x"));
    check("contractor cannot post → 403", p.status === 403, p.status);
    p = await adminB.post(good, PDF("x"));
    check("admin of another tenant → refused", p.status === 403 || p.status === 404, p);
    p = await adminA.post({ ...good, workerId: W.conB }, PDF("x"));
    check("contractor of another tenant → 404", p.status === 404, p);
    p = await adminA.post({ ...good, year: "2025" }, PDF("x"));
    check("unsupported year → 400", p.status === 400, p);
    p = await adminA.post(good, Buffer.from("not a pdf at all"), { type: "application/pdf" });
    check("non-PDF bytes → 415", p.status === 415, p);
    p = await adminA.post(good, null);
    check("missing file → 400", p.status === 400, p);

    console.log("\n— posting + contractor access —");
    const first = PDF("first");
    p = await adminA.post(good, first);
    check("admin of the payer posts → 201", p.status === 201 && /^[0-9a-f-]{36}$/.test(p.body?.id) && p.body?.replacedPrevious === false, p);
    const firstId = p.body?.id;
    const onDisk = fs.readFileSync(path.join(dir, `${firstId}.bin`));
    check("stored encrypted (no plaintext on disk)", !onDisk.includes(Buffer.from("%PDF")) && !onDisk.equals(first));
    let r = await conA.req("GET", "/api/my/tax-forms");
    check("contractor lists their form", r.status === 200 && r.body.length === 1 && r.body[0].id === firstId && r.body[0].taxYear === 2026
      && r.body[0].payerName === `ZZ Tax A LLC ${sfx}` && r.body[0].label === "Form 1099-NEC", r.body);
    check("list is no-store", /no-store/.test(r.headers.get("cache-control") || ""));
    r = await conA.req("GET", `/api/my/tax-forms/${firstId}?download=1`);
    check("contractor downloads the exact PDF", r.status === 200 && r.buf.equals(first) && /attachment; filename="2026-1099-NEC-copy-b\.pdf"/.test(r.headers.get("content-disposition") || ""), r.status);
    r = await conA.req("GET", `/api/my/tax-forms/${firstId}`);
    check("contractor views inline", r.status === 200 && /^inline/.test(r.headers.get("content-disposition") || ""));
    r = await conA2.req("GET", "/api/my/tax-forms");
    check("another contractor sees none", r.status === 200 && r.body.length === 0, r.body);
    r = await conA2.req("GET", `/api/my/tax-forms/${firstId}`);
    check("another contractor cannot open it → 404", r.status === 404, r.status);
    r = await adminA.req("GET", `/api/my/tax-forms/${firstId}`);
    check("the admin cannot open it through the contractor route → 404", r.status === 404, r.status);
    r = await conA.req("GET", `/api/my/tax-forms/not-an-id`);
    check("malformed id → 404", r.status === 404, r.status);

    console.log("\n— re-post supersedes —");
    const second = PDF("second");
    p = await adminA.post(good, second);
    check("re-post → 201, replaces previous", p.status === 201 && p.body?.replacedPrevious === true && p.body.id !== firstId, p);
    r = await conA.req("GET", "/api/my/tax-forms");
    check("still one form listed, the new one", r.body.length === 1 && r.body[0].id === p.body.id, r.body);
    r = await conA.req("GET", `/api/my/tax-forms/${firstId}`);
    check("superseded form no longer opens → 404", r.status === 404, r.status);
    const rows = (await pool.query(`SELECT status FROM contractor_tax_documents WHERE worker_id = $1 ORDER BY created_at`, [W.conA])).rows.map((x) => x.status);
    check("old row kept as superseded", JSON.stringify(rows) === JSON.stringify(["superseded", "active"]), rows);
    const log = (await pool.query(`SELECT action, outcome FROM private_document_access_log WHERE worker_id = $1`, [W.conA])).rows;
    check("uploads, downloads and denials are logged",
      log.filter((l) => l.action === "upload").length === 2 && log.some((l) => l.action === "download" && l.outcome === "allowed")
      && log.some((l) => l.outcome === "denied"), log);

    console.log("\n— signed documents list —");
    r = await conA.req("GET", "/api/my/private-documents");
    check("contractor's own private documents list loads", r.status === 200 && Array.isArray(r.body), r.status);
  } finally {
    if (server) await server.stop();
    await pool.query(`DELETE FROM private_document_access_log WHERE worker_id = ANY($1)`, [workerIds]).catch(() => {});
    await pool.query(`DELETE FROM contractor_tax_documents WHERE worker_id = ANY($1)`, [workerIds]).catch(() => {});
    if (userIds.length) await cascadeDelete(pool, "users", userIds);
    if (workerIds.length) await cascadeDelete(pool, "workers", workerIds);
    await pool.query(`DELETE FROM tenant_companies WHERE company_id = ANY($1)`, [companyIds]);
    if (companyIds.length) await cascadeDelete(pool, "companies", companyIds);
    if (tenantIds.length) await cascadeDelete(pool, "tenants", tenantIds);
    const residue = [
      ...await verifyZeroResidue(pool, "companies", companyIds), ...await verifyZeroResidue(pool, "users", userIds),
      ...await verifyZeroResidue(pool, "workers", workerIds), ...await verifyZeroResidue(pool, "tenants", tenantIds),
    ];
    fs.rmSync(dir, { recursive: true, force: true });
    check("zero fixture residue", residue.length === 0 && !fs.existsSync(dir), residue);
    await pool.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
